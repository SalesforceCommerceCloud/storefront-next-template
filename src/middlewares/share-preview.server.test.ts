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
import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';
import type { MiddlewareFunction, RouterContextProvider } from 'react-router';
import shopperContextMiddleware from './shopper-context.server';
import { createTestContext } from '@/lib/test-utils';
import { getAuth } from './auth.server';

const JWT_WITH_EXP = 'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE3NjE5NDI0MDB9.MOCK';

let capturedOptions: {
    applyPreviewContext: (ctx: Readonly<RouterContextProvider>, token: string) => Promise<void>;
};
vi.mock('@salesforce/storefront-next-runtime/share-preview', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@salesforce/storefront-next-runtime/share-preview')>();
    return {
        ...actual,
        createSharePreviewMiddleware: vi.fn((opts: typeof capturedOptions) => {
            capturedOptions = opts;
            const middleware: MiddlewareFunction<Response> = async (_args, next) => await next();
            return middleware;
        }),
    };
});

vi.mock('./auth.server', () => ({
    getAuth: vi.fn(),
}));

const mockUpdateShopperContext = vi.fn().mockResolvedValue({ setCookieHeaders: [] });
vi.mock('@/lib/shopper-context/server-utils.server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/shopper-context/server-utils.server')>();
    return {
        ...actual,
        updateShopperContext: (...args: unknown[]) => mockUpdateShopperContext(...args),
    };
});

const defaultMockConfig = {
    commerce: {
        api: {
            shortCode: 'testshort',
            organizationId: 'f_ecom_test',
            siteId: 'test-site',
            clientId: 'test-client',
            callback: '/callback',
        },
    },
    features: {
        shopperContext: {
            enabled: true,
        },
    },
};

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...(actual || {}),
        getConfig: vi.fn(() => defaultMockConfig),
    };
});

const mockLogger = vi.hoisted(() => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
}));
vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => mockLogger),
}));

const mockApplyPreviewContext = vi.fn();
vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: vi.fn(() => ({
        shopperExperience: { applyPreviewContext: mockApplyPreviewContext },
    })),
}));

type MiddlewareArgs = Parameters<MiddlewareFunction<Response>>[0];
type MiddlewareNext = Parameters<MiddlewareFunction<Response>>[1];

const createMiddlewareArgs = (request: Request, context: RouterContextProvider) =>
    ({ request, context, params: {}, pattern: '/', url: new URL(request.url) }) as MiddlewareArgs;

describe('share-preview template wiring', () => {
    let mockContext: RouterContextProvider;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockContext = createTestContext({ authSession: { usid: 'test-usid' } }) as RouterContextProvider;
        vi.mocked(getAuth).mockReturnValue({ usid: 'test-usid', accessToken: 'test-access-token' } as any);
        await import('./share-preview.server');
    });

    test('should pass applyPreviewContext that calls the wired SCAPI client', async () => {
        expect(capturedOptions).toBeDefined();
        mockApplyPreviewContext.mockResolvedValue({ data: undefined, response: new Response(null, { status: 204 }) });

        await capturedOptions.applyPreviewContext(mockContext, JWT_WITH_EXP);

        expect(mockApplyPreviewContext).toHaveBeenCalledWith({
            params: { query: { locale: undefined } },
            body: { token: JWT_WITH_EXP },
        });
    });
});

describe('shopper context middleware processes normally after share preview redirect', () => {
    let mockContext: RouterContextProvider;
    let mockNext: MiddlewareNext;
    const originalDeployTarget = process.env.DEPLOY_TARGET;

    beforeEach(() => {
        vi.clearAllMocks();
        delete process.env.DEPLOY_TARGET;
        mockContext = createTestContext({ authSession: { usid: 'test-usid' } }) as RouterContextProvider;
        mockNext = vi.fn().mockImplementation(() => Promise.resolve(new Response('test'))) as MiddlewareNext;
        vi.mocked(getAuth).mockReturnValue({ usid: 'test-usid', accessToken: 'test-access-token' } as any);
    });

    afterEach(() => {
        if (originalDeployTarget === undefined) {
            delete process.env.DEPLOY_TARGET;
        } else {
            process.env.DEPLOY_TARGET = originalDeployTarget;
        }
    });

    test('should process shopper context when sharePreviewApplied is not set', async () => {
        const request = new Request('https://example.com?src=email');

        await shopperContextMiddleware(
            createMiddlewareArgs(request, mockContext) as Parameters<typeof shopperContextMiddleware>[0],
            mockNext
        );

        expect(mockUpdateShopperContext).toHaveBeenCalledOnce();
    });
});
