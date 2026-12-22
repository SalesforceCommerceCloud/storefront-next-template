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
import { perEnvironmentPlugin, type Plugin } from 'vite';

/** Reject client bundles that include the SDK's server-only shopper identity signing code. */
export function serverOnlyAuthGuard(): Plugin {
    return perEnvironmentPlugin('template:server-only-auth-guard', (env) => {
        if (env.name !== 'client') return;

        return {
            name: 'template:server-only-auth-guard',
            generateBundle(_options, bundle) {
                for (const [fileName, asset] of Object.entries(bundle)) {
                    if (
                        asset.type === 'chunk' &&
                        (asset.code.includes('Shopper identity signing is server-only') ||
                            asset.code.includes('sfnext:session-key') ||
                            asset.code.includes('sfnext:usid'))
                    ) {
                        this.error(`Client chunk "${fileName}" includes server-only shopper identity code.`);
                    }
                }
            },
        };
    });
}
