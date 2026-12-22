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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MiddlewareFunction, RouterContextProvider } from 'react-router';
import { DataStore, DataStoreServiceError } from '@salesforce/mrt-utilities/middleware';
import {
    AlternateSourceValue,
    createDataStoreContext,
    createDataStoreMiddleware,
    type DataStoreFallbackValue,
    createLazyDataStoreMiddleware,
    preferenceEnvelopeToMap,
    prefixWithSiteId,
    readLazyDataStoreEntry,
} from './utils';
import type { Tracer } from '@opentelemetry/api';
import { type DataStoreLogger, dataStoreLoggerContext } from './logger-context';
import { dataStoreTracerContext } from './tracer-context';
import { getSitePreferences, sitePreferencesContext } from './middleware/custom-site-preferences';
import { siteContext } from '../site-context';
import { Runtime, registerRuntime } from '../runtime/runtime';

type MiddlewareNext = Parameters<MiddlewareFunction<Response>>[1];

afterEach(() => {
    registerRuntime(undefined);
});

describe('createDataStoreMiddleware', () => {
    let context: RouterContextProvider;
    let next: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        process.env.AWS_REGION = 'us-east-1';
        process.env.MOBIFY_PROPERTY_ID = 'prop-1';
        process.env.DEPLOY_TARGET = 'production';

        const store = new Map<unknown, unknown>();
        context = {
            set: (ctx: unknown, value: unknown) => store.set(ctx, value),
            get: (ctx: unknown) => store.get(ctx),
        } as unknown as RouterContextProvider;

        next = vi.fn().mockResolvedValue(new Response('ok'));
    });

    afterEach(() => {
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        DataStore._testDocumentClient = null;
        DataStore._testLogMRTError = null;
    });

    it('fetches site preferences and stores them in context', async () => {
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({
                Item: { value: { enabled: true, title: 'Site Prefs' } },
            }),
        } as unknown as typeof DataStore._testDocumentClient;

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });
        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        const contextValue = context.get(sitePreferencesContext) as Record<string, unknown>;
        expect(contextValue).toEqual({ enabled: true, title: 'Site Prefs' });
        expect(getSitePreferences(context)).toEqual({ enabled: true, title: 'Site Prefs' });
        expect(next).toHaveBeenCalledOnce();
    });

    it('stores entry values in a custom context', async () => {
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({
                Item: { value: { allowed: ['USD', 'CAD'] } },
            }),
        } as unknown as typeof DataStore._testDocumentClient;

        const allowedCurrenciesContext = createDataStoreContext<{ allowed: string[] }>();
        const middleware = createDataStoreMiddleware({
            entryKey: 'allowed-currencies',
            context: allowedCurrenciesContext,
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(context.get(allowedCurrenciesContext)).toEqual({ allowed: ['USD', 'CAD'] });
        expect(next).toHaveBeenCalledOnce();
    });

    it('resolves entry keys from context', async () => {
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({
                Item: { value: { enabled: true } },
            }),
        } as unknown as typeof DataStore._testDocumentClient;

        const siteIdContext = createDataStoreContext<string>();
        context.set(siteIdContext, 'site-1');

        let resolvedSiteId: string | null = null;
        const middleware = createDataStoreMiddleware({
            entryKey: (ctx) => {
                resolvedSiteId = ctx.get(siteIdContext) ?? null;
                return 'site-preferences';
            },
            context: sitePreferencesContext,
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(resolvedSiteId).toBe('site-1');
        expect(context.get(sitePreferencesContext)).toEqual({ enabled: true });
        expect(next).toHaveBeenCalledOnce();
    });

    it('throws when data store is unavailable and onUnavailable is throw', async () => {
        const originalNodeEnv = process.env.NODE_ENV;
        const originalCi = process.env.CI;
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        process.env.NODE_ENV = 'production';
        process.env.CI = 'false';

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'throw',
        });

        await expect(
            middleware(
                {
                    request: new Request('https://example.com'),
                    context,
                    params: {},
                    pattern: '',
                    url: new URL(new Request('https://example.com').url),
                },
                next as MiddlewareNext
            )
        ).rejects.toThrow(
            'Data store is unavailable. Ensure AWS_REGION, MOBIFY_PROPERTY_ID, and DEPLOY_TARGET are set.'
        );
        expect(next).not.toHaveBeenCalled();
        process.env.NODE_ENV = originalNodeEnv;
        if (typeof originalCi === 'undefined') {
            delete process.env.CI;
        } else {
            process.env.CI = originalCi;
        }
    });

    it('falls back when service error occurs and onUnavailable is fallback', async () => {
        DataStore._testDocumentClient = {
            send: vi.fn().mockRejectedValue(new DataStoreServiceError('boom')),
        } as unknown as typeof DataStore._testDocumentClient;
        DataStore._testLogMRTError = vi.fn();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'fallback',
            fallbackValue: { ok: false },
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(context.get(sitePreferencesContext)).toEqual({ ok: false });
        expect(next).toHaveBeenCalledOnce();
        warnSpy.mockRestore();
    });

    it('throws with legacy message when service error occurs and onUnavailable is throw', async () => {
        DataStore._testDocumentClient = {
            send: vi.fn().mockRejectedValue(new DataStoreServiceError('boom')),
        } as unknown as typeof DataStore._testDocumentClient;
        DataStore._testLogMRTError = vi.fn();

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'throw',
        });

        await expect(
            middleware(
                {
                    request: new Request('https://example.com'),
                    context,
                    params: {},
                    pattern: '',
                    url: new URL(new Request('https://example.com').url),
                },
                next as MiddlewareNext
            )
        ).rejects.toThrow(`Data store request failed for 'site-preferences'.`);
        expect(next).not.toHaveBeenCalled();
    });

    it('returns missing state when service error occurs and no fallback value is configured', async () => {
        DataStore._testDocumentClient = {
            send: vi.fn().mockRejectedValue(new DataStoreServiceError('boom')),
        } as unknown as typeof DataStore._testDocumentClient;
        DataStore._testLogMRTError = vi.fn();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'fallback',
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(context.get(sitePreferencesContext)).toBeUndefined();
        expect(next).toHaveBeenCalledOnce();
        expect(warnSpy).toHaveBeenCalled();
        warnSpy.mockRestore();
    });

    it('returns missing state when data store is unavailable and no fallback value is configured', async () => {
        const originalNodeEnv = process.env.NODE_ENV;
        const originalCi = process.env.CI;
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        process.env.NODE_ENV = 'production';
        process.env.CI = 'false';
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'fallback',
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(context.get(sitePreferencesContext)).toBeUndefined();
        expect(next).toHaveBeenCalledOnce();
        warnSpy.mockRestore();
        process.env.NODE_ENV = originalNodeEnv;
        if (typeof originalCi === 'undefined') {
            delete process.env.CI;
        } else {
            process.env.CI = originalCi;
        }
    });

    it('rethrows unknown errors thrown from transform', async () => {
        // The mrt-utilities client wraps any underlying SDK error into DataStoreServiceError, so
        // unknown errors bypass that classification only when they come from the transform pipeline.
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({ Item: { value: { ok: true } } }),
        } as unknown as typeof DataStore._testDocumentClient;

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'fallback',
            fallbackValue: {},
            transform: () => {
                throw new TypeError('something else broke');
            },
        });

        await expect(
            middleware(
                {
                    request: new Request('https://example.com'),
                    context,
                    params: {},
                    pattern: '',
                    url: new URL(new Request('https://example.com').url),
                },
                next as MiddlewareNext
            )
        ).rejects.toThrow('something else broke');
        expect(next).not.toHaveBeenCalled();
    });

    it('uses the injected logger from dataStoreLoggerContext when provided', async () => {
        const injected: DataStoreLogger = {
            error: vi.fn(),
            warn: vi.fn(),
            info: vi.fn(),
            debug: vi.fn(),
        };
        context.set(dataStoreLoggerContext, injected);

        // Empty response triggers DataStoreNotFoundError inside getEntry — the path that emits the
        // structured 'not found' debug log we want to assert.
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({}),
        } as unknown as typeof DataStore._testDocumentClient;
        const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        // oxlint-disable-next-line @typescript-eslint/unbound-method
        expect(injected.debug).toHaveBeenCalledWith(
            `Data store entry 'site-preferences' not found.`,
            expect.objectContaining({ entryKey: 'site-preferences' })
        );
        expect(consoleWarnSpy).not.toHaveBeenCalled();
        consoleWarnSpy.mockRestore();
    });

    it('uses fallback value when data store is unavailable and fallback mode is configured', async () => {
        const originalNodeEnv = process.env.NODE_ENV;
        const originalCi = process.env.CI;
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        process.env.NODE_ENV = 'production';
        process.env.CI = 'false';

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'fallback',
            fallbackValue: { enabled: false },
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(context.get(sitePreferencesContext)).toEqual({ enabled: false });
        expect(next).toHaveBeenCalledOnce();

        process.env.NODE_ENV = originalNodeEnv;
        if (typeof originalCi === 'undefined') {
            delete process.env.CI;
        } else {
            process.env.CI = originalCi;
        }
    });

    it('resolves fallback value from callback with access to context', async () => {
        const originalNodeEnv = process.env.NODE_ENV;
        const originalCi = process.env.CI;
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        process.env.NODE_ENV = 'production';
        process.env.CI = 'false';

        const siteIdContext = createDataStoreContext<string>();
        context.set(siteIdContext, 'site-1');
        const customContext = createDataStoreContext<{ siteId: string }>();

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: customContext,
            onUnavailable: 'fallback',
            fallbackValue: (ctx) => ({ siteId: ctx.get(siteIdContext) ?? 'unknown' }),
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(context.get(customContext)).toEqual({ siteId: 'site-1' });
        expect(next).toHaveBeenCalledOnce();

        process.env.NODE_ENV = originalNodeEnv;
        if (typeof originalCi === 'undefined') {
            delete process.env.CI;
        } else {
            process.env.CI = originalCi;
        }
    });

    // The MRT data store is AWS-backed and unavailable on the Cloudflare runtime, so the eager middleware
    // short-circuits with `if (!supportsDataStore()) return next()` before touching DynamoDB. We enter a real edge
    // runtime (the descriptor supportsDataStore() reads) rather than

    it('skips the data-store entry load and calls next() when running inside an edge context', async () => {
        const send = vi.fn();
        DataStore._testDocumentClient = { send } as unknown as typeof DataStore._testDocumentClient;

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });

        registerRuntime(Runtime.CLOUDFLARE);
        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL('https://example.com'),
            },
            next as MiddlewareNext
        );

        expect(send).not.toHaveBeenCalled();
        expect(context.get(sitePreferencesContext)).toBeUndefined();
        expect(next).toHaveBeenCalledOnce();
    });

    it('does not even resolve the entry key function on the edge', async () => {
        const send = vi.fn();
        DataStore._testDocumentClient = { send } as unknown as typeof DataStore._testDocumentClient;

        let keyResolved = false;
        const middleware = createDataStoreMiddleware({
            entryKey: () => {
                keyResolved = true;
                return 'site-preferences';
            },
            context: sitePreferencesContext,
        });

        registerRuntime(Runtime.CLOUDFLARE);
        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL('https://example.com'),
            },
            next as MiddlewareNext
        );

        expect(keyResolved).toBe(false);
        expect(next).toHaveBeenCalledOnce();
    });

    it('still loads the entry and populates context on MRT (no edge context)', async () => {
        const send = vi.fn().mockResolvedValue({
            Item: { value: { enabled: true, title: 'Site Prefs' } },
        });
        DataStore._testDocumentClient = { send } as unknown as typeof DataStore._testDocumentClient;

        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL('https://example.com'),
            },
            next as MiddlewareNext
        );

        expect(context.get(sitePreferencesContext)).toEqual({ enabled: true, title: 'Site Prefs' });
        expect(send).toHaveBeenCalled();
        expect(next).toHaveBeenCalledOnce();
    });

    describe('fallbackValue callback', () => {
        const preferencesContext = createDataStoreContext<Record<string, unknown>>();
        let warnSpy: ReturnType<typeof vi.spyOn>;

        beforeEach(() => {
            warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        });

        afterEach(() => {
            warnSpy.mockRestore();
        });

        function setUnavailable(): void {
            delete process.env.AWS_REGION;
            delete process.env.MOBIFY_PROPERTY_ID;
            delete process.env.DEPLOY_TARGET;
        }

        function setServiceError(): void {
            DataStore._testDocumentClient = {
                send: vi.fn().mockRejectedValue(new DataStoreServiceError('boom')),
            } as unknown as typeof DataStore._testDocumentClient;
            DataStore._testLogMRTError = vi.fn();
        }

        async function run(fallbackValue: DataStoreFallbackValue<Record<string, unknown>>) {
            const middleware = createDataStoreMiddleware({
                entryKey: 'site-preferences',
                context: preferencesContext,
                onUnavailable: 'fallback',
                fallbackValue,
            });
            await middleware(
                {
                    request: new Request('https://example.com'),
                    context,
                    params: {},
                    pattern: '',
                    url: new URL('https://example.com'),
                },
                next as MiddlewareNext
            );
            return context.get(preferencesContext);
        }

        it('receives the unavailable reason and can resolve asynchronously', async () => {
            setUnavailable();
            const fallback = vi.fn().mockResolvedValue({ source: 'default' });

            await expect(run(fallback)).resolves.toEqual({ source: 'default' });
            expect(fallback).toHaveBeenCalledWith(context, 'unavailable');
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Using configured fallback value.'));
        });

        it('receives the service-error reason', async () => {
            setServiceError();
            const fallback = vi.fn().mockReturnValue({});

            await run(fallback);

            expect(fallback).toHaveBeenCalledWith(context, 'service-error');
        });

        it('uses an AlternateSourceValue as the value without a warning', async () => {
            setUnavailable();

            await expect(
                run(() => Promise.resolve(new AlternateSourceValue({ source: 'alternate' })))
            ).resolves.toEqual({
                source: 'alternate',
            });
            expect(warnSpy).not.toHaveBeenCalled();
        });

        it('treats the entry as missing when the callback throws', async () => {
            setUnavailable();

            await expect(run(() => Promise.reject(new Error('down')))).resolves.toBeUndefined();
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('the fallback failed'));
            expect(next).toHaveBeenCalledOnce();
        });
    });
});

describe('createLazyDataStoreMiddleware', () => {
    let context: RouterContextProvider;
    let next: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        process.env.AWS_REGION = 'us-east-1';
        process.env.MOBIFY_PROPERTY_ID = 'prop-1';
        process.env.DEPLOY_TARGET = 'production';

        const store = new Map<unknown, unknown>();
        context = {
            set: (ctx: unknown, value: unknown) => store.set(ctx, value),
            get: (ctx: unknown) => store.get(ctx),
        } as unknown as RouterContextProvider;

        next = vi.fn().mockResolvedValue(new Response('ok'));
    });

    afterEach(() => {
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        DataStore._testDocumentClient = null;
        DataStore._testLogMRTError = null;
    });

    it('does not fetch the entry until a consumer reads it', async () => {
        const sendMock = vi.fn().mockResolvedValue({ Item: { value: { enabled: true } } });
        DataStore._testDocumentClient = {
            send: sendMock,
        } as unknown as typeof DataStore._testDocumentClient;

        const middleware = createLazyDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(sendMock).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledOnce();

        const value = await readLazyDataStoreEntry(context, sitePreferencesContext);
        expect(value).toEqual({ enabled: true });
        expect(sendMock).toHaveBeenCalledOnce();
    });

    it('reuses the cached promise across multiple reads in the same request', async () => {
        const sendMock = vi.fn().mockResolvedValue({ Item: { value: { enabled: true } } });
        DataStore._testDocumentClient = {
            send: sendMock,
        } as unknown as typeof DataStore._testDocumentClient;

        const middleware = createLazyDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        await Promise.all([
            readLazyDataStoreEntry(context, sitePreferencesContext),
            readLazyDataStoreEntry(context, sitePreferencesContext),
            readLazyDataStoreEntry(context, sitePreferencesContext),
        ]);

        expect(sendMock).toHaveBeenCalledOnce();
    });

    it('returns null on read when the entry is missing', async () => {
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({}),
        } as unknown as typeof DataStore._testDocumentClient;

        const middleware = createLazyDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });

        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const value = await readLazyDataStoreEntry(context, sitePreferencesContext);
        expect(value).toBeNull();
        warnSpy.mockRestore();
    });

    it('returns null and warns when no loader has been registered in context', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const value = await readLazyDataStoreEntry(context, sitePreferencesContext);

        // A missing loader is a wiring bug (the lazy middleware never ran), not a data
        // state — it must surface loudly rather than silently degrade to a no-op.
        expect(value).toBeNull();
        expect(warnSpy).toHaveBeenCalledOnce();
        warnSpy.mockRestore();
    });

    it('short-circuits to null on read inside an edge context without touching the data store', async () => {
        // The MRT data store has no edge access, so the lazy factory mirrors the eager
        // createDataStoreMiddleware supportsDataStore() guard: on edge it registers a no-op loader that
        // resolves to null (callers fall back to static config) and never issues a DataStore fetch.
        const sendMock = vi.fn().mockResolvedValue({ Item: { value: { enabled: true } } });
        DataStore._testDocumentClient = {
            send: sendMock,
        } as unknown as typeof DataStore._testDocumentClient;

        const middleware = createLazyDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        registerRuntime(Runtime.CLOUDFLARE);
        const value = await (async () => {
            await middleware(
                {
                    request: new Request('https://example.com'),
                    context,
                    params: {},
                    pattern: '',
                    url: new URL('https://example.com'),
                },
                next as MiddlewareNext
            );
            return readLazyDataStoreEntry(context, sitePreferencesContext);
        })();

        expect(value).toBeNull();
        expect(sendMock).not.toHaveBeenCalled();
        // The no-op loader is still registered, so no misleading "loader not wired" warning fires.
        expect(warnSpy).not.toHaveBeenCalled();
        warnSpy.mockRestore();
    });
});

describe('data-store middleware L1 cache', () => {
    const TTL_ENV = 'MRT_DATA_STORE_CACHE_TTL';
    const ENABLED_ENV = 'MRT_DATA_STORE_CACHE_ENABLED';

    // `entry-cache` reads its enabled/TTL env vars once at module load, and `utils` binds those functions at import
    // time, so the statically-imported `createDataStoreMiddleware` above is frozen with the cache disabled (env unset
    // when this file first loaded). To exercise an enabled cache we set the env vars, reset the module registry, and
    // re-import `utils` — which pulls in a fresh `entry-cache` (config re-captured) and a fresh `DataStore` from
    // mrt-utilities. We pin the test document client on that re-imported `DataStore`, and clear the process-global
    // cache state (which lives on `globalThis` and outlives the module reset) so no earlier case's entry leaks in.
    async function loadWithCache(env: { enabled?: string; ttl?: string } = { enabled: 'true', ttl: '60000' }) {
        if (env.enabled === undefined) {
            delete process.env[ENABLED_ENV];
        } else {
            process.env[ENABLED_ENV] = env.enabled;
        }
        if (env.ttl === undefined) {
            delete process.env[TTL_ENV];
        } else {
            process.env[TTL_ENV] = env.ttl;
        }
        vi.resetModules();
        const utils = await import('./utils');
        const cache = await import('./entry-cache');
        const { DataStore: FreshDataStore } = await import('@salesforce/mrt-utilities/middleware');
        cache.clearDataStoreCache();
        return { utils, cache, DataStore: FreshDataStore };
    }

    beforeEach(() => {
        process.env.AWS_REGION = 'us-east-1';
        process.env.MOBIFY_PROPERTY_ID = 'prop-1';
        process.env.DEPLOY_TARGET = 'production';
    });

    afterEach(() => {
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        delete process.env[TTL_ENV];
        delete process.env[ENABLED_ENV];
        DataStore._testDocumentClient = null;
        DataStore._testLogMRTError = null;
    });

    // Runs the eager middleware for a key against a fresh per-request context (the cache is
    // process-global and must survive across requests) and returns the value written to context.
    // `create` is the re-imported factory whose internal cache reference reflects the current env.
    async function runMiddleware(
        create: typeof createDataStoreMiddleware,
        entryKey: string,
        transform?: (value: Record<string, unknown>) => unknown
    ): Promise<unknown> {
        const store = new Map<unknown, unknown>();
        const context = {
            set: (ctx: unknown, value: unknown) => store.set(ctx, value),
            get: (ctx: unknown) => store.get(ctx),
        } as unknown as RouterContextProvider;
        const middleware = create({ entryKey, context: sitePreferencesContext, transform });
        await middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL('https://example.com'),
            },
            vi.fn().mockResolvedValue(new Response('ok')) as MiddlewareNext
        );
        return context.get(sitePreferencesContext);
    }

    it('hits DynamoDB on every read when the cache is disabled via the enabled flag', async () => {
        const { utils, cache, DataStore: FreshDataStore } = await loadWithCache({ enabled: 'false', ttl: '60000' });
        const sendMock = vi.fn().mockResolvedValue({ Item: { value: { enabled: true } } });
        FreshDataStore._testDocumentClient = {
            send: sendMock,
        } as unknown as typeof FreshDataStore._testDocumentClient;

        await runMiddleware(utils.createDataStoreMiddleware, 'site-preferences');
        await runMiddleware(utils.createDataStoreMiddleware, 'site-preferences');

        expect(sendMock).toHaveBeenCalledTimes(2);
        expect(cache.getDataStoreCacheStats()).toEqual({ hits: 0, misses: 0, entries: 0, bytes: 0 });
    });

    it('serves the second read from cache when enabled, sparing DynamoDB', async () => {
        const { utils, cache, DataStore: FreshDataStore } = await loadWithCache();
        const sendMock = vi.fn().mockResolvedValue({ Item: { value: { enabled: true } } });
        FreshDataStore._testDocumentClient = {
            send: sendMock,
        } as unknown as typeof FreshDataStore._testDocumentClient;

        const first = await runMiddleware(utils.createDataStoreMiddleware, 'site-preferences');
        const second = await runMiddleware(utils.createDataStoreMiddleware, 'site-preferences');

        expect(first).toEqual({ enabled: true });
        expect(second).toEqual({ enabled: true });
        expect(sendMock).toHaveBeenCalledOnce();
        expect(cache.getDataStoreCacheStats()).toMatchObject({ hits: 1, entries: 1 });
    });

    it('caches per resolved key so different sites never share a value', async () => {
        const { utils, DataStore: FreshDataStore } = await loadWithCache();
        const sendMock = vi
            .fn()
            .mockResolvedValueOnce({ Item: { value: { brand: 'A' } } })
            .mockResolvedValueOnce({ Item: { value: { brand: 'B' } } });
        FreshDataStore._testDocumentClient = {
            send: sendMock,
        } as unknown as typeof FreshDataStore._testDocumentClient;

        expect(await runMiddleware(utils.createDataStoreMiddleware, 'siteA-custom-site-preferences')).toEqual({
            brand: 'A',
        });
        expect(await runMiddleware(utils.createDataStoreMiddleware, 'siteB-custom-site-preferences')).toEqual({
            brand: 'B',
        });
        expect(sendMock).toHaveBeenCalledTimes(2);
    });

    it('does not cache the entry when the transform throws, so a corrected value clears the failure', async () => {
        // A throwing transform must not poison the cache: if the raw entry were cached before the transform ran,
        // every read within the TTL would re-serve it and re-throw, and a fixed DynamoDB value could not clear the
        // failure until expiry. The read must therefore hit DynamoDB again on retry.
        const { utils, cache, DataStore: FreshDataStore } = await loadWithCache();
        const sendMock = vi.fn().mockResolvedValue({ Item: { value: { enabled: true } } });
        FreshDataStore._testDocumentClient = {
            send: sendMock,
        } as unknown as typeof FreshDataStore._testDocumentClient;

        let shouldThrow = true;
        const transform = vi.fn((value: Record<string, unknown>) => {
            if (shouldThrow) throw new TypeError('transform blew up');
            return value;
        });

        await expect(runMiddleware(utils.createDataStoreMiddleware, 'site-preferences', transform)).rejects.toThrow(
            'transform blew up'
        );
        // Nothing was cached, so the second attempt re-reads DynamoDB rather than re-running the poisoned transform.
        expect(cache.getDataStoreCacheStats()).toMatchObject({ entries: 0 });

        shouldThrow = false;
        expect(await runMiddleware(utils.createDataStoreMiddleware, 'site-preferences', transform)).toEqual({
            enabled: true,
        });
        expect(sendMock).toHaveBeenCalledTimes(2);
    });

    it('does not cache a missing entry, so a later publish is picked up', async () => {
        // An empty response makes the underlying getEntry throw DataStoreNotFoundError, which
        // loadDataStoreEntry handles gracefully as a missing entry. A missing entry must never be
        // cached, so the retry after a publish still hits DynamoDB.
        const { utils, DataStore: FreshDataStore } = await loadWithCache();
        const sendMock = vi
            .fn()
            .mockResolvedValueOnce({}) // not found → treated as missing
            .mockResolvedValueOnce({ Item: { value: { enabled: true } } });
        FreshDataStore._testDocumentClient = {
            send: sendMock,
        } as unknown as typeof FreshDataStore._testDocumentClient;

        expect(await runMiddleware(utils.createDataStoreMiddleware, 'site-preferences')).toBeUndefined();
        expect(await runMiddleware(utils.createDataStoreMiddleware, 'site-preferences')).toEqual({ enabled: true });
        expect(sendMock).toHaveBeenCalledTimes(2);
    });
});

describe('prefixWithSiteId', () => {
    function createContext(siteId?: string): Readonly<RouterContextProvider> {
        const store = new Map<unknown, unknown>();
        if (siteId) {
            store.set(siteContext, { site: { id: siteId } });
        }
        return {
            set: (ctx: unknown, value: unknown) => store.set(ctx, value),
            get: (ctx: unknown) => store.get(ctx),
        } as unknown as RouterContextProvider;
    }

    it('returns a key prefixed with the site id', () => {
        const entryKey = prefixWithSiteId('login-preferences');
        expect(entryKey(createContext('site-1'))).toBe('site-1-login-preferences');
    });

    it('throws when site id is not available', () => {
        const entryKey = prefixWithSiteId('login-preferences');
        expect(() => entryKey(createContext())).toThrow(
            'Site id not found. Ensure site context middleware runs before data-store middleware.'
        );
    });
});

describe('getSitePreferences', () => {
    it('returns empty object without warning when data-store context is missing', () => {
        const emptyContext = {
            set: vi.fn(),
            get: vi.fn().mockReturnValue(null),
        } as unknown as RouterContextProvider;

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        expect(getSitePreferences(emptyContext)).toEqual({});
        expect(warnSpy).not.toHaveBeenCalled();

        warnSpy.mockRestore();
    });
});

describe('built-in data-store middlewares', () => {
    let next: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        process.env.AWS_REGION = 'us-east-1';
        process.env.MOBIFY_PROPERTY_ID = 'prop-1';
        process.env.DEPLOY_TARGET = 'production';
        delete process.env.SFNEXT_DATA_STORE_UNAVAILABLE_MODE;

        next = vi.fn().mockResolvedValue(new Response('ok'));
    });

    afterEach(() => {
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        delete process.env.SFNEXT_DATA_STORE_UNAVAILABLE_MODE;
        DataStore._testDocumentClient = null;
        DataStore._testLogMRTError = null;
    });

    // Build a context populated with the freshly-imported siteContext symbol. After
    // vi.resetModules(), the module-graph identity of siteContext is reset, so we have to
    // populate context using the same module instance the middleware was loaded from.
    async function buildFreshContext(siteId: string): Promise<RouterContextProvider> {
        const { siteContext: freshSiteContext } = await import('../site-context');
        const store = new Map<unknown, unknown>();
        store.set(freshSiteContext, { site: { id: siteId } });
        return {
            set: (ctx: unknown, value: unknown) => store.set(ctx, value),
            get: (ctx: unknown) => store.get(ctx),
        } as unknown as RouterContextProvider;
    }

    it('customSitePreferencesMiddleware defaults to fallback on service error', async () => {
        DataStore._testDocumentClient = {
            send: vi.fn().mockRejectedValue(new Error('underlying ddb failure')),
            // logMRTError noop to silence the wrapped log
        } as unknown as typeof DataStore._testDocumentClient;
        DataStore._testLogMRTError = vi.fn();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        vi.resetModules();
        const { customSitePreferencesMiddleware, sitePreferencesContext: ctxKey } = await import(
            './middleware/custom-site-preferences'
        );
        const context = await buildFreshContext('icelandfoodsuk');

        await customSitePreferencesMiddleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );

        expect(context.get(ctxKey)).toEqual({});
        expect(next).toHaveBeenCalledOnce();
        warnSpy.mockRestore();
    });

    it('customSitePreferencesMiddleware throws when SFNEXT_DATA_STORE_UNAVAILABLE_MODE=throw', async () => {
        process.env.SFNEXT_DATA_STORE_UNAVAILABLE_MODE = 'throw';
        DataStore._testDocumentClient = {
            send: vi.fn().mockRejectedValue(new Error('underlying ddb failure')),
        } as unknown as typeof DataStore._testDocumentClient;
        DataStore._testLogMRTError = vi.fn();

        vi.resetModules();
        const { customSitePreferencesMiddleware } = await import('./middleware/custom-site-preferences');
        const context = await buildFreshContext('icelandfoodsuk');

        await expect(
            customSitePreferencesMiddleware(
                {
                    request: new Request('https://example.com'),
                    context,
                    params: {},
                    pattern: '',
                    url: new URL(new Request('https://example.com').url),
                },
                next as MiddlewareNext
            )
        ).rejects.toThrow(`Data store request failed for 'icelandfoodsuk-custom-site-preferences'.`);
        expect(next).not.toHaveBeenCalled();
    });
});

// A minimal recording span/tracer that captures what instrumentation writes, so tests can
// assert span name, outcome attributes, and status without a full OpenTelemetry SDK.
type RecordedSpan = {
    name: string;
    attributes: Record<string, unknown>;
    status?: { code: number; message?: string };
    exceptions: unknown[];
    ended: boolean;
};

const SPAN_STATUS_ERROR = 2; // SpanStatusCode.ERROR

function installRecordingTracer(context: RouterContextProvider): RecordedSpan[] {
    const spans: RecordedSpan[] = [];
    const tracer = {
        startActiveSpan(name: string, fn: (span: unknown) => unknown) {
            const rec: RecordedSpan = { name, attributes: {}, exceptions: [], ended: false };
            spans.push(rec);
            const span = {
                setAttribute(key: string, value: unknown) {
                    rec.attributes[key] = value;
                },
                setStatus(status: { code: number; message?: string }) {
                    rec.status = status;
                },
                recordException(err: unknown) {
                    rec.exceptions.push(err);
                },
                end() {
                    rec.ended = true;
                },
            };
            return fn(span);
        },
    };
    context.set(dataStoreTracerContext, tracer as unknown as Tracer);
    return spans;
}

/** No span attribute may name or hint at the storage backend — traces may be customer-visible. */
function assertNoBackendLeak(span: RecordedSpan): void {
    expect(span.exceptions).toHaveLength(0);
    const serialized = JSON.stringify({ name: span.name, attributes: span.attributes, status: span.status });
    expect(serialized.toLowerCase()).not.toContain('dynamo');
    expect(serialized).not.toContain('DataAccessLayer');
    expect(serialized).not.toContain('TableName');
}

describe('data-store fetch span', () => {
    let context: RouterContextProvider;
    let next: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        process.env.AWS_REGION = 'us-east-1';
        process.env.MOBIFY_PROPERTY_ID = 'prop-1';
        process.env.DEPLOY_TARGET = 'production';

        const store = new Map<unknown, unknown>();
        context = {
            set: (ctx: unknown, value: unknown) => store.set(ctx, value),
            get: (ctx: unknown) => (store.has(ctx) ? store.get(ctx) : null),
        } as unknown as RouterContextProvider;

        next = vi.fn().mockResolvedValue(new Response('ok'));
    });

    afterEach(() => {
        delete process.env.AWS_REGION;
        delete process.env.MOBIFY_PROPERTY_ID;
        delete process.env.DEPLOY_TARGET;
        DataStore._testDocumentClient = null;
        DataStore._testLogMRTError = null;
    });

    async function runMiddleware() {
        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'throw',
        });
        return middleware(
            {
                request: new Request('https://example.com'),
                context,
                params: {},
                pattern: '',
                url: new URL(new Request('https://example.com').url),
            },
            next as MiddlewareNext
        );
    }

    it('emits a resolved span on a successful fetch with backend-neutral attributes only', async () => {
        const spans = installRecordingTracer(context);
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({ Item: { value: { enabled: true } } }),
        } as unknown as typeof DataStore._testDocumentClient;

        await runMiddleware();

        expect(spans).toHaveLength(1);
        const span = spans[0];
        expect(span.name).toBe('sfnext.data_store.load');
        expect(span.ended).toBe(true);
        expect(span.attributes['data_store.resolved']).toBe(true);
        expect(span.attributes['data_store.cached']).toBe(false);
        expect(span.status).toBeUndefined();
        assertNoBackendLeak(span);
    });

    it('marks the span unresolved (no error status) when the entry is missing', async () => {
        const spans = installRecordingTracer(context);
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({}),
        } as unknown as typeof DataStore._testDocumentClient;
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await runMiddleware();

        expect(spans).toHaveLength(1);
        const span = spans[0];
        expect(span.attributes['data_store.resolved']).toBe(false);
        // A miss is not a failure — no ERROR status.
        expect(span.status).toBeUndefined();
        assertNoBackendLeak(span);
        warnSpy.mockRestore();
    });

    it('marks the span failed with a generic status when the fetch errors (onUnavailable=throw)', async () => {
        const spans = installRecordingTracer(context);
        DataStore._testDocumentClient = {
            send: vi.fn().mockRejectedValue(new Error('underlying ddb failure')),
        } as unknown as typeof DataStore._testDocumentClient;
        DataStore._testLogMRTError = vi.fn();

        await expect(runMiddleware()).rejects.toThrow();

        expect(spans).toHaveLength(1);
        const span = spans[0];
        expect(span.ended).toBe(true);
        expect(span.status?.code).toBe(SPAN_STATUS_ERROR);
        expect(span.status?.message).toBe('Data store request failed.');
        // No raw SDK error recorded on the span — the backend detail stays in the internal log.
        assertNoBackendLeak(span);
    });

    it('runs untraced (no span) when no tracer is injected', async () => {
        // No installRecordingTracer call: dataStoreTracerContext stays null.
        DataStore._testDocumentClient = {
            send: vi.fn().mockResolvedValue({ Item: { value: { enabled: true } } }),
        } as unknown as typeof DataStore._testDocumentClient;

        await runMiddleware();

        expect(context.get(sitePreferencesContext)).toEqual({ enabled: true });
        expect(next).toHaveBeenCalledOnce();
    });
});

describe('preferenceEnvelopeToMap', () => {
    it('maps each { id, value, groupId } record to an id → value entry', () => {
        const envelope = {
            data: [
                { id: 'countryCode', value: 'US', groupId: 'Storefront Configs' },
                { id: 'customerServiceEmail', value: 'test@example.com', groupId: 'Storefront Configs' },
                { id: 'listPriceDefault', value: '123', groupId: 'Storefront Configs' },
            ],
            total: 3,
        };

        expect(preferenceEnvelopeToMap(envelope)).toEqual({
            countryCode: 'US',
            customerServiceEmail: 'test@example.com',
            listPriceDefault: '123',
        });
    });

    it('maps an MRT entry value, which omits total', () => {
        const envelope = {
            data: [
                { value: 'US', id: 'countryCode', groupId: 'Storefront Configs' },
                { value: true, id: 'feefoEnableReviews', groupId: 'StorefrontConfigs' },
                { value: 25, id: 'minimumDeliveryValue', groupId: 'StorefrontConfigs' },
            ],
        };

        expect(preferenceEnvelopeToMap(envelope)).toEqual({
            countryCode: 'US',
            feefoEnableReviews: true,
            minimumDeliveryValue: 25,
        });
    });

    it('preserves falsy values', () => {
        const envelope = {
            data: [
                { id: 'enabled', value: false },
                { id: 'threshold', value: 0 },
                { id: 'label', value: null },
            ],
            total: 3,
        };

        expect(preferenceEnvelopeToMap(envelope)).toEqual({ enabled: false, threshold: 0, label: null });
    });

    it('skips records without a string id', () => {
        const envelope = { data: [{ value: 'orphan' }, null, { id: 'kept', value: 1 }], total: 3 };

        expect(preferenceEnvelopeToMap(envelope)).toEqual({ kept: 1 });
    });

    it('returns {} when data is not an array', () => {
        expect(preferenceEnvelopeToMap({})).toEqual({});
        expect(preferenceEnvelopeToMap({ data: { id: 'x', value: 1 } })).toEqual({});
    });
});

describe('runtimes without Data Store access', () => {
    let context: RouterContextProvider;
    let next: ReturnType<typeof vi.fn>;
    let send: ReturnType<typeof vi.fn>;

    const args = () => ({
        request: new Request('https://example.com'),
        context,
        params: {},
        pattern: '',
        url: new URL('https://example.com'),
    });

    beforeEach(() => {
        const store = new Map<unknown, unknown>();
        context = {
            set: (ctx: unknown, value: unknown) => store.set(ctx, value),
            get: (ctx: unknown) => store.get(ctx),
        } as unknown as RouterContextProvider;
        next = vi.fn().mockResolvedValue(new Response('ok'));
        send = vi.fn();
        DataStore._testDocumentClient = { send } as unknown as typeof DataStore._testDocumentClient;
        registerRuntime(Runtime.VERCEL);
    });

    afterEach(() => {
        DataStore._testDocumentClient = null;
    });

    it('eager middleware leaves the context unset without touching the data store when no fallback is set', async () => {
        const middleware = createDataStoreMiddleware({ entryKey: 'site-preferences', context: sitePreferencesContext });

        await middleware(args(), next as MiddlewareNext);

        expect(send).not.toHaveBeenCalled();
        expect(context.get(sitePreferencesContext)).toBeUndefined();
        expect(next).toHaveBeenCalledOnce();
    });

    it('eager middleware applies a constant fallback regardless of onUnavailable, without warning', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const middleware = createDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'throw',
            fallbackValue: { fromFallback: true },
        });

        await middleware(args(), next as MiddlewareNext);

        expect(send).not.toHaveBeenCalled();
        expect(context.get(sitePreferencesContext)).toEqual({ fromFallback: true });
        expect(warnSpy).not.toHaveBeenCalled();
        warnSpy.mockRestore();
    });

    it("passes 'unavailable' to a fallback function and uses an alternate source value", async () => {
        const fallbackValue = vi.fn(() => Promise.resolve(new AlternateSourceValue({ fromAlternate: true })));
        const middleware = createLazyDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'fallback',
            fallbackValue,
        });

        await middleware(args(), next as MiddlewareNext);
        const value = await readLazyDataStoreEntry(context, sitePreferencesContext);

        expect(value).toEqual({ fromAlternate: true });
        expect(fallbackValue).toHaveBeenCalledWith(context, 'unavailable');
        expect(send).not.toHaveBeenCalled();
    });

    it('treats a throwing fallback function as missing', async () => {
        const middleware = createLazyDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
            onUnavailable: 'fallback',
            fallbackValue: () => {
                throw new Error('boom');
            },
        });

        await middleware(args(), next as MiddlewareNext);

        await expect(readLazyDataStoreEntry(context, sitePreferencesContext)).resolves.toBeNull();
        expect(send).not.toHaveBeenCalled();
    });

    it('lazy middleware registers a loader resolving null without touching the data store', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const middleware = createLazyDataStoreMiddleware({
            entryKey: 'site-preferences',
            context: sitePreferencesContext,
        });

        await middleware(args(), next as MiddlewareNext);
        const value = await readLazyDataStoreEntry(context, sitePreferencesContext);

        expect(value).toBeNull();
        expect(send).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledOnce();
        warnSpy.mockRestore();
    });
});
