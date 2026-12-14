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
import { resolve } from 'node:path';
import { normalizePath } from 'vite';

const shopperStateModules = new Set([
    'providers/auth.tsx',
    'providers/tracking-consent.tsx',
    'providers/correlation.tsx',
    'providers/passkey-registration.tsx',
    'providers/wishlist.ts',
    'providers/dynamic-image.tsx',
    'hooks/use-auth-fetcher.tsx',
    'lib/auth/context-binding.ts',
]);
const basketStateModules = new Set([
    'providers/basket.tsx',
    'providers/basket-item-state.tsx',
    'hooks/use-scapi-fetcher.ts',
    'hooks/use-scapi-fetcher-effect.ts',
    'lib/basket/cookie.ts',
    'lib/scapi/fetcher-registry.ts',
    'lib/scapi/resource-encoding.ts',
    'lib/scapi/resource-policy.ts',
    'lib/scapi/qualified-reads.ts',
    'extensions/store-locator/providers/context.ts',
    'extensions/store-locator/lib/stale-response.ts',
    'extensions/store-locator/lib/completed-change.ts',
]);

/** Keep canonical and flattened storefronts on the same client dependency boundaries. */
export function createClientManualChunks(projectDirectory: string, { inlineUi = false }: { inlineUi?: boolean } = {}) {
    const clientSourceDirectory = `${normalizePath(resolve(projectDirectory, 'src'))}/`;
    const imageGalleryDirectory = `${clientSourceDirectory}components/image-gallery/`;
    return (id: string): string | undefined => {
        if (id.startsWith(imageGalleryDirectory)) {
            return 'image-gallery';
        }
        // Small shared packages otherwise become dozens of separately compressed
        // requests. Keep their reusable primitives together across routes.
        const source = id.startsWith(clientSourceDirectory) ? id.slice(clientSourceDirectory.length) : undefined;
        if (source && shopperStateModules.has(source)) return 'shopper-state';
        if (source && basketStateModules.has(source)) return 'basket-state';
        if (id.includes('/node_modules/lucide-react/')) return 'icons';
        if (
            /\/node_modules\/@radix-ui\/react-(?:primitive|compose-refs|context|id|use-callback-ref|use-controllable-state|use-layout-effect|use-previous|use-rect|use-size|slot|arrow|direction|collection|focus-scope|portal|focus-guards|dismissable-layer|presence|visually-hidden|popper|use-escape-keydown|roving-focus)\//.test(
                id
            )
        )
            return 'ui-primitives';
        if (/\/node_modules\/@floating-ui\/(?:core|dom|react-dom|utils)\//.test(id)) return 'floating-ui';
        if (
            (inlineUi &&
                /^(?:components\/ui\/(?:button|badge|input|label|card|alert|skeleton|separator|textarea|native-select)\.tsx|lib\/utils\.ts)$/.test(
                    source ?? ''
                )) ||
            /\/storefront-ui\/src\/components\/ui\/(?:button|badge|input|label|card|alert|skeleton|separator|textarea|native-select)\.tsx$/.test(
                id
            ) ||
            id.endsWith('/storefront-ui/src/lib/utils.ts') ||
            /\/node_modules\/(?:clsx|tailwind-merge|class-variance-authority)\//.test(id)
        )
            return 'ui-controls';
    };
}
