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
import { useState, type ReactElement } from 'react';
import { useStoreLocatorLayout } from '@/extensions/store-locator/context/layout';
import { useStoreMap } from '@/extensions/store-locator/context/store-map';
import { cn } from '@/lib/utils';

/**
 * Default content of the `sfcc.storeLocator.store.map` target.
 *
 * Renders the store's `image` URL (returned by Shopper Stores) as a static map
 * image. Renders nothing, and reserves no space, when the store has no image
 * or the image fails to load.
 *
 * The image is decorative (`alt=""`): it sits inside the label that names each
 * store's radio button, and the store's address is already in the adjacent text.
 * A descriptive alt would be read as part of every radio's name and description.
 *
 * The image is a direct child of the `StoreDetails` grid and places itself
 * (full width on mobile, aligned with the address column on desktop). A
 * replacement component rendered on the target is a grid child too, so it
 * should place itself the same way.
 *
 * Merchants replace this by registering their own component on the target and
 * reading the store with `useStoreMap()`.
 */
export default function StoreMapImage(): ReactElement | null {
    const store = useStoreMap();
    const { forceMobile } = useStoreLocatorLayout();
    const src = store?.image?.trim();
    // Remembers the last URL that failed, so a different URL gets a fresh attempt.
    const [failedSrc, setFailedSrc] = useState<string | null>(null);

    if (!store || !src || failedSrc === src) {
        return null;
    }

    return (
        <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setFailedSrc(src)}
            className={cn(
                'col-span-2 aspect-video w-full max-w-sm self-start rounded-md bg-muted object-cover',
                !forceMobile && 'md:col-span-2 md:col-start-2'
            )}
        />
    );
}
