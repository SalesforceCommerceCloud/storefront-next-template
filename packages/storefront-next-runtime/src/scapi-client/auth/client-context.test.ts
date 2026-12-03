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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultClientContextTokenCacheProvider, resetClientContextTokenCacheForTests } from './client-context-cache';
import { createClientContextTokenManager } from './client-context';
import { ApiError } from '../ApiError';
import type { ClientContextTokenManagerConfig } from './types';

const createTokenResponse = (clientContextToken: string, expiresIn = 86_400) => ({
    data: {
        access_token: clientContextToken,
        expires_in: expiresIn,
        token_type: 'BEARER',
    },
    response: new Response(),
});

const createTrackingCacheProvider = () => ({
    get: vi.fn((key: string) => defaultClientContextTokenCacheProvider.get(key)),
    set: vi.fn((key: string, entry: Parameters<typeof defaultClientContextTokenCacheProvider.set>[1]) =>
        defaultClientContextTokenCacheProvider.set(key, entry)
    ),
    update: vi.fn(
        (key: string, cacheVersion: string, entry: Parameters<typeof defaultClientContextTokenCacheProvider.set>[1]) =>
            defaultClientContextTokenCacheProvider.update(key, cacheVersion, entry)
    ),
    delete: vi.fn((key: string, cacheVersion: string) =>
        defaultClientContextTokenCacheProvider.delete(key, cacheVersion)
    ),
});

describe('client context token manager', () => {
    const getAccessToken = vi.fn();
    let version = 0;
    let now = 1_000;

    const createConfig = (
        overrides: Partial<ClientContextTokenManagerConfig> = {}
    ): ClientContextTokenManagerConfig => ({
        shopperLoginClient: { getAccessToken } as unknown as ClientContextTokenManagerConfig['shopperLoginClient'],
        baseUrl: 'https://zzzz.api.commercecloud.salesforce.com',
        organizationId: 'f_ecom_zzzz_prd',
        clientId: 'client-a',
        clientSecret: 'secret-a',
        siteId: 'RefArch',
        now: () => now,
        createVersion: () => `version-${++version}`,
        ...overrides,
    });

    beforeEach(() => {
        resetClientContextTokenCacheForTests();
        getAccessToken.mockReset();
        version = 0;
        now = 1_000;
    });

    it('logs acquisition and refresh fallback without exposing credentials', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        getAccessToken.mockResolvedValueOnce(createTokenResponse('sensitive-cct', 100));
        getAccessToken.mockRejectedValueOnce(new Error('sensitive-upstream-error'));
        const manager = createClientContextTokenManager(createConfig({ logger }));
        await manager.getToken();
        now += 41_000;
        await manager.getToken();
        expect(logger.debug).toHaveBeenCalledWith('[CCT] acquisition succeeded', expect.any(Object));
        expect(logger.warn).toHaveBeenCalledWith('[CCT] refresh failed; using cached token', expect.any(Object));
        expect(logger.error).not.toHaveBeenCalled();
        const output = JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls));
        expect(output).not.toMatch(/sensitive-cct|secret-a|sensitive-upstream-error/);
    });

    it('logs an acquisition failure with only the safe SLAS status', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const error = new ApiError({
            status: 403,
            statusText: 'Forbidden',
            headers: new Headers(),
            body: { type: '', title: '', detail: 'sensitive-response' },
            rawBody: 'sensitive-response',
            url: 'https://example.invalid/sensitive-path',
            method: 'POST',
        });
        getAccessToken.mockRejectedValueOnce(error);
        const manager = createClientContextTokenManager(createConfig({ logger }));
        await expect(manager.getToken()).rejects.toBe(error);
        expect(logger.error).toHaveBeenCalledWith('[CCT] acquisition failed', {
            reason: 'slas_request_failed',
            status: 403,
        });
        expect(JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls))).not.toMatch(
            /sensitive-response|sensitive-path|secret-a/
        );
    });

    it('logs a malformed SLAS response without its contents', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        getAccessToken.mockResolvedValueOnce({
            data: { access_token: 'sensitive-token' },
            response: new Response(null, { status: 200 }),
        });
        const manager = createClientContextTokenManager(createConfig({ logger }));
        await expect(manager.getToken()).rejects.toThrow('invalid client context token response');
        expect(logger.error).toHaveBeenCalledWith('[CCT] acquisition failed', {
            reason: 'invalid_slas_response',
            status: 200,
        });
        expect(JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls))).not.toContain('sensitive-token');
    });

    it('logs a rejected CCT and the outcome of recovery', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        getAccessToken
            .mockResolvedValueOnce(createTokenResponse('old-secret'))
            .mockResolvedValueOnce(createTokenResponse('new-secret'));
        const manager = createClientContextTokenManager(createConfig({ logger }));
        const original = await manager.getToken();
        await manager.recoverToken(original.cacheVersion);
        await manager.recoverToken(original.cacheVersion);
        expect(logger.warn).toHaveBeenCalledWith('[CCT] rejected by SCAPI', { invalidated: true });
        expect(logger.warn).toHaveBeenCalledWith('[CCT] rejected by SCAPI', { invalidated: false });
        expect(logger.info).toHaveBeenCalledWith('[CCT] recovery succeeded', { invalidated: true });
        expect(JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls))).not.toMatch(
            /old-secret|new-secret|version-1/
        );
    });

    it('logs a failed shared acquisition for each waiting request', async () => {
        const firstLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const secondLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        let rejectRequest!: (error: Error) => void;
        getAccessToken.mockImplementationOnce(
            () =>
                new Promise((_resolve, reject) => {
                    rejectRequest = reject;
                })
        );
        const first = createClientContextTokenManager(createConfig({ logger: firstLogger }));
        const second = createClientContextTokenManager(createConfig({ logger: secondLogger }));
        const outcomes = Promise.allSettled([first.getToken(), second.getToken()]);
        await vi.waitFor(() => expect(getAccessToken).toHaveBeenCalledTimes(1));
        rejectRequest(new Error('sensitive failure'));
        expect((await outcomes).map((result) => result.status)).toEqual(['rejected', 'rejected']);
        for (const logger of [firstLogger, secondLogger]) {
            expect(logger.error).toHaveBeenCalledWith('[CCT] acquisition failed', { reason: 'slas_request_failed' });
            expect(JSON.stringify(logger.error.mock.calls)).not.toContain('sensitive failure');
        }
    });

    it('logs recovery failure without exposing upstream errors', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        getAccessToken
            .mockResolvedValueOnce(createTokenResponse('old-token'))
            .mockRejectedValueOnce(new Error('private detail'));
        const manager = createClientContextTokenManager(createConfig({ logger }));
        const rejected = await manager.getToken();
        await expect(manager.recoverToken(rejected.cacheVersion)).rejects.toThrow('private detail');
        expect(logger.error).toHaveBeenCalledWith('[CCT] recovery failed', { invalidated: true });
        expect(JSON.stringify(logger.error.mock.calls)).not.toContain('private detail');
    });

    it('acquires lazily and reuses the cached token across manager instances', async () => {
        getAccessToken.mockResolvedValue(createTokenResponse('cct-a'));
        const firstManager = createClientContextTokenManager(createConfig());
        const secondManager = createClientContextTokenManager(createConfig());

        expect(getAccessToken).not.toHaveBeenCalled();

        const first = await firstManager.getToken();
        const second = await secondManager.getToken();

        expect(first).toEqual({ clientContextToken: 'cct-a', cacheVersion: 'version-1' });
        expect(second).toEqual(first);
        expect(getAccessToken).toHaveBeenCalledTimes(1);
        expect(getAccessToken).toHaveBeenCalledWith({
            params: {
                header: {
                    Authorization: `Basic ${btoa('client-a:secret-a')}`,
                },
            },
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: {
                grant_type: 'client_credentials',
                channel_id: 'RefArch',
                hint: 'client_context',
            },
        });
    });

    it('coalesces concurrent cache misses for the same server-derived key', async () => {
        let resolveAcquisition!: (value: ReturnType<typeof createTokenResponse>) => void;
        getAccessToken.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveAcquisition = resolve;
                })
        );
        const firstManager = createClientContextTokenManager(createConfig());
        const secondManager = createClientContextTokenManager(createConfig());

        const first = firstManager.getToken();
        const second = secondManager.getToken();

        await vi.waitFor(() => expect(getAccessToken).toHaveBeenCalledTimes(1));
        resolveAcquisition(createTokenResponse('cct-a'));

        await expect(Promise.all([first, second])).resolves.toEqual([
            { clientContextToken: 'cct-a', cacheVersion: 'version-1' },
            { clientContextToken: 'cct-a', cacheVersion: 'version-1' },
        ]);
    });

    it.each([
        ['origin', { baseUrl: 'https://yyyy.api.commercecloud.salesforce.com/path' }],
        ['organization', { organizationId: 'f_ecom_yyyy_prd' }],
        ['client', { clientId: 'client-b' }],
        ['site', { siteId: 'SiteB' }],
    ] satisfies [
        string,
        Partial<ClientContextTokenManagerConfig>,
    ][])('partitions the cache by %s', async (_, overrides) => {
        getAccessToken
            .mockResolvedValueOnce(createTokenResponse('default-cct'))
            .mockResolvedValueOnce(createTokenResponse('partitioned-cct'));

        const defaultManager = createClientContextTokenManager(createConfig());
        const partitionedManager = createClientContextTokenManager(createConfig(overrides));

        await expect(defaultManager.getToken()).resolves.toMatchObject({ clientContextToken: 'default-cct' });
        await expect(partitionedManager.getToken()).resolves.toMatchObject({ clientContextToken: 'partitioned-cct' });
        expect(getAccessToken).toHaveBeenCalledTimes(2);
    });

    it.each([
        [{ expires_in: 86_400, token_type: 'BEARER' }],
        [{ access_token: 'cct-a', expires_in: 0, token_type: 'BEARER' }],
        [{ access_token: 'cct-a', expires_in: Number.MAX_VALUE, token_type: 'BEARER' }],
        [{ access_token: 'cct-a', expires_in: 86_400, token_type: 'MAC' }],
    ])('rejects an invalid SLAS response without caching it', async (data) => {
        getAccessToken.mockResolvedValue({ data, response: new Response() });
        const manager = createClientContextTokenManager(createConfig());

        await expect(manager.getToken()).rejects.toThrow('SLAS returned an invalid client context token response');
        await expect(manager.getToken()).rejects.toThrow('SLAS returned an invalid client context token response');
        expect(getAccessToken).toHaveBeenCalledTimes(2);
    });

    it('rejects invalid server configuration before making an SLAS request', () => {
        expect(() => createClientContextTokenManager(createConfig({ clientSecret: '' }))).toThrow(
            'clientSecret is required'
        );
        expect(() => createClientContextTokenManager(createConfig({ baseUrl: 'not-a-url' }))).toThrow(
            'baseUrl must be an HTTP(S) URL'
        );
        expect(getAccessToken).not.toHaveBeenCalled();
    });

    it('renews a 24-hour token only within the final minute', async () => {
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a'));
        const manager = createClientContextTokenManager(createConfig());
        const original = await manager.getToken();

        now = 1_000 + 18 * 60 * 60 * 1_000;
        await expect(manager.getToken()).resolves.toEqual(original);
        now = 1_000 + 86_400_000 - 60_001;
        await expect(manager.getToken()).resolves.toEqual(original);
        expect(getAccessToken).toHaveBeenCalledTimes(1);

        now += 1;
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-b'));
        await expect(manager.getToken()).resolves.toMatchObject({ clientContextToken: 'cct-b' });
        expect(getAccessToken).toHaveBeenCalledTimes(2);
    });

    it('renews before expiry while concurrent callers keep using the valid token', async () => {
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a', 100));
        const manager = createClientContextTokenManager(createConfig());
        const original = await manager.getToken();

        let resolveRefresh!: (value: ReturnType<typeof createTokenResponse>) => void;
        getAccessToken.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveRefresh = resolve;
                })
        );
        now = 76_000;

        const owner = manager.getToken();
        await vi.waitFor(() => expect(getAccessToken).toHaveBeenCalledTimes(2));
        await expect(manager.getToken()).resolves.toEqual(original);

        resolveRefresh(createTokenResponse('cct-b', 100));
        await expect(owner).resolves.toEqual({ clientContextToken: 'cct-b', cacheVersion: 'version-2' });
    });

    it('keeps using the current valid token when proactive refresh fails', async () => {
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a', 100));
        const manager = createClientContextTokenManager(createConfig());
        const original = await manager.getToken();
        getAccessToken.mockRejectedValueOnce(new Error('SLAS unavailable'));
        now = 76_000;

        await expect(manager.getToken()).resolves.toEqual(original);
        expect(getAccessToken).toHaveBeenCalledTimes(2);
    });

    it('backs off proactive refresh retries while the current token remains valid', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a', 100));
        const manager = createClientContextTokenManager(createConfig({ random: () => 0, logger }));
        const original = await manager.getToken();

        getAccessToken.mockRejectedValueOnce(new Error('SLAS unavailable'));
        now = 76_000;
        await expect(manager.getToken()).resolves.toEqual(original);
        expect(logger.warn).toHaveBeenCalledWith('[CCT] refresh failed; using cached token', { retryScheduled: true });

        now = 76_499;
        await expect(manager.getToken()).resolves.toEqual(original);
        expect(getAccessToken).toHaveBeenCalledTimes(2);
        expect(logger.warn).toHaveBeenCalledTimes(1);

        now = 76_500;
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-b', 100));
        await expect(manager.getToken()).resolves.toMatchObject({ clientContextToken: 'cct-b' });
        expect(getAccessToken).toHaveBeenCalledTimes(3);
        expect(logger.debug).toHaveBeenCalledWith('[CCT] refresh succeeded', {});
        expect(JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls))).not.toMatch(
            /cct-a|cct-b|secret-a|SLAS unavailable/
        );
    });

    it('ignores proactive refresh backoff once the current token expires', async () => {
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a', 100));
        const manager = createClientContextTokenManager(createConfig({ random: () => 0 }));
        await manager.getToken();

        getAccessToken.mockRejectedValueOnce(new Error('SLAS unavailable'));
        now = 76_000;
        await manager.getToken();

        now = 101_000;
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-b', 100));
        await expect(manager.getToken()).resolves.toMatchObject({ clientContextToken: 'cct-b' });
        expect(getAccessToken).toHaveBeenCalledTimes(3);
    });

    it('preserves both errors when refresh fallback cannot read the cache', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const refreshError = new Error('SLAS unavailable');
        const cacheError = new Error('cache unavailable');
        const cacheProvider = {
            get: vi
                .fn()
                .mockResolvedValueOnce(undefined)
                .mockResolvedValueOnce({
                    clientContextToken: 'cct-a',
                    expiresAt: 101_000,
                    refreshAt: 41_000,
                    cacheVersion: 'version-1',
                })
                .mockRejectedValueOnce(cacheError),
            set: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
        };
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a', 100)).mockRejectedValueOnce(refreshError);
        const manager = createClientContextTokenManager(createConfig({ cacheProvider, logger }));
        await manager.getToken();
        now = 76_000;

        await expect(manager.getToken()).rejects.toSatisfy((error: unknown) => {
            return (
                error instanceof AggregateError &&
                error.errors.includes(refreshError) &&
                error.errors.includes(cacheError)
            );
        });
        expect(logger.error).toHaveBeenCalledWith('[CCT] refresh failed', { reason: 'cache_fallback_unavailable' });
    });

    it('waits for replacement when recovery invalidates a refresh waiter snapshot', async () => {
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a', 100));
        const cacheProvider = createTrackingCacheProvider();
        const manager = createClientContextTokenManager(createConfig({ cacheProvider }));
        const original = await manager.getToken();
        let resolveRefresh!: (value: ReturnType<typeof createTokenResponse>) => void;
        getAccessToken.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveRefresh = resolve;
                })
        );
        now = 76_000;

        const owner = manager.getToken();
        await vi.waitFor(() => expect(getAccessToken).toHaveBeenCalledTimes(2));
        let waiterSettled = false;
        // getToken snapshots the entry before yielding; recovery then deletes it.
        const waiter = manager.getToken().finally(() => {
            waiterSettled = true;
        });
        const recovery = manager.recoverToken(original.cacheVersion);
        await vi.waitFor(() => expect(cacheProvider.get).toHaveBeenCalledTimes(4));
        expect(waiterSettled).toBe(false);

        resolveRefresh(createTokenResponse('cct-b', 100));
        await expect(Promise.all([owner, waiter, recovery])).resolves.toEqual([
            { clientContextToken: 'cct-b', cacheVersion: 'version-2' },
            { clientContextToken: 'cct-b', cacheVersion: 'version-2' },
            { clientContextToken: 'cct-b', cacheVersion: 'version-2' },
        ]);
        expect(getAccessToken).toHaveBeenCalledTimes(2);
    });

    it('never falls back to an invalidated token when an in-flight refresh fails', async () => {
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a', 100));
        const cacheProvider = createTrackingCacheProvider();
        const manager = createClientContextTokenManager(createConfig({ cacheProvider }));
        const original = await manager.getToken();
        let rejectRefresh!: (reason: Error) => void;
        getAccessToken.mockImplementationOnce(
            () =>
                new Promise((_, reject) => {
                    rejectRefresh = reject;
                })
        );
        now = 76_000;

        const owner = manager.getToken();
        await vi.waitFor(() => expect(getAccessToken).toHaveBeenCalledTimes(2));
        const recovery = manager.recoverToken(original.cacheVersion);
        const subsequent = manager.getToken();
        const results = Promise.allSettled([owner, recovery, subsequent]);
        await vi.waitFor(() => expect(cacheProvider.get).toHaveBeenCalledTimes(3));
        rejectRefresh(new Error('SLAS unavailable'));

        await expect(results).resolves.toEqual([
            { status: 'rejected', reason: expect.objectContaining({ message: 'SLAS unavailable' }) },
            { status: 'rejected', reason: expect.objectContaining({ message: 'SLAS unavailable' }) },
            { status: 'rejected', reason: expect.objectContaining({ message: 'SLAS unavailable' }) },
        ]);
        expect(getAccessToken).toHaveBeenCalledTimes(2);
    });

    it('includes acquisition latency in the cached token lifetime', async () => {
        getAccessToken.mockImplementationOnce(() => {
            now += 2_000;
            return Promise.resolve(createTokenResponse('cct-a', 100));
        });
        const manager = createClientContextTokenManager(createConfig());
        await manager.getToken();

        now = 101_500;
        getAccessToken.mockRejectedValueOnce(new Error('SLAS unavailable'));

        await expect(manager.getToken()).rejects.toThrow('SLAS unavailable');
    });

    it('rejects a token whose conservative lifetime elapsed during acquisition', async () => {
        getAccessToken.mockImplementationOnce(() => {
            now += 100_000;
            return Promise.resolve(createTokenResponse('cct-a', 100));
        });
        const manager = createClientContextTokenManager(createConfig());

        await expect(manager.getToken()).rejects.toThrow('SLAS returned an expired client context token');

        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-b'));
        await expect(manager.getToken()).resolves.toMatchObject({ clientContextToken: 'cct-b' });
        expect(getAccessToken).toHaveBeenCalledTimes(2);
    });

    it('blocks on one acquisition after the cached token expires', async () => {
        getAccessToken.mockResolvedValueOnce(createTokenResponse('cct-a', 100));
        const manager = createClientContextTokenManager(createConfig());
        await manager.getToken();

        let resolveAcquisition!: (value: ReturnType<typeof createTokenResponse>) => void;
        getAccessToken.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveAcquisition = resolve;
                })
        );
        now = 101_000;

        const first = manager.getToken();
        const second = manager.getToken();
        await vi.waitFor(() => expect(getAccessToken).toHaveBeenCalledTimes(2));
        resolveAcquisition(createTokenResponse('cct-b'));

        await expect(Promise.all([first, second])).resolves.toEqual([
            { clientContextToken: 'cct-b', cacheVersion: 'version-2' },
            { clientContextToken: 'cct-b', cacheVersion: 'version-2' },
        ]);
    });

    it('reuses a newer provider entry when version-guarded expiry cleanup loses a race', async () => {
        now = 200;
        const cacheProvider = {
            get: vi
                .fn()
                .mockResolvedValueOnce({
                    clientContextToken: 'expired-cct',
                    expiresAt: 100,
                    refreshAt: 75,
                    cacheVersion: 'expired-version',
                })
                .mockResolvedValueOnce({
                    clientContextToken: 'newer-cct',
                    expiresAt: 1_000,
                    refreshAt: 750,
                    cacheVersion: 'newer-version',
                }),
            set: vi.fn(),
            update: vi.fn(),
            delete: vi.fn().mockResolvedValue(false),
        };
        const manager = createClientContextTokenManager(createConfig({ cacheProvider }));

        await expect(manager.getToken()).resolves.toEqual({
            clientContextToken: 'newer-cct',
            cacheVersion: 'newer-version',
        });
        expect(getAccessToken).not.toHaveBeenCalled();
        expect(cacheProvider.delete).toHaveBeenCalledWith(expect.any(String), 'expired-version');
    });

    it('fails closed instead of looping on inconsistent provider invalidation', async () => {
        now = 200;
        const expiredEntry = {
            clientContextToken: 'expired-cct',
            expiresAt: 100,
            refreshAt: 75,
            cacheVersion: 'expired-version',
        };
        const cacheProvider = {
            get: vi
                .fn()
                .mockResolvedValueOnce(expiredEntry)
                .mockResolvedValueOnce(expiredEntry)
                .mockRejectedValue(new Error('unbounded reread')),
            set: vi.fn(),
            update: vi.fn(),
            delete: vi.fn().mockResolvedValue(false),
        };
        const manager = createClientContextTokenManager(createConfig({ cacheProvider }));

        await expect(manager.getToken()).rejects.toThrow('Client context token cache provider is inconsistent');
        expect(cacheProvider.get).toHaveBeenCalledTimes(2);
        expect(getAccessToken).not.toHaveBeenCalled();
    });

    it('invalidates only the rejected version and reacquires once', async () => {
        getAccessToken
            .mockResolvedValueOnce(createTokenResponse('cct-a'))
            .mockResolvedValueOnce(createTokenResponse('cct-b'));
        const manager = createClientContextTokenManager(createConfig());
        const rejected = await manager.getToken();

        const replacement = await manager.recoverToken(rejected.cacheVersion);
        const alreadyRecovered = await manager.recoverToken(rejected.cacheVersion);

        expect(replacement).toEqual({ clientContextToken: 'cct-b', cacheVersion: 'version-2' });
        expect(alreadyRecovered).toEqual(replacement);
        expect(getAccessToken).toHaveBeenCalledTimes(2);
    });
});
