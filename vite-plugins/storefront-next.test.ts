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
// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { storefrontNextSdk, sdkPlugins, packageMetadata } = vi.hoisted(() => {
    const sentinels = [{ name: 'sdk-core' }, { name: 'sdk-registry' }];
    return {
        sdkPlugins: sentinels,
        storefrontNextSdk: vi.fn(() => sentinels),
        packageMetadata: { name: '@salesforce/template' },
    };
});

vi.mock('@salesforce/storefront-next-dev', () => ({ default: storefrontNextSdk }));
vi.mock('../package.json', () => ({ default: packageMetadata }));

// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { graphqlOperationsConfig } from './graphql-operations';
import { storefrontNext } from './storefront-next';

afterEach(() => {
    vi.unstubAllEnvs();
    storefrontNextSdk.mockClear();
    packageMetadata.name = '@salesforce/template';
});

describe('storefrontNext', () => {
    it('enables the embedded Page Designer preload manifest', () => {
        const plugins = storefrontNext().flat();
        for (const sdkPlugin of sdkPlugins) expect(plugins).toContain(sdkPlugin);
        expect(storefrontNextSdk).toHaveBeenCalledWith({
            readableChunkNames: false,
            staticRegistry: {
                componentPath: 'src/components',
                registryPath: 'src/lib/page-designer/static-registry.ts',
                preloadManifest: true,
            },
            // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            graphql: graphqlOperationsConfig(resolve(import.meta.dirname, '..')),
        });
    });

    it.each([
        'BUNDLES_SIZE_CHECK',
        'BUNDLES_SIZE_ANALYZE',
    ])('enables readable chunk names for %s', (environmentVariable) => {
        vi.stubEnv(environmentVariable, 'true');

        void storefrontNext();

        expect(storefrontNextSdk).toHaveBeenCalledWith(expect.objectContaining({ readableChunkNames: true }));
    });
});
