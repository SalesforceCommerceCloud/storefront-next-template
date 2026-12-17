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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import type { ServerBuild } from 'react-router';
import type { ViteDevServer, DevEnvironment } from 'vite';

// Mock modules with factory functions
vi.mock('express', () => {
    const mockExpressApp = {
        disable: vi.fn().mockReturnThis(),
        set: vi.fn().mockReturnThis(),
        use: vi.fn().mockReturnThis(),
        get: vi.fn().mockReturnThis(),
        all: vi.fn().mockReturnThis(),
    };
    return {
        default: vi.fn(() => mockExpressApp),
    };
});

vi.mock('@react-router/express', () => ({
    createRequestHandler: vi.fn(),
}));

vi.mock('../utils/paths', () => ({
    getBundlePath: vi.fn(),
    getBasePath: vi.fn().mockReturnValue(''),
}));

vi.mock('./middleware/static', () => ({
    createStaticMiddleware: vi.fn(),
}));

vi.mock('./middleware/root-public-files', () => ({
    createRootPublicFilesMiddleware: vi.fn(),
}));

vi.mock('./middleware/compression', () => ({
    createCompressionMiddleware: vi.fn(),
}));

vi.mock('./middleware/logging', () => ({
    createLoggingMiddleware: vi.fn(),
}));

vi.mock('./middleware/host-header', () => ({
    createHostHeaderMiddleware: vi.fn(),
}));

vi.mock('./utils', () => ({
    patchReactRouterBuild: vi.fn(),
}));

vi.mock('./handlers/health-check', () => ({
    createHealthCheckHandler: vi.fn(() => vi.fn()),
    HEALTH_ENDPOINT_PATH: '/sfdc-health',
}));

vi.mock('vite', () => ({
    isRunnableDevEnvironment: vi.fn(),
}));

vi.mock('node:fs', () => ({
    existsSync: vi.fn(),
}));

vi.mock('./ts-import', () => ({
    importTypescript: vi.fn(),
}));

vi.mock('../config', () => ({
    loadRuntimeConfig: vi.fn().mockResolvedValue(undefined),
}));

// Import after mocks are set up
const { createServer } = await import('./index');
import type { ServerOptions } from './index';
const express = (await import('express')).default;
const { createRequestHandler } = await import('@react-router/express');
const { getBundlePath, getBasePath } = await import('../utils/paths');
const { createStaticMiddleware } = await import('./middleware/static');
const { createRootPublicFilesMiddleware } = await import('./middleware/root-public-files');
const { createCompressionMiddleware } = await import('./middleware/compression');
const { createLoggingMiddleware } = await import('./middleware/logging');
const { createHostHeaderMiddleware } = await import('./middleware/host-header');
const { patchReactRouterBuild } = await import('./utils');
const { isRunnableDevEnvironment } = await import('vite');
const { existsSync } = await import('node:fs');
const { importTypescript } = await import('./ts-import');

describe('server/index', () => {
    let mockExpressApp: {
        disable: ReturnType<typeof vi.fn>;
        set: ReturnType<typeof vi.fn>;
        use: ReturnType<typeof vi.fn>;
        get: ReturnType<typeof vi.fn>;
        all: ReturnType<typeof vi.fn>;
    };

    const mockBuild: ServerBuild = {
        assets: { version: '1', entry: { module: 'entry.js', imports: [] }, routes: {} },
        assetsBuildDirectory: '/build/client',
        basename: '/',
        entry: { module: {} },
        future: {},
        publicPath: '/',
        routes: {},
    } as unknown as ServerBuild;

    beforeEach(() => {
        vi.clearAllMocks();

        // Get the mock express app instance
        mockExpressApp = express() as unknown as typeof mockExpressApp;

        vi.mocked(getBundlePath).mockReturnValue('/bundles/test-bundle');
        vi.mocked(createStaticMiddleware).mockReturnValue(vi.fn() as any);
        vi.mocked(createRootPublicFilesMiddleware).mockReturnValue(null);
        vi.mocked(createCompressionMiddleware).mockReturnValue(vi.fn() as any);
        vi.mocked(createLoggingMiddleware).mockReturnValue(vi.fn() as any);
        vi.mocked(patchReactRouterBuild).mockReturnValue(mockBuild);
        vi.mocked(createHostHeaderMiddleware).mockReturnValue(vi.fn() as any);
        vi.mocked(createRequestHandler).mockReturnValue(vi.fn() as any);
        vi.mocked(existsSync).mockReturnValue(false);
        vi.mocked(importTypescript).mockResolvedValue({});

        // Reset process.env
        delete process.env.BUNDLE_ID;
    });

    describe('createServer', () => {
        describe('validation', () => {
            it.each(['preview', 'production'] as const)('starts %s without integrations', async (mode) => {
                await createServer({ mode, build: mockBuild });
                expect(mockExpressApp.use).not.toHaveBeenCalledWith('/mobify/proxy/api', expect.anything());
                expect(mockExpressApp.all).toHaveBeenCalled();
            });

            it("runs each integration's check against the environment before building the server", async () => {
                const validate = vi.fn();
                await createServer({ mode: 'production', build: mockBuild, integrations: [{ id: 'a', validate }] });
                expect(validate).toHaveBeenCalledWith({ env: process.env });
                expect(mockExpressApp.all).toHaveBeenCalled();
            });

            it('stops before building the server when an integration check fails', async () => {
                const validate = () => {
                    throw new Error('Missing X');
                };
                await expect(
                    createServer({ mode: 'production', build: mockBuild, integrations: [{ id: 'a', validate }] })
                ).rejects.toThrow('Missing X');
                expect(mockExpressApp.all).not.toHaveBeenCalled();
            });
            it('should throw error when development mode is missing vite instance', async () => {
                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                };

                await expect(() => createServer(options)).rejects.toThrow(
                    'Vite dev server instance is required for development mode'
                );
            });

            it('should throw error when preview mode is missing build', async () => {
                const options: ServerOptions = {
                    mode: 'preview',
                    projectDirectory: '/test/project',
                };

                await expect(() => createServer(options)).rejects.toThrow(
                    'React Router server build is required for preview/production mode'
                );
            });

            it('should throw error when production mode is missing build', async () => {
                const options: ServerOptions = {
                    mode: 'production',
                    projectDirectory: '/test/project',
                };

                await expect(() => createServer(options)).rejects.toThrow(
                    'React Router server build is required for preview/production mode'
                );
            });
        });

        describe('development mode', () => {
            it('should create server with all default development features', async () => {
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                };

                const app = await createServer(options);

                expect(app).toBe(mockExpressApp);
                expect(mockExpressApp.disable).toHaveBeenCalledWith('x-powered-by');
                expect(mockExpressApp.set).toHaveBeenCalledWith('trust proxy', true);
                expect(mockExpressApp.use).toHaveBeenCalledWith(mockVite.middlewares);
            });

            it('should apply host header middleware', async () => {
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const mockHostMiddleware = vi.fn() as any;
                vi.mocked(createHostHeaderMiddleware).mockReturnValue(mockHostMiddleware);

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                };

                await createServer(options);

                expect(vi.mocked(createHostHeaderMiddleware)).toHaveBeenCalled();
                expect(mockExpressApp.use).toHaveBeenCalledWith(mockHostMiddleware);
            });

            it('should apply logging middleware when enableLogging is true', async () => {
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const mockLoggingMiddleware = vi.fn() as any;
                vi.mocked(createLoggingMiddleware).mockReturnValue(mockLoggingMiddleware);

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                    enableLogging: true,
                };

                await createServer(options);

                expect(vi.mocked(createLoggingMiddleware)).toHaveBeenCalled();
                expect(mockExpressApp.use).toHaveBeenCalledWith(mockLoggingMiddleware);
            });

            it('should not apply logging middleware when enableLogging is false', async () => {
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                    enableLogging: false,
                };

                await createServer(options);

                expect(vi.mocked(createLoggingMiddleware)).not.toHaveBeenCalled();
            });

            it('should apply compression middleware when enableCompression is true', async () => {
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const mockCompressionMiddleware = vi.fn() as any;
                vi.mocked(createCompressionMiddleware).mockReturnValue(mockCompressionMiddleware);

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                    enableCompression: true,
                };

                await createServer(options);

                expect(vi.mocked(createCompressionMiddleware)).toHaveBeenCalled();
                expect(mockExpressApp.use).toHaveBeenCalledWith(mockCompressionMiddleware);
            });

            it.each(['development', 'preview'] as const)('should not mount a SCAPI proxy in %s', async (mode) => {
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const options: ServerOptions = {
                    mode,
                    projectDirectory: '/test/project',
                    vite: mockVite,
                    build: mockBuild,
                };

                await createServer(options);

                expect(mockExpressApp.use).not.toHaveBeenCalledWith('/mobify/proxy/api', expect.anything());
            });

            it('should register redirect middleware when base path is configured', async () => {
                vi.mocked(getBasePath).mockReturnValue('/shop');
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                };

                await createServer(options);

                // The redirect middleware is registered as a function via app.use
                const middlewareCalls = mockExpressApp.use.mock.calls;
                const redirectMiddleware = middlewareCalls.find(
                    (call: unknown[]) => typeof call[0] === 'function' && call[0].length === 3
                ) as [(...args: unknown[]) => void] | undefined;
                expect(redirectMiddleware).toBeDefined();

                // oxlint-disable-next-line @typescript-eslint/no-non-null-assertion
                const handler = redirectMiddleware![0];

                // Test the middleware behavior: non-prefixed path should redirect
                const mockReq = { path: '/category/womens', originalUrl: '/category/womens' };
                const mockRes = { redirect: vi.fn() };
                const mockNext = vi.fn();
                handler(mockReq, mockRes, mockNext);
                expect(mockRes.redirect).toHaveBeenCalledWith('/shop/category/womens');

                // Prefixed path should pass through
                mockRes.redirect.mockClear();
                mockNext.mockClear();
                const prefixedReq = { path: '/shop/category/womens', originalUrl: '/shop/category/womens' };
                handler(prefixedReq, mockRes, mockNext);
                expect(mockNext).toHaveBeenCalled();
                expect(mockRes.redirect).not.toHaveBeenCalled();

                // /mobify/ paths should pass through
                mockNext.mockClear();
                const mobifyReq = {
                    path: '/mobify/bundle/local/client/foo.js',
                    originalUrl: '/mobify/bundle/local/client/foo.js',
                };
                handler(mobifyReq, mockRes, mockNext);
                expect(mockNext).toHaveBeenCalled();

                vi.mocked(getBasePath).mockReturnValue('');
            });

            it('should load and apply custom middlewares from middleware-registry.ts if it exists', async () => {
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const mockCustomMiddleware = vi.fn();
                const mockRegistry = {
                    customMiddlewares: [{ handler: mockCustomMiddleware }],
                };

                // Mock existsSync to return true
                vi.mocked(existsSync).mockReturnValue(true);

                // Mock importTypescript to return the registry
                vi.mocked(importTypescript).mockResolvedValue(mockRegistry);

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                };

                await createServer(options);

                expect(vi.mocked(existsSync)).toHaveBeenCalledWith(expect.stringContaining('middleware-registry.ts'));
                expect(vi.mocked(importTypescript)).toHaveBeenCalledWith(
                    expect.stringContaining('middleware-registry.ts'),
                    expect.objectContaining({ projectDirectory: '/test/project' })
                );
                expect(mockExpressApp.use).toHaveBeenCalledWith(mockCustomMiddleware);
            });
        });

        describe('serve mode', () => {
            it('should create server with all default preview features', async () => {
                const options: ServerOptions = {
                    mode: 'preview',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                };

                const app = await createServer(options);

                expect(app).toBe(mockExpressApp);
                expect(mockExpressApp.disable).toHaveBeenCalledWith('x-powered-by');
                expect(mockExpressApp.set).toHaveBeenCalledWith('trust proxy', true);
                expect(vi.mocked(createLoggingMiddleware)).toHaveBeenCalled();
                expect(vi.mocked(createCompressionMiddleware)).toHaveBeenCalled();
                expect(vi.mocked(createStaticMiddleware)).toHaveBeenCalledWith('local', '/test/project');
            });

            it('should use BUNDLE_ID from environment', async () => {
                process.env.BUNDLE_ID = 'test-bundle-123';

                const options: ServerOptions = {
                    mode: 'preview',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                };

                await createServer(options);

                expect(vi.mocked(getBundlePath)).toHaveBeenCalledWith('test-bundle-123');
                expect(vi.mocked(createStaticMiddleware)).toHaveBeenCalledWith('test-bundle-123', '/test/project');
            });

            it('should default to process.cwd() when projectDirectory is not provided', async () => {
                const options: ServerOptions = {
                    mode: 'preview',
                    build: mockBuild,
                };

                await createServer(options);

                expect(vi.mocked(createStaticMiddleware)).toHaveBeenCalledWith('local', process.cwd());
            });

            it('should not apply static middleware when enableStaticServing is false', async () => {
                const options: ServerOptions = {
                    mode: 'preview',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                    enableStaticServing: false,
                };

                await createServer(options);

                expect(vi.mocked(createStaticMiddleware)).not.toHaveBeenCalled();
            });

            it('should apply asset url patching when enableAssetUrlPatching is true', async () => {
                const patchedBuild = { ...mockBuild };
                vi.mocked(patchReactRouterBuild).mockReturnValue(patchedBuild);

                const options: ServerOptions = {
                    mode: 'preview',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                    enableAssetUrlPatching: true,
                };

                await createServer(options);

                expect(vi.mocked(patchReactRouterBuild)).toHaveBeenCalledWith(mockBuild, 'local');
                expect(vi.mocked(createRequestHandler)).toHaveBeenCalledWith({
                    build: patchedBuild,
                    mode: process.env.NODE_ENV,
                });
            });
        });

        describe('root public files', () => {
            afterEach(() => {
                vi.mocked(getBasePath).mockReturnValue('');
            });

            it.each([
                'preview',
                'production',
            ] as const)('should register root public files before the base-path redirect and SSR catch-all in %s mode', async (mode) => {
                vi.mocked(getBasePath).mockReturnValue('/shop');
                const rootFiles = vi.fn();
                vi.mocked(createRootPublicFilesMiddleware).mockReturnValue(rootFiles as any);

                await createServer({ mode, projectDirectory: '/test/project', build: mockBuild });

                expect(vi.mocked(createRootPublicFilesMiddleware)).toHaveBeenCalledWith({
                    projectDirectory: '/test/project',
                    build: mockBuild,
                    basePath: '/shop',
                    warnIfMissing: mode === 'production',
                });
                const useCalls = mockExpressApp.use.mock.calls.map((call: unknown[]) => call[0]);
                const rootFilesIndex = useCalls.indexOf(rootFiles);
                const redirectIndex = useCalls.findIndex(
                    (fn: unknown, i: number) => i > rootFilesIndex && typeof fn === 'function' && fn.length === 3
                );
                expect(rootFilesIndex).toBeGreaterThan(-1);
                expect(redirectIndex).toBeGreaterThan(rootFilesIndex);
                expect(mockExpressApp.use.mock.invocationCallOrder[rootFilesIndex]).toBeLessThan(
                    mockExpressApp.all.mock.invocationCallOrder[0]
                );
            });

            it('should not register root public files in development mode', async () => {
                const mockVite = { middlewares: vi.fn(), environments: {} } as unknown as ViteDevServer;

                await createServer({ mode: 'development', projectDirectory: '/test/project', vite: mockVite });

                expect(vi.mocked(createRootPublicFilesMiddleware)).not.toHaveBeenCalled();
            });

            it('should not register root public files when enableRootPublicFiles is false', async () => {
                await createServer({
                    mode: 'production',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                    enableRootPublicFiles: false,
                });

                expect(vi.mocked(createRootPublicFilesMiddleware)).not.toHaveBeenCalled();
            });

            it('should skip registration when there are no root files to serve', async () => {
                vi.mocked(createRootPublicFilesMiddleware).mockReturnValue(null);

                await createServer({ mode: 'production', projectDirectory: '/test/project', build: mockBuild });

                expect(mockExpressApp.use).not.toHaveBeenCalledWith(null);
            });
        });

        describe('production mode', () => {
            it('should create server with minimal production features', async () => {
                const options: ServerOptions = {
                    mode: 'production',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                };

                const app = await createServer(options);

                expect(app).toBe(mockExpressApp);
                expect(mockExpressApp.disable).toHaveBeenCalledWith('x-powered-by');
                expect(mockExpressApp.set).toHaveBeenCalledWith('trust proxy', true);
                // Production mode has compression and logging enabled by default, but not static serving.
                expect(vi.mocked(createLoggingMiddleware)).toHaveBeenCalled();
                expect(vi.mocked(createCompressionMiddleware)).toHaveBeenCalled();
                expect(vi.mocked(createStaticMiddleware)).not.toHaveBeenCalled();
            });

            it('should respect explicit feature overrides in production mode', async () => {
                const mockLoggingMiddleware = vi.fn() as any;
                vi.mocked(createLoggingMiddleware).mockReturnValue(mockLoggingMiddleware);

                const options: ServerOptions = {
                    mode: 'production',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                    enableLogging: true,
                    enableCompression: true,
                };

                await createServer(options);

                expect(vi.mocked(createLoggingMiddleware)).toHaveBeenCalled();
                expect(vi.mocked(createCompressionMiddleware)).toHaveBeenCalled();
            });
        });

        describe('SSR handler', () => {
            it('should create SSR handler for all routes', async () => {
                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {},
                } as unknown as ViteDevServer;

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                };

                await createServer(options);

                expect(mockExpressApp.all).toHaveBeenCalledWith('*splat', expect.any(Function));
            });
        });
    });

    describe('createSSRHandler (via integration)', () => {
        describe('development mode handler', () => {
            it('should handle SSR requests in development mode', async () => {
                const mockDevBuild = { ...mockBuild };
                const mockRunner = {
                    import: vi.fn().mockResolvedValue(mockDevBuild),
                };
                const mockSSREnvironment = {
                    runner: mockRunner,
                } as unknown as DevEnvironment;

                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {
                        ssr: mockSSREnvironment,
                    },
                    ssrFixStacktrace: vi.fn(),
                } as unknown as ViteDevServer;

                vi.mocked(isRunnableDevEnvironment).mockReturnValue(true);

                const mockHandler = vi.fn() as any;
                vi.mocked(createRequestHandler).mockReturnValue(mockHandler);

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                };

                await createServer(options);

                // Get the SSR handler that was registered
                const ssrHandlerCall = mockExpressApp.all.mock.calls.find((call) => call[0] === '*splat');
                expect(ssrHandlerCall).toBeDefined();
                // oxlint-disable-next-line @typescript-eslint/no-non-null-assertion
                const ssrHandler = ssrHandlerCall![1];

                // Create mock request, response, next
                const mockReq = {} as Request;
                const mockRes = {} as Response;
                const mockNext = vi.fn() as NextFunction;

                // Execute the handler
                await ssrHandler(mockReq, mockRes, mockNext);

                expect(vi.mocked(isRunnableDevEnvironment)).toHaveBeenCalledWith(mockSSREnvironment);
                expect(mockRunner.import).toHaveBeenCalledWith('virtual:react-router/server-build');
                expect(vi.mocked(createRequestHandler)).toHaveBeenCalledWith({
                    build: mockDevBuild,
                    mode: process.env.NODE_ENV,
                });
                expect(mockHandler).toHaveBeenCalledWith(mockReq, mockRes, mockNext);
            });

            it('should handle non-runnable SSR environment', async () => {
                const mockSSREnvironment = {} as unknown as DevEnvironment;

                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {
                        ssr: mockSSREnvironment,
                    },
                    ssrFixStacktrace: vi.fn(),
                } as unknown as ViteDevServer;

                vi.mocked(isRunnableDevEnvironment).mockReturnValue(false);

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                };

                await createServer(options);

                // Get the SSR handler
                const ssrHandlerCall = mockExpressApp.all.mock.calls.find((call) => call[0] === '*splat');
                // oxlint-disable-next-line @typescript-eslint/no-non-null-assertion
                const ssrHandler = ssrHandlerCall![1];

                const mockReq = {} as Request;
                const mockRes = {} as Response;
                const mockNext = vi.fn() as NextFunction;

                await ssrHandler(mockReq, mockRes, mockNext);

                expect(mockNext).toHaveBeenCalledWith(
                    expect.objectContaining({
                        message: expect.stringContaining('SSR environment is not runnable'),
                    })
                );
            });

            it('should handle SSR errors with Vite error overlay', async () => {
                const mockError = new Error('SSR Error');
                const mockRunner = {
                    import: vi.fn().mockRejectedValue(mockError),
                };
                const mockSSREnvironment = {
                    runner: mockRunner,
                } as unknown as DevEnvironment;

                const mockVite = {
                    middlewares: vi.fn(),
                    environments: {
                        ssr: mockSSREnvironment,
                    },
                    ssrFixStacktrace: vi.fn(),
                } as unknown as ViteDevServer;

                vi.mocked(isRunnableDevEnvironment).mockReturnValue(true);

                const options: ServerOptions = {
                    mode: 'development',
                    projectDirectory: '/test/project',
                    vite: mockVite,
                };

                await createServer(options);

                const ssrHandlerCall = mockExpressApp.all.mock.calls.find((call) => call[0] === '*splat');
                // oxlint-disable-next-line @typescript-eslint/no-non-null-assertion
                const ssrHandler = ssrHandlerCall![1];

                const mockReq = {} as Request;
                const mockRes = {} as Response;
                const mockNext = vi.fn() as NextFunction;

                await ssrHandler(mockReq, mockRes, mockNext);

                // oxlint-disable-next-line @typescript-eslint/unbound-method
                expect(mockVite.ssrFixStacktrace).toHaveBeenCalledWith(mockError);
                expect(mockNext).toHaveBeenCalledWith(mockError);
            });
        });

        describe('serve/production mode handler', () => {
            it('should create request handler with build in preview mode', async () => {
                const mockHandler = vi.fn() as any;
                vi.mocked(createRequestHandler).mockReturnValue(mockHandler);

                const options: ServerOptions = {
                    mode: 'preview',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                };

                await createServer(options);

                expect(vi.mocked(createRequestHandler)).toHaveBeenCalledWith({
                    build: mockBuild,
                    mode: process.env.NODE_ENV,
                });

                const ssrHandlerCall = mockExpressApp.all.mock.calls.find((call) => call[0] === '*splat');
                // oxlint-disable-next-line @typescript-eslint/no-non-null-assertion
                expect(ssrHandlerCall![1]).toBe(mockHandler);
            });

            it('should create request handler with build in production mode', async () => {
                const mockHandler = vi.fn() as any;
                vi.mocked(createRequestHandler).mockReturnValue(mockHandler);

                const options: ServerOptions = {
                    mode: 'production',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                };

                await createServer(options);

                expect(vi.mocked(createRequestHandler)).toHaveBeenCalledWith({
                    build: mockBuild,
                    mode: 'production',
                });

                const ssrHandlerCall = mockExpressApp.all.mock.calls.find((call) => call[0] === '*splat');
                // oxlint-disable-next-line @typescript-eslint/no-non-null-assertion
                expect(ssrHandlerCall![1]).toBe(mockHandler);
            });

            describe('error sanitization with source maps', () => {
                const originalNodeOptions = process.env.NODE_OPTIONS;

                afterEach(() => {
                    if (originalNodeOptions === undefined) {
                        delete process.env.NODE_OPTIONS;
                    } else {
                        process.env.NODE_OPTIONS = originalNodeOptions;
                    }
                });

                it('keeps production mode (sanitized errors) when source maps are enabled', async () => {
                    process.env.NODE_OPTIONS = '--enable-source-maps';

                    await createServer({
                        mode: 'production',
                        projectDirectory: '/test/project',
                        build: mockBuild,
                    });

                    expect(vi.mocked(createRequestHandler)).toHaveBeenCalledWith({
                        build: mockBuild,
                        mode: 'production',
                    });
                });

                it('uses development mode in local preview when source maps are enabled', async () => {
                    process.env.NODE_OPTIONS = '--enable-source-maps';

                    await createServer({
                        mode: 'preview',
                        projectDirectory: '/test/project',
                        build: mockBuild,
                    });

                    expect(vi.mocked(createRequestHandler)).toHaveBeenCalledWith({
                        build: mockBuild,
                        mode: 'development',
                    });
                });
            });

            it('should use patched build when enableAssetUrlPatching is true', async () => {
                const patchedBuild = { ...mockBuild, patched: true };
                vi.mocked(patchReactRouterBuild).mockReturnValue(patchedBuild);

                const options: ServerOptions = {
                    mode: 'preview',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                    enableAssetUrlPatching: true,
                };

                await createServer(options);

                expect(vi.mocked(patchReactRouterBuild)).toHaveBeenCalledWith(mockBuild, 'local');
                expect(vi.mocked(createRequestHandler)).toHaveBeenCalledWith({
                    build: patchedBuild,
                    mode: process.env.NODE_ENV,
                });
            });

            it('should use original build when enableAssetUrlPatching is false', async () => {
                const options: ServerOptions = {
                    mode: 'preview',
                    projectDirectory: '/test/project',
                    build: mockBuild,
                    enableAssetUrlPatching: false,
                };

                await createServer(options);

                expect(vi.mocked(patchReactRouterBuild)).not.toHaveBeenCalled();
                expect(vi.mocked(createRequestHandler)).toHaveBeenCalledWith({
                    build: mockBuild,
                    mode: process.env.NODE_ENV,
                });
            });
        });
    });
});
