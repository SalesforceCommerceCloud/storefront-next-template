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
/// <reference types="vite/client" />
/// <reference types="@cloudflare/workers-types" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRuntime, registerRuntime } from '@salesforce/storefront-next-runtime/runtime';

/**
 * Module mocks. Both must be registered BEFORE the SUT is imported —
 * `createCloudflareWorker.ts` does top-level imports of `react-router` and
 * `@salesforce/storefront-next-runtime/cloudflare`. We use `vi.hoisted()` so
 * the inner mock factories can refer to spies the suite manipulates per
 * test without TDZ issues.
 */
const { mockCreateRequestHandler, mockHandlerImpl, mockFromFetch, mockRunWithCloudflareContext } = vi.hoisted(() => {
    return {
        mockCreateRequestHandler: vi.fn(),
        mockHandlerImpl: vi.fn(async () => new Response('ok-from-handler', { status: 200 })),
        mockFromFetch: vi.fn(),
        // Pass-through stub for the ALS wrapper. Tests don't exercise the
        // registry contract — the worker's own job is just to call this with
        // the resolved context and request scope, and forward the inner promise.
        mockRunWithCloudflareContext: vi.fn(<T>(_ctx: unknown, fn: () => Promise<T>, _scope?: unknown) => fn()),
    };
});

vi.mock('react-router', () => {
    /**
     * Minimal `RouterContextProvider` stand-in: a Map-backed bag with
     * the same `set`/`get` surface the SUT uses.
     */
    class RouterContextProvider {
        private readonly store = new Map<unknown, unknown>();
        set(k: unknown, v: unknown): void {
            this.store.set(k, v);
        }
        get(k: unknown): unknown {
            return this.store.get(k);
        }
    }
    return {
        RouterContextProvider,
        createRequestHandler: mockCreateRequestHandler,
    };
});

vi.mock('@salesforce/storefront-next-runtime/cloudflare', () => ({
    cloudflareContextKey: Symbol.for('test:cloudflareContextKey'),
    LocalCloudflarePlatformContext: {
        fromFetch: mockFromFetch,
    },
    runWithCloudflareContext: mockRunWithCloudflareContext,
}));

import { createCloudflareWorker } from './createCloudflareWorker';

/**
 * Build a minimal request / env / ctx triple the worker handler can be
 * invoked with. `ExecutionContext` requires `waitUntil` + `passThroughOnException`
 * — both are no-ops in tests.
 */
// Cloudflare runtime types narrow `Request` with `IncomingRequestCfProperties`
// (`colo`, `httpProtocol`, etc.). The dom-lib `Request` constructor doesn't
// produce those fields, so we widen via `unknown` for the test invocation.
type CfRequest = Parameters<NonNullable<ReturnType<typeof createCloudflareWorker>['fetch']>>[0];

function makeFetchArgs(
    envOverrides?: Record<string, unknown>,
    requestHeaders?: Record<string, string>
): {
    request: CfRequest;
    env: Record<string, unknown>;
    ctx: ExecutionContext;
} {
    return {
        request: new Request('https://example.test/', { headers: requestHeaders }) as unknown as CfRequest,
        env: { ...envOverrides },
        ctx: {
            waitUntil: vi.fn(),
            passThroughOnException: vi.fn(),
        } as unknown as ExecutionContext,
    };
}

beforeEach(() => {
    mockCreateRequestHandler.mockReset();
    mockCreateRequestHandler.mockImplementation(() => mockHandlerImpl);
    mockHandlerImpl.mockReset();
    mockHandlerImpl.mockImplementation(async () => new Response('ok-from-handler', { status: 200 }));
    mockFromFetch.mockReset();
    mockFromFetch.mockImplementation(async () => ({}));
    mockRunWithCloudflareContext.mockClear();
});

afterEach(() => {
    registerRuntime(undefined);
});

describe('createCloudflareWorker — runtime registration', () => {
    it('registers the Cloudflare runtime when the handler is created, before any request', () => {
        expect(getRuntime().id).toBe('mrt');
        createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });
        expect(getRuntime().id).toBe('cloudflare');
    });

    it('does not register the runtime when validation fails', () => {
        expect(() => createCloudflareWorker()).toThrow();
        expect(getRuntime().id).toBe('mrt');
    });
});

describe('createCloudflareWorker — input validation', () => {
    it('throws if `serverBuild` is not provided', () => {
        expect(() => createCloudflareWorker()).toThrow(/`serverBuild` is required/);
    });

    it('throws if `serverBuild` is explicitly undefined', () => {
        expect(() => createCloudflareWorker({ serverBuild: undefined })).toThrow(/`serverBuild` is required/);
    });
});

describe('createCloudflareWorker — production path', () => {
    beforeEach(() => {
        vi.stubEnv('DEV', false);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('uses the platform context the shim injects as `env.PLATFORM`', async () => {
        const platform = { scapi: { fetch: vi.fn() } };
        const handler = createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });

        const { request, env, ctx } = makeFetchArgs({ PLATFORM: platform });
        const response = await handler.fetch!(request, env, ctx);

        expect(mockFromFetch).not.toHaveBeenCalled();
        expect(mockRunWithCloudflareContext).toHaveBeenCalledOnce();
        expect(mockRunWithCloudflareContext.mock.calls[0]?.[0]).toBe(platform);
        expect(response.status).toBe(200);
    });
});

describe('createCloudflareWorker — DEV path (default under Vitest: import.meta.env.DEV is true)', () => {
    it('builds a LocalCloudflarePlatformContext, runs the handler, and returns the response unchanged', async () => {
        const serverBuild = vi.fn(async () => ({}));
        const handler = createCloudflareWorker({ serverBuild });

        const { request, env, ctx } = makeFetchArgs();
        const response = await handler.fetch!(request, env, ctx);

        expect(mockFromFetch).toHaveBeenCalledOnce();
        expect(mockCreateRequestHandler).toHaveBeenCalledOnce();
        expect(mockHandlerImpl).toHaveBeenCalledOnce();
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('ok-from-handler');
    });

    it('memoizes the request handler across fetch calls', async () => {
        const handler = createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });
        const { request, env, ctx } = makeFetchArgs();

        await handler.fetch!(request, env, ctx);
        await handler.fetch!(request, env, ctx);
        await handler.fetch!(request, env, ctx);

        expect(mockCreateRequestHandler).toHaveBeenCalledOnce();
        expect(mockHandlerImpl).toHaveBeenCalledTimes(3);
    });

    it('SFCC_DEBUG=true forces development mode on the request handler', async () => {
        const handler = createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });
        const { request, ctx } = makeFetchArgs();
        await handler.fetch!(request, { SFCC_DEBUG: 'true' }, ctx);
        // Second positional arg to createRequestHandler is the mode.
        expect(mockCreateRequestHandler.mock.calls[0]?.[1]).toBe('development');
    });

    it('SFCC_DEBUG=1 also forces development mode', async () => {
        const handler = createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });
        const { request, ctx } = makeFetchArgs();
        await handler.fetch!(request, { SFCC_DEBUG: '1' }, ctx);
        expect(mockCreateRequestHandler.mock.calls[0]?.[1]).toBe('development');
    });

    it('uses import.meta.env.MODE when SFCC_DEBUG is unset', async () => {
        const handler = createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });
        const { request, env, ctx } = makeFetchArgs();
        await handler.fetch!(request, env, ctx);
        // Vitest sets MODE='test' by default.
        expect(mockCreateRequestHandler.mock.calls[0]?.[1]).toBe(import.meta.env.MODE);
    });
});

describe('createCloudflareWorker — request scope', () => {
    const scopeOf = () => mockRunWithCloudflareContext.mock.calls[0]?.[2];

    it('passes cf-connecting-ip to the request scope and leaves the SLAS secret out of it', async () => {
        const handler = createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });
        const { request, env, ctx } = makeFetchArgs(
            { COMMERCE_API_SLAS_SECRET: 'private-secret' },
            { 'cf-connecting-ip': '203.0.113.7' }
        );
        await handler.fetch!(request, env, ctx);

        expect(mockRunWithCloudflareContext).toHaveBeenCalledOnce();
        expect(scopeOf()).toEqual({ clientIp: '203.0.113.7' });
    });

    it('passes an empty scope when the shopper IP is unknown', async () => {
        const handler = createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });
        const { request, env, ctx } = makeFetchArgs();
        await handler.fetch!(request, env, ctx);
        expect(scopeOf()).toEqual({});
    });

    it('does not expose the secret on the router context or to the platform context', async () => {
        const platformContext = {};
        mockFromFetch.mockImplementation(async () => platformContext);
        let routerContext: unknown;
        const handler = createCloudflareWorker({
            serverBuild: vi.fn(async () => ({})),
            onRequest: ({ context }) => {
                routerContext = context;
            },
        });
        const { request, env, ctx } = makeFetchArgs({ COMMERCE_API_SLAS_SECRET: 'private-secret' });
        await handler.fetch!(request, env, ctx);

        expect(JSON.stringify(platformContext)).not.toContain('private-secret');
        const storedValues = [...(routerContext as { store: Map<unknown, unknown> }).store.values()];
        expect(storedValues).toEqual([platformContext]);
        expect(JSON.stringify(storedValues)).not.toContain('private-secret');
    });
});

describe('createCloudflareWorker — lifecycle hooks', () => {
    it('fires onRequest after cloudflareContextKey is set, before the handler runs', async () => {
        const callOrder: string[] = [];
        const onRequest = vi.fn().mockImplementation(() => {
            callOrder.push('onRequest');
        });
        mockHandlerImpl.mockImplementation(async () => {
            callOrder.push('handler');
            return new Response('ok-from-handler');
        });

        const handler = createCloudflareWorker({
            serverBuild: vi.fn(async () => ({})),
            onRequest,
        });
        const { request, env, ctx } = makeFetchArgs();
        await handler.fetch!(request, env, ctx);

        expect(onRequest).toHaveBeenCalledOnce();
        expect(callOrder).toEqual(['onRequest', 'handler']);

        const ctxArg = onRequest.mock.calls[0]?.[0];
        expect(ctxArg).toMatchObject({ request, env, ctx });
        expect(ctxArg.context).toBeDefined();
    });

    it('onResponse can replace the outgoing response', async () => {
        const onResponse = vi.fn().mockImplementation(() => {
            return new Response('replaced', { status: 418, headers: { 'x-replaced': 'yes' } });
        });
        const handler = createCloudflareWorker({
            serverBuild: vi.fn(async () => ({})),
            onResponse,
        });
        const { request, env, ctx } = makeFetchArgs();
        const response = await handler.fetch!(request, env, ctx);

        expect(onResponse).toHaveBeenCalledOnce();
        expect(response.status).toBe(418);
        expect(response.headers.get('x-replaced')).toBe('yes');
    });

    it('onResponse returning void preserves the original response', async () => {
        const onResponse = vi.fn().mockImplementation(() => undefined);
        const handler = createCloudflareWorker({
            serverBuild: vi.fn(async () => ({})),
            onResponse,
        });
        const { request, env, ctx } = makeFetchArgs();
        const response = await handler.fetch!(request, env, ctx);
        expect(response.status).toBe(200);
    });

    it('onError can replace a thrown error with a Response', async () => {
        mockHandlerImpl.mockImplementation(async () => {
            throw new Error('boom');
        });
        const onError = vi.fn().mockImplementation(({ error }) => {
            return new Response(`caught: ${(error as Error).message}`, { status: 500 });
        });
        const handler = createCloudflareWorker({
            serverBuild: vi.fn(async () => ({})),
            onError,
        });
        const { request, env, ctx } = makeFetchArgs();
        const response = await handler.fetch!(request, env, ctx);

        expect(onError).toHaveBeenCalledOnce();
        expect(response.status).toBe(500);
        expect(await response.text()).toBe('caught: boom');
    });

    it('onError returning void rethrows the error', async () => {
        mockHandlerImpl.mockImplementation(async () => {
            throw new Error('still-thrown');
        });
        const onError = vi.fn().mockImplementation(() => undefined);
        const handler = createCloudflareWorker({
            serverBuild: vi.fn(async () => ({})),
            onError,
        });
        const { request, env, ctx } = makeFetchArgs();
        await expect(handler.fetch!(request, env, ctx)).rejects.toThrow(/still-thrown/);
        expect(onError).toHaveBeenCalledOnce();
    });

    it('rethrows when no onError handler is provided', async () => {
        mockHandlerImpl.mockImplementation(async () => {
            throw new Error('no-handler');
        });
        const handler = createCloudflareWorker({ serverBuild: vi.fn(async () => ({})) });
        const { request, env, ctx } = makeFetchArgs();
        await expect(handler.fetch!(request, env, ctx)).rejects.toThrow(/no-handler/);
    });
});
