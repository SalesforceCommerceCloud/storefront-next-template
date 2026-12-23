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

import type { GridLayoutConfig } from '@/types/config';

/**
 * Pure helpers that turn the optional `app.pages.category.grid` config block into grid classes, image widths,
 * critical count and skeleton budget. Undefined config reproduces the legacy 2/3/4-column output exactly.
 *
 * Tailwind cannot generate classes at runtime, so every class is a literal in the lookup tables below.
 */

export type { GridLayoutConfig };

type Breakpoint = keyof NonNullable<GridLayoutConfig['columns']>;

const BREAKPOINTS: Breakpoint[] = ['base', 'sm', 'md', 'lg', 'xl', '2xl'];
const DEFAULT_COLUMNS: Record<Breakpoint, number> = { base: 2, sm: 3, md: 4, lg: 4, xl: 4, '2xl': 4 };
const LEGACY_GRID_CLASSES = 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4';
const MAX_COLUMNS = 8;

// Literal classes so Tailwind's scanner emits them.
const COLUMN_CLASSES: Record<Breakpoint, Record<number, string>> = {
    base: {
        1: 'grid-cols-1',
        2: 'grid-cols-2',
        3: 'grid-cols-3',
        4: 'grid-cols-4',
        5: 'grid-cols-5',
        6: 'grid-cols-6',
        7: 'grid-cols-7',
        8: 'grid-cols-8',
    },
    sm: {
        1: 'sm:grid-cols-1',
        2: 'sm:grid-cols-2',
        3: 'sm:grid-cols-3',
        4: 'sm:grid-cols-4',
        5: 'sm:grid-cols-5',
        6: 'sm:grid-cols-6',
        7: 'sm:grid-cols-7',
        8: 'sm:grid-cols-8',
    },
    md: {
        1: 'md:grid-cols-1',
        2: 'md:grid-cols-2',
        3: 'md:grid-cols-3',
        4: 'md:grid-cols-4',
        5: 'md:grid-cols-5',
        6: 'md:grid-cols-6',
        7: 'md:grid-cols-7',
        8: 'md:grid-cols-8',
    },
    lg: {
        1: 'lg:grid-cols-1',
        2: 'lg:grid-cols-2',
        3: 'lg:grid-cols-3',
        4: 'lg:grid-cols-4',
        5: 'lg:grid-cols-5',
        6: 'lg:grid-cols-6',
        7: 'lg:grid-cols-7',
        8: 'lg:grid-cols-8',
    },
    xl: {
        1: 'xl:grid-cols-1',
        2: 'xl:grid-cols-2',
        3: 'xl:grid-cols-3',
        4: 'xl:grid-cols-4',
        5: 'xl:grid-cols-5',
        6: 'xl:grid-cols-6',
        7: 'xl:grid-cols-7',
        8: 'xl:grid-cols-8',
    },
    '2xl': {
        1: '2xl:grid-cols-1',
        2: '2xl:grid-cols-2',
        3: '2xl:grid-cols-3',
        4: '2xl:grid-cols-4',
        5: '2xl:grid-cols-5',
        6: '2xl:grid-cols-6',
        7: '2xl:grid-cols-7',
        8: '2xl:grid-cols-8',
    },
};

// Legacy `sizes` widths, kept verbatim so default output is unchanged.
const LEGACY_WIDTHS_WITH_PANEL = ['40vw', '25vw', '18vw', '14vw', '16vw', '16vw'];
const LEGACY_WIDTHS_WITHOUT_PANEL = ['40vw', '25vw', '18vw', '18vw', '20vw', '20vw'];

// Approximate usable share of the viewport for the grid per breakpoint (padding/gaps) and the panel allowance.
const VIEWPORT_SHARE = 90;
const PANEL_SHARE_REDUCTION = 12; // ~288px of a ~1280px+ viewport

function isValidCount(n: unknown): n is number {
    return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_COLUMNS;
}

/** Effective column count for every breakpoint. Missing `base` is 2; other gaps inherit the previous breakpoint. */
export function resolveGridColumns(columns?: GridLayoutConfig['columns']): Record<Breakpoint, number> {
    if (!columns) {
        return { ...DEFAULT_COLUMNS };
    }
    const resolved = {} as Record<Breakpoint, number>;
    let previous = DEFAULT_COLUMNS.base;
    for (const bp of BREAKPOINTS) {
        const value = columns[bp];
        previous = isValidCount(value) ? value : previous;
        resolved[bp] = previous;
    }
    return resolved;
}

/** Tailwind grid-column classes. Undefined config yields exactly the legacy class string. */
export function getGridColumnClasses(columns?: GridLayoutConfig['columns']): string {
    if (!columns) {
        return LEGACY_GRID_CLASSES;
    }
    const resolved = resolveGridColumns(columns);
    const classes: string[] = [];
    let previous: number | undefined;
    for (const bp of BREAKPOINTS) {
        if (resolved[bp] !== previous) {
            classes.push(COLUMN_CLASSES[bp][resolved[bp]]);
            previous = resolved[bp];
        }
    }
    return classes.join(' ');
}

/** Image `widths` (vw only — DynamicImage doesn't parse calc()) for the six breakpoints. */
export function getGridImageWidths(
    columns: GridLayoutConfig['columns'] | undefined,
    hasRefinementsPanel: boolean
): string[] {
    if (!columns) {
        return hasRefinementsPanel ? [...LEGACY_WIDTHS_WITH_PANEL] : [...LEGACY_WIDTHS_WITHOUT_PANEL];
    }
    const resolved = resolveGridColumns(columns);
    const legacy = hasRefinementsPanel ? LEGACY_WIDTHS_WITH_PANEL : LEGACY_WIDTHS_WITHOUT_PANEL;
    return BREAKPOINTS.map((bp, index) => {
        const withPanel = hasRefinementsPanel && (bp === 'lg' || bp === 'xl' || bp === '2xl');
        // Keep the hand-tuned legacy anchors where the column count matches the legacy grid, so
        // 2–4 column layouts don't over-fetch relative to before.
        if (resolved[bp] === DEFAULT_COLUMNS[bp]) return legacy[index];
        const share = VIEWPORT_SHARE - (withPanel ? PANEL_SHARE_REDUCTION : 0);
        return `${Math.max(1, Math.ceil(share / resolved[bp]))}vw`;
    });
}

/** Critical (SSR) tile count: a positive integer from config, else `fallback`. Routes still clamp to the page limit. */
export function getCriticalCount(grid: GridLayoutConfig | undefined, fallback: number): number {
    const value = grid?.criticalCount;
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}
