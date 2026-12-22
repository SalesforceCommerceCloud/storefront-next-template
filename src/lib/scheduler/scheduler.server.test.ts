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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '@/types/config';
import {
    _resetSchedulerTokenCacheForTest,
    bookAppointment,
    getAvailability,
    getWorkTypes,
    resolveSchedulerCoreConfig,
    reserveDeliverySlot,
    confirmDeliverySlot,
    cancelServiceAppointment,
    verifyDeliverySlotOwner,
    getDeliverySlotAvailability,
    type ResolvedSchedulerConfig,
} from './scheduler.server';
import type { SchedulerCoreConfig } from './types';

const core: SchedulerCoreConfig = {
    myDomain: 'acme.my.salesforce.com',
    clientId: 'client-123',
    apiVersion: 'v64.0',
    territoryId: '0HhSB0000044Z3J0AU',
    workTypeGroupId: '0VSSB0000002ojt4AA',
    parentRecordId: '001SB000026inYPYAY',
};

function mockResponse(opts: { ok?: boolean; status?: number; json?: unknown; retryAfter?: string | null }): Response {
    const status = opts.status ?? (opts.ok === false ? 500 : 200);
    const ok = opts.ok ?? (status >= 200 && status < 300);
    const jsonBody = opts.json ?? {};
    return {
        ok,
        status,
        statusText: 'mock',
        headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? (opts.retryAfter ?? null) : null) },
        json: () => Promise.resolve(jsonBody),
        clone: () => ({ text: () => Promise.resolve(JSON.stringify(jsonBody)) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
    } as unknown as Response;
}

const tokenOk = () => mockResponse({ json: { access_token: 'tok-1', expires_in: 1800 } });
const availabilityOk = (slots: Array<{ startTime: string; endTime: string }>) =>
    mockResponse({ json: { result: { territorySlots: [{ slots }] } } });
// Simulates the OperatingHours.TimeZone query added after the territory-id lookup.
const timezoneOk = (tz = 'Europe/London') =>
    mockResponse({ json: { records: [{ OperatingHours: { TimeZone: tz } }] } });

describe('scheduler.server', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.unstubAllEnvs();
        _resetSchedulerTokenCacheForTest();
        vi.stubEnv('SCHEDULER_CLIENT_SECRET', 'super-secret');
    });

    describe('getAvailability', () => {
        it('acquires a token and returns slots, unwrapping the `result` envelope', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(timezoneOk())
                .mockResolvedValueOnce(
                    availabilityOk([{ startTime: '2026-10-26T09:00:00.000Z', endTime: '2026-10-26T10:00:00.000Z' }])
                );

            const result = await getAvailability(
                core,
                { startTime: '2026-10-26T00:00:00.000Z', endTime: '2026-10-31T00:00:00.000Z' },
                { fetchImpl }
            );

            expect(result).toEqual({
                success: true,
                data: {
                    slots: [{ startTime: '2026-10-26T09:00:00.000Z', endTime: '2026-10-26T10:00:00.000Z' }],
                    timezone: 'Europe/London',
                },
            });
            expect(fetchImpl.mock.calls[0][0]).toBe('https://acme.my.salesforce.com/services/oauth2/token');
            expect(fetchImpl.mock.calls[2][0]).toBe(
                'https://acme.my.salesforce.com/services/data/v64.0/connect/scheduling/available-territory-slots'
            );
        });

        it('reuses the cached token across calls', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(timezoneOk())
                .mockResolvedValueOnce(availabilityOk([]))
                .mockResolvedValueOnce(timezoneOk())
                .mockResolvedValueOnce(availabilityOk([]));

            const input = { startTime: '2026-10-26T00:00:00.000Z', endTime: '2026-10-31T00:00:00.000Z' };
            await getAvailability(core, input, { fetchImpl });
            await getAvailability(core, input, { fetchImpl });

            // 1 token fetch + (1 timezone + 1 availability) × 2 calls (token reused on the second call).
            expect(fetchImpl).toHaveBeenCalledTimes(5);
            expect(fetchImpl.mock.calls.filter((c) => String(c[0]).endsWith('/oauth2/token'))).toHaveLength(1);
        });

        it('retries once on a 401 after invalidating the cached token', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(timezoneOk())
                .mockResolvedValueOnce(mockResponse({ ok: false, status: 401 }))
                .mockResolvedValueOnce(mockResponse({ json: { access_token: 'tok-2', expires_in: 1800 } }))
                .mockResolvedValueOnce(availabilityOk([]));

            const result = await getAvailability(
                core,
                { startTime: '2026-10-26T00:00:00.000Z', endTime: '2026-10-31T00:00:00.000Z' },
                { fetchImpl }
            );

            expect(result.success).toBe(true);
            expect(fetchImpl).toHaveBeenCalledTimes(5);
        });

        it('maps a 429 to SCHEDULER_RATE_LIMITED with Retry-After', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(timezoneOk())
                .mockResolvedValueOnce(mockResponse({ ok: false, status: 429, retryAfter: '30' }));

            const result = await getAvailability(
                core,
                { startTime: '2026-10-26T00:00:00.000Z', endTime: '2026-10-31T00:00:00.000Z' },
                { fetchImpl }
            );

            expect(result).toEqual({
                success: false,
                error: { code: 'SCHEDULER_RATE_LIMITED', retryable: true, retryAfterSeconds: 30 },
            });
        });

        it('returns SCHEDULER_NOT_CONFIGURED when the secret is missing (no outbound call)', async () => {
            vi.stubEnv('SCHEDULER_CLIENT_SECRET', '');
            const fetchImpl = vi.fn();

            const result = await getAvailability(
                core,
                { startTime: '2026-10-26T00:00:00.000Z', endTime: '2026-10-31T00:00:00.000Z' },
                { fetchImpl }
            );

            expect(result).toEqual({ success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } });
            expect(fetchImpl).not.toHaveBeenCalled();
        });

        it('returns SCHEDULER_NOT_CONFIGURED for an untrusted My Domain (SSRF guard)', async () => {
            const fetchImpl = vi.fn();

            const result = await getAvailability(
                { ...core, myDomain: 'evil.example.com' },
                { startTime: '2026-10-26T00:00:00.000Z', endTime: '2026-10-31T00:00:00.000Z' },
                { fetchImpl }
            );

            expect(result).toEqual({ success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } });
            expect(fetchImpl).not.toHaveBeenCalled();
        });
    });

    describe('bookAppointment', () => {
        const booking = {
            schedStartTime: '2026-10-26T09:00:00.000Z',
            schedEndTime: '2026-10-26T10:00:00.000Z',
            email: 'shopper@example.com',
            shopperExternalId: 'cust-abc',
        };

        const advisorId = '0HnSB000000advisor1';
        const membersOk = mockResponse({ json: { records: [{ ServiceResourceId: advisorId }] } });
        const noBusyAdvisors = mockResponse({ json: { records: [] } });

        it('creates the ServiceAppointment and assigns the advisor (dynamic path)', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                // territory members query
                .mockResolvedValueOnce(membersOk)
                // busy advisors query → none busy
                .mockResolvedValueOnce(noBusyAdvisors)
                // SA create
                .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'sa-1' } }))
                // AR create
                .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'ar-1' } }));

            const result = await bookAppointment(core, booking, { fetchImpl });

            expect(result).toEqual({
                success: true,
                data: { serviceAppointmentId: 'sa-1', assignedResourceId: 'ar-1' },
            });
            // SA was posted to the correct endpoint with the shopper correlation id
            const saCall = fetchImpl.mock.calls[3];
            expect(saCall[0]).toBe('https://acme.my.salesforce.com/services/data/v64.0/sobjects/ServiceAppointment');
            const saBody = JSON.parse(saCall[1].body as string);
            expect(saBody.b2cCustomerId__c).toBe('cust-abc');
            expect(saBody.Status).toBe('Scheduled');
        });

        it('still succeeds when resource assignment fails (appointment exists, slot not consumed)', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(membersOk)
                .mockResolvedValueOnce(noBusyAdvisors)
                .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'sa-1' } }))
                .mockResolvedValueOnce(mockResponse({ ok: false, status: 500 }));

            const result = await bookAppointment(core, booking, { fetchImpl });

            expect(result).toEqual({ success: true, data: { serviceAppointmentId: 'sa-1' } });
        });

        it('maps a 400 from the SA creation call to INVALID_REQUEST', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(membersOk)
                .mockResolvedValueOnce(noBusyAdvisors)
                .mockResolvedValueOnce(mockResponse({ ok: false, status: 400 }));

            const result = await bookAppointment(core, booking, { fetchImpl });

            expect(result).toEqual({ success: false, error: { code: 'INVALID_REQUEST', retryable: false } });
        });

        describe('dynamic advisor selection (no serviceResourceId in config)', () => {
            const coreNoResource = { ...core };
            const advisorA = '0HnSB000000advisor1';
            const advisorB = '0HnSB000000advisor2';

            const membersResponse = mockResponse({
                json: { records: [{ ServiceResourceId: advisorA }, { ServiceResourceId: advisorB }] },
            });

            it('picks the first free advisor when both are available', async () => {
                const fetchImpl = vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    // territory members query
                    .mockResolvedValueOnce(membersResponse)
                    // busy advisors query → none busy
                    .mockResolvedValueOnce(mockResponse({ json: { records: [] } }))
                    // SA create
                    .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'sa-1' } }))
                    // AR create
                    .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'ar-1' } }));

                const result = await bookAppointment(coreNoResource, booking, { fetchImpl });

                expect(result).toEqual({
                    success: true,
                    data: { serviceAppointmentId: 'sa-1', assignedResourceId: 'ar-1' },
                });
                // AR was created with advisorA (first alphabetically / first returned)
                const arBody = JSON.parse(fetchImpl.mock.calls[4][1].body as string);
                expect(arBody.ServiceResourceId).toBe(advisorA);
            });

            it('skips a busy advisor and picks the next free one', async () => {
                const fetchImpl = vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    // territory members
                    .mockResolvedValueOnce(membersResponse)
                    // busy advisors → advisorA is busy
                    .mockResolvedValueOnce(mockResponse({ json: { records: [{ ServiceResourceId: advisorA }] } }))
                    // SA create
                    .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'sa-2' } }))
                    // AR create
                    .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'ar-2' } }));

                const result = await bookAppointment(coreNoResource, booking, { fetchImpl });

                expect(result).toEqual({
                    success: true,
                    data: { serviceAppointmentId: 'sa-2', assignedResourceId: 'ar-2' },
                });
                // AR was created with advisorB (A was busy)
                const arBody = JSON.parse(fetchImpl.mock.calls[4][1].body as string);
                expect(arBody.ServiceResourceId).toBe(advisorB);
            });

            it('returns SCHEDULER_UNAVAILABLE (409) when all advisors are busy — no SA created', async () => {
                const fetchImpl = vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    // territory members
                    .mockResolvedValueOnce(membersResponse)
                    // busy advisors → both busy
                    .mockResolvedValueOnce(
                        mockResponse({
                            json: { records: [{ ServiceResourceId: advisorA }, { ServiceResourceId: advisorB }] },
                        })
                    );
                // NOTE: no SA create call — gate returns before creating the SA

                const result = await bookAppointment(coreNoResource, booking, { fetchImpl });

                expect(result).toEqual({ success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: false } });
                // Only 3 fetch calls: token + members + busy check (no SA create)
                expect(fetchImpl).toHaveBeenCalledTimes(3);
            });

            it('resolves advisorId via AdvisorId__c External ID when provided', async () => {
                const fetchImpl = vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    // AdvisorId__c lookup → resolves to advisorB
                    .mockResolvedValueOnce(mockResponse({ json: { records: [{ Id: advisorB }] } }))
                    // SA create
                    .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'sa-3' } }))
                    // AR create
                    .mockResolvedValueOnce(mockResponse({ status: 201, json: { id: 'ar-3' } }));

                const result = await bookAppointment(
                    coreNoResource,
                    { ...booking, advisorId: 'ln-boutique-london-2' },
                    { fetchImpl }
                );

                expect(result).toEqual({
                    success: true,
                    data: { serviceAppointmentId: 'sa-3', assignedResourceId: 'ar-3' },
                });
                // AR was created with advisorB (from AdvisorId__c lookup)
                const arBody = JSON.parse(fetchImpl.mock.calls[3][1].body as string);
                expect(arBody.ServiceResourceId).toBe(advisorB);
                // No territory members query — specific advisor was requested
                expect(fetchImpl).toHaveBeenCalledTimes(4);
            });
        });
    });

    describe('getWorkTypes', () => {
        afterEach(() => {
            vi.unstubAllGlobals();
        });

        const WTG_ID = '0VSSB0000002ojt4AA';
        const ANCHOR_WT_ID = 'wt-anchor-001';
        // Step 1: STWT query → returns anchor WorkTypeId
        const stwtOk = () => mockResponse({ json: { records: [{ WorkTypeId: ANCHOR_WT_ID }] } });
        // Step 2: WorkTypeGroupMember for anchor → returns WorkTypeGroupId
        const wtgForAnchorOk = () => mockResponse({ json: { records: [{ WorkTypeGroupId: WTG_ID }] } });
        // Step 3: WorkTypeGroupMember with group → returns nested WorkType objects
        function finalWtgOk(workTypes: { Id: string; Name: string; EstimatedDuration?: number }[]): Response {
            return mockResponse({ json: { records: workTypes.map((wt) => ({ WorkType: wt })) } });
        }

        it('resolves territory WorkTypeGroup via two-step STWT lookup (STWT → WorkTypeGroupMember)', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(stwtOk()) // Step 1: STWT anchor
                    .mockResolvedValueOnce(wtgForAnchorOk()) // Step 2: WorkTypeGroupId for anchor
                    .mockResolvedValueOnce(
                        finalWtgOk([
                            // Step 3: all WorkTypes in group
                            { Id: 'wt-001', Name: 'Private Viewing', EstimatedDuration: 30 },
                            { Id: 'wt-002', Name: 'Watch Servicing', EstimatedDuration: 15 },
                        ])
                    )
            );

            const result = await getWorkTypes(core, { territoryId: 'ln-boutique-london' });

            expect(result).toEqual({
                success: true,
                workTypes: [
                    { id: 'wt-001', name: 'Private Viewing', durationMinutes: 30, workTypeGroupId: WTG_ID },
                    { id: 'wt-002', name: 'Watch Servicing', durationMinutes: 15, workTypeGroupId: WTG_ID },
                ],
            });
        });

        it('falls back to config workTypeGroupId when STWT anchor returns no results', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ json: { records: [] } })) // empty STWT
                    // no step 2 (skipped when STWT empty)
                    .mockResolvedValueOnce(
                        finalWtgOk([{ Id: 'wt-001', Name: 'Private Viewing', EstimatedDuration: 30 }])
                    )
            );

            const result = await getWorkTypes(core, { territoryId: 'ln-boutique-paris' });

            expect(result.success).toBe(true);
            if (result.success) {
                expect(result.workTypes[0].id).toBe('wt-001');
                expect(result.workTypes[0].workTypeGroupId).toBe(core.workTypeGroupId);
            }
        });

        it('returns SCHEDULER_UNAVAILABLE when Core returns a non-OK status', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ ok: false, status: 503 }))
            );

            const result = await getWorkTypes(core);

            expect(result).toEqual({ success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } });
        });

        it('returns SCHEDULER_NOT_CONFIGURED when the secret is missing (no outbound call)', async () => {
            vi.stubEnv('SCHEDULER_CLIENT_SECRET', '');
            const fetchMock = vi.fn();
            vi.stubGlobal('fetch', fetchMock);

            const result = await getWorkTypes(core);

            expect(result).toEqual({ success: false, error: { code: 'SCHEDULER_NOT_CONFIGURED', retryable: false } });
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe('resolveSchedulerCoreConfig', () => {
        it('returns null when the scheduler config block is absent', () => {
            expect(resolveSchedulerCoreConfig({} as AppConfig)).toBeNull();
        });

        it('maps app config and layers in the server-only allowed-host override', () => {
            vi.stubEnv('SCHEDULER_MYDOMAIN_ALLOWED_HOST', 'orgfarm.test1.my.pc-rnd.salesforce.com');
            const config = {
                scheduler: {
                    enabled: true,
                    myDomain: 'acme.my.salesforce.com',
                    clientId: 'client-123',
                    apiVersion: 'v64.0',
                    territoryId: 't1',
                    workTypeGroupId: 'g1',
                    parentRecordId: 'a1',
                },
            } as AppConfig;

            expect(resolveSchedulerCoreConfig(config)).toEqual({
                enabled: true,
                myDomain: 'acme.my.salesforce.com',
                clientId: 'client-123',
                apiVersion: 'v64.0',
                territoryId: 't1',
                workTypeGroupId: 'g1',
                parentRecordId: 'a1',
                allowedHost: 'orgfarm.test1.my.pc-rnd.salesforce.com',
            });
        });
    });

    describe('reserveDeliverySlot', () => {
        const input = {
            schedStartTime: '2026-12-01T10:00:00.000Z',
            schedEndTime: '2026-12-01T13:00:00.000Z',
            email: 'shopper@example.com',
            shopperExternalId: 'cust-abc',
            territoryId: '0HhSB000004test',
            workTypeId: 'wt-001',
        };

        it('creates SA with Status:None and returns serviceAppointmentId', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ json: { id: 'SA-delivery-001', success: true } }))
            );
            const result = await reserveDeliverySlot(core, input);
            expect(result.success).toBe(true);
            if (result.success) expect(result.data.serviceAppointmentId).toBe('SA-delivery-001');

            const [, createCall] = vi.mocked(fetch).mock.calls;
            const body = JSON.parse(createCall[1]?.body as string);
            expect(body.Status).toBe('None');
            expect(body.ServiceTerritoryId).toBe('0HhSB000004test');
            expect(body.WorkTypeId).toBe('wt-001');
            expect(body.b2cCustomerId__c).toBe('cust-abc');
        });

        it('maps a 400 from Core to INVALID_REQUEST', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ ok: false, status: 400 }))
            );
            const result = await reserveDeliverySlot(core, input);
            expect(result.success).toBe(false);
            if (!result.success) expect(result.error.code).toBe('INVALID_REQUEST');
        });

        it('returns SCHEDULER_NOT_CONFIGURED when myDomain is missing', async () => {
            const result = await reserveDeliverySlot({ ...core, myDomain: '' }, input);
            expect(result.success).toBe(false);
            if (!result.success) expect(result.error.code).toBe('SCHEDULER_NOT_CONFIGURED');
        });
    });

    describe('confirmDeliverySlot', () => {
        it('PATCHes Status to Scheduled when SA is in None status (status pre-check + PATCH)', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ json: { records: [{ Status: 'None' }] } }))
                    .mockResolvedValueOnce(mockResponse({ status: 204, ok: true, json: {} }))
            );
            const result = await confirmDeliverySlot(core, 'SA-001');
            expect(result.success).toBe(true);

            const [, , patchCall] = vi.mocked(fetch).mock.calls;
            const body = JSON.parse(patchCall[1]?.body as string);
            expect(body.Status).toBe('Scheduled');
            expect((patchCall[0] as string).endsWith('/SA-001')).toBe(true);
        });

        it('returns success without another PATCH when SA Status is already Scheduled', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ json: { records: [{ Status: 'Scheduled' }] } }))
            );
            const result = await confirmDeliverySlot(core, 'SA-002');
            expect(result).toEqual({ success: true, data: { serviceAppointmentId: 'SA-002' } });
            expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
        });

        it('returns SCHEDULER_UNAVAILABLE when SA Status is Canceled', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ json: { records: [{ Status: 'Canceled' }] } }))
            );
            const result = await confirmDeliverySlot(core, 'SA-003');
            expect(result).toEqual({ success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: false } });
            expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
        });

        it('does not PATCH when the status check fails', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockRejectedValueOnce(new Error('network error'))
                    .mockResolvedValueOnce(mockResponse({ status: 204, ok: true, json: {} }))
            );
            const result = await confirmDeliverySlot(core, 'SA-004');
            expect(result).toEqual({ success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } });
            expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
        });

        it('does not PATCH when the status check returns an upstream error', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ ok: false }))
            );
            const result = await confirmDeliverySlot(core, 'SA-005');
            expect(result).toEqual({ success: false, error: { code: 'SCHEDULER_UNAVAILABLE', retryable: true } });
            expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
        });
    });

    describe('cancelServiceAppointment', () => {
        it('PATCHes Status to Canceled', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ status: 204, ok: true, json: {} }))
            );
            const result = await cancelServiceAppointment(core, 'SA-001');
            expect(result.success).toBe(true);

            const [, patchCall] = vi.mocked(fetch).mock.calls;
            const body = JSON.parse(patchCall[1]?.body as string);
            expect(body.Status).toBe('Canceled');
        });

        it('returns SCHEDULER_UNAVAILABLE when PATCH fails', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(mockResponse({ ok: false, status: 500 }))
            );
            const result = await cancelServiceAppointment(core, 'SA-001');
            expect(result.success).toBe(false);
        });
    });

    describe('verifyDeliverySlotOwner', () => {
        it('returns { owned: true } when b2cCustomerId__c matches shopperCustomerId', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(mockResponse({ json: { records: [{ b2cCustomerId__c: 'cust-abc' }] } }));

            const result = await verifyDeliverySlotOwner(core, 'SA-owner-001', 'cust-abc', { fetchImpl });

            expect(result).toEqual({ owned: true });
            const queryUrl = fetchImpl.mock.calls[1][0] as string;
            expect(decodeURIComponent(queryUrl)).toContain('SA-owner-001');
        });

        it('returns { owned: false } when b2cCustomerId__c does not match shopperCustomerId', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(mockResponse({ json: { records: [{ b2cCustomerId__c: 'other-cust' }] } }));

            const result = await verifyDeliverySlotOwner(core, 'SA-owner-002', 'cust-abc', { fetchImpl });

            expect(result).toEqual({ owned: false });
        });

        it('returns { owned: false } when SA record is not found (empty records)', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockResolvedValueOnce(mockResponse({ json: { records: [] } }));

            const result = await verifyDeliverySlotOwner(core, 'SA-owner-003', 'cust-abc', { fetchImpl });

            expect(result).toEqual({ owned: false });
        });

        it('returns { owned: false } when Core is not configured (empty myDomain)', async () => {
            const fetchImpl = vi.fn();

            const result = await verifyDeliverySlotOwner({ ...core, myDomain: '' }, 'SA-owner-004', 'cust-abc', {
                fetchImpl,
            });

            expect(result).toEqual({ owned: false });
            expect(fetchImpl).not.toHaveBeenCalled();
        });

        it('returns { owned: false } on network error (fetch throws)', async () => {
            const fetchImpl = vi
                .fn()
                .mockResolvedValueOnce(tokenOk())
                .mockRejectedValueOnce(new Error('network failure'));

            const result = await verifyDeliverySlotOwner(core, 'SA-owner-005', 'cust-abc', { fetchImpl });

            expect(result).toEqual({ owned: false });
        });
    });

    describe('getDeliverySlotAvailability booking count territory scope', () => {
        const coreResolved: ResolvedSchedulerConfig = { ...core, enabled: true };

        const workTypeWindowOk = mockResponse({
            json: {
                records: [
                    {
                        WorkType: {
                            Id: 'wt-delivery-001',
                            Name: 'Morning Slot',
                            SN_SlotStartTime__c: '09:00',
                            SN_SlotEndTime__c: '12:00',
                            SN_MaxDeliveries__c: 5,
                            SN_ShippingMethodId__c: 'SM-123',
                        },
                    },
                ],
            },
        });

        it('scopes booking count SOQL to ServiceTerritoryId for a Salesforce record Id', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(workTypeWindowOk)
                    .mockResolvedValueOnce(timezoneOk('UTC'))
                    .mockResolvedValueOnce(mockResponse({ json: { records: [] } }))
            );

            const sfTerritoryId = '0HhSB0000044Z3J0AU';
            await getDeliverySlotAvailability(coreResolved, {
                workTypeGroupId: core.workTypeGroupId,
                territoryId: sfTerritoryId,
            });

            const bookingCountUrl = vi.mocked(fetch).mock.calls[3][0] as string;
            const soql = decodeURIComponent(bookingCountUrl.split('?q=')[1] ?? '');
            expect(soql).toContain(`ServiceTerritoryId = '${sfTerritoryId}'`);
        });

        it('scopes booking count SOQL to ServiceTerritory.ExternalId__c for an external Id', async () => {
            vi.stubGlobal(
                'fetch',
                vi
                    .fn()
                    .mockResolvedValueOnce(tokenOk())
                    .mockResolvedValueOnce(workTypeWindowOk)
                    .mockResolvedValueOnce(timezoneOk('UTC'))
                    .mockResolvedValueOnce(mockResponse({ json: { records: [] } }))
            );

            const externalTerritoryId = 'ln-boutique-london';
            await getDeliverySlotAvailability(coreResolved, {
                workTypeGroupId: core.workTypeGroupId,
                territoryId: externalTerritoryId,
            });

            const bookingCountUrl = vi.mocked(fetch).mock.calls[3][0] as string;
            const soql = decodeURIComponent(bookingCountUrl.split('?q=')[1] ?? '');
            expect(soql).toContain(`ServiceTerritory.ExternalId__c = '${externalTerritoryId}'`);
        });
    });
});
