/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
/** @sfdc-extension-file SFDC_EXT_APPOINTMENT_SCHEDULING */
import { normalizeSalesforceMyDomain } from '@/lib/salesforce-domains.server';
import type { ServiceTerritoryOption } from '@/lib/appointment-scheduler/types';
import type { Logger } from '@/lib/logger';
import type { AppConfig } from '@/types/config';
import type {
    AvailabilityData,
    AvailabilityInput,
    AvailableSlot,
    BookingData,
    BookingInput,
    SchedulerCoreConfig,
    SchedulerError,
    SchedulerResult,
} from './types';

/** Escape a value for use inside a SOQL single-quoted string literal. */
/** Returns true when the value is a 15- or 18-character Salesforce record Id (alphanumeric only). */
function isSfRecordId(value: string): boolean {
    return /^[a-zA-Z0-9]{15}$/.test(value) || /^[a-zA-Z0-9]{18}$/.test(value);
}

function escapeSoql(value: string): string {
    // Escape backslashes first, then single quotes — order matters.
    // In SOQL, \ is the escape char so a trailing \ would cancel the closing '.
    return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** Extract the first Salesforce Id from a SOQL query response, validating the shape at runtime. */
function extractFirstId(json: unknown): string | undefined {
    if (json === null || typeof json !== 'object' || !Array.isArray((json as Record<string, unknown>).records))
        return undefined;
    const first = (json as { records: unknown[] }).records[0];
    if (first === null || typeof first !== 'object') return undefined;
    const id = (first as Record<string, unknown>).Id;
    return typeof id === 'string' && id ? id : undefined;
}

/** Refresh the cached token this many seconds before it actually expires. */
const TOKEN_REFRESH_MARGIN_SECONDS = 300;
/** Conservative default token TTL when the Core token response omits `expires_in`. */
const DEFAULT_TOKEN_TTL_SECONDS = 1800;
/** Outbound request timeout for all Core calls. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Module-level client-credentials token cache, reused across warm Lambda invocations to avoid
 * one token exchange per availability/booking call. Keyed by `${clientId}|${origin}` so a
 * misconfiguration (or multi-org setup) never reuses a token against the wrong Core org.
 */
const _schedulerTokenCache = new Map<string, { token: string; expiry: number }>();

/** @internal Exported only for unit tests. */
export function _resetSchedulerTokenCacheForTest(): void {
    _schedulerTokenCache.clear();
}

/** {@link SchedulerCoreConfig} plus the merchant feature flag, as resolved from app config. */
export interface ResolvedSchedulerConfig extends SchedulerCoreConfig {
    enabled: boolean;
}

/**
 * Build the Core config the scheduler functions need from the template's app config, layering in
 * the server-only exact-host override. Returns `null` when the feature block is absent so routes
 * can treat it as disabled.
 *
 * @env SCHEDULER_MYDOMAIN_ALLOWED_HOST - Optional. Exact host that authorizes a non-production Core
 *   My Domain whose host does not end in `my.salesforce.com` (e.g. an internal sandbox pod).
 *   Example: `SCHEDULER_MYDOMAIN_ALLOWED_HOST=example.test1.my.pc-rnd.salesforce.com`.
 */
export function resolveSchedulerCoreConfig(config: AppConfig): ResolvedSchedulerConfig | null {
    const scheduler = config.scheduler;
    if (!scheduler) return null;
    return {
        enabled: scheduler.enabled,
        myDomain: scheduler.myDomain,
        clientId: scheduler.clientId,
        apiVersion: scheduler.apiVersion,
        territoryId: scheduler.territoryId,
        workTypeGroupId: scheduler.workTypeGroupId,
        parentRecordId: scheduler.parentRecordId,
        ...(scheduler.schedulingPolicyId ? { schedulingPolicyId: scheduler.schedulingPolicyId } : {}),
        ...(process.env.SCHEDULER_MYDOMAIN_ALLOWED_HOST
            ? { allowedHost: process.env.SCHEDULER_MYDOMAIN_ALLOWED_HOST }
            : {}),
    };
}

/** Raised when required Core configuration/secret is missing, so callers can map to NOT_CONFIGURED. */
class SchedulerNotConfiguredError extends Error {}

interface SchedulerOptions {
    fetchImpl?: typeof fetch;
    logger?: Logger;
    correlationId?: string;
}

function correlationHeaders(correlationId: string | undefined): Record<string, string> {
    return correlationId ? { 'correlation-id': correlationId } : {};
}

function boundedRetryAfter(value: string | null): number | undefined {
    if (!value || !/^\d+$/.test(value)) return undefined;
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 3600 ? seconds : undefined;
}

/**
 * Resolve + validate the Core origin (SSRF guard). Returns `null` when the configured My Domain
 * is not a trusted `*.my.salesforce.com` host and is not authorized by the exact-host override.
 */
function resolveCoreOrigin(core: SchedulerCoreConfig): string | null {
    if (!core.myDomain || !core.clientId || !core.apiVersion) return null;
    return normalizeSalesforceMyDomain(core.myDomain, core.allowedHost);
}

/** Log the Core org's raw downstream error body (server-side only — never forwarded to the browser). */
async function logDownstreamError(logger: Logger | undefined, scope: string, response: Response): Promise<void> {
    if (!logger) return;
    let body: unknown;
    try {
        body = await response.clone().text();
    } catch (readError) {
        logger.error('Scheduler: failed to read downstream error body', {
            scope,
            status: response.status,
            error: readError,
        });
        return;
    }
    logger.error('Scheduler: downstream error response', {
        scope,
        status: response.status,
        statusText: response.statusText,
        body,
    });
}

/** Map a non-OK Core HTTP response to a typed {@link SchedulerError}. */
function mapHttpError(response: Response): SchedulerError {
    if (response.status === 400 || response.status === 404) {
        return { code: 'INVALID_REQUEST', retryable: false };
    }
    if (response.status === 401 || response.status === 403) {
        return { code: 'SCHEDULER_AUTHORIZATION', retryable: false };
    }
    if (response.status === 429) {
        const retryAfterSeconds = boundedRetryAfter(response.headers.get('Retry-After'));
        return {
            code: 'SCHEDULER_RATE_LIMITED',
            retryable: true,
            ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
        };
    }
    return { code: 'SCHEDULER_UNAVAILABLE', retryable: [500, 502, 503, 504].includes(response.status) };
}

/**
 * Acquire a client-credentials access token for the Core org, cached per `${clientId}|${origin}`.
 *
 * @env SCHEDULER_CLIENT_SECRET - Required. The OAuth consumer secret for the Core client-credentials
 *   app. Server-only (never `PUBLIC__`). Example: `SCHEDULER_CLIENT_SECRET=0123...abcd`.
 */
async function acquireToken(origin: string, clientId: string, options: SchedulerOptions): Promise<string> {
    const { fetchImpl = fetch, logger, correlationId } = options;
    const cacheKey = `${clientId}|${origin}`;

    const cached = _schedulerTokenCache.get(cacheKey);
    if (cached && Date.now() < cached.expiry) {
        logger?.debug('Scheduler: token cache hit');
        return cached.token;
    }

    const clientSecret = process.env.SCHEDULER_CLIENT_SECRET;
    if (!clientSecret) {
        throw new SchedulerNotConfiguredError('SCHEDULER_CLIENT_SECRET is not set in the environment variables.');
    }

    logger?.info('Scheduler: acquiring client-credentials token', { clientId });

    const response = await fetchImpl(`${origin}/services/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...correlationHeaders(correlationId) },
        body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: clientId,
            client_secret: clientSecret,
        }),
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
        await logDownstreamError(logger, 'token', response);
        throw new Error(`Scheduler token request failed with status ${response.status}`);
    }

    const data = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof data.access_token !== 'string' || !data.access_token) {
        throw new Error('Scheduler token response did not contain an access_token');
    }
    const ttlSeconds = typeof data.expires_in === 'number' ? data.expires_in : DEFAULT_TOKEN_TTL_SECONDS;
    _schedulerTokenCache.set(cacheKey, {
        token: data.access_token,
        expiry: Date.now() + Math.max(ttlSeconds - TOKEN_REFRESH_MARGIN_SECONDS, 0) * 1000,
    });
    return data.access_token;
}

/**
 * Run an authenticated Core request, retrying once on a 401 after invalidating the cached token
 * (the token may have been revoked or expired early — Core access tokens are session-scoped and
 * the response carries no `expires_in`).
 *
 * Non-idempotent calls (e.g. POST booking) must pass `{ idempotent: false }` to skip the retry
 * and avoid creating a duplicate ServiceAppointment on a stale-token 401.
 */
async function withAuthRetry(
    origin: string,
    clientId: string,
    options: SchedulerOptions,
    call: (token: string) => Promise<Response>,
    retryOptions?: { idempotent?: boolean }
): Promise<Response> {
    const token = await acquireToken(origin, clientId, options);
    const response = await call(token);
    if (response.status !== 401 || retryOptions?.idempotent === false) return response;
    _schedulerTokenCache.delete(`${clientId}|${origin}`);
    const freshToken = await acquireToken(origin, clientId, options);
    return call(freshToken);
}

/**
 * Get consolidated appointment availability for the configured territory + work-type group via
 * Scheduler Connect REST (`POST /connect/scheduling/available-territory-slots`).
 *
 * The Connect REST response is wrapped in a `result` envelope (`result.territorySlots[].slots`);
 * callers reading `territorySlots` at the top level silently see zero slots. This unwraps it.
 */
export async function getAvailability(
    core: SchedulerCoreConfig,
    input: AvailabilityInput,
    options: SchedulerOptions = {}
): Promise<SchedulerResult<AvailabilityData>> {
    const { fetchImpl = fetch, logger, correlationId } = options;
    const origin = resolveCoreOrigin(core);
    if (!origin) {
        return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
    }

    const url = `${origin}/services/data/${core.apiVersion}/connect/scheduling/available-territory-slots`;

    try {
        // Resolve the ServiceTerritory Salesforce Id from the territory external id when provided.
        let territoryId = core.territoryId;
        if (input.territoryId) {
            try {
                const territoryIdSafe = input.territoryId;
                const resp = await withAuthRetry(origin, core.clientId, options, (token) =>
                    fetchImpl(
                        `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(isSfRecordId(territoryIdSafe) ? `SELECT Id FROM ServiceTerritory WHERE Id = '${escapeSoql(territoryIdSafe)}' LIMIT 1` : `SELECT Id FROM ServiceTerritory WHERE ExternalId__c = '${escapeSoql(territoryIdSafe)}' LIMIT 1`)}`,
                        {
                            headers: {
                                Authorization: `Bearer ${token}`,
                                'Content-Type': 'application/json',
                                ...correlationHeaders(correlationId),
                            },
                            redirect: 'error' as const,
                            cache: 'no-store' as const,
                            credentials: 'omit' as const,
                            referrerPolicy: 'no-referrer' as const,
                            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                        }
                    )
                );
                if (resp.ok) {
                    const json: unknown = await resp.json();
                    const resolved = extractFirstId(json);
                    // When ExternalId__c lookup returns nothing, the input is already
                    // a Salesforce record Id (zero-provisioning: no ExternalId__c set).
                    territoryId = resolved ?? input.territoryId;
                }
            } catch (lookupError) {
                logger?.warn('Scheduler: territory lookup failed, using config fallback', {
                    territoryId: input.territoryId,
                    error: lookupError,
                });
            }
        }

        // Fetch the territory's IANA timezone from its OperatingHours so slot times can be displayed
        // in the boutique's local timezone rather than the shopper's browser timezone.
        let territoryTimezone: string | undefined;
        try {
            const token = await acquireToken(origin, core.clientId, options);
            const resp = await fetchImpl(
                `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(
                    `SELECT OperatingHours.TimeZone FROM ServiceTerritory WHERE Id = '${escapeSoql(territoryId)}' LIMIT 1`
                )}`,
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'application/json',
                        ...correlationHeaders(correlationId),
                    },
                    redirect: 'error' as const,
                    cache: 'no-store' as const,
                    credentials: 'omit' as const,
                    referrerPolicy: 'no-referrer' as const,
                    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                }
            );
            if (resp.ok) {
                const json = (await resp.json()) as {
                    records?: Array<{ OperatingHours?: { TimeZone?: string } }>;
                };
                const tz = json.records?.[0]?.OperatingHours?.TimeZone;
                if (tz) territoryTimezone = tz;
            }
        } catch {
            // non-fatal — component falls back to 'UTC'
        }

        // workTypeGroupId: prefer value carried from the shopper's WorkTypeOption selection
        // (passed via input.workTypeGroupId) — no extra SOQL needed. Falls back to config.
        const workTypeGroupId = input.workTypeGroupId ?? core.workTypeGroupId;

        const requestBody = JSON.stringify({
            startTime: input.startTime,
            endTime: input.endTime,
            territoryIds: [territoryId],
            workTypeGroupId,
            ...(core.schedulingPolicyId ? { schedulingPolicyId: core.schedulingPolicyId } : {}),
        });

        const response = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetchImpl(url, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                    ...correlationHeaders(correlationId),
                },
                body: requestBody,
                redirect: 'error',
                cache: 'no-store',
                credentials: 'omit',
                referrerPolicy: 'no-referrer',
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );

        if (!response.ok) {
            await logDownstreamError(logger, 'availability', response);
            return { success: false, error: mapHttpError(response) };
        }

        const json = (await response.json()) as Record<string, unknown>;
        const envelope = (json?.result ?? json) as { territorySlots?: Array<{ slots?: unknown }> };
        const slots: AvailableSlot[] = (envelope.territorySlots ?? []).flatMap((territory) =>
            Array.isArray(territory?.slots)
                ? (territory.slots as unknown[]).flatMap((entry) => {
                      if (
                          entry === null ||
                          typeof entry !== 'object' ||
                          typeof (entry as Record<string, unknown>).startTime !== 'string' ||
                          typeof (entry as Record<string, unknown>).endTime !== 'string'
                      )
                          return [];
                      const slot = entry as AvailableSlot;
                      return [
                          {
                              startTime: slot.startTime,
                              endTime: slot.endTime,
                              ...(slot.resources ? { resources: slot.resources } : {}),
                          },
                      ];
                  })
                : []
        );
        return { success: true, data: { slots, ...(territoryTimezone ? { timezone: territoryTimezone } : {}) } };
    } catch (error) {
        if (error instanceof SchedulerNotConfiguredError) {
            return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
        }
        logger?.error('Scheduler: availability request failed', { error });
        return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
    }
}

/**
 * Book an appointment on the Core org: create a `ServiceAppointment` (no Contact — shopper identity
 * is carried on `b2cCustomerId__c`), then assign the configured required ServiceResource so the slot
 * is consumed (native anti-double-booking). The record-triggered Flow on the Core org sends the
 * confirmation email.
 */
export async function bookAppointment(
    core: SchedulerCoreConfig,
    input: BookingInput,
    options: SchedulerOptions = {}
): Promise<SchedulerResult<BookingData>> {
    const { fetchImpl = fetch, logger, correlationId } = options;
    const origin = resolveCoreOrigin(core);
    if (!origin) {
        return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
    }

    const jsonHeaders = (token: string) => ({
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...correlationHeaders(correlationId),
    });
    const hardening = {
        redirect: 'error' as const,
        cache: 'no-store' as const,
        credentials: 'omit' as const,
        referrerPolicy: 'no-referrer' as const,
    };

    try {
        // Resolve ServiceTerritory, WorkType, and Advisor Salesforce Ids from external IDs in parallel.
        let territoryId = core.territoryId;
        let workTypeId: string | undefined;
        let advisorResourceId: string | undefined;

        // Capture optional inputs as locals so closures inside .then() retain the narrowed type.
        const advisorId = input.advisorId;
        const territoryExternalId = input.territoryId;
        const workTypeExternalId = input.workTypeId;

        // Resolve all external IDs in parallel (token is cached so the acquireToken calls are near-instant).
        const [advisorJson, territoryJson, workTypeJson] = await Promise.all([
            advisorId
                ? acquireToken(origin, core.clientId, options)
                      .then((tok) =>
                          fetchImpl(
                              `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(isSfRecordId(advisorId) ? `SELECT Id FROM ServiceResource WHERE Id = '${escapeSoql(advisorId)}' LIMIT 1` : `SELECT Id FROM ServiceResource WHERE ExternalId__c = '${escapeSoql(advisorId)}' LIMIT 1`)}`,
                              {
                                  headers: jsonHeaders(tok),
                                  signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                                  ...hardening,
                              }
                          )
                      )
                      .then(async (r) => (r.ok ? ((await r.json()) as unknown) : null))
                      .catch((err: unknown) => {
                          logger?.warn('Scheduler: advisor lookup failed, booking proceeds without specific advisor', {
                              advisorId,
                              error: err,
                          });
                          return null;
                      })
                : null,
            territoryExternalId
                ? acquireToken(origin, core.clientId, options)
                      .then((tok) =>
                          fetchImpl(
                              `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(isSfRecordId(territoryExternalId) ? `SELECT Id FROM ServiceTerritory WHERE Id = '${escapeSoql(territoryExternalId)}' LIMIT 1` : `SELECT Id FROM ServiceTerritory WHERE ExternalId__c = '${escapeSoql(territoryExternalId)}' LIMIT 1`)}`,
                              {
                                  headers: jsonHeaders(tok),
                                  signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                                  ...hardening,
                              }
                          )
                      )
                      .then(async (r) => (r.ok ? ((await r.json()) as unknown) : null))
                      .catch((err: unknown) => {
                          logger?.warn('Scheduler: territory lookup failed, using config fallback', {
                              territoryId: territoryExternalId,
                              error: err,
                          });
                          return null;
                      })
                : null,
            workTypeExternalId
                ? acquireToken(origin, core.clientId, options)
                      .then((tok) =>
                          fetchImpl(
                              `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(isSfRecordId(workTypeExternalId) ? `SELECT Id FROM WorkType WHERE Id = '${escapeSoql(workTypeExternalId)}' LIMIT 1` : `SELECT Id FROM WorkType WHERE ExternalId__c = '${escapeSoql(workTypeExternalId)}' LIMIT 1`)}`,
                              {
                                  headers: jsonHeaders(tok),
                                  signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                                  ...hardening,
                              }
                          )
                      )
                      .then(async (r) => (r.ok ? ((await r.json()) as unknown) : null))
                      .catch((err: unknown) => {
                          logger?.warn('Scheduler: work type lookup failed, using config fallback', {
                              workTypeId: input.workTypeId,
                              error: err,
                          });
                          return null;
                      })
                : null,
        ]);

        const resolvedAdvisor = extractFirstId(advisorJson);
        if (resolvedAdvisor) advisorResourceId = resolvedAdvisor;

        const resolvedTerritory = extractFirstId(territoryJson);
        if (resolvedTerritory) territoryId = resolvedTerritory;

        const resolvedWorkType = extractFirstId(workTypeJson);
        if (resolvedWorkType) workTypeId = resolvedWorkType;

        // Note: TOCTOU race — two concurrent requests can both pass this check and
        // double-assign the same advisor. This is low-stakes for the POC (Core's
        // AssignedResource create may reject the second with a conflict); a production
        // hardening would use a short-lived distributed lock or atomic claim. See HLD §Security.

        // ── Pre-booking advisor gate ──────────────────────────────────────────────
        // When no specific advisor is requested and the territory uses dynamic resource
        // selection (core.serviceResourceId absent), find the free advisor BEFORE creating
        // the SA. If all advisors are booked for this slot, return 409 immediately to avoid
        // creating orphan ServiceAppointments that cannot be assigned.
        let preselectedResourceId: string | undefined = advisorResourceId;
        if (!advisorResourceId && territoryId) {
            try {
                const token = await acquireToken(origin, core.clientId, options);
                const membersResp = await fetchImpl(
                    `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(
                        `SELECT ServiceResourceId FROM ServiceTerritoryMember WHERE ServiceTerritoryId = '${territoryId}' AND ServiceResource.IsActive = true AND TerritoryType = 'P' ORDER BY ServiceResource.Name`
                    )}`,
                    { headers: jsonHeaders(token), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...hardening }
                );
                if (membersResp.ok) {
                    const membersJson = (await membersResp.json()) as {
                        records?: Array<{ ServiceResourceId: string }>;
                    };
                    const advisorIds = (membersJson.records ?? []).map((r) => r.ServiceResourceId);
                    if (advisorIds.length > 0) {
                        const busyResp = await fetchImpl(
                            `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(
                                `SELECT ServiceResourceId FROM AssignedResource WHERE ServiceResourceId IN (${advisorIds.map((id) => `'${id}'`).join(',')}) AND ServiceAppointment.SchedStartTime < ${input.schedEndTime} AND ServiceAppointment.SchedEndTime > ${input.schedStartTime} AND ServiceAppointment.Status != 'Canceled' AND IsRequiredResource = true`
                            )}`,
                            {
                                headers: jsonHeaders(token),
                                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                                ...hardening,
                            }
                        );
                        const busyAdvisors = new Set<string>();
                        if (busyResp.ok) {
                            const busyJson = (await busyResp.json()) as {
                                records?: Array<{ ServiceResourceId: string }>;
                            };
                            for (const row of busyJson.records ?? []) busyAdvisors.add(row.ServiceResourceId);
                        }
                        const freeAdvisors = advisorIds.filter((id) => !busyAdvisors.has(id));
                        if (freeAdvisors.length === 0) {
                            // All advisors are booked — slot is fully taken. Reject before creating an orphan SA.
                            return {
                                success: false,
                                error: { code: 'SCHEDULER_UNAVAILABLE' as const, retryable: false },
                            };
                        }
                        preselectedResourceId = freeAdvisors[0];
                    }
                }
            } catch {
                // non-fatal — proceed without pre-check; assignment step will handle it best-effort
                logger?.warn('Scheduler: pre-booking advisor gate failed, proceeding without pre-check');
            }
        }

        const appointmentResponse = await withAuthRetry(
            origin,
            core.clientId,
            options,
            (token) =>
                fetchImpl(`${origin}/services/data/${core.apiVersion}/sobjects/ServiceAppointment`, {
                    method: 'POST',
                    headers: jsonHeaders(token),
                    body: JSON.stringify({
                        ParentRecordId: core.parentRecordId,
                        ServiceTerritoryId: territoryId,
                        WorkTypeId: workTypeId,
                        Status: 'Scheduled',
                        SchedStartTime: input.schedStartTime,
                        SchedEndTime: input.schedEndTime,
                        Email: input.email,
                        b2cCustomerId__c: input.shopperExternalId,
                        ...(input.subject ? { Subject: input.subject } : {}),
                    }),
                    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                    ...hardening,
                }),
            { idempotent: false }
        );

        if (!appointmentResponse.ok) {
            await logDownstreamError(logger, 'booking', appointmentResponse);
            return { success: false, error: mapHttpError(appointmentResponse) };
        }

        const created = (await appointmentResponse.json()) as { id?: unknown };
        if (typeof created.id !== 'string' || !created.id) {
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: false } };
        }
        const serviceAppointmentId = created.id;

        // Assign the pre-selected resource (resolved before SA creation in the gate above).
        // preselectedResourceId is already the correct free advisor — no second lookup needed.
        const resolvedResourceId: string | undefined = preselectedResourceId;

        let assignedResourceId: string | undefined;
        if (resolvedResourceId) {
            const resourceResponse = await withAuthRetry(
                origin,
                core.clientId,
                options,
                (token) =>
                    fetchImpl(`${origin}/services/data/${core.apiVersion}/sobjects/AssignedResource`, {
                        method: 'POST',
                        headers: jsonHeaders(token),
                        body: JSON.stringify({
                            ServiceAppointmentId: serviceAppointmentId,
                            ServiceResourceId: resolvedResourceId,
                            IsRequiredResource: true,
                        }),
                        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                        ...hardening,
                    }),
                { idempotent: false }
            );
            if (resourceResponse.ok) {
                const resource = (await resourceResponse.json()) as { id?: unknown };
                assignedResourceId = typeof resource.id === 'string' ? resource.id : undefined;
            } else {
                await logDownstreamError(logger, 'assigned-resource', resourceResponse);
                // Best-effort resource assignment. If it fails, the SA is still created (the shopper's
                // booking is confirmed) but the slot capacity is not consumed — double-booking becomes
                // possible for that specific slot. This is the intentional trade-off for the POC;
                // production hardening should retry or cancel-and-retry the SA on assignment failure.
                logger?.warn('Scheduler: appointment created but resource assignment failed (slot not consumed)', {
                    serviceAppointmentId,
                });
            }
        }

        return { success: true, data: { serviceAppointmentId, ...(assignedResourceId ? { assignedResourceId } : {}) } };
    } catch (error) {
        if (error instanceof SchedulerNotConfiguredError) {
            return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
        }
        logger?.error('Scheduler: booking request failed', { error });
        return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
    }
}

interface WorkTypesSuccess {
    success: true;
    workTypes: { id: string; name: string; durationMinutes: number; workTypeGroupId: string }[];
}
interface WorkTypesFailure {
    success: false;
    error: { code: string; retryable: boolean };
}

/**
 * Fetch the WorkType options for the appointment wizard's "Why Are You Visiting" step.
 *
 * Queries all WorkTypes in the configured WorkTypeGroup via `WorkTypeGroupMember` (org-level).
 * When `storeId` is provided, first resolves the territory's WorkTypeGroup from its
 * `ServiceTerritoryWorkType` anchor record — uses that group instead of the global config.
 *
 * Each returned work type includes `workTypeGroupId` so `getAvailability()` can use it
 * directly without an additional SOQL lookup.
 */
export async function getWorkTypes(
    core: SchedulerCoreConfig,
    input: { territoryId?: string; workTypeGroupId?: string } = {},
    options: SchedulerOptions = {}
): Promise<WorkTypesSuccess | WorkTypesFailure> {
    const { logger } = options;
    try {
        const origin = resolveCoreOrigin(core);
        if (!origin) throw new SchedulerNotConfiguredError('Core My Domain not configured');

        // Resolve workTypeGroupId per territory using two sequential SOQL queries:
        // Step 1: get the territory's STWT anchor WorkTypeId (territory-specific)
        // Step 2: get that WorkType's WorkTypeGroupId via WorkTypeGroupMember
        // ServiceTerritoryWorkType now has READ in the permission set.
        let workTypeGroupId: string | undefined;
        if (input.territoryId) {
            try {
                // Step 1 — territory's STWT anchor
                const stwtFilter = isSfRecordId(input.territoryId)
                    ? `ServiceTerritoryId = '${escapeSoql(input.territoryId)}'`
                    : `ServiceTerritory.ExternalId__c = '${escapeSoql(input.territoryId)}'`;
                const stwtResp = await withAuthRetry(origin, core.clientId, options, (token) =>
                    fetch(
                        `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(`SELECT WorkTypeId FROM ServiceTerritoryWorkType WHERE ${stwtFilter} LIMIT 1`)}`,
                        {
                            headers: { Authorization: `Bearer ${token}` },
                            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                        }
                    )
                );
                if (stwtResp.ok) {
                    const stwtJson = (await stwtResp.json()) as { records?: Array<{ WorkTypeId: string }> };
                    const anchorWtId = stwtJson.records?.[0]?.WorkTypeId;
                    if (anchorWtId) {
                        // Step 2 — WorkTypeGroup for that specific WorkType
                        const wtgResp = await withAuthRetry(origin, core.clientId, options, (token) =>
                            fetch(
                                `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(`SELECT WorkTypeGroupId FROM WorkTypeGroupMember WHERE WorkTypeId = '${escapeSoql(anchorWtId)}' LIMIT 1`)}`,
                                {
                                    headers: { Authorization: `Bearer ${token}` },
                                    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                                }
                            )
                        );
                        if (wtgResp.ok) {
                            const wtgJson = (await wtgResp.json()) as { records?: Array<{ WorkTypeGroupId: string }> };
                            workTypeGroupId = wtgJson.records?.[0]?.WorkTypeGroupId;
                            if (workTypeGroupId)
                                logger?.info('Scheduler: resolved WorkTypeGroupId for territory', {
                                    territoryId: input.territoryId,
                                    workTypeGroupId,
                                });
                        }
                    }
                }
            } catch (lookupError) {
                logger?.warn('Scheduler: territory WorkTypeGroup lookup failed', {
                    territoryId: input.territoryId,
                    error: lookupError,
                });
            }
        }

        // Explicit workTypeGroupId from input takes priority over territory-resolved group.
        if (input.workTypeGroupId) workTypeGroupId = input.workTypeGroupId;
        workTypeGroupId ??= core.workTypeGroupId;

        if (!workTypeGroupId) {
            return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
        }

        // Fetch all WorkTypes via WorkTypeGroupMember relationship — avoids nested-subquery
        // FLS issues with certain fields. Results are scoped to the resolved group.
        const soql = `SELECT WorkType.Id, WorkType.Name, WorkType.EstimatedDuration, WorkType.ExternalId__c, WorkType.SN_ShippingMethodId__c FROM WorkTypeGroupMember WHERE WorkTypeGroupId = '${escapeSoql(workTypeGroupId)}' ORDER BY WorkType.Name ASC`;
        const resp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(soql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!resp.ok) {
            logger?.warn('Scheduler: WorkType query failed', { status: resp.status });
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
        }

        const json = (await resp.json()) as {
            records?: Array<{
                WorkType?: {
                    Id: string;
                    Name: string;
                    EstimatedDuration?: number;
                    ExternalId__c?: string;
                    SN_ShippingMethodId__c?: string;
                };
            }>;
        };
        if (!json || !Array.isArray(json.records)) {
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
        }
        logger?.info('Scheduler: WorkType records returned', {
            count: json.records?.length ?? 0,
            groupId: workTypeGroupId,
        });
        const effectiveGroupId = workTypeGroupId;
        // Deduplicate by WorkType.Name — re-seeding can create multiple WorkType records with the
        // same name but different Salesforce IDs, all in the same WorkTypeGroup.
        // Sort so records WITH ExternalId__c come first so enrichment data is preserved.
        const seen = new Set<string>();
        const workTypes = (json.records ?? [])
            .sort((a, b) => {
                const aHas = a.WorkType?.ExternalId__c ? 0 : 1;
                const bHas = b.WorkType?.ExternalId__c ? 0 : 1;
                return aHas - bHas;
            })
            .filter((r) => r.WorkType?.Id && r.WorkType.Name && !seen.has(r.WorkType.Name) && seen.add(r.WorkType.Name))
            .map((r) => ({
                id: r.WorkType?.Id ?? '',
                name: r.WorkType?.Name ?? '',
                durationMinutes: r.WorkType?.EstimatedDuration ?? 30,
                workTypeGroupId: effectiveGroupId,
                externalId: r.WorkType?.ExternalId__c ?? undefined,
                ...(r.WorkType?.SN_ShippingMethodId__c ? { shippingMethodId: r.WorkType.SN_ShippingMethodId__c } : {}),
            }));
        return { success: true, workTypes };
    } catch (error) {
        if (error instanceof SchedulerNotConfiguredError) {
            return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
        }
        logger?.error('Scheduler: getWorkTypes failed', { error });
        return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
    }
}

/** Shape returned by the Core SOQL ServiceTerritory query. */
interface ServiceTerritoryRecord {
    Id: string;
    Name: string;
    ExternalId__c?: string;
    SN_SiteId__c?: string;
    SN_Address1__c?: string;
    SN_City__c?: string;
    SN_PostalCode__c?: string;
    SN_StateCode__c?: string;
    SN_CountryCode__c?: string;
    SN_Phone__c?: string;
    SN_Latitude__c?: number;
    SN_Longitude__c?: number;
    SN_CoveragePostalCodes__c?: string;
    SN_SupportsAppointments__c?: boolean;
    SN_SupportsDelivery__c?: boolean;
    OperatingHours?: { TimeZone?: string };
}

interface ServiceTerritoriesSuccess {
    success: true;
    territories: ServiceTerritoryOption[];
}
interface ServiceTerritoriesFailure {
    success: false;
    error: { code: string; retryable: boolean };
}

/**
 * Fetch all active service territories (boutiques) that have a `StoreId__c` set.
 *
 * Used by the appointment wizard's store-selection step to let shoppers choose
 * a boutique. Returns each territory's B2C store id, display name, timezone (from
 * its linked OperatingHours), and optional per-territory WorkTypeGroupId.
 */
export async function getServiceTerritories(
    core: SchedulerCoreConfig,
    input: { siteId?: string; serviceType?: 'appointments' | 'delivery' } = {},
    options: SchedulerOptions = {}
): Promise<ServiceTerritoriesSuccess | ServiceTerritoriesFailure> {
    const { logger } = options;
    try {
        const origin = resolveCoreOrigin(core);
        if (!origin) throw new SchedulerNotConfiguredError('Core My Domain not configured');

        const siteFilter = input.siteId ? ` AND SN_SiteId__c = '${escapeSoql(input.siteId)}'` : '';
        // Service-type filter uses the SN_SupportsAppointments__c / SN_SupportsDelivery__c fields.
        // Falls back to no filter (zero-provisioning: fields absent → all territories returned).
        const serviceFilter =
            input.serviceType === 'appointments'
                ? ' AND SN_SupportsAppointments__c = true'
                : input.serviceType === 'delivery'
                  ? ' AND SN_SupportsDelivery__c = true'
                  : '';
        const soql = `SELECT Id, Name, ExternalId__c, SN_SiteId__c, SN_Address1__c, SN_City__c, SN_PostalCode__c, SN_StateCode__c, SN_CountryCode__c, SN_Phone__c, SN_Latitude__c, SN_Longitude__c, SN_CoveragePostalCodes__c, SN_SupportsAppointments__c, SN_SupportsDelivery__c, OperatingHours.TimeZone FROM ServiceTerritory WHERE IsActive = true${siteFilter}${serviceFilter} ORDER BY Name ASC`;
        const resp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(soql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!resp.ok) {
            logger?.warn('Scheduler: ServiceTerritory query failed', { status: resp.status });
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
        }
        const json = (await resp.json()) as { records?: ServiceTerritoryRecord[] };
        if (!json || !Array.isArray(json.records)) {
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
        }
        const territories = (json.records ?? []).map((r) => ({
            id: r.ExternalId__c ?? r.Id,
            sfId: r.Id,
            name: r.Name,
            timezone: r.OperatingHours?.TimeZone ?? 'UTC',
            ...(r.ExternalId__c ? { externalId: r.ExternalId__c } : {}),
            ...(r.SN_SiteId__c ? { siteId: r.SN_SiteId__c } : {}),
            ...(r.SN_Address1__c ? { address1: r.SN_Address1__c } : {}),
            ...(r.SN_City__c ? { city: r.SN_City__c } : {}),
            ...(r.SN_PostalCode__c ? { postalCode: r.SN_PostalCode__c } : {}),
            ...(r.SN_StateCode__c ? { stateCode: r.SN_StateCode__c } : {}),
            ...(r.SN_CountryCode__c ? { countryCode: r.SN_CountryCode__c } : {}),
            ...(r.SN_Phone__c ? { phone: r.SN_Phone__c } : {}),
            ...(r.SN_Latitude__c != null ? { latitude: r.SN_Latitude__c } : {}),
            ...(r.SN_Longitude__c != null ? { longitude: r.SN_Longitude__c } : {}),
            ...(r.SN_CoveragePostalCodes__c ? { coveragePostalCodes: r.SN_CoveragePostalCodes__c } : {}),
        }));
        return { success: true, territories };
    } catch (error) {
        if (error instanceof SchedulerNotConfiguredError) {
            return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
        }
        logger?.error('Scheduler: getServiceTerritories failed', { error });
        return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
    }
}

/**
 * Check whether a delivery slot still has capacity before booking.
 *
 * Queries the count of non-cancelled ServiceAppointments for the given slot window +
 * territory + workType, then compares with `WorkType.SN_MaxDeliveries__c`.
 *
 * Returns `true` when the slot is available (count < max), `false` when full (409).
 * Returns `true` on query error to fail open (never block booking on a count failure).
 *
 * This is the BFF equivalent of the CAP's Platform Cache `checkAndIncrementHold`.
 * Note: not fully atomic (small race window between check and book) — acceptable for V1 BFF path.
 */
export async function checkDeliverySlotCapacity(
    core: ResolvedSchedulerConfig,
    input: {
        schedStartTime: string;
        schedEndTime: string;
        territoryId: string;
        workTypeId: string;
    },
    options: SchedulerOptions = {}
): Promise<boolean> {
    const { logger } = options;
    // Guard against SOQL injection: schedStartTime/schedEndTime must be ISO 8601 datetimes.
    const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
    if (!ISO_DATETIME_RE.test(input.schedStartTime) || !ISO_DATETIME_RE.test(input.schedEndTime)) {
        logger?.warn('checkDeliverySlotCapacity: invalid datetime format; failing open', {
            schedStartTime: input.schedStartTime,
            schedEndTime: input.schedEndTime,
        });
        return true; // fail open — invalid input, do not block booking
    }
    try {
        const origin = resolveCoreOrigin(core);
        if (!origin) return true; // fail open

        // Fetch current booking count for this slot.
        const countSoql = `SELECT COUNT() FROM ServiceAppointment WHERE SchedStartTime = ${input.schedStartTime} AND SchedEndTime = ${input.schedEndTime} AND ServiceTerritoryId = '${escapeSoql(input.territoryId)}' AND WorkTypeId = '${escapeSoql(input.workTypeId)}' AND Status NOT IN ('Canceled', 'None')`;
        const countResp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(countSoql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!countResp.ok) return true;
        const countJson = (await countResp.json()) as { totalSize?: number };
        const currentCount = countJson.totalSize ?? 0;

        // Fetch max deliveries from WorkType.SN_MaxDeliveries__c.
        const maxSoql = `SELECT SN_MaxDeliveries__c FROM WorkType WHERE Id = '${escapeSoql(input.workTypeId)}' LIMIT 1`;
        const maxResp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(maxSoql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!maxResp.ok) return true;
        const maxJson = (await maxResp.json()) as { records?: Array<{ SN_MaxDeliveries__c?: number }> };
        const maxDeliveries = maxJson.records?.[0]?.SN_MaxDeliveries__c;
        if (maxDeliveries === undefined || maxDeliveries === null) return true; // no limit set

        const hasCapacity = currentCount < maxDeliveries;
        if (!hasCapacity) {
            logger?.info('DeliverySlot: slot at capacity', {
                workTypeId: input.workTypeId,
                schedStartTime: input.schedStartTime,
                currentCount,
                maxDeliveries,
            });
        }
        return hasCapacity;
    } catch (error) {
        logger?.warn('Scheduler: checkDeliverySlotCapacity failed, failing open', { error });
        return true;
    }
}

/**
 * Resolve a WorkTypeGroup Salesforce Id from its Name.
 * Used by the delivery slots BFF so merchants configure group names (not opaque Ids).
 * Returns null when the group is not found or the query fails (callers should handle gracefully).
 */
export async function resolveWorkTypeGroupIdByName(
    core: ResolvedSchedulerConfig,
    name: string,
    options: SchedulerOptions = {}
): Promise<string | null> {
    const { logger } = options;
    try {
        const origin = resolveCoreOrigin(core);
        if (!origin) return null;
        const soql = `SELECT Id FROM WorkTypeGroup WHERE Name = '${escapeSoql(name)}' AND IsActive = true LIMIT 1`;
        const resp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(soql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!resp.ok) return null;
        const json = (await resp.json()) as { records?: Array<{ Id?: string }> };
        return json.records?.[0]?.Id ?? null;
    } catch (error) {
        logger?.warn('Scheduler: resolveWorkTypeGroupIdByName failed', { name, error });
        return null;
    }
}

/**
 * Resolves a WorkTypeGroup Id given an SFCC shipping method ID.
 * Finds a WorkType with SN_ShippingMethodId__c matching the given ID and returns its group.
 * Used by the delivery slot coverage route so no WorkTypeGroup names are needed in source code.
 */
/**
 * Returns all slot WorkTypes for a territory, with their WorkTypeGroupIds.
 *
 * Two-step approach matching how Core is provisioned:
 *   Step 1 — Territory's STWT anchor records declare which WorkTypeGroups the store participates in.
 *             Each territory has one anchor per WorkTypeGroup (not one per individual WorkType).
 *   Step 2 — Fetch all WorkTypes with slot times from those WorkTypeGroups.
 *
 * This scopes WorkTypeGroup resolution to this specific territory without cross-vertical ambiguity,
 * and returns the full slot schedule (all windows) rather than just the anchor WorkTypes.
 */
export async function getWorkTypeGroupsForTerritory(
    core: ResolvedSchedulerConfig,
    territoryId: string,
    options: SchedulerOptions = {}
): Promise<
    Array<{
        workTypeGroupId: string;
        workTypeId: string;
        name: string;
        shippingMethodId: string;
        slotStart?: string;
        slotEnd?: string;
        maxDeliveries?: number;
        externalId?: string;
    }>
> {
    const { logger } = options;
    try {
        const origin = resolveCoreOrigin(core);
        if (!origin) return [];

        // Step 1: Get the WorkTypeGroup IDs this territory participates in via its STWT anchors.
        // The subquery SELECT WorkTypeId FROM ServiceTerritoryWorkType WHERE ServiceTerritoryId = '...'
        // uses only direct fields — valid in Salesforce SOQL subqueries.
        const groupSoql =
            `SELECT WorkTypeGroupId FROM WorkTypeGroupMember ` +
            `WHERE WorkTypeId IN (SELECT WorkTypeId FROM ServiceTerritoryWorkType WHERE ServiceTerritoryId = '${escapeSoql(territoryId)}')`;
        const groupResp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(groupSoql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!groupResp.ok) {
            logger?.warn('Scheduler: getWorkTypeGroupsForTerritory step 1 failed', {
                status: groupResp.status,
                territoryId,
            });
            return [];
        }
        const groupJson = (await groupResp.json()) as { records?: Array<{ WorkTypeGroupId?: string }> };
        const groupIds = [
            ...new Set((groupJson.records ?? []).map((r) => r.WorkTypeGroupId).filter(Boolean) as string[]),
        ];
        if (groupIds.length === 0) return [];

        // Step 2: Get all WorkTypes from those WorkTypeGroups.
        // Cross-object custom TIME field filtering (SN_SlotStartTime__c != null) is not reliably
        // supported in Salesforce SOQL WHERE clauses. Fetch all and filter in TypeScript instead.
        const inClause = groupIds.map((id) => `'${escapeSoql(id)}'`).join(',');
        const wtSoql =
            `SELECT WorkTypeGroupId, WorkTypeId, WorkType.Name, WorkType.SN_SlotStartTime__c, ` +
            `WorkType.SN_SlotEndTime__c, WorkType.SN_MaxDeliveries__c, WorkType.SN_ShippingMethodId__c, WorkType.ExternalId__c ` +
            `FROM WorkTypeGroupMember ` +
            `WHERE WorkTypeGroupId IN (${inClause})`;
        const wtResp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(wtSoql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!wtResp.ok) {
            logger?.warn('Scheduler: getWorkTypeGroupsForTerritory step 2 failed', {
                status: wtResp.status,
                territoryId,
            });
            return [];
        }
        const wtJson = (await wtResp.json()) as {
            records?: Array<{
                WorkTypeGroupId?: string;
                WorkTypeId?: string;
                WorkType?: {
                    Name?: string;
                    SN_SlotStartTime__c?: string;
                    SN_SlotEndTime__c?: string;
                    SN_MaxDeliveries__c?: number;
                    SN_ShippingMethodId__c?: string;
                    ExternalId__c?: string;
                };
            }>;
        };
        return (
            (wtJson.records ?? [])
                // Filter: only WorkTypes that are actual slot WorkTypes (have a slot start time and shipping method).
                // Gateway routing anchors (no slot times) are excluded here rather than in SOQL.
                .filter(
                    (r) => r.WorkTypeGroupId && r.WorkType?.SN_ShippingMethodId__c && r.WorkType?.SN_SlotStartTime__c
                )
                .map((r) => ({
                    workTypeGroupId: r.WorkTypeGroupId ?? '',
                    workTypeId: r.WorkTypeId ?? '',
                    name: r.WorkType?.Name ?? '',
                    shippingMethodId: r.WorkType?.SN_ShippingMethodId__c ?? '',
                    slotStart: r.WorkType?.SN_SlotStartTime__c ?? '',
                    ...(r.WorkType?.SN_SlotEndTime__c ? { slotEnd: r.WorkType.SN_SlotEndTime__c } : {}),
                    ...(r.WorkType?.SN_MaxDeliveries__c != null
                        ? { maxDeliveries: r.WorkType.SN_MaxDeliveries__c }
                        : {}),
                    ...(r.WorkType?.ExternalId__c ? { externalId: r.WorkType.ExternalId__c } : {}),
                }))
                .sort((a, b) => a.slotStart.localeCompare(b.slotStart))
        );
    } catch (error) {
        logger?.warn('Scheduler: getWorkTypeGroupsForTerritory failed', { territoryId, error });
        return [];
    }
}

export async function resolveWorkTypeGroupIdByShippingMethodId(
    core: ResolvedSchedulerConfig,
    shippingMethodId: string,
    options: SchedulerOptions = {},
    siteId?: string
): Promise<string | null> {
    const { logger } = options;
    try {
        const origin = resolveCoreOrigin(core);
        if (!origin) return null;
        // siteId filter disambiguates when multiple verticals share the same gateway method ID
        const siteIdFilter = siteId
            ? ` AND WorkTypeId IN (SELECT WorkTypeId FROM ServiceTerritoryWorkType WHERE ServiceTerritory.SN_SiteId__c = '${escapeSoql(siteId)}')`
            : '';
        const soql = `SELECT WorkTypeGroupMember.WorkTypeGroupId FROM WorkTypeGroupMember WHERE WorkType.SN_ShippingMethodId__c = '${escapeSoql(shippingMethodId)}'${siteIdFilter} LIMIT 1`;
        const resp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(soql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!resp.ok) return null;
        const json = (await resp.json()) as { records?: Array<{ WorkTypeGroupId?: string }> };
        return json.records?.[0]?.WorkTypeGroupId ?? null;
    } catch (error) {
        logger?.warn('Scheduler: resolveWorkTypeGroupIdByShippingMethodId failed', { shippingMethodId, error });
        return null;
    }
}

/**
 * Count active future ServiceAppointments for a shopper (by ExternalId__c).
 * Used to enforce per-customer booking limits before creating a new appointment.
 *
 * Returns `null` on error (callers should fail open — not block the booking on a count failure).
 */
export async function countFutureServiceAppointments(
    core: ResolvedSchedulerConfig,
    shopperExternalId: string,
    options: SchedulerOptions = {},
    deliveryWorkTypeGroupId?: string
): Promise<number | null> {
    const { logger } = options;
    try {
        const origin = resolveCoreOrigin(core);
        if (!origin) return null;

        // Scope to delivery WorkTypeGroup when provided — prevents boutique appointment SAs
        // from consuming the delivery booking quota.
        const workTypeFilter = deliveryWorkTypeGroupId
            ? ` AND WorkTypeId IN (SELECT WorkTypeId FROM WorkTypeGroupMember WHERE WorkTypeGroupId = '${escapeSoql(deliveryWorkTypeGroupId)}')`
            : '';
        const soql = `SELECT COUNT() FROM ServiceAppointment WHERE b2cCustomerId__c = '${escapeSoql(shopperExternalId)}' AND SchedStartTime > TODAY AND Status NOT IN ('Canceled', 'None')${workTypeFilter}`;
        const resp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(soql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!resp.ok) return null;
        const json = (await resp.json()) as { totalSize?: number };
        return typeof json?.totalSize === 'number' ? json.totalSize : null;
    } catch (error) {
        logger?.warn('Scheduler: countFutureServiceAppointments failed', { error });
        return null;
    }
}

/**
 * Convert a merchant-configured HH:MM local time to a UTC ISO string for a specific date.
 * Ensures "10:00 Europe/London" maps to T09:00:00Z in BST and T10:00:00Z in GMT, so slot
 * times are correct year-round regardless of DST transitions.
 */
function localHHMMtoUTC(dateStr: string, hhmm: string, tz: string): string {
    if (tz === 'UTC') return `${dateStr}T${hhmm}:00.000Z`;
    try {
        // Create a provisional Date treating HH:MM as UTC
        const provisional = new Date(`${dateStr}T${hhmm}:00Z`);
        // Find what local time the provisional UTC represents in the territory timezone
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        }).formatToParts(provisional);
        const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
        const localISO = `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}Z`;
        // Offset = local - provisional; actual UTC = provisional - offset
        const offsetMs = new Date(localISO).getTime() - provisional.getTime();
        return new Date(provisional.getTime() - offsetMs).toISOString().replace(/\.\d{3}Z$/, '.000Z');
    } catch {
        // Fallback: treat as UTC (safe, only affects display accuracy)
        return `${dateStr}T${hhmm}:00.000Z`;
    }
}

/** Shape of a merchant-defined delivery window returned by `getDeliverySlotAvailability`. */
export interface DeliverySlotWindow {
    workTypeId: string;
    workTypeName: string;
    startTime: string;
    endTime: string;
    availableCapacity: number;
    maxDeliveries: number;
    shippingMethodId: string;
}

/**
 * Generate merchant-defined delivery slots from WorkType window definitions.
 *
 * Unlike `getAvailability` (Connect REST API, used for appointments), this function
 * reads SN_SlotStartTime__c / SN_SlotEndTime__c / SN_MaxDeliveries__c from WorkType
 * records and generates date × window combinations for the next N weekdays,
 * checking capacity against existing ServiceAppointments.
 *
 * Appointment scheduling is NOT affected — `getAvailability` is untouched.
 */
export async function getDeliverySlotAvailability(
    core: ResolvedSchedulerConfig,
    input: {
        workTypeGroupId: string;
        territoryId: string;
        horizonDays?: number;
        /** When true, include capacity-0 slots so callers can render "is full" indicators. */
        includeFullSlots?: boolean;
    },
    options: SchedulerOptions = {}
): Promise<SchedulerResult<AvailabilityData & { deliverySlots?: DeliverySlotWindow[] }>> {
    const { logger } = options;
    const horizon = input.horizonDays ?? 14;

    try {
        const origin = resolveCoreOrigin(core);
        if (!origin) throw new SchedulerNotConfiguredError('Core My Domain not configured');

        // Step 1: Get WorkTypes with merchant-defined slot times
        const wtSoql = `SELECT WorkType.Id, WorkType.Name, WorkType.SN_SlotStartTime__c, WorkType.SN_SlotEndTime__c, WorkType.SN_MaxDeliveries__c, WorkType.SN_ShippingMethodId__c FROM WorkTypeGroupMember WHERE WorkTypeGroupId = '${escapeSoql(input.workTypeGroupId)}' AND WorkType.SN_SlotStartTime__c != null ORDER BY WorkType.SN_SlotStartTime__c ASC`;
        const wtResp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(wtSoql)}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!wtResp.ok) {
            logger?.warn('DeliverySlots: WorkType query failed', { status: wtResp.status });
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
        }
        const wtJson = (await wtResp.json()) as {
            records?: Array<{
                WorkType?: {
                    Id?: string;
                    Name?: string;
                    SN_SlotStartTime__c?: string;
                    SN_SlotEndTime__c?: string;
                    SN_MaxDeliveries__c?: number;
                    SN_ShippingMethodId__c?: string;
                };
            }>;
        };
        const windowDefs = (wtJson.records ?? [])
            .map((r) => ({
                workTypeId: r.WorkType?.Id ?? '',
                name: r.WorkType?.Name ?? '',
                startTime: r.WorkType?.SN_SlotStartTime__c ?? '',
                endTime: r.WorkType?.SN_SlotEndTime__c ?? '',
                maxDeliveries: r.WorkType?.SN_MaxDeliveries__c ?? 0,
                shippingMethodId: r.WorkType?.SN_ShippingMethodId__c ?? '',
            }))
            .filter((w) => w.workTypeId && w.startTime && w.endTime && w.maxDeliveries > 0);

        if (windowDefs.length === 0) {
            return { success: true, data: { slots: [], deliverySlots: [] } };
        }

        // Step 2: Get territory timezone
        let timezone = 'UTC';
        try {
            const tzFilter = isSfRecordId(input.territoryId)
                ? `Id = '${escapeSoql(input.territoryId)}'`
                : `ExternalId__c = '${escapeSoql(input.territoryId)}'`;
            const tzResp = await withAuthRetry(origin, core.clientId, options, (token) =>
                fetch(
                    `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(`SELECT OperatingHours.TimeZone FROM ServiceTerritory WHERE ${tzFilter} LIMIT 1`)}`,
                    { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
                )
            );
            if (tzResp.ok) {
                const tzJson = (await tzResp.json()) as { records?: Array<{ OperatingHours?: { TimeZone?: string } }> };
                timezone = tzJson.records?.[0]?.OperatingHours?.TimeZone ?? 'UTC';
            }
        } catch {
            /* non-fatal, falls back to UTC */
        }

        // Step 3: Generate next N weekdays (Mon-Fri)
        const deliveryDays: string[] = []; // ISO date strings
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const d = new Date(today);
        d.setDate(d.getDate() + 1); // start from tomorrow
        while (deliveryDays.length < horizon) {
            const dow = d.getDay();
            if (dow >= 1 && dow <= 5) {
                deliveryDays.push(d.toISOString().slice(0, 10));
            }
            d.setDate(d.getDate() + 1);
        }

        // Step 4: Count existing bookings in one aggregate SOQL query
        // Scope to this territory so bookings at another store don't consume this store's capacity.
        const workTypeIds = windowDefs.map((w) => `'${escapeSoql(w.workTypeId)}'`).join(',');
        const firstDate = deliveryDays[0] ?? today.toISOString().slice(0, 10);
        const lastDate = deliveryDays[deliveryDays.length - 1] ?? firstDate;
        const bookingCounts: Record<string, Record<string, number>> = {}; // workTypeId → date → count
        // Resolve the territory Salesforce Id for the capacity filter.
        const territoryIdFilter = isSfRecordId(input.territoryId)
            ? `ServiceTerritoryId = '${escapeSoql(input.territoryId)}'`
            : `ServiceTerritory.ExternalId__c = '${escapeSoql(input.territoryId)}'`;
        try {
            const countSoql = `SELECT WorkTypeId, DAY_ONLY(SchedStartTime) dayOnly, COUNT(Id) cnt FROM ServiceAppointment WHERE WorkTypeId IN (${workTypeIds}) AND ${territoryIdFilter} AND SchedStartTime >= ${firstDate}T00:00:00Z AND SchedStartTime <= ${lastDate}T23:59:59Z AND Status NOT IN ('Canceled', 'None') GROUP BY WorkTypeId, DAY_ONLY(SchedStartTime)`;
            const cntResp = await withAuthRetry(origin, core.clientId, options, (token) =>
                fetch(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(countSoql)}`, {
                    headers: { Authorization: `Bearer ${token}` },
                    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                })
            );
            if (cntResp.ok) {
                const cntJson = (await cntResp.json()) as {
                    records?: Array<{ WorkTypeId?: string; dayOnly?: string; cnt?: number }>;
                };
                for (const r of cntJson.records ?? []) {
                    if (!r.WorkTypeId || !r.dayOnly) continue;
                    if (!bookingCounts[r.WorkTypeId]) bookingCounts[r.WorkTypeId] = {};
                    bookingCounts[r.WorkTypeId][r.dayOnly] = r.cnt ?? 0;
                }
            }
        } catch {
            /* fail open — return all slots if count query fails */
        }

        // Step 5: Build slot list (date × window × capacity check)
        const deliverySlots: DeliverySlotWindow[] = [];
        const availableSlots: AvailableSlot[] = [];
        for (const dateStr of deliveryDays) {
            for (const win of windowDefs) {
                const existing = bookingCounts[win.workTypeId]?.[dateStr] ?? 0;
                const availableCapacity = win.maxDeliveries - existing;
                // Skip fully booked slots unless caller opts in to show "is full" indicators.
                if (availableCapacity <= 0 && !input.includeFullSlots) continue;
                // Convert merchant-local HH:MM to UTC using the territory timezone so that
                // "10:00" means 10 AM local year-round (DST-aware), not 10 AM UTC.
                const startISO = localHHMMtoUTC(dateStr, win.startTime, timezone);
                const endISO = localHHMMtoUTC(dateStr, win.endTime, timezone);
                if (availableCapacity > 0) availableSlots.push({ startTime: startISO, endTime: endISO });
                deliverySlots.push({
                    workTypeId: win.workTypeId,
                    workTypeName: win.name,
                    startTime: startISO,
                    endTime: endISO,
                    availableCapacity: Math.max(0, availableCapacity),
                    maxDeliveries: win.maxDeliveries,
                    shippingMethodId: win.shippingMethodId,
                });
            }
        }

        return { success: true, data: { slots: availableSlots, timezone, deliverySlots } };
    } catch (error) {
        if (error instanceof SchedulerNotConfiguredError) {
            return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
        }
        logger?.error('Scheduler: getDeliverySlotAvailability failed', { error });
        return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
    }
}

// ─── Delivery slot lifecycle (reserve → confirm → cancel) ────────────────────
// These are separate from bookAppointment which creates Status:'Scheduled' for
// boutique appointments. Delivery slots use Status:'None' as the hold state so
// capacity SOQL (Status NOT IN ('Canceled','None')) excludes abandoned holds.

export interface ReserveDeliverySlotInput {
    schedStartTime: string;
    schedEndTime: string;
    email: string;
    shopperExternalId: string;
    territoryId: string;
    workTypeId: string;
    subject?: string;
}

/**
 * Creates a ServiceAppointment with Status:'None' (delivery hold).
 * Does NOT change bookAppointment — that stays Status:'Scheduled' for appointments.
 */
export async function reserveDeliverySlot(
    core: SchedulerCoreConfig,
    input: ReserveDeliverySlotInput,
    options: SchedulerOptions = {}
): Promise<SchedulerResult<BookingData>> {
    const { fetchImpl = fetch, logger, correlationId } = options;
    const origin = resolveCoreOrigin(core);
    if (!origin) return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };

    const jsonHeaders = (token: string) => ({
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...correlationHeaders(correlationId),
    });
    const hardening = {
        redirect: 'error' as const,
        cache: 'no-store' as const,
        credentials: 'omit' as const,
        referrerPolicy: 'no-referrer' as const,
    };

    try {
        const response = await withAuthRetry(
            origin,
            core.clientId,
            options,
            (token) =>
                fetchImpl(`${origin}/services/data/${core.apiVersion}/sobjects/ServiceAppointment`, {
                    method: 'POST',
                    headers: jsonHeaders(token),
                    body: JSON.stringify({
                        ParentRecordId: core.parentRecordId,
                        ServiceTerritoryId: input.territoryId,
                        WorkTypeId: input.workTypeId,
                        Status: 'None',
                        SchedStartTime: input.schedStartTime,
                        SchedEndTime: input.schedEndTime,
                        EarliestStartTime: input.schedStartTime,
                        DueDate: input.schedEndTime,
                        Email: input.email,
                        b2cCustomerId__c: input.shopperExternalId,
                        ...(input.subject ? { Subject: input.subject } : {}),
                    }),
                    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                    ...hardening,
                }),
            { idempotent: false }
        );
        if (!response.ok) {
            await logDownstreamError(logger, 'reserveDeliverySlot', response);
            return { success: false, error: mapHttpError(response) };
        }
        const created = (await response.json()) as { id?: unknown };
        if (typeof created.id !== 'string' || !created.id) {
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: false } };
        }
        return { success: true, data: { serviceAppointmentId: created.id } };
    } catch (error) {
        logger?.error('Scheduler: reserveDeliverySlot failed', { error });
        return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
    }
}

/**
 * Transitions a delivery slot hold (Status:'None') to confirmed (Status:'Scheduled').
 * Called at order placement. An already-scheduled appointment is an idempotent
 * success for a payment retry; callers must verify ownership before calling.
 */
export async function confirmDeliverySlot(
    core: SchedulerCoreConfig,
    serviceAppointmentId: string,
    options: SchedulerOptions = {}
): Promise<SchedulerResult<{ serviceAppointmentId: string }>> {
    const { fetchImpl = fetch, logger, correlationId } = options;
    const origin = resolveCoreOrigin(core);
    if (!origin) return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };
    // Read the current appointment state before confirming the held slot.
    try {
        const checkResp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetchImpl(
                `${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(`SELECT Status FROM ServiceAppointment WHERE Id = '${escapeSoql(serviceAppointmentId)}' LIMIT 1`)}`,
                {
                    headers: { Authorization: `Bearer ${token}`, ...correlationHeaders(correlationId) },
                    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                }
            )
        );
        if (!checkResp.ok) {
            logger?.warn('Scheduler: confirmDeliverySlot status query failed', {
                serviceAppointmentId,
                status: checkResp.status,
            });
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
        }
        const checkJson = (await checkResp.json()) as { records?: Array<{ Status?: string }> };
        const status = checkJson.records?.[0]?.Status;
        if (status === 'Scheduled') return { success: true, data: { serviceAppointmentId } };
        if (status !== 'None') {
            logger?.warn('Scheduler: confirmDeliverySlot rejected — SA is not in None status', {
                serviceAppointmentId,
                status,
            });
            return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: false } };
        }
    } catch (error) {
        logger?.warn('Scheduler: confirmDeliverySlot status query failed', { serviceAppointmentId, error });
        return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
    }
    return patchServiceAppointmentStatus(core, serviceAppointmentId, 'Scheduled', 'confirmDeliverySlot', options);
}

/**
 * Read-only lookup: verify slot ownership and return the WorkType's authoritative shipping method.
 * Called from action.delivery-slot-confirm before writing to the SFCC basket — no status change.
 */
export async function getSlotOwnerAndShippingMethod(
    core: SchedulerCoreConfig,
    serviceAppointmentId: string,
    shopperCustomerId: string,
    options: SchedulerOptions = {}
): Promise<{ owned: boolean; shippingMethodId: string | null }> {
    const { fetchImpl = fetch, logger, correlationId } = options;
    const origin = resolveCoreOrigin(core);
    if (!origin) return { owned: false, shippingMethodId: null };
    try {
        const soql = `SELECT b2cCustomerId__c, WorkType.SN_ShippingMethodId__c FROM ServiceAppointment WHERE Id = '${escapeSoql(serviceAppointmentId)}' LIMIT 1`;
        const resp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetchImpl(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(soql)}`, {
                headers: { Authorization: `Bearer ${token}`, ...correlationHeaders(correlationId) },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!resp.ok) {
            logger?.warn('Scheduler: getSlotOwnerAndShippingMethod query failed', {
                serviceAppointmentId,
                status: resp.status,
            });
            return { owned: false, shippingMethodId: null };
        }
        const json = (await resp.json()) as {
            records?: Array<{ b2cCustomerId__c?: string; WorkType?: { SN_ShippingMethodId__c?: string } }>;
        };
        const record = json.records?.[0];
        return {
            owned: !!record && record.b2cCustomerId__c === shopperCustomerId,
            shippingMethodId: record?.WorkType?.SN_ShippingMethodId__c ?? null,
        };
    } catch (err) {
        logger?.warn('Scheduler: getSlotOwnerAndShippingMethod threw', { serviceAppointmentId, error: err });
        return { owned: false, shippingMethodId: null };
    }
}

/**
 * Cancels a ServiceAppointment (delivery hold or confirmed booking).
 * Called on re-selection, timer expiry, or navigation away.
 */

/**
 * Verify that a ServiceAppointment belongs to the requesting shopper (via b2cCustomerId__c).
 * Call before any mutating operation (cancel, confirm) to prevent cross-shopper tampering.
 */
export async function verifyDeliverySlotOwner(
    core: SchedulerCoreConfig,
    serviceAppointmentId: string,
    shopperCustomerId: string,
    options: SchedulerOptions = {}
): Promise<{ owned: boolean }> {
    const { fetchImpl = fetch, logger, correlationId } = options;
    const origin = resolveCoreOrigin(core);
    if (!origin) return { owned: false };
    try {
        const soql = `SELECT b2cCustomerId__c FROM ServiceAppointment WHERE Id = '${escapeSoql(serviceAppointmentId)}' LIMIT 1`;
        const resp = await withAuthRetry(origin, core.clientId, options, (token) =>
            fetchImpl(`${origin}/services/data/${core.apiVersion}/query?q=${encodeURIComponent(soql)}`, {
                headers: { Authorization: `Bearer ${token}`, ...correlationHeaders(correlationId) },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
        );
        if (!resp.ok) return { owned: false };
        const json = (await resp.json()) as { records?: Array<{ b2cCustomerId__c?: string }> };
        const record = json.records?.[0];
        return { owned: !!record && record.b2cCustomerId__c === shopperCustomerId };
    } catch (err) {
        logger?.warn('Scheduler: ownership check failed', { serviceAppointmentId, error: err });
        return { owned: false };
    }
}

export async function cancelServiceAppointment(
    core: SchedulerCoreConfig,
    serviceAppointmentId: string,
    options: SchedulerOptions = {}
): Promise<SchedulerResult<{ serviceAppointmentId: string }>> {
    return patchServiceAppointmentStatus(core, serviceAppointmentId, 'Canceled', 'cancelServiceAppointment', options);
}

async function patchServiceAppointmentStatus(
    core: SchedulerCoreConfig,
    serviceAppointmentId: string,
    status: string,
    scope: string,
    options: SchedulerOptions = {}
): Promise<SchedulerResult<{ serviceAppointmentId: string }>> {
    const { fetchImpl = fetch, logger, correlationId } = options;
    const origin = resolveCoreOrigin(core);
    if (!origin) return { success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } };

    const hardening = {
        redirect: 'error' as const,
        cache: 'no-store' as const,
        credentials: 'omit' as const,
        referrerPolicy: 'no-referrer' as const,
    };

    try {
        const response = await withAuthRetry(
            origin,
            core.clientId,
            options,
            (token) =>
                fetchImpl(
                    `${origin}/services/data/${core.apiVersion}/sobjects/ServiceAppointment/${escapeSoql(serviceAppointmentId)}`,
                    {
                        method: 'PATCH',
                        headers: {
                            Authorization: `Bearer ${token}`,
                            'Content-Type': 'application/json',
                            ...correlationHeaders(correlationId),
                        },
                        body: JSON.stringify({ Status: status }),
                        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                        ...hardening,
                    }
                ),
            { idempotent: true }
        );
        if (!response.ok && response.status !== 204) {
            await logDownstreamError(logger, scope, response);
            return { success: false, error: mapHttpError(response) };
        }
        return { success: true, data: { serviceAppointmentId } };
    } catch (error) {
        logger?.error(`Scheduler: ${scope} failed`, { error });
        return { success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } };
    }
}
