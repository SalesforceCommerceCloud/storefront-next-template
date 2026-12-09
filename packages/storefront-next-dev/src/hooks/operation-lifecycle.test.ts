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
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGet, mockLoadAppConfig } = vi.hoisted(() => ({
    mockGet: vi.fn(),
    mockLoadAppConfig: vi.fn(),
}));

vi.mock('./slas-scope-requirements', async (importActual) => ({
    ...(await importActual<typeof import('./slas-scope-requirements')>()),
    loadAppConfig: mockLoadAppConfig,
}));

vi.mock('@salesforce/b2c-tooling-sdk', () => ({
    resolveAuthStrategy: vi.fn(() => 'mock-auth'),
}));

vi.mock('@salesforce/b2c-tooling-sdk/clients', () => ({
    createSlasClient: vi.fn(() => ({ GET: mockGet })),
}));

const SFNEXT_BASE_CARTRIDGE = 'app_storefrontnext_base';
const SFNEXT_NOTIFY_SCOPE = 'c_sfnext_notify';

const makeContext = (overrides?: object) => ({
    operationType: 'code:deploy',
    metadata: { cartridges: [SFNEXT_BASE_CARTRIDGE], clientId: 'test-client' },
    instance: { auth: { oauth: { clientId: 'oauth-id', clientSecret: 'oauth-secret' } } },
    ...overrides,
});

const makeResult = (success = true) => ({ success });

const callAfterOperation = async (ctx: object, result: object) => {
    const { default: hook } = await import('./operation-lifecycle.js');
    const self = { debug: vi.fn(), warn: vi.fn() };
    const providers = (await hook.call(self as never, {} as never)).providers;
    await providers[0].afterOperation(ctx as never, result as never);
    return self;
};

beforeEach(() => {
    vi.clearAllMocks();
    mockLoadAppConfig.mockResolvedValue(undefined);
    process.env.SFCC_SHORTCODE = 'kv7kzm78';
    process.env.SFCC_TENANT_ID = 'f_ecom_zzrf_001';
});

describe('operation-lifecycle hook', () => {
    describe('early-exit guards', () => {
        it('skips when operationType is not code:deploy', async () => {
            const self = await callAfterOperation(makeContext({ operationType: 'code:activate' }), makeResult());
            expect(mockGet).not.toHaveBeenCalled();
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('skips when result is not successful', async () => {
            await callAfterOperation(makeContext(), makeResult(false));
            expect(mockGet).not.toHaveBeenCalled();
        });

        it('skips when cartridges is not an array', async () => {
            await callAfterOperation(makeContext({ metadata: { cartridges: null, clientId: 'x' } }), makeResult());
            expect(mockGet).not.toHaveBeenCalled();
        });

        it('skips when app_storefrontnext_base is not in the cartridges list', async () => {
            await callAfterOperation(
                makeContext({ metadata: { cartridges: ['some_other_cartridge'], clientId: 'x' } }),
                makeResult()
            );
            expect(mockGet).not.toHaveBeenCalled();
        });

        it('recognises cartridges supplied as objects with a name property', async () => {
            mockGet.mockResolvedValue({ data: { scopes: [] } });
            const self = await callAfterOperation(
                makeContext({ metadata: { cartridges: [{ name: SFNEXT_BASE_CARTRIDGE }], clientId: 'test-client' } }),
                makeResult()
            );
            expect(mockGet).toHaveBeenCalled();
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('skips when SFCC_SHORTCODE is missing', async () => {
            delete process.env.SFCC_SHORTCODE;
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(mockGet).not.toHaveBeenCalled();
            expect(self.debug).toHaveBeenCalled();
        });

        it('skips when SFCC_TENANT_ID is missing', async () => {
            delete process.env.SFCC_TENANT_ID;
            await callAfterOperation(makeContext(), makeResult());
            expect(mockGet).not.toHaveBeenCalled();
        });

        it('skips when metadata.clientId is missing', async () => {
            await callAfterOperation(
                makeContext({ metadata: { cartridges: [SFNEXT_BASE_CARTRIDGE], clientId: undefined } }),
                makeResult()
            );
            expect(mockGet).not.toHaveBeenCalled();
        });

        it('skips when oauth clientSecret is missing', async () => {
            await callAfterOperation(
                makeContext({ instance: { auth: { oauth: { clientId: 'id', clientSecret: undefined } } } }),
                makeResult()
            );
            expect(mockGet).not.toHaveBeenCalled();
        });
    });

    describe('SLAS GET failure', () => {
        it('skips and debugs when SLAS GET returns an error', async () => {
            mockGet.mockResolvedValue({ error: { message: 'unauthorized' } });
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
            expect(self.debug).toHaveBeenCalled();
        });

        it('skips and debugs when SLAS GET throws', async () => {
            mockGet.mockRejectedValue(new Error('network error'));
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
            expect(self.debug).toHaveBeenCalledWith(expect.stringContaining('network error'));
        });
    });

    describe('scope check', () => {
        it('warns when scope is still present on the shopper client (array)', async () => {
            mockGet.mockResolvedValue({ data: { scopes: [SFNEXT_NOTIFY_SCOPE, 'other_scope'] } });
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).toHaveBeenCalledWith(expect.stringContaining('still registered on shopper client'));
        });

        it('does not warn when scope has been removed from the shopper client (array)', async () => {
            mockGet.mockResolvedValue({ data: { scopes: ['other_scope'] } });
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('warns when scope is still present on the shopper client (delimited string)', async () => {
            mockGet.mockResolvedValue({ data: { scopes: `other_scope|${SFNEXT_NOTIFY_SCOPE}` } });
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).toHaveBeenCalled();
        });

        it('does not warn when scope is absent from delimited string', async () => {
            mockGet.mockResolvedValue({ data: { scopes: 'other_scope|another_scope' } });
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('does not warn when scopes field is undefined', async () => {
            mockGet.mockResolvedValue({ data: { scopes: undefined } });
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
        });
    });

    describe('feature scope check', () => {
        const seoOn = { seoFallback: { sites: { RefArchGlobal: {} } } };

        it('warns with feature, scope and remediation when an enabled feature lacks its scope', async () => {
            mockGet.mockResolvedValue({ data: { scopes: ['other_scope'] } });
            mockLoadAppConfig.mockResolvedValue(seoOn);
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).toHaveBeenCalledTimes(1);
            const text = self.warn.mock.calls[0][0] as string;
            expect(text).toContain('sfcc.shopper-seo');
            expect(text).toContain('Shopper SEO URL-mapping fallback');
            expect(text).toContain('test-client');
            expect(text).toMatch(/Add sfcc\.shopper-seo/);
        });

        it('stays quiet when the enabled feature has its scope', async () => {
            mockGet.mockResolvedValue({ data: { scopes: ['sfcc.shopper-seo'] } });
            mockLoadAppConfig.mockResolvedValue(seoOn);
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('still warns when seoFallback.sites is empty, since Shopper SEO is always called', async () => {
            mockGet.mockResolvedValue({ data: { scopes: [] } });
            mockLoadAppConfig.mockResolvedValue({ seoFallback: { sites: {} } });
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).toHaveBeenCalledTimes(1);
            expect(self.warn.mock.calls[0][0]).toContain('sfcc.shopper-seo');
        });

        it('stays quiet when the project config.server.ts is not found', async () => {
            mockGet.mockResolvedValue({ data: { scopes: [] } });
            mockLoadAppConfig.mockResolvedValue(undefined);
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('stays quiet and does not throw when config.server.ts cannot be loaded', async () => {
            mockGet.mockResolvedValue({ data: { scopes: [] } });
            mockLoadAppConfig.mockRejectedValue(new Error('bad config'));
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
            expect(self.debug).toHaveBeenCalledWith(expect.stringContaining('bad config'));
        });

        it('still warns about c_sfnext_notify alongside a missing feature scope', async () => {
            mockGet.mockResolvedValue({ data: { scopes: [SFNEXT_NOTIFY_SCOPE] } });
            mockLoadAppConfig.mockResolvedValue(seoOn);
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).toHaveBeenCalledTimes(2);
        });

        it('reads pipe-delimited string scopes', async () => {
            mockGet.mockResolvedValue({ data: { scopes: 'sfcc.shopper-seo|other_scope' } });
            mockLoadAppConfig.mockResolvedValue(seoOn);
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('never loads the config when the SLAS GET fails', async () => {
            mockGet.mockRejectedValue(new Error('boom'));
            mockLoadAppConfig.mockResolvedValue(seoOn);
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(mockLoadAppConfig).not.toHaveBeenCalled();
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('never loads the config when the client ID is missing', async () => {
            mockLoadAppConfig.mockResolvedValue(seoOn);
            const self = await callAfterOperation(
                makeContext({ metadata: { cartridges: [SFNEXT_BASE_CARTRIDGE] } }),
                makeResult()
            );
            expect(mockLoadAppConfig).not.toHaveBeenCalled();
            expect(self.warn).not.toHaveBeenCalled();
        });

        it('skips without credentials, never loading the config', async () => {
            delete process.env.SFCC_SHORTCODE;
            mockLoadAppConfig.mockResolvedValue(seoOn);
            const self = await callAfterOperation(makeContext(), makeResult());
            expect(mockLoadAppConfig).not.toHaveBeenCalled();
            expect(self.warn).not.toHaveBeenCalled();
        });
    });
});
