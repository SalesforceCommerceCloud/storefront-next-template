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
import { forwardRef, memo, useCallback, useState } from 'react';
import ProductTileDisplay, { type ProductTileProps } from '@/components/product-tile/display';
import { DeferredWishlistButton } from '@/components/product-tile/deferred-wishlist-button';
import { QuickAddButton } from '@/components/product-tile/quick-add-button';
import { useWishlistLoader } from '@/providers/wishlist';
import { requiresSelectionFromHit } from '@/lib/product/quick-add-eligibility';
import { loader as loaders } from '@/components/product-tile/loaders';
import { Component } from '@/lib/decorators/component';
import { AttributeDefinition } from '@/lib/decorators/attribute-definition';
import { RegionDefinition } from '@/lib/decorators/region-definition';

/** Retail composition; the display entry point has no wishlist or basket operations. */
const ProductTile = memo(
    forwardRef<HTMLDivElement, ProductTileProps>((props, ref) => {
        const loadWishlist = useWishlistLoader();
        const [engaged, setEngaged] = useState(false);
        const handleIntent = useCallback(() => {
            void loadWishlist();
            setEngaged(true);
        }, [loadWishlist]);

        return (
            <ProductTileDisplay
                {...props}
                ref={ref}
                onIntent={handleIntent}
                renderWishlist={(product) => (
                    <DeferredWishlistButton
                        product={product}
                        surface="plp"
                        size="sm"
                        preload={engaged}
                        className="relative top-auto right-auto z-20 bg-muted hover:bg-background shadow-sm border-0"
                    />
                )}
                renderQuickAdd={({ product, quickAddFromHit, ...selection }) => (
                    <QuickAddButton
                        requiresSelection={
                            selection.variant === 'corner' ? requiresSelectionFromHit(product) : undefined
                        }
                        directAddPrice={
                            selection.variant === 'corner' && quickAddFromHit && typeof product.price === 'number'
                                ? product.price
                                : undefined
                        }
                        productId={product.productId ?? ''}
                        productName={product.productName ?? ''}
                        productSlug={product.slug}
                        preload={selection.variant === 'corner' ? engaged : undefined}
                        {...selection}
                    />
                )}
            />
        );
    })
);

ProductTile.displayName = 'ProductTile';
export { ProductTile };
export default ProductTile;
export type { ProductTileProps } from '@/components/product-tile/display';
// oxlint-disable-next-line react-refresh/only-export-components
export { ProductTileProvider, useProductTileContext } from '@/components/product-tile/display';
// oxlint-disable-next-line react-refresh/only-export-components
export const loader = loaders.server;

/* v8 ignore start - decorator functionality is tested separately */
@Component('productTile', {
    name: 'Product Tile',
    description: 'Configurable product tile with customizable styling for images, typography, and hover effects',
    group: 'Content',
})
@RegionDefinition([])
// oxlint-disable-next-line react/only-export-components -- Page Designer metadata is co-exported with its component
export class ProductTileMetadata {
    @AttributeDefinition({
        id: 'productId',
        name: 'Product',
        description: 'Select a product to render in this tile.',
        type: 'product',
    })
    productId?: string;
    @AttributeDefinition({
        id: 'objectFit',
        name: 'Image Object Fit',
        description: 'How the product image should fit within its container',
        type: 'enum',
        values: ['contain', 'cover', 'fill', 'none', 'scale-down'],
        defaultValue: 'contain',
    })
    objectFit?: string;
    @AttributeDefinition({
        id: 'borderRadius',
        name: 'Border Radius',
        description: 'Corner roundness of the tile card',
        type: 'enum',
        values: ['none', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', 'full'],
        defaultValue: 'xl',
    })
    borderRadius?: string;
    @AttributeDefinition({
        id: 'boxShadow',
        name: 'Box Shadow',
        description: 'Shadow effect for the tile card',
        type: 'enum',
        values: ['none', 'sm', 'md', 'lg', 'xl', '2xl'],
        defaultValue: 'sm',
    })
    boxShadow?: string;
    @AttributeDefinition({
        id: 'padding',
        name: 'Padding',
        description: 'Padding on all sides of the tile',
        type: 'enum',
        values: ['0', '2', '4', '6', '8'],
        defaultValue: '0',
    })
    padding?: string;
    @AttributeDefinition({
        id: 'margin',
        name: 'Margin',
        description: 'Margin on all sides of the tile',
        type: 'enum',
        values: ['0', '2', '4', '6', '8'],
        defaultValue: '0',
    })
    margin?: string;
    @AttributeDefinition({
        id: 'fontWeight',
        name: 'Font Weight',
        description: 'Weight of the product name text',
        type: 'enum',
        values: ['normal', 'medium', 'semibold', 'bold'],
        defaultValue: 'semibold',
    })
    fontWeight?: string;
    @AttributeDefinition({
        id: 'letterSpacing',
        name: 'Letter Spacing',
        description: 'Spacing between letters in product name',
        type: 'enum',
        values: ['tighter', 'tight', 'normal', 'wide', 'wider'],
        defaultValue: 'normal',
    })
    letterSpacing?: string;
    @AttributeDefinition({
        id: 'hoverEffect',
        name: 'Hover Effect',
        description: 'Interactive hover effect for the tile',
        type: 'enum',
        values: ['default', 'scale', 'shadow', 'lift'],
        defaultValue: 'default',
    })
    hoverEffect?: string;
}
/* v8 ignore stop */
