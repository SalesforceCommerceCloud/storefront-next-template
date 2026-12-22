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
/** `createCors`: the origin allowlist, the `Vary: Origin` plugin and the preflight answer of the HTTP endpoint. */
import { describe, expect, test, vi } from 'vitest';
import {
    createRouterContext,
    createTestGraphql,
    ENDPOINT,
    post,
    type TestGraphql,
} from '@/graphql/__fixtures__/harness';
import { createCors } from './cors.server';

vi.mock('graphql-yoga', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/yoga-options')).withInjectedYogaOptions(await importOriginal())
);

describe('createCors', () => {
    const { policy, plugins } = createCors({ allowedOrigins: ['https://app.example.com'] });
    const requestFrom = (origin?: string) =>
        new Request('http://localhost/api/graphql', { headers: origin ? { origin } : {} });

    test('allows a listed origin to read responses, without credentials', () => {
        expect((policy as (request: Request) => unknown)(requestFrom('https://app.example.com'))).toMatchObject({
            origin: ['https://app.example.com'],
            credentials: false,
        });
    });

    test.each([
        ['an unlisted origin', 'https://evil.example'],
        ['no origin', undefined],
    ])('allows nothing for %s', (_name, origin) => {
        expect((policy as (request: Request) => unknown)(requestFrom(origin))).toBe(false);
    });

    test('hands out the plugin that adds Vary: Origin', () => {
        const response = new Response('x');
        void plugins[0]?.onResponse?.({ response } as never);

        expect(response.headers.get('vary')).toBe('Origin');
    });

    test('is off without origins', () => {
        expect(createCors({ allowedOrigins: [] })).toEqual({ policy: false, plugins: [] });
    });

    test('throws on a wildcard', () => {
        expect(() => createCors({ allowedOrigins: ['*'] })).toThrow(
            'createCors: allowedOrigins must list exact origins, not "*".'
        );
    });
});

describe('CORS allowlist', () => {
    const options = { cors: { allowedOrigins: ['https://shop.example.com'] } };
    const preflight = (gql: TestGraphql, origin?: string) =>
        gql.fetch(
            ENDPOINT,
            {
                method: 'OPTIONS',
                headers: {
                    ...(origin && { origin }),
                    'access-control-request-method': 'POST',
                    'access-control-request-headers': 'content-type',
                },
            },
            { routerContext: createRouterContext() }
        );

    test('answers the preflight of a listed origin by echoing exactly that origin', async () => {
        const response = await preflight(createTestGraphql(options).gql, 'https://shop.example.com');

        expect(response.status).toBeLessThan(300);
        expect(response.headers.get('access-control-allow-origin')).toBe('https://shop.example.com');
        expect(response.headers.get('vary')).toContain('Origin');
        expect(response.headers.get('access-control-allow-methods')).toContain('POST');
        expect(response.headers.get('access-control-allow-headers')).toContain('content-type');
        expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    });

    test('allows the Authorization and sfdc_ headers of a bearer client, without credentials', async () => {
        const response = await preflight(createTestGraphql(options).gql, 'https://shop.example.com');

        const allowed = (response.headers.get('access-control-allow-headers') ?? '').toLowerCase();
        for (const name of ['authorization', 'sfdc_usid', 'sfdc_dw_dnt', 'sfdc_shopper_context']) {
            expect(allowed).toContain(name);
        }
        expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    });

    test('echoes the origin on the actual response', async () => {
        const response = await post(createTestGraphql(options).gql, '{ betaRequestHeaders }', {
            origin: 'https://shop.example.com',
        });

        expect(response.headers.get('access-control-allow-origin')).toBe('https://shop.example.com');
        expect(response.headers.get('vary')).toContain('Origin');
    });

    describe('Vary', () => {
        const varyAfter = async (vary: string) => {
            const { gql } = createTestGraphql({
                ...options,
                plugins: [
                    {
                        onRequest(payload) {
                            payload.endResponse(new Response('cached', { headers: { vary } }));
                        },
                    },
                ],
            });
            const response = await post(gql, '{ __typename }', { origin: 'https://shop.example.com' });
            return response.headers.get('vary');
        };

        test.each([
            'Accept-Encoding, Origin',
            'origin',
            ' Accept-Encoding ,ORIGIN ',
            '*',
        ])('is left alone when %j already keys caches by Origin', async (vary) => {
            expect(await varyAfter(vary)).toBe(vary.trim());
        });

        test.each([
            'Accept-Encoding',
            'X-Origin',
            'Origin-Trust, Accept-Encoding',
        ])('gets Origin appended when %j only resembles it', async (vary) => {
            expect(await varyAfter(vary)).toBe(`${vary}, Origin`);
        });
    });

    test.each([
        ['an unlisted origin', 'https://evil.example'],
        ['a null origin', 'null'],
        ['no origin', undefined],
    ])('sends no CORS headers for %s', async (_name, origin) => {
        const { gql } = createTestGraphql(options);
        const responses = [
            await preflight(gql, origin),
            await post(gql, '{ betaRequestHeaders }', origin ? { origin } : ({} as Record<string, string>)),
        ];

        for (const response of responses) {
            expect(response.headers.get('access-control-allow-origin')).toBeNull();
            expect(response.headers.get('access-control-allow-credentials')).toBeNull();
        }
    });

    test('sends no CORS headers by default', async () => {
        const response = await preflight(createTestGraphql().gql, 'https://shop.example.com');

        expect(response.headers.get('access-control-allow-origin')).toBeNull();
    });
});
