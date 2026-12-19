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
import { type ReactElement, useEffect, useState } from 'react';
import type { Image } from '@/types';
import { useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
    Carousel,
    CarouselContent,
    CarouselItem,
    CarouselNext,
    CarouselPrevious,
    type CarouselApi,
} from '@/components/ui/carousel';
import { Link } from '@/components/link';
import { ProductTile } from '@/components/product-tile';
import DynamicImage from '@/components/dynamic-image';
import withSuspense from '@/components/with-suspense';
import { routes } from '@/route-paths';
import type { ShopperSearch } from '@/scapi';
import PromotedBrandSkeleton from './skeleton';

export interface BrandCreative {
    src: string;
    alt: string;
    href: string;
    brand: string;
    tagline?: string;
}

export function PromotedBrandShelf({
    creative,
    hits,
}: {
    creative: BrandCreative;
    hits: ShopperSearch.schemas['ProductSearchHit'][];
}): ReactElement | null {
    // Keys live in the `home` namespace alongside other home-page copy that verticals override;
    // `promotedBrand.*` has no home-page semantic — it's the least-surprise namespace for PD
    // components that appear across page types. Move to a dedicated namespace if one is added.
    const { t } = useTranslation('home');
    const [api, setApi] = useState<CarouselApi>();
    const [scrollable, setScrollable] = useState(false);

    useEffect(() => {
        if (!api) return;
        const update = () => setScrollable(api.canScrollNext() || api.canScrollPrev());
        update();
        api.on('reInit', update);
        api.on('resize', update);
        return () => {
            api.off('reInit', update);
            api.off('resize', update);
        };
    }, [api]);

    if (hits.length === 0) return null;

    return (
        <section
            aria-label={creative.brand}
            data-slot="promoted-brand"
            data-scrollable={scrollable || undefined}
            className="col-span-full mb-2 overflow-hidden rounded-ui border-ui border-border bg-background [--ui-border-width:1px] [--ui-radius:1rem]">
            <div className="flex flex-col lg:flex-row">
                <Link
                    to={creative.href}
                    aria-label={creative.alt}
                    className="relative aspect-[41/26] [--ui-radius:0px] lg:w-[45%] lg:shrink-0">
                    {/* alt="" — the link's aria-label is the accessible name; image is decorative here */}
                    <DynamicImage
                        src={creative.src}
                        alt=""
                        widths={{ base: '100vw', lg: '45vw' }}
                        priority="high"
                        className="h-full w-full"
                        imageProps={{
                            className: 'h-full w-full object-left',
                        }}
                    />
                    {creative.tagline && (
                        <div className="pointer-events-none absolute inset-y-0 left-0 w-3/4 bg-gradient-to-r from-black/60 to-transparent">
                            <div className="flex h-full flex-col justify-center p-5">
                                <p className="text-xs font-semibold tracking-wide text-white/90 drop-shadow-sm">
                                    {creative.brand}
                                </p>
                                <p className="text-3xl font-extrabold leading-tight text-white/90 drop-shadow">
                                    {creative.tagline}
                                </p>
                            </div>
                        </div>
                    )}
                    <div className="absolute right-3 bottom-3 rounded-full bg-background px-2.5 py-0.5 text-xs font-medium text-foreground">
                        {t('promotedBrand.promoted')}
                    </div>
                </Link>
                <Carousel
                    setApi={setApi}
                    opts={{ align: 'start', containScroll: 'trimSnaps' }}
                    aria-label={t('promotedBrand.shelfLabel', { brand: creative.brand })}
                    className="flex min-w-0 flex-1 flex-col gap-3 p-4">
                    <div className="flex items-start justify-between gap-3">
                        <div>
                            <p className="text-lg leading-tight font-extrabold text-foreground">{creative.brand}</p>
                            <p className="text-sm text-muted-foreground">{t('promotedBrand.promoted')}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                            <Link
                                to={creative.href}
                                className="text-sm font-extrabold text-foreground underline-offset-4 hover:underline">
                                {t('promotedBrand.viewAll')}
                            </Link>
                            {scrollable ? (
                                <div className="flex items-center gap-1">
                                    <CarouselPrevious className="static size-9 translate-x-0 translate-y-0" />
                                    <CarouselNext className="static size-9 translate-x-0 translate-y-0" />
                                </div>
                            ) : null}
                        </div>
                    </div>
                    <CarouselContent className="-ml-2 items-stretch">
                        {hits.map((hit) => (
                            <CarouselItem
                                key={hit.productId}
                                data-slot="promoted-brand-item"
                                className="basis-auto pl-2">
                                <div className="h-full w-40 [--color-product-media:var(--color-muted-hover)]">
                                    <ProductTile
                                        product={hit}
                                        variant="compact"
                                        className="h-full"
                                        quickAddPlacement="corner"
                                    />
                                </div>
                            </CarouselItem>
                        ))}
                    </CarouselContent>
                </Carousel>
            </div>
        </section>
    );
}

export function PromotedBrandWithData({
    brandName,
    tagline,
    creativeImageUrl,
    creativeAlt,
    creativeHref,
    brandCategoryId,
    data,
}: {
    brandName?: string;
    tagline?: string;
    creativeImageUrl?: Image | string;
    creativeAlt?: string;
    creativeHref?: string;
    brandCategoryId?: string;
    limit?: number;
    data?: ShopperSearch.schemas['ProductSearchResult'] | null;
}): ReactElement | null {
    const location = useLocation();
    const params = new URLSearchParams(location.search);
    const offset = Number(params.get('offset') ?? 0);
    const page = Number(params.get('page') ?? 0);

    const imageSrc = typeof creativeImageUrl === 'string' ? creativeImageUrl : creativeImageUrl?.url;

    if (!brandName || !imageSrc || !creativeAlt || !brandCategoryId || offset > 0 || page > 1) {
        return null;
    }

    const creative: BrandCreative = {
        brand: brandName,
        tagline,
        alt: creativeAlt,
        href: creativeHref || `${routes.search}?q=${encodeURIComponent(brandName)}`,
        src: imageSrc,
    };

    return <PromotedBrandShelf creative={creative} hits={data?.hits ?? []} />;
}

export function SkeletonFallback({
    brandName,
    creativeImageUrl,
    creativeAlt,
    brandCategoryId,
}: Parameters<typeof PromotedBrandWithData>[0]) {
    const location = useLocation();
    const params = new URLSearchParams(location.search);
    const offset = Number(params.get('offset') ?? 0);
    const page = Number(params.get('page') ?? 0);
    const imageSrc = typeof creativeImageUrl === 'string' ? creativeImageUrl : creativeImageUrl?.url;
    if (offset > 0 || page > 1 || !brandName || !imageSrc || !creativeAlt || !brandCategoryId) return null;
    return <PromotedBrandSkeleton />;
}

// oxlint-disable-next-line react-refresh/only-export-components
export const PromotedBrandWithSuspense = withSuspense(PromotedBrandWithData, {
    fallback: (props) => <SkeletonFallback {...props} />,
});
