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
import { AttributeDefinition, Component, RegionDefinition } from '@/lib/decorators';
import type { Image } from '@/types';
import { PromotedBrandWithSuspense } from './shelf';

// oxlint-disable-next-line react-refresh/only-export-components
export { loader } from './loaders';
export type { BrandCreative } from './shelf';

export default PromotedBrandWithSuspense;

@Component('promotedBrand', {
    name: 'Promoted Brand',
    description:
        'A brand showcase shelf placed above the product grid on a category page. Place in the plpTopContent region of a Product Listing Page.',
    group: 'Layout',
})
@RegionDefinition([])
// oxlint-disable-next-line react/only-export-components -- oxlint flags the co-exported Page Designer metadata class; eslint-plugin-react-refresh does not
export class PromotedBrandMetadata {
    @AttributeDefinition({
        name: 'Brand Name',
        description: 'Brand display name shown above the product row (e.g. "Snapwell")',
        required: true,
    })
    brandName?: string;

    @AttributeDefinition({
        name: 'Tagline',
        description: 'Short brand slogan overlaid on the creative image (e.g. "Crunch, turned up.")',
    })
    tagline?: string;

    @AttributeDefinition({
        type: 'image',
        name: 'Brand Creative',
        description: 'Brand artwork for the shelf header. Recommended dimensions: 1640 × 1040 px.',
        required: true,
    })
    creativeImageUrl?: Image | string;

    @AttributeDefinition({
        name: 'Creative Alt Text',
        description:
            'Screen reader text for the brand creative link. Include brand name and offer (e.g. "Snapwell. Crunch, turned up. Shop now.").',
        required: true,
    })
    creativeAlt?: string;

    @AttributeDefinition({
        name: 'Creative Link',
        type: 'url',
        description:
            'URL for the creative banner link and "View all" CTA. Defaults to a search for the brand name when not set.',
    })
    creativeHref?: string;

    @AttributeDefinition({
        name: 'Brand Category',
        type: 'category',
        description: "The brand's catalog category — products are fetched from here.",
        required: true,
    })
    brandCategoryId?: string;

    @AttributeDefinition({
        name: 'Product Limit',
        type: 'integer',
        description: 'Maximum number of brand products to show in the shelf carousel.',
        defaultValue: 8,
    })
    limit?: number;
}

// oxlint-disable-next-line react-refresh/only-export-components
export { SkeletonFallback as fallback } from './shelf';
