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
import type { LoaderFunctionArgs } from 'react-router';
import type { ShopperSearch, ShopperExperience } from '@/scapi';
import { siteContext, type SiteContext } from '@salesforce/storefront-next-runtime/site-context';
import { fetchCarouselProducts } from '@/components/product-carousel/loaders';

const pdLoader = (args: {
    componentData: unknown;
    context: LoaderFunctionArgs['context'];
}): Promise<ShopperSearch.schemas['ProductSearchResult'] | null> => {
    const comp = args.componentData as ShopperExperience.schemas['Component'];
    const { brandCategoryId, limit } = (comp.data ?? {}) as { brandCategoryId?: string; limit?: number };

    if (!brandCategoryId) {
        return Promise.resolve(null);
    }

    const { currency } = args.context.get(siteContext) as SiteContext;
    return fetchCarouselProducts(args.context, {
        categoryId: brandCategoryId,
        limit: limit ?? 8,
        currency: currency ?? undefined,
    });
};

export const loader = pdLoader;
