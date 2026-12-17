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

// @vitest-environment node
import { describe, expect, test, vi, beforeEach } from 'vitest';
import { RouterContextProvider } from 'react-router';
import {
    createSharePreviewMiddleware,
    hasPreviewContext,
    isPreviewActive,
    getPreviewExpiry,
    serializePreviewCookie,
    serializeClearPreviewCookie,
    SHARE_PREVIEW_QUERY_PARAM,
    SHARE_PREVIEW_COOKIE_NAME,
} from './middleware';

const JWT_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE3NjE5NDI0MDB9.MOCK';

type MiddlewareArgs = Parameters<ReturnType<typeof createSharePreviewMiddleware>>[0];
type MiddlewareNext = Parameters<ReturnType<typeof createSharePreviewMiddleware>>[1];

function createMockContext(): RouterContextProvider {
    return new RouterContextProvider();
}

const createMiddlewareArgs = (request: Request, context: RouterContextProvider): MiddlewareArgs =>
    ({ request, context, params: {}, pattern: '/', url: new URL(request.url) }) as MiddlewareArgs;

describe('createSharePreviewMiddleware', () => {
    const mockLogger = { info: vi.fn(), warn: vi.fn() };
    const mockApplyPreviewContext = vi.fn();
    let mockNext: MiddlewareNext;
    let mockContext: RouterContextProvider;

    const middleware = createSharePreviewMiddleware({
        applyPreviewContext: mockApplyPreviewContext,
        getLogger: () => mockLogger,
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mockNext = vi.fn().mockResolvedValue(new Response('test')) as MiddlewareNext;
        mockContext = createMockContext();
        mockApplyPreviewContext.mockResolvedValue(undefined);
    });

    describe('guards', () => {
        test('should call next() when enabled is false', async () => {
            const disabledMiddleware = createSharePreviewMiddleware({
                enabled: false,
                applyPreviewContext: mockApplyPreviewContext,
                getLogger: () => mockLogger,
            });
            const url = `https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}`;

            const result = await disabledMiddleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockNext).toHaveBeenCalledOnce();
            expect(mockApplyPreviewContext).not.toHaveBeenCalled();
            expect((result as Response).status).toBe(200);
        });

        test('should call next() when enabled function returns false', async () => {
            const disabledMiddleware = createSharePreviewMiddleware({
                enabled: () => false,
                applyPreviewContext: mockApplyPreviewContext,
                getLogger: () => mockLogger,
            });
            const url = `https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}`;

            const result = await disabledMiddleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockNext).toHaveBeenCalledOnce();
            expect(mockApplyPreviewContext).not.toHaveBeenCalled();
            expect((result as Response).status).toBe(200);
        });

        test('should call next() when query param is missing', async () => {
            await middleware(
                createMiddlewareArgs(new Request('https://example.com/product/123'), mockContext),
                mockNext
            );

            expect(mockNext).toHaveBeenCalledOnce();
            expect(mockApplyPreviewContext).not.toHaveBeenCalled();
        });

        test('should redirect to strip empty previewContext param', async () => {
            const url = `https://example.com/product/123?${SHARE_PREVIEW_QUERY_PARAM}=&other=keep`;

            const result = await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockNext).not.toHaveBeenCalled();
            expect(mockApplyPreviewContext).not.toHaveBeenCalled();
            const response = result as Response;
            expect(response.status).toBe(302);
            expect(response.headers.get('Location')).toBe('https://example.com/product/123?other=keep');
        });

        test('should redirect to strip previewContext param with no value', async () => {
            const url = `https://example.com/product/123?${SHARE_PREVIEW_QUERY_PARAM}`;

            const result = await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockNext).not.toHaveBeenCalled();
            expect(mockApplyPreviewContext).not.toHaveBeenCalled();
            const response = result as Response;
            expect(response.status).toBe(302);
            expect(response.headers.get('Location')).toBe('https://example.com/product/123');
        });
    });

    describe('apply call', () => {
        test('should call applyPreviewContext with context and token', async () => {
            const url = `https://example.com/product/123?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}`;

            await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockApplyPreviewContext).toHaveBeenCalledOnce();
            expect(mockApplyPreviewContext).toHaveBeenCalledWith(mockContext, JWT_TOKEN);
        });

        test('should log success when apply succeeds', async () => {
            const url = `https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}`;

            await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockLogger.info).toHaveBeenCalledWith('SharePreview: applied successfully');
        });

        test('should log warning when apply throws', async () => {
            const error = new Error('API error');
            mockApplyPreviewContext.mockRejectedValueOnce(error);
            const url = `https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}`;

            await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockLogger.warn).toHaveBeenCalledWith(
                'SharePreview: apply failed, redirecting to strip invalid token',
                expect.objectContaining({ error: { message: 'API error', stack: expect.any(String) } })
            );
        });

        test('should redirect without previewContext param after successful apply', async () => {
            const url = `https://example.com/product/123?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}&other=keep`;

            const result = await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockNext).not.toHaveBeenCalled();
            const response = result as Response;
            expect(response.status).toBe(302);
            expect(response.headers.get('Location')).toBe('https://example.com/product/123?other=keep');
        });

        test('should redirect without previewContext param when apply throws', async () => {
            mockApplyPreviewContext.mockRejectedValueOnce(new Error('API error'));
            const url = `https://example.com/product/123?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}&other=keep`;

            const result = await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(mockNext).not.toHaveBeenCalled();
            const response = result as Response;
            expect(response.status).toBe(302);
            expect(response.headers.get('Location')).toBe('https://example.com/product/123?other=keep');
        });
    });

    describe('fallback logger', () => {
        test('should use console.warn when no logger is provided', async () => {
            const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const error = new Error('API error');
            mockApplyPreviewContext.mockRejectedValueOnce(error);
            const noLoggerMiddleware = createSharePreviewMiddleware({
                applyPreviewContext: mockApplyPreviewContext,
            });
            const url = `https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}`;

            await noLoggerMiddleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            expect(consoleSpy).toHaveBeenCalledWith(
                'SharePreview: apply failed, redirecting to strip invalid token',
                expect.objectContaining({ error: { message: 'API error', stack: expect.any(String) } })
            );
            consoleSpy.mockRestore();
        });
    });

    describe('preview cookie', () => {
        test('should set preview cookie on successful apply', async () => {
            const url = `https://example.com/product/123?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}`;

            const result = await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            const response = result as Response;
            expect(response.headers.get('Set-Cookie')).toBe(serializePreviewCookie(JWT_TOKEN));
        });

        test('should not set preview cookie when apply fails', async () => {
            mockApplyPreviewContext.mockRejectedValueOnce(new Error('API error'));
            const url = `https://example.com/product/123?${SHARE_PREVIEW_QUERY_PARAM}=${JWT_TOKEN}`;

            const result = await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            const response = result as Response;
            expect(response.headers.has('Set-Cookie')).toBe(false);
        });

        test('should not set preview cookie when stripping empty param', async () => {
            const url = `https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}=`;

            const result = await middleware(createMiddlewareArgs(new Request(url), mockContext), mockNext);

            const response = result as Response;
            expect(response.headers.has('Set-Cookie')).toBe(false);
        });
    });
});

describe('isPreviewActive', () => {
    function requestWithCookie(cookie?: string): Request {
        const request = new Request('https://example.com/');
        if (cookie) {
            request.headers.set('Cookie', cookie);
        }
        return request;
    }

    test('should return true when preview cookie is present', () => {
        expect(isPreviewActive(requestWithCookie(`${SHARE_PREVIEW_COOKIE_NAME}=1`))).toBe(true);
    });

    test('should return true when preview cookie is among other cookies', () => {
        expect(isPreviewActive(requestWithCookie(`other=val; ${SHARE_PREVIEW_COOKIE_NAME}=1; another=abc`))).toBe(true);
    });

    test('should return false when preview cookie is absent', () => {
        expect(isPreviewActive(requestWithCookie())).toBe(false);
    });

    test('should return false when only other cookies are present', () => {
        expect(isPreviewActive(requestWithCookie('session=abc; other=123'))).toBe(false);
    });
});

describe('serializePreviewCookie', () => {
    test('should return a session cookie when no token is provided', () => {
        const cookie = serializePreviewCookie();
        expect(cookie).toBe(`${SHARE_PREVIEW_COOKIE_NAME}=1; Path=/; SameSite=Lax; Secure`);
    });

    test('should store exp timestamp as cookie value and include Max-Age', () => {
        const futureExp = Math.floor(Date.now() / 1000) + 3600;
        const payload = btoa(JSON.stringify({ exp: futureExp }));
        const token = `eyJhbGciOiJIUzI1NiJ9.${payload}.MOCK`;
        const cookie = serializePreviewCookie(token);
        expect(cookie).toMatch(
            new RegExp(`${SHARE_PREVIEW_COOKIE_NAME}=${futureExp}; Path=/; SameSite=Lax; Secure; Max-Age=\\d+`)
        );
    });

    test('should fall back to value "1" when JWT has no exp claim', () => {
        const payload = btoa(JSON.stringify({ sub: 'test' }));
        const token = `eyJhbGciOiJIUzI1NiJ9.${payload}.MOCK`;
        const cookie = serializePreviewCookie(token);
        expect(cookie).toBe(`${SHARE_PREVIEW_COOKIE_NAME}=1; Path=/; SameSite=Lax; Secure`);
    });

    test('should set Max-Age=0 when JWT is already expired', () => {
        const pastExp = Math.floor(Date.now() / 1000) - 100;
        const payload = btoa(JSON.stringify({ exp: pastExp }));
        const token = `eyJhbGciOiJIUzI1NiJ9.${payload}.MOCK`;
        const cookie = serializePreviewCookie(token);
        expect(cookie).toContain('Max-Age=0');
    });
});

describe('serializeClearPreviewCookie', () => {
    test('should return a cookie with Max-Age=0', () => {
        const cookie = serializeClearPreviewCookie();
        expect(cookie).toBe(`${SHARE_PREVIEW_COOKIE_NAME}=; Path=/; SameSite=Lax; Secure; Max-Age=0`);
    });
});

describe('hasPreviewContext', () => {
    test('should return true when the query param is present', () => {
        const request = new Request(`https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}=token`);
        expect(hasPreviewContext(request)).toBe(true);
    });

    test('should return false when the query param is absent', () => {
        expect(hasPreviewContext(new Request('https://example.com/'))).toBe(false);
        expect(hasPreviewContext(new Request('https://example.com/?other=value'))).toBe(false);
    });

    test('should return false when the query param is empty', () => {
        expect(hasPreviewContext(new Request(`https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}=`))).toBe(false);
        expect(hasPreviewContext(new Request(`https://example.com/?${SHARE_PREVIEW_QUERY_PARAM}`))).toBe(false);
    });
});

describe('getPreviewExpiry', () => {
    test('should return the exp timestamp from the cookie value', () => {
        const exp = Math.floor(Date.now() / 1000) + 86400;
        const request = new Request('https://example.com/', {
            headers: { Cookie: `${SHARE_PREVIEW_COOKIE_NAME}=${exp}` },
        });
        expect(getPreviewExpiry(request)).toBe(exp);
    });

    test('should return undefined when cookie value is "1" (no exp)', () => {
        const request = new Request('https://example.com/', {
            headers: { Cookie: `${SHARE_PREVIEW_COOKIE_NAME}=1` },
        });
        expect(getPreviewExpiry(request)).toBe(1);
    });

    test('should return undefined when cookie is not present', () => {
        const request = new Request('https://example.com/');
        expect(getPreviewExpiry(request)).toBeUndefined();
    });

    test('should return undefined for non-numeric cookie value', () => {
        const request = new Request('https://example.com/', {
            headers: { Cookie: `${SHARE_PREVIEW_COOKIE_NAME}=abc` },
        });
        expect(getPreviewExpiry(request)).toBeUndefined();
    });

    test('should return undefined for empty cookie value', () => {
        const request = new Request('https://example.com/', {
            headers: { Cookie: `${SHARE_PREVIEW_COOKIE_NAME}=` },
        });
        expect(getPreviewExpiry(request)).toBeUndefined();
    });
});
