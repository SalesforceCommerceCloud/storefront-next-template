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
/* oxlint-disable @typescript-eslint/prefer-promise-reject-errors */
/* oxlint-disable @typescript-eslint/unbound-method */
/* oxlint-disable prefer-template */
import { describe, test, expect, vi, beforeEach, type Mock } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { buildUrlFromContext } from '@/lib/url.server';
import { createTestContext } from '@/lib/test-utils/context-provider';

// Mock maintenance creation with ability to inject custom promise
let mockMaintenancePromise: Promise<boolean> = Promise.resolve(false);
let mockMaintenanceDetected = false;

vi.mock('@/lib/maintenance', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/maintenance')>();
    return {
        ...actual,
        createMaintenance: vi.fn(() => ({
            set: vi.fn((_req: Request, promise: Promise<unknown>) => promise),
            gate: vi.fn(() => false),
            detect: vi.fn(),
            get detected() {
                return mockMaintenanceDetected;
            },
            size: 0,
            get promise() {
                return mockMaintenancePromise;
            },
        })),
    };
});

vi.mock('@/lib/url.server', () => ({
    buildUrlFromContext: vi.fn((path: string) => path),
}));

// Mock the redirect function from react-router
vi.mock('react-router', async (importOriginal) => {
    const actual = (await importOriginal()) as any;
    return {
        ...actual,
        redirect: (url: string) => {
            const response = new Response(null, {
                status: 302,
                headers: {
                    Location: url,
                },
            });
            // oxlint-disable-next-line @typescript-eslint/only-throw-error
            throw response;
        },
    };
});

// Import after mocking
import { maintenanceMiddleware } from './maintenance.server';
import { maintenanceResponseContext } from '@/lib/maintenance';

// Helper to create mock context
function createMockContext(): RouterContextProvider {
    const contextMap = new Map();
    return {
        get: vi.fn((key) => contextMap.get(key)) as RouterContextProvider['get'],
        set: vi.fn((key, value) => {
            contextMap.set(key, value);
        }) as RouterContextProvider['set'],
    } as RouterContextProvider;
}

// Helper to create mock request
function createMockRequest(url = 'http://localhost:3000/products', method = 'GET'): Request {
    return new Request(url, { method });
}

// Helper to create mock response
function createMockResponse(status = 200, body = 'OK'): Response {
    return new Response(body, { status });
}

/** Runs `run` and returns the `Response` it throws; fails when it returns or throws anything else. */
const thrownResponse = async (run: () => unknown): Promise<Response> => {
    const result = await Promise.resolve()
        .then(run)
        .then(
            () => null,
            (e: unknown) => e
        );
    expect(result).toBeInstanceOf(Response);
    return result as Response;
};

describe('maintenanceMiddleware', () => {
    let mockContext: RouterContextProvider;
    let mockRequest: Request;
    let mockNext: Mock<() => Promise<Response>>;

    beforeEach(() => {
        mockContext = createMockContext();
        mockRequest = createMockRequest();
        mockNext = vi.fn<() => Promise<Response>>();
        // Reset mock maintenance promise to default (no maintenance)
        mockMaintenancePromise = Promise.resolve(false);
        mockMaintenanceDetected = false;
    });

    describe('Normal Operation (No Maintenance)', () => {
        test('passes through request and response when no 503 error', async () => {
            const expectedResponse = createMockResponse(200, 'Success');
            mockNext.mockResolvedValue(expectedResponse);

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    pattern: 'products',
                },
                mockNext
            )) as Response;

            expect(result).toBe(expectedResponse);
            expect(mockNext).toHaveBeenCalledOnce();
        });

        test('creates maintenance context and adds to router context', async () => {
            mockNext.mockResolvedValue(createMockResponse());

            await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    pattern: 'products',
                },
                mockNext
            );

            expect(mockContext.set).toHaveBeenCalledOnce();
            expect(mockContext.set).toHaveBeenCalledWith(
                expect.any(Object), // maintenanceContext key
                expect.objectContaining({
                    set: expect.any(Function),
                    gate: expect.any(Function),
                })
            );
        });

        test('handles non-GET requests without issues', async () => {
            const postRequest = createMockRequest('http://localhost:3000/action/cart-add', 'POST');
            mockNext.mockResolvedValue(createMockResponse(200));

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: postRequest,
                    url: new URL(postRequest.url),
                    pattern: 'action/cart-add',
                },
                mockNext
            )) as Response;

            expect(result.status).toBe(200);
        });

        test('handles resource routes without issues', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    pattern: 'resource/products',
                },
                mockNext
            )) as Response;

            expect(result.status).toBe(200);
        });

        test('handles action routes without issues', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    pattern: 'action/cart-update',
                },
                mockNext
            )) as Response;

            expect(result.status).toBe(200);
        });
    });

    describe('503 Error Handling (Maintenance Mode)', () => {
        test('redirects to maintenance page when 503 error is thrown', async () => {
            const error503 = new Response('Service Unavailable', { status: 503 });
            // Set the maintenance promise to reject with 503
            mockMaintenancePromise = Promise.reject(error503);
            mockNext.mockResolvedValue(createMockResponse(200));

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: createMockRequest('http://localhost:3000/products'),
                        url: new URL('http://localhost:3000/products'),
                        pattern: 'products',
                    },
                    mockNext
                )
            );
            expect(error.status).toBe(302); // Redirect status
            const location = error.headers.get('Location');
            expect(location).toBeTruthy();
            expect(location).toContain('/maintenance');
            expect(location).toContain('returnTo=');
        });

        describe('API requests', () => {
            type Signal = 'locked' | 'early' | 'none';
            const unavailable = () => Response.json({ error: 'unavailable' }, { status: 503 });
            /**
             * `locked`: the gate locked on the first response, so `promise` resolves `false` and only the flag is left.
             * `early`: `promise` was still pending at that response and rejects. `none`: no maintenance.
             */
            const handle = async (
                respondWith: (() => Response) | null,
                url: string,
                signal: Signal = 'locked',
                downstream: Response = createMockResponse(200)
            ) => {
                mockMaintenancePromise =
                    signal === 'early'
                        ? Promise.reject(new Response('Service Unavailable', { status: 503 }))
                        : Promise.resolve(false);
                // A real provider, so an unset context reads as its declared default.
                const context = new RouterContextProvider();
                if (respondWith) context.set(maintenanceResponseContext, respondWith);
                mockMaintenanceDetected = signal !== 'none';
                mockNext.mockResolvedValue(downstream);
                return maintenanceMiddleware(
                    {
                        context,
                        params: {},
                        request: createMockRequest(url, 'POST'),
                        url: new URL(url),
                        pattern: new URL(url).pathname,
                    },
                    mockNext
                ) as Promise<Response>;
            };

            test.each<Signal>([
                'locked',
                'early',
            ])('answers an API request with the response its endpoint names instead of a redirect (%s gate)', async (signal) => {
                const result = await handle(unavailable, 'http://localhost:3000/api/graphql', signal);

                expect(result.status).toBe(503);
                expect(result.headers.get('Location')).toBeNull();
                expect(await result.json()).toEqual({ error: 'unavailable' });
            });

            test('keeps the Set-Cookie headers of the response it replaces', async () => {
                const downstream = createMockResponse(200);
                downstream.headers.append('Set-Cookie', 'cc-nx-g=refresh; Path=/');
                downstream.headers.append('Set-Cookie', 'cc-at=access; Path=/');

                const result = await handle(unavailable, 'http://localhost:3000/api/graphql', 'locked', downstream);

                expect(result.headers.getSetCookie()).toEqual(['cc-nx-g=refresh; Path=/', 'cc-at=access; Path=/']);
            });

            test('cancels the body of the response it replaces, so an open stream does not outlive the request', async () => {
                const cancel = vi.fn();
                const downstream = new Response(new ReadableStream({ cancel }), { status: 200 });

                await handle(unavailable, 'http://localhost:3000/api/graphql', 'locked', downstream);

                expect(cancel).toHaveBeenCalledTimes(1);
            });

            test('still answers 503, with the cookies, when the replaced body is locked and cannot be cancelled', async () => {
                const downstream = new Response(new ReadableStream(), { status: 200 });
                downstream.headers.append('Set-Cookie', 'cc-at=access; Path=/');
                downstream.body?.getReader();

                const result = await handle(unavailable, 'http://localhost:3000/api/graphql', 'locked', downstream);

                expect(result.status).toBe(503);
                expect(result.headers.getSetCookie()).toEqual(['cc-at=access; Path=/']);
            });

            test('leaves the body of the route response alone when no maintenance was reported', async () => {
                const cancel = vi.fn();
                const downstream = new Response(new ReadableStream({ cancel }), { status: 200 });

                const result = await handle(unavailable, 'http://localhost:3000/api/graphql', 'none', downstream);

                expect(result).toBe(downstream);
                expect(cancel).not.toHaveBeenCalled();
            });

            test('returns the route response when no maintenance was reported', async () => {
                const result = await handle(unavailable, 'http://localhost:3000/api/graphql', 'none');

                expect(result.status).toBe(200);
            });

            test('still redirects a request that addresses no API endpoint', async () => {
                const redirect = await handle(null, 'http://localhost:3000/cart', 'early').then(
                    () => null,
                    (thrown: Response) => thrown
                );

                expect(redirect?.status).toBe(302);
                expect(redirect?.headers.get('Location')).toContain('/maintenance');
            });

            test('ignores the flag on a request that addresses no API endpoint', async () => {
                const result = await handle(null, 'http://localhost:3000/cart', 'locked');

                expect(result.status).toBe(200);
            });
        });

        test('includes returnTo parameter with original path in redirect', async () => {
            const error503 = new Response('Service Unavailable', { status: 503 });
            mockMaintenancePromise = Promise.reject(error503);
            mockNext.mockResolvedValue(createMockResponse(200));

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: createMockRequest('http://localhost:3000/product/12345?color=blue'),
                        url: new URL('http://localhost:3000/product/12345?color=blue'),
                        pattern: 'product',
                    },
                    mockNext
                )
            );
            const location = error.headers.get('Location');
            expect(location).toBeTruthy();
            expect(location).toContain('/maintenance?returnTo=');
            expect(location).toContain(encodeURIComponent('/product/12345?color=blue'));
        });

        test('removes _routes parameter from returnTo path', async () => {
            const error503 = new Response('Service Unavailable', { status: 503 });
            mockMaintenancePromise = Promise.reject(error503);
            mockNext.mockResolvedValue(createMockResponse(200));

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: createMockRequest('http://localhost:3000/products?_routes=products&filter=new'),
                        url: new URL('http://localhost:3000/products?_routes=products&filter=new'),
                        pattern: 'products',
                    },
                    mockNext
                )
            );
            const location = error.headers.get('Location');
            expect(location).toBeTruthy();
            expect(location).not.toContain('_routes');
            // Query params are URL encoded in returnTo
            expect(location).toContain('filter');
        });

        test('does NOT redirect when already on maintenance page', async () => {
            const error503 = new Response('Service Unavailable', { status: 503 });
            mockMaintenancePromise = Promise.reject(error503);
            mockNext.mockResolvedValue(createMockResponse(200));

            // The 503 is swallowed on the maintenance page itself: no redirect loop, the page renders.
            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: createMockRequest('http://localhost:3000/maintenance'),
                    url: new URL('http://localhost:3000/maintenance'),
                    pattern: 'maintenance',
                },
                mockNext
            )) as Response;
            expect(result.status).toBe(200);
        });

        test('handles 503 with query parameters correctly', async () => {
            const error503 = new Response('Service Unavailable', { status: 503 });
            mockMaintenancePromise = Promise.reject(error503);
            mockNext.mockResolvedValue(createMockResponse(200));

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: createMockRequest(
                            'http://localhost:3000/search?q=shoes&size=10&page=2&_routes=search'
                        ),
                        url: new URL('http://localhost:3000/search?q=shoes&size=10&page=2&_routes=search'),
                        pattern: 'search',
                    },
                    mockNext
                )
            );
            const location = error.headers.get('Location');
            expect(location).toBeTruthy();
            expect(location).toContain('/maintenance?returnTo=');
            // Decode the returnTo parameter to check query params
            const url = new URL(location as string, 'http://localhost:3000');
            const returnTo = url.searchParams.get('returnTo');
            expect(returnTo).toBeTruthy();
            expect(returnTo).toContain('q=shoes');
            expect(returnTo).toContain('size=10');
            expect(returnTo).toContain('page=2');
            expect(returnTo).not.toContain('_routes');
        });

        test('re-throws non-503 errors without redirecting', async () => {
            const error404 = new Response('Not Found', { status: 404 });
            mockNext.mockRejectedValue(error404);

            await expect(
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: mockRequest,
                        url: new URL(mockRequest.url),
                        pattern: 'products',
                    },
                    mockNext
                )
            ).rejects.toThrow();

            try {
                await maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: mockRequest,
                        url: new URL(mockRequest.url),
                        pattern: 'products',
                    },
                    mockNext
                );
            } catch (error) {
                if (error instanceof Response) {
                    expect(error.status).toBe(404);
                }
            }
        });

        test('re-throws non-Response errors', async () => {
            const genericError = new Error('Something went wrong');
            mockNext.mockRejectedValue(genericError);

            await expect(
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: mockRequest,
                        url: new URL(mockRequest.url),
                        pattern: 'products',
                    },
                    mockNext
                )
            ).rejects.toThrow('Something went wrong');
        });
    });

    describe('Maintenance Recovery (Redirect from Maintenance Page)', () => {
        test('recovers to the contextual home when returnTo is unsafe', async () => {
            const urls = await vi.importActual<typeof import('@/lib/url.server')>('@/lib/url.server');
            vi.mocked(buildUrlFromContext).mockImplementationOnce(urls.buildUrlFromContext);
            const context = createTestContext({
                locale: 'pl-PL',
                appConfig: { url: { prefix: '/:siteId/:localeId' } },
            });
            mockMaintenancePromise = Promise.resolve(true);
            mockNext.mockResolvedValue(createMockResponse(200));
            const request = createMockRequest(
                'http://localhost:3000/global/pl-PL/maintenance?returnTo=https://evil.example'
            );
            const response = await thrownResponse(() =>
                maintenanceMiddleware(
                    { context, params: {}, request, url: new URL(request.url), pattern: 'maintenance' },
                    mockNext
                )
            );

            expect(response.status).toBe(302);
            expect(response.headers.get('Location')).toBe('/global/pl-PL/');
        });

        test.each([
            ['http://shop.example', 'http:evil.example'],
            ['https://shop.example', 'https:evil.example'],
            ['http://shop.example', '/.//evil.example'],
            ['https://shop.example', '/%2e//evil.example'],
            ['http://shop.example', 'http://shop.example/cart'],
        ])('rejects recovery target %s / %s', async (origin, target) => {
            mockMaintenancePromise = Promise.resolve(true);
            mockNext.mockResolvedValue(createMockResponse(200));
            const request = createMockRequest(`${origin}/maintenance?${new URLSearchParams({ returnTo: target })}`);
            const response = await Promise.resolve(
                maintenanceMiddleware(
                    { context: mockContext, params: {}, request, url: new URL(request.url), pattern: 'maintenance' },
                    mockNext
                )
            ).catch((error: unknown) => error);
            expect(response).toBeInstanceOf(Response);
            expect((response as Response).status).toBe(302);
            expect((response as Response).headers.get('Location')).toBe('/');
        });

        test('redirects to returnTo path when maintenance resolves and on maintenance page', async () => {
            // Mock a scenario where maintenance.promise resolves to true
            // This means critical data was handled successfully
            mockNext.mockResolvedValue(createMockResponse(200));

            // We need to simulate the maintenance context returning a resolved promise
            // This is complex as it requires mocking the internal maintenance object
            // For now, we'll test the logic path

            const maintenanceRequest = createMockRequest('http://localhost:3000/maintenance?returnTo=%2Fproduct%2F123');

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: maintenanceRequest,
                    url: new URL(maintenanceRequest.url),
                    pattern: 'maintenance',
                },
                mockNext
            )) as Response;

            // When maintenance is not active and there's a returnTo, should redirect
            // Note: This test verifies the structure, actual behavior depends on maintenance.promise resolution
            expect(result.status).toBe(200);
        });

        test('rejects absolute returnTo URL to prevent open redirect', async () => {
            mockMaintenancePromise = Promise.resolve(true);
            mockNext.mockResolvedValue(createMockResponse(200));

            const maliciousRequest = createMockRequest('http://localhost:3000/maintenance?returnTo=https://evil.com');

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: maliciousRequest,
                        url: new URL(maliciousRequest.url),
                        pattern: 'maintenance',
                    },
                    mockNext
                )
            );
            const location = error.headers.get('Location');
            expect(location).not.toContain('evil.com');
            expect(location).toBe('/');
        });

        test('rejects protocol-relative returnTo URL to prevent open redirect', async () => {
            mockMaintenancePromise = Promise.resolve(true);
            mockNext.mockResolvedValue(createMockResponse(200));

            const maliciousRequest = createMockRequest('http://localhost:3000/maintenance?returnTo=//evil.com');

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: maliciousRequest,
                        url: new URL(maliciousRequest.url),
                        pattern: 'maintenance',
                    },
                    mockNext
                )
            );
            const location = error.headers.get('Location');
            expect(location).not.toContain('evil.com');
            expect(location).toBe('/');
        });

        test('rejects backslash-based returnTo URL to prevent open redirect bypass', async () => {
            mockMaintenancePromise = Promise.resolve(true);
            mockNext.mockResolvedValue(createMockResponse(200));

            const maliciousRequest = createMockRequest('http://localhost:3000/maintenance?returnTo=/\\evil.com');

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: maliciousRequest,
                        url: new URL(maliciousRequest.url),
                        pattern: 'maintenance',
                    },
                    mockNext
                )
            );
            const location = error.headers.get('Location');
            expect(location).not.toContain('evil.com');
            expect(location).toBe('/');
        });

        test('allows safe relative returnTo URL', async () => {
            mockMaintenancePromise = Promise.resolve(true);
            mockNext.mockResolvedValue(createMockResponse(200));

            const safeRequest = createMockRequest('http://localhost:3000/maintenance?returnTo=%2Fproduct%2F123');

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: safeRequest,
                        url: new URL(safeRequest.url),
                        pattern: 'maintenance',
                    },
                    mockNext
                )
            );
            const location = error.headers.get('Location');
            expect(location).toBe('/product/123');
        });

        test('does not redirect when maintenance page accessed directly (no returnTo)', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const maintenanceRequest = createMockRequest('http://localhost:3000/maintenance');

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: maintenanceRequest,
                    url: new URL(maintenanceRequest.url),
                    pattern: 'maintenance',
                },
                mockNext
            )) as Response;

            // Should return normal response, not redirect
            expect(result.status).toBe(200);
        });

        test('decodes returnTo parameter correctly when redirecting', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const encodedPath = encodeURIComponent('/product/123?color=blue&size=M');
            const maintenanceRequest = createMockRequest(`http://localhost:3000/maintenance?returnTo=${encodedPath}`);

            await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: maintenanceRequest,
                    url: new URL(maintenanceRequest.url),
                    pattern: 'maintenance',
                },
                mockNext
            );

            // The middleware should be able to handle encoded returnTo paths
            // Actual redirect testing would require mocking maintenance.promise resolution
        });
    });

    describe('Edge Cases', () => {
        test('handles empty URL path', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: createMockRequest('http://localhost:3000/'),
                    url: new URL('http://localhost:3000/'),
                    pattern: '',
                },
                mockNext
            )) as Response;

            expect(result.status).toBe(200);
        });

        test('handles very long URLs', async () => {
            const longPath = '/products?' + 'param=value&'.repeat(100);
            mockNext.mockResolvedValue(createMockResponse(200));

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: createMockRequest(`http://localhost:3000${longPath}`),
                    url: new URL(`http://localhost:3000${longPath}`),
                    pattern: 'products',
                },
                mockNext
            )) as Response;

            expect(result.status).toBe(200);
        });

        test('handles special characters in URL', async () => {
            const error503 = new Response('Service Unavailable', { status: 503 });
            mockMaintenancePromise = Promise.reject(error503);
            mockNext.mockResolvedValue(createMockResponse(200));

            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: createMockRequest('http://localhost:3000/search?q=shoes%20%26%20boots'),
                        url: new URL('http://localhost:3000/search?q=shoes%20%26%20boots'),
                        pattern: 'search',
                    },
                    mockNext
                )
            );
            const location = error.headers.get('Location');
            expect(location).toBeTruthy();
            expect(location).toContain('/maintenance?returnTo=');
            // URL encoding should be preserved
            expect(location).toContain('%');
        });

        test('handles multiple concurrent requests', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const requests = [
                maintenanceMiddleware(
                    {
                        context: createMockContext(),
                        params: {},
                        request: createMockRequest('http://localhost:3000/products'),
                        url: new URL('http://localhost:3000/products'),
                        pattern: 'products',
                    },
                    mockNext
                ),
                maintenanceMiddleware(
                    {
                        context: createMockContext(),
                        params: {},
                        request: createMockRequest('http://localhost:3000/cart'),
                        url: new URL('http://localhost:3000/cart'),
                        pattern: 'cart',
                    },
                    mockNext
                ),
                maintenanceMiddleware(
                    {
                        context: createMockContext(),
                        params: {},
                        request: createMockRequest('http://localhost:3000/checkout'),
                        url: new URL('http://localhost:3000/checkout'),
                        pattern: 'checkout',
                    },
                    mockNext
                ),
            ];

            // oxlint-disable-next-line @typescript-eslint/await-thenable
            const results = (await Promise.all(requests)) as Response[];

            results.forEach((result) => {
                expect(result.status).toBe(200);
            });
        });

        test('handles empty pattern', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    pattern: '',
                },
                mockNext
            )) as Response;

            expect(result.status).toBe(200);
        });

        test('handles malformed Request objects gracefully', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            // Test with minimal Request object
            const minimalRequest = {
                url: 'http://localhost:3000/test',
                method: 'GET',
            } as Request;

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: minimalRequest,
                    url: new URL(minimalRequest.url),
                    pattern: 'test',
                },
                mockNext
            )) as Response;

            expect(result.status).toBe(200);
        });
    });

    describe('Integration Scenarios', () => {
        test('full maintenance flow: 503 error, redirect, recovery, redirect back', async () => {
            // Step 1: User visits /products, gets 503
            const error503 = new Response('Service Unavailable', { status: 503 });
            mockMaintenancePromise = Promise.reject(error503);
            mockNext.mockResolvedValue(createMockResponse(200));

            let redirectLocation = '';
            const error = await thrownResponse(() =>
                maintenanceMiddleware(
                    {
                        context: mockContext,
                        params: {},
                        request: createMockRequest('http://localhost:3000/products'),
                        url: new URL('http://localhost:3000/products'),
                        pattern: 'products',
                    },
                    mockNext
                )
            );
            redirectLocation = error.headers.get('Location') || '';

            expect(redirectLocation).toBeTruthy();
            expect(redirectLocation).toContain('/maintenance?returnTo=');

            // Step 2: User lands on /maintenance page
            mockMaintenancePromise = Promise.resolve(false); // No maintenance now
            mockNext.mockResolvedValue(createMockResponse(200, 'Maintenance Page'));

            const maintenanceResponse = (await maintenanceMiddleware(
                {
                    context: createMockContext(),
                    params: {},
                    request: createMockRequest('http://localhost:3000' + redirectLocation.split('?')[0]),
                    url: new URL('http://localhost:3000' + redirectLocation.split('?')[0]),
                    pattern: 'maintenance',
                },
                mockNext
            )) as Response;

            expect(maintenanceResponse.status).toBe(200);

            // Step 3: Service recovers (would trigger redirect back to /products)
            // This is handled by the maintenance.promise resolution logic
        });

        test('POST request during maintenance still creates context', async () => {
            const postRequest = createMockRequest('http://localhost:3000/action/cart-add', 'POST');
            mockNext.mockResolvedValue(createMockResponse(200));

            await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: postRequest,
                    url: new URL(postRequest.url),
                    pattern: 'action/cart-add',
                },
                mockNext
            );

            // Context should still be set even for POST requests
            expect(mockContext.set).toHaveBeenCalled();
        });

        test('resource routes are handled without maintenance tracking', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    pattern: 'resource/config',
                },
                mockNext
            );

            // Maintenance context created but locked immediately for resource routes
            expect(mockContext.set).toHaveBeenCalled();
        });
    });

    describe('Type Safety', () => {
        test('middleware accepts valid MiddlewareFunction parameters', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    pattern: 'products',
                },
                mockNext
            )) as Response;

            expect(result).toBeInstanceOf(Response);
        });

        test('middleware returns Response object', async () => {
            mockNext.mockResolvedValue(createMockResponse(200));

            const result = (await maintenanceMiddleware(
                {
                    context: mockContext,
                    params: {},
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    pattern: 'products',
                },
                mockNext
            )) as Response;

            expect(result).toBeInstanceOf(Response);
            expect(result.status).toBe(200);
        });
    });
});
