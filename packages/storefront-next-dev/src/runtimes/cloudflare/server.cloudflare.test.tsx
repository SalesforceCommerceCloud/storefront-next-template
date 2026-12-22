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
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { AppLoadContext, EntryContext } from 'react-router';
import { securityContext } from '@salesforce/storefront-next-runtime/security';
import handleRequest, { streamTimeout } from './server.cloudflare';

const mocks = vi.hoisted(() => ({ isbot: vi.fn(() => false) }));

vi.mock('isbot', () => ({ isbot: mocks.isbot }));

// `renderToReadableStream` resolves to a Web ReadableStream augmented with an
// `allReady` promise — mirror that shape so `new Response(stream, ...)` and the
// `waitForAll` branch both work against the mock the same way they do against
// the real react-dom export.
function makeRenderedStream(): ReadableStream & { allReady: Promise<void> } {
    const stream = new ReadableStream({
        start(controller) {
            controller.close();
        },
    }) as ReadableStream & { allReady: Promise<void> };
    stream.allReady = Promise.resolve();
    return stream;
}

type ServerRouterElement = { props: { nonce?: string } };
type CapturedCall = {
    element: { props: { value?: string; children: ServerRouterElement } };
    options: { nonce?: string; signal?: unknown; onError: (error: unknown) => void };
};
const captured: CapturedCall[] = [];
let renderErrorToFire: Error | null = null;

vi.mock('react-dom/server', () => ({
    renderToReadableStream: (element: unknown, options: Record<string, unknown>) => {
        captured.push({ element: element as CapturedCall['element'], options: options as CapturedCall['options'] });
        if (renderErrorToFire) {
            (options.onError as (error: unknown) => void)(renderErrorToFire);
        }
        return Promise.resolve(makeRenderedStream());
    },
}));

/** Builds a `.get`-bearing load context, the shape React Router passes when `v7_middleware` is on. */
function makeLoadContext(nonce: string | null): AppLoadContext {
    const store = new Map<unknown, unknown>();
    if (nonce !== null) store.set(securityContext, { nonce });
    return { get: (k: unknown) => store.get(k) ?? null } as unknown as AppLoadContext;
}

const fakeEntryContext = { isSpaMode: false } as unknown as EntryContext;

describe('server.web handleRequest', () => {
    beforeEach(() => {
        captured.length = 0;
        renderErrorToFire = null;
        mocks.isbot.mockReset().mockReturnValue(false);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns an empty Response immediately for HEAD requests without rendering', async () => {
        const res = await handleRequest(
            new Request('http://localhost/', { method: 'HEAD' }),
            200,
            new Headers(),
            fakeEntryContext,
            makeLoadContext(null)
        );
        expect(res.status).toBe(200);
        expect(captured).toHaveLength(0);
    });

    it('resolves to a Response with Content-Type text/html and status matching responseStatusCode', async () => {
        const res = await handleRequest(
            new Request('http://localhost/'),
            201,
            new Headers(),
            fakeEntryContext,
            makeLoadContext(null)
        );
        expect(res).toBeInstanceOf(Response);
        expect(res.status).toBe(201);
        expect(res.headers.get('Content-Type')).toBe('text/html');
    });

    it('sets status 500 when renderToReadableStream reports a render error via onError', async () => {
        renderErrorToFire = new Error('boom');
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const res = await handleRequest(
            new Request('http://localhost/'),
            200,
            new Headers(),
            fakeEntryContext,
            makeLoadContext(null)
        );

        expect(res.status).toBe(500);
        expect(consoleError).toHaveBeenCalledWith(renderErrorToFire);
    });

    it.each([
        ['bot request', new Request('http://localhost/', { headers: { 'user-agent': 'crawler' } }), false],
        ['SPA mode', new Request('http://localhost/'), true],
    ])('awaits stream.allReady for a %s', async (_label, request, isSpaMode) => {
        mocks.isbot.mockReturnValue(true);
        const routerContext = { isSpaMode } as unknown as EntryContext;

        const res = await handleRequest(request, 200, new Headers(), routerContext, makeLoadContext(null));

        expect(res.status).toBe(200);
    });

    it('passes an AbortSignal set to streamTimeout + 1000, matching the Node/MRT entry convention', async () => {
        const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
        await handleRequest(
            new Request('http://localhost/'),
            200,
            new Headers(),
            fakeEntryContext,
            makeLoadContext(null)
        );

        expect(captured).toHaveLength(1);
        expect(captured[0].options.signal).toBeInstanceOf(AbortSignal);
        expect(timeoutSpy).toHaveBeenCalledWith(streamTimeout + 1000);
    });

    it('forwards the nonce from securityContext to <ServerRouter>, NonceContext, and renderToReadableStream', async () => {
        await handleRequest(
            new Request('http://localhost/'),
            200,
            new Headers(),
            fakeEntryContext,
            makeLoadContext('abc123==')
        );

        expect(captured).toHaveLength(1);
        // <NonceContext.Provider value={nonce}>
        expect(captured[0].element.props.value).toBe('abc123==');
        // <ServerRouter nonce={...}> (child of NonceContext.Provider)
        expect(captured[0].element.props.children.props.nonce).toBe('abc123==');
        // renderToReadableStream({ nonce, ... })
        expect(captured[0].options.nonce).toBe('abc123==');
    });

    it('passes undefined when the load context has no `.get` (middleware disabled)', async () => {
        const bareLoadContext = {} as AppLoadContext;
        await handleRequest(new Request('http://localhost/'), 200, new Headers(), fakeEntryContext, bareLoadContext);

        expect(captured).toHaveLength(1);
        expect(captured[0].element.props.value).toBeUndefined();
        expect(captured[0].element.props.children.props.nonce).toBeUndefined();
        expect(captured[0].options.nonce).toBeUndefined();
    });

    it('passes undefined when securityContext is unset on an otherwise `.get`-bearing load context', async () => {
        await handleRequest(
            new Request('http://localhost/'),
            200,
            new Headers(),
            fakeEntryContext,
            makeLoadContext(null)
        );

        expect(captured).toHaveLength(1);
        expect(captured[0].options.nonce).toBeUndefined();
    });
});
