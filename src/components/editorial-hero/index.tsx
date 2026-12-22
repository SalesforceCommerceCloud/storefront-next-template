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
import type { ReactElement } from 'react';
import { cn } from '@/lib/utils';
import { Link } from '@/components/link';
import { DynamicImage } from '@/components/dynamic-image';
import { Button } from '@/components/ui/button';
import { Component } from '@/lib/decorators/component';
import { AttributeDefinition } from '@/lib/decorators/attribute-definition';
import { RegionDefinition } from '@/lib/decorators/region-definition';
import { usePageDesignerMode } from '@salesforce/storefront-next-runtime/design/react/core';
import { type Image } from '@/types';

interface TileProps {
    image?: Image;
    label?: string;
    href?: string;
}

interface EditorialHeroProps {
    backgroundColor?: string;
    headline?: string;
    description?: string;
    notice?: string;
    primaryCtaLabel?: string;
    primaryCtaHref?: string;
    secondaryCtaLabel?: string;
    secondaryCtaHref?: string;
    imageSrc?: Image;
    imageAlt?: string;
    tile1Image?: Image;
    tile1Label?: string;
    tile1Href?: string;
    tile2Image?: Image;
    tile2Label?: string;
    tile2Href?: string;
    tile3Image?: Image;
    tile3Label?: string;
    tile3Href?: string;
    tile4Image?: Image;
    tile4Label?: string;
    tile4Href?: string;
}

export function EditorialHero({
    backgroundColor,
    headline,
    description,
    notice,
    primaryCtaLabel,
    primaryCtaHref,
    secondaryCtaLabel,
    secondaryCtaHref,
    imageSrc,
    imageAlt,
    tile1Image,
    tile1Label,
    tile1Href,
    tile2Image,
    tile2Label,
    tile2Href,
    tile3Image,
    tile3Label,
    tile3Href,
    tile4Image,
    tile4Label,
    tile4Href,
}: EditorialHeroProps): ReactElement | null {
    const { isDesignMode } = usePageDesignerMode();

    if (!headline && !imageSrc?.url) {
        if (isDesignMode) {
            return (
                <div className="w-full border-2 border-dashed border-muted-foreground/30 bg-muted/30 py-16 text-center text-sm text-muted-foreground">
                    Editorial Hero — configure in Page Designer
                </div>
            );
        }
        return null;
    }

    const tiles: Required<TileProps>[] = (
        [
            { image: tile1Image, label: tile1Label, href: tile1Href },
            { image: tile2Image, label: tile2Label, href: tile2Href },
            { image: tile3Image, label: tile3Label, href: tile3Href },
            { image: tile4Image, label: tile4Label, href: tile4Href },
        ] satisfies TileProps[]
    ).filter((t): t is Required<TileProps> => t.image?.url != null && !!t.label?.trim() && !!t.href?.trim());

    const focalPoint = imageSrc?.focalPoint;
    const focalX = focalPoint?.x != null ? `${Number(focalPoint.x) * 100}%` : '50%';
    const focalY = focalPoint?.y != null ? `${Number(focalPoint.y) * 100}%` : '50%';

    return (
        <div style={backgroundColor ? { backgroundColor } : undefined} className="w-full bg-primary">
            <div className="section-container py-10 lg:py-12">
                <div className="flex flex-col-reverse lg:flex-row lg:items-center gap-8 lg:gap-12">
                    <div className="flex-1">
                        {headline && (
                            <h2 className="text-4xl md:text-5xl lg:text-6xl font-bold leading-none tracking-tight text-primary-foreground mb-4">
                                {headline}
                            </h2>
                        )}
                        {description && (
                            <p className="text-base md:text-lg text-primary-foreground mb-4">{description}</p>
                        )}
                        {notice && <p className="text-sm font-bold text-primary-foreground mb-6">{notice}</p>}
                        <div className="flex flex-wrap items-center gap-4">
                            {primaryCtaLabel && primaryCtaHref?.trim() && (
                                <Button asChild>
                                    <Link to={primaryCtaHref}>{primaryCtaLabel}</Link>
                                </Button>
                            )}
                            {secondaryCtaLabel && secondaryCtaHref?.trim() && (
                                <Link
                                    to={secondaryCtaHref}
                                    className="text-primary-foreground underline underline-offset-4 text-sm font-medium hover:opacity-80 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                                    {secondaryCtaLabel}
                                </Link>
                            )}
                        </div>
                    </div>

                    {imageSrc?.url && (
                        <div className="lg:w-[45%] lg:flex-shrink-0">
                            <div className="relative aspect-[4/3] w-full overflow-hidden rounded-ui">
                                <DynamicImage
                                    src={imageSrc.url}
                                    alt={imageAlt ?? ''}
                                    priority="high"
                                    widths={['100vw', '100vw', '45vw']}
                                    className="absolute inset-0 w-full h-full"
                                    imageProps={{
                                        className: 'w-full h-full object-cover',
                                        style: { objectPosition: `${focalX} ${focalY}` },
                                    }}
                                />
                            </div>
                        </div>
                    )}
                </div>

                {tiles.length > 0 && (
                    <ul role="list" className="mt-8 grid grid-cols-2 sm:grid-cols-4 gap-4">
                        {tiles.map((tile) => (
                            <li key={`${tile.label}-${tile.href}`}>
                                <Link
                                    to={tile.href}
                                    className={cn(
                                        'group flex flex-col overflow-hidden rounded-ui',
                                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
                                    )}>
                                    <div className="relative aspect-[4/3] overflow-hidden">
                                        <DynamicImage
                                            src={tile.image.url}
                                            alt=""
                                            widths={['50vw', '25vw']}
                                            className="absolute inset-0 w-full h-full"
                                            imageProps={{
                                                className:
                                                    'w-full h-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-105',
                                            }}
                                        />
                                    </div>
                                    <p className="mt-2 text-sm font-medium text-primary-foreground">{tile.label}</p>
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}

export default EditorialHero;

/* v8 ignore start - do not test decorators in unit tests, decorator functionality is tested separately */
@Component('editorialHero', {
    name: 'Editorial Hero',
    description:
        'Full-bleed editorial hero with headline, description, optional callout notice, primary and secondary CTAs, a hero image, and up to 4 subcategory quick-link tiles. Place in the plpTopFullWidth region of a category PLP page.',
    group: 'Layout',
})
@RegionDefinition([])
// oxlint-disable-next-line react/only-export-components -- Page Designer metadata class must be co-located with the component it describes
export class EditorialHeroMetadata {
    @AttributeDefinition({
        name: 'Background Color',
        description: 'CSS color value for the full-bleed background, e.g. #1a3d1a',
    })
    backgroundColor?: string;

    @AttributeDefinition({ description: 'Primary heading displayed prominently on the left.' })
    headline?: string;

    @AttributeDefinition({ type: 'text', description: 'Body text displayed below the headline.' })
    description?: string;

    @AttributeDefinition({ name: 'Notice', description: 'Optional bold callout line, e.g. a delivery cutoff message.' })
    notice?: string;

    @AttributeDefinition({ name: 'Primary CTA Label', description: 'Label for the primary filled button.' })
    primaryCtaLabel?: string;

    @AttributeDefinition({ name: 'Primary CTA Link', type: 'url', description: 'URL for the primary CTA button.' })
    primaryCtaHref?: string;

    @AttributeDefinition({ name: 'Secondary CTA Label', description: 'Label for the secondary text link.' })
    secondaryCtaLabel?: string;

    @AttributeDefinition({ name: 'Secondary CTA Link', type: 'url', description: 'URL for the secondary CTA link.' })
    secondaryCtaHref?: string;

    @AttributeDefinition({ type: 'image', name: 'Hero Image', description: 'Hero image displayed on the right panel.' })
    imageSrc?: Image;

    @AttributeDefinition({ name: 'Hero Image Alt', description: 'Accessible alt text for the hero image.' })
    imageAlt?: string;

    @AttributeDefinition({ type: 'image', name: 'Tile 1 Image', description: 'Image for subcategory tile 1.' })
    tile1Image?: Image;

    @AttributeDefinition({ name: 'Tile 1 Label', description: 'Label for subcategory tile 1.' })
    tile1Label?: string;

    @AttributeDefinition({ name: 'Tile 1 Link', type: 'url', description: 'URL for subcategory tile 1.' })
    tile1Href?: string;

    @AttributeDefinition({ type: 'image', name: 'Tile 2 Image', description: 'Image for subcategory tile 2.' })
    tile2Image?: Image;

    @AttributeDefinition({ name: 'Tile 2 Label', description: 'Label for subcategory tile 2.' })
    tile2Label?: string;

    @AttributeDefinition({ name: 'Tile 2 Link', type: 'url', description: 'URL for subcategory tile 2.' })
    tile2Href?: string;

    @AttributeDefinition({ type: 'image', name: 'Tile 3 Image', description: 'Image for subcategory tile 3.' })
    tile3Image?: Image;

    @AttributeDefinition({ name: 'Tile 3 Label', description: 'Label for subcategory tile 3.' })
    tile3Label?: string;

    @AttributeDefinition({ name: 'Tile 3 Link', type: 'url', description: 'URL for subcategory tile 3.' })
    tile3Href?: string;

    @AttributeDefinition({ type: 'image', name: 'Tile 4 Image', description: 'Image for subcategory tile 4.' })
    tile4Image?: Image;

    @AttributeDefinition({ name: 'Tile 4 Label', description: 'Label for subcategory tile 4.' })
    tile4Label?: string;

    @AttributeDefinition({ name: 'Tile 4 Link', type: 'url', description: 'URL for subcategory tile 4.' })
    tile4Href?: string;
}
/* v8 ignore stop */
