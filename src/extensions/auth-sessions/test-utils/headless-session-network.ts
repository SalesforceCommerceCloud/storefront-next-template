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
/**
 * Fake network for the route integration tests of `/api/v1/sessions*`. The routes run unmocked on the real SCAPI
 * clients; only `fetch` is replaced, by a fake that records every request it receives.
 */
import { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { vi } from 'vitest';
import { loggerContext } from '@/lib/logger.server';
import { createMaintenance, maintenanceContext } from '@/lib/maintenance';
import type { Logger } from '@/lib/logger';
import sessionGuardMiddleware from '@/extensions/auth-sessions/lib/session-guard.server';
import { performanceTimerContext } from '@/middlewares/performance-metrics';
import { publishRequestAuth } from '@/middlewares/auth.utils';

/** A request the fake network received. */
export interface Recorded {
    url: URL;
    method: string;
    authorization: string | null;
    body: URLSearchParams;
}

/** The request context the routes see after the GraphQL guard: site, no cookie session, no maintenance. */
export const createSessionContext = () => {
    const context = new RouterContextProvider();
    publishRequestAuth(context);
    context.set(siteContext, { site: { id: 'site-id', defaultCurrency: 'USD' }, locale: { id: 'en-US' } } as never);
    context.set(performanceTimerContext, undefined);
    context.set(maintenanceContext, createMaintenance());
    context.set(loggerContext, { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger);
    return context;
};

/** Calls a sessions route action with a JSON body and the given request headers. */
export const postRoute = (
    handler: (args: never) => Promise<Response>,
    body: unknown,
    headers: Record<string, string> = {}
) => {
    const request = new Request('https://storefront.example.com/api/v1/sessions/x', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
    });
    const args = { request, context: createSessionContext(), params: {}, pattern: '/', url: new URL(request.url) };
    return sessionGuardMiddleware(args, () => handler(args as never)) as Promise<Response>;
};

/**
 * Replaces the network: `respond` answers every request (and throws for one it does not expect). Pair with
 * {@link removeNetwork} in `afterEach`.
 *
 * @returns the requests received so far, in order
 */
export function installNetwork(respond: (request: Recorded) => Response): Recorded[] {
    const requests: Recorded[] = [];
    vi.stubGlobal('window', undefined);
    // The OTP and passwordless token endpoints need a private SLAS client.
    vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'client-secret');
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: Request | URL | string, init?: RequestInit) => {
            const request = input instanceof Request ? input : new Request(input, init);
            const recorded: Recorded = {
                url: new URL(request.url),
                method: request.method,
                authorization: request.headers.get('authorization'),
                body: new URLSearchParams(
                    await request
                        .clone()
                        .text()
                        .catch(() => '')
                ),
            };
            requests.push(recorded);
            return respond(recorded);
        })
    );
    return requests;
}

/** Undoes {@link installNetwork}. */
export function removeNetwork() {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
}
