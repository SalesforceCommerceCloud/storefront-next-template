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

import type {
    ClientContextTokenAcquisition,
    ClientContextTokenCacheEntry,
    ClientContextTokenManager,
    ClientContextTokenManagerConfig,
    ClientContextTokenRequest,
    ClientContextTokenResponse,
    ClientContextTokenSnapshot,
} from './types';
import { createBasicAuthHeader, getOrigin } from './utils';
import { ApiError } from '../ApiError';
import {
    defaultClientContextTokenCacheProvider,
    getOrCreateClientContextTokenAcquisition,
} from './client-context-cache';
import {
    CLIENT_CONTEXT_HINT,
    CLIENT_CONTEXT_REFRESH_RETRY_BASE_MS,
    CLIENT_CONTEXT_REFRESH_RETRY_MAX_MS,
    CLIENT_CONTEXT_REFRESH_WINDOW_MS,
    FORM_URLENCODED_HEADER,
} from './constants';

class ClientContextAcquisitionError extends Error {
    constructor(
        message: string,
        readonly reason: 'invalid_slas_response' | 'expired_on_arrival',
        readonly status?: number
    ) {
        super(message);
    }
}

function acquisitionFailureDetails(error: unknown): { reason: string; status?: number } {
    if (error instanceof ClientContextAcquisitionError) {
        return { reason: error.reason, ...(error.status !== undefined ? { status: error.status } : {}) };
    }
    return { reason: 'slas_request_failed', ...(error instanceof ApiError ? { status: error.status } : {}) };
}

function requireValue(value: string, name: string): string {
    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`${name} is required`);
    }
    return value;
}

function isClientContextTokenResponse(value: unknown): value is ClientContextTokenResponse {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const response = value as Partial<ClientContextTokenResponse>;
    return (
        typeof response.access_token === 'string' &&
        response.access_token.length > 0 &&
        typeof response.expires_in === 'number' &&
        Number.isFinite(response.expires_in) &&
        response.expires_in > 0 &&
        Number.isFinite(response.expires_in * 1_000) &&
        typeof response.token_type === 'string' &&
        response.token_type.toUpperCase() === 'BEARER'
    );
}

function toSnapshot(entry: ClientContextTokenCacheEntry): ClientContextTokenSnapshot {
    return { clientContextToken: entry.clientContextToken, cacheVersion: entry.cacheVersion };
}

export function createClientContextTokenManager(config: ClientContextTokenManagerConfig): ClientContextTokenManager {
    const origin = getOrigin(config.baseUrl);
    const organizationId = requireValue(config.organizationId, 'organizationId');
    const clientId = requireValue(config.clientId, 'clientId');
    const clientSecret = requireValue(config.clientSecret, 'clientSecret');
    const siteId = requireValue(config.siteId, 'siteId');
    const cacheProvider = config.cacheProvider ?? defaultClientContextTokenCacheProvider;
    const now = config.now ?? Date.now;
    const random = config.random ?? Math.random;
    const createVersion = config.createVersion ?? (() => crypto.randomUUID());
    /** Stable cache-key format: ["https://zzzz.api.commercecloud.salesforce.com","f_ecom_zzzz_prd","client-a","RefArch"]. */
    const cacheKey = JSON.stringify([origin, organizationId, clientId, siteId]);

    async function acquire(): Promise<ClientContextTokenSnapshot> {
        const startedAt = now();
        const body: ClientContextTokenRequest = {
            grant_type: 'client_credentials',
            channel_id: siteId,
            hint: CLIENT_CONTEXT_HINT,
        };
        config.logger?.debug('[CCT] acquisition started', {});
        const result = await config.shopperLoginClient.getAccessToken({
            params: { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } },
            headers: FORM_URLENCODED_HEADER,
            body,
        });
        if (!isClientContextTokenResponse(result.data)) {
            throw new ClientContextAcquisitionError(
                'SLAS returned an invalid client context token response',
                'invalid_slas_response',
                result.response?.status
            );
        }

        const lifetime = result.data.expires_in * 1_000;
        // Start before the request so acquisition latency cannot extend validity.
        const expiresAt = startedAt + lifetime;
        if (now() >= expiresAt) {
            throw new ClientContextAcquisitionError(
                'SLAS returned an expired client context token',
                'expired_on_arrival'
            );
        }
        const entry: ClientContextTokenCacheEntry = {
            clientContextToken: result.data.access_token,
            expiresAt,
            refreshAt: Math.max(startedAt, expiresAt - CLIENT_CONTEXT_REFRESH_WINDOW_MS),
            cacheVersion: createVersion(),
        };
        await cacheProvider.set(cacheKey, entry);
        config.logger?.debug('[CCT] acquisition succeeded', { durationMs: Math.max(0, now() - startedAt) });
        return toSnapshot(entry);
    }

    function getAcquisition(): ClientContextTokenAcquisition {
        const acquisition = getOrCreateClientContextTokenAcquisition(cacheKey, acquire);
        return acquisition;
    }

    async function acquireOnce(): Promise<ClientContextTokenSnapshot> {
        try {
            return await getAcquisition().promise;
        } catch (error) {
            config.logger?.error('[CCT] acquisition failed', acquisitionFailureDetails(error));
            throw error;
        }
    }

    async function recordRefreshFailure(entry: ClientContextTokenCacheEntry): Promise<boolean> {
        const failureCount = (entry.refreshFailureCount ?? 0) + 1;
        const retryCap = Math.min(
            CLIENT_CONTEXT_REFRESH_RETRY_MAX_MS,
            CLIENT_CONTEXT_REFRESH_RETRY_BASE_MS * 2 ** (failureCount - 1)
        );
        // Keep a non-zero delay while distributing retries from separate warm environments.
        const retryDelay = Math.max(1, Math.floor(retryCap * (0.5 + random() * 0.5)));
        const currentTime = now();
        return cacheProvider.update(cacheKey, entry.cacheVersion, {
            ...entry,
            refreshFailureCount: failureCount,
            nextRefreshAttemptAt: Math.min(entry.expiresAt, currentTime + retryDelay),
        });
    }

    async function getToken(allowSupersededReread: boolean): Promise<ClientContextTokenSnapshot> {
        const entry = await cacheProvider.get(cacheKey);
        if (!entry) {
            return acquireOnce();
        }

        const currentTime = now();
        if (currentTime < entry.refreshAt) {
            return toSnapshot(entry);
        }

        if (currentTime >= entry.expiresAt) {
            const deleted = await cacheProvider.delete(cacheKey, entry.cacheVersion);
            if (deleted) {
                config.logger?.debug('[CCT] cache entry expired', {});
                return acquireOnce();
            }
            if (!allowSupersededReread) {
                throw new Error('Client context token cache provider is inconsistent');
            }
            return getToken(false);
        }

        if (entry.nextRefreshAttemptAt !== undefined && currentTime < entry.nextRefreshAttemptAt) {
            return toSnapshot(entry);
        }

        config.logger?.debug('[CCT] refresh requested', {});
        const refresh = getAcquisition();
        if (!refresh.started) {
            const current = await cacheProvider.get(cacheKey);
            if (current?.cacheVersion === entry.cacheVersion && now() < current.expiresAt) {
                return toSnapshot(current);
            }
            try {
                return await refresh.promise;
            } catch (error) {
                config.logger?.error('[CCT] acquisition failed', acquisitionFailureDetails(error));
                throw error;
            }
        }
        try {
            const snapshot = await refresh.promise;
            config.logger?.debug('[CCT] refresh succeeded', {});
            return snapshot;
        } catch (error) {
            let current: ClientContextTokenCacheEntry | undefined;
            try {
                current = await cacheProvider.get(cacheKey);
            } catch (cacheError) {
                config.logger?.error('[CCT] refresh failed', { reason: 'cache_fallback_unavailable' });
                throw new AggregateError(
                    [error, cacheError],
                    'Client context token refresh failed and the cache fallback could not be read'
                );
            }
            if (current?.cacheVersion === entry.cacheVersion && now() < current.expiresAt) {
                if (await recordRefreshFailure(current)) {
                    config.logger?.warn('[CCT] refresh failed; using cached token', { retryScheduled: true });
                    return toSnapshot(current);
                }
            }
            config.logger?.error('[CCT] acquisition failed', acquisitionFailureDetails(error));
            throw error;
        }
    }

    return {
        getToken: () => getToken(true),

        async recoverToken(rejectedCacheVersion) {
            const deleted = await cacheProvider.delete(cacheKey, rejectedCacheVersion);
            config.logger?.warn('[CCT] rejected by SCAPI', { invalidated: deleted });
            try {
                const snapshot = deleted ? await acquireOnce() : await getToken(true);
                config.logger?.info('[CCT] recovery succeeded', { invalidated: deleted });
                return snapshot;
            } catch (error) {
                config.logger?.error('[CCT] recovery failed', { invalidated: deleted });
                throw error;
            }
        },
    };
}
