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
import { getLogger, loggerContext } from './logger.server';
import { setLogLevel, type Logger } from './logger';
import { correlationContext } from '@/lib/correlation';

const mockConsoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});

describe('getLogger', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setLogLevel(undefined);
    });

    afterEach(() => {
        setLogLevel(undefined);
    });

    it('includes correlation ID from router context', () => {
        const mockContext = {
            get: vi.fn((ctx: unknown) => {
                if (ctx === correlationContext) return 'corr-abc-123';
                return undefined;
            }),
        } as any;

        const logger = getLogger(mockContext);
        logger.info('Session created');

        expect(mockConsoleLog).toHaveBeenCalledWith(
            'INFO Session created',
            JSON.stringify({ correlationId: 'corr-abc-123' })
        );
    });

    it('merges correlation ID with call-site metadata', () => {
        const mockContext = {
            get: vi.fn((ctx: unknown) => {
                if (ctx === correlationContext) return 'corr-xyz';
                return undefined;
            }),
        } as any;

        const logger = getLogger(mockContext);
        logger.info('Product loaded', { productId: 'prod-789' });

        expect(mockConsoleLog).toHaveBeenCalledWith(
            'INFO Product loaded',
            JSON.stringify({ correlationId: 'corr-xyz', productId: 'prod-789' })
        );
    });

    it('returns injected logger from loggerContext when present', () => {
        const infoSpy = vi.fn();
        const injectedLogger: Logger = {
            error: vi.fn(),
            warn: vi.fn(),
            info: infoSpy,
            debug: vi.fn(),
        };
        const mockContext = {
            get: vi.fn((ctx: unknown) => {
                if (ctx === loggerContext) return injectedLogger;
                return undefined;
            }),
        } as any;

        const logger = getLogger(mockContext);
        expect(logger).toBe(injectedLogger);

        logger.info('test');
        expect(infoSpy).toHaveBeenCalledWith('test');
        expect(mockConsoleLog).not.toHaveBeenCalled();
    });

    // SCAPI client context token logging is B2C only.
    it('applies level and correlation to runtime USID events', async () => {
        const { createClientContextTokenResolver } = await import('@/scapi');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        mockConsoleLog.mockClear();
        try {
            setLogLevel('warn');
            const context = { get: (key: unknown) => (key === correlationContext ? 'request-123' : undefined) } as any;
            const resolver = createClientContextTokenResolver({
                clientSecret: 'private-secret',
                siteId: 'site',
                logger: getLogger(context),
            });
            await resolver.resolve({
                enabled: true,
                hasShopperAccessToken: false,
                hasShopperRefreshToken: false,
                usidCookieValue: 'invalid-cookie',
                lifetimeSeconds: 3600,
            });
            expect(warn).not.toHaveBeenCalled();
            expect(mockConsoleLog).not.toHaveBeenCalled();
            expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private-secret|invalid-cookie/);
        } finally {
            warn.mockRestore();
        }
    });

    it('keeps each request correlation ID on CCT acquisition failures', async () => {
        const { createCommerceApiClients } = await import('@/scapi');
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            setLogLevel('error');
            const fetch = vi.fn(() => Promise.resolve(new Response('upstream-secret', { status: 503 })));
            const makeClient = (correlationId: string, clientId: string) => {
                const context = {
                    get: (key: unknown) => (key === correlationContext ? correlationId : undefined),
                } as any;
                return createCommerceApiClients({
                    baseUrl: 'https://test.example.com',
                    organizationId: 'test-org',
                    siteId: 'test-site',
                    clientId,
                    clientSecret: 'client-secret',
                    redirectUri: 'https://example.com/callback',
                    clientContextTokenEnabled: true,
                    getRequestAuth: () => Promise.resolve({ type: 'client-context-token', usid: 'test-usid' }),
                    authLogger: getLogger(context),
                    fetch,
                });
            };
            const first = makeClient('correlation-one', 'same-client');
            const second = makeClient('correlation-two', 'same-client');
            await Promise.allSettled([
                first.shopperProducts.getProduct({ params: { path: { id: 'one' } } }),
                second.shopperProducts.getProduct({ params: { path: { id: 'two' } } }),
            ]);
            expect(error).toHaveBeenCalledWith(
                'ERROR [CCT] acquisition failed',
                JSON.stringify({
                    correlationId: 'correlation-one',
                    reason: 'slas_request_failed',
                    status: 503,
                })
            );
            expect(error).toHaveBeenCalledWith(
                'ERROR [CCT] acquisition failed',
                JSON.stringify({
                    correlationId: 'correlation-two',
                    reason: 'slas_request_failed',
                    status: 503,
                })
            );
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(error.mock.calls)).not.toMatch(/client-secret|test-usid|upstream-secret/);
        } finally {
            error.mockRestore();
        }
    });

    it('works without correlation ID in context', () => {
        const mockContext = {
            get: vi.fn(() => undefined),
        } as any;

        const logger = getLogger(mockContext);
        logger.info('Product loaded');

        expect(mockConsoleLog).toHaveBeenCalledWith('INFO Product loaded');
    });
});
