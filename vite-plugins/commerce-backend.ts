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
import { existsSync, globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    parseCommerceBackend,
    stripBackendMarkers,
    type CommerceBackend,
} from '@salesforce/storefront-next-dev/commerce-backend';

/**
 * Generated projects record their fixed backend. Source templates select the backend
 * implemented by the active vertical until independent theme/backend combinations exist.
 * @env VERTICAL Optional source template, e.g. `b2b`; defaults to `fashion` (B2C).
 */
export function resolveCommerceBackend(packageRoot: string): CommerceBackend {
    const metadata = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')).storefrontNext ?? {};
    if (metadata.commerceBackend !== undefined) return parseCommerceBackend(metadata.commerceBackend);
    if (metadata.supportedCommerceBackends?.length === 1)
        return parseCommerceBackend(metadata.supportedCommerceBackends[0]);
    return existsSync(resolve(packageRoot, 'src/verticals')) && process.env.VERTICAL === 'b2b' ? 'b2b' : 'b2c';
}

/** Skip tests marked `@sfdc-backend-file` for the other backend before Vite loads them. */
export function excludedBackendTests(packageRoot: string): string[] {
    const backend = resolveCommerceBackend(packageRoot);
    return globSync('src/**/*.{test,spec}.{ts,tsx}', { cwd: packageRoot })
        .map((file) => file.replaceAll('\\', '/'))
        .filter((file) => {
            const source = readFileSync(resolve(packageRoot, file), 'utf8');
            return source.includes('@sfdc-backend-file') && stripBackendMarkers(source, backend, file) === null;
        });
}
