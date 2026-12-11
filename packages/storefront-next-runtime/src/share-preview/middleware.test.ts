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
import { describe, expect, test, vi, beforeEach } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { createSharePreviewMiddleware, hasPreviewContext, SHARE_PREVIEW_QUERY_PARAM } from './middleware';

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
