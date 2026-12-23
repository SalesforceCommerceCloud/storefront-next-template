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
import { describe, expect, test } from 'vitest';
import { getCriticalCount, getGridColumnClasses, getGridImageWidths, resolveGridColumns } from './grid-layout';

describe('grid-layout', () => {
    test('undefined config reproduces legacy output', () => {
        expect(getGridColumnClasses(undefined)).toBe('grid-cols-2 sm:grid-cols-3 md:grid-cols-4');
        expect(getGridImageWidths(undefined, true)).toEqual(['40vw', '25vw', '18vw', '14vw', '16vw', '16vw']);
        expect(getGridImageWidths(undefined, false)).toEqual(['40vw', '25vw', '18vw', '18vw', '20vw', '20vw']);
        expect(resolveGridColumns(undefined)).toEqual({ base: 2, sm: 3, md: 4, lg: 4, xl: 4, '2xl': 4 });
    });

    test('custom columns emit a class only where the count changes', () => {
        expect(getGridColumnClasses({ base: 2, sm: 3, md: 5, lg: 6, xl: 7, '2xl': 8 })).toBe(
            'grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8'
        );
        expect(getGridColumnClasses({ base: 2, md: 5 })).toBe('grid-cols-2 md:grid-cols-5');
    });

    test('missing base falls back to 2 and gaps inherit', () => {
        expect(resolveGridColumns({})).toEqual({ base: 2, sm: 2, md: 2, lg: 2, xl: 2, '2xl': 2 });
        expect(resolveGridColumns({ lg: 6 })).toEqual({ base: 2, sm: 2, md: 2, lg: 6, xl: 6, '2xl': 6 });
    });

    test('invalid counts are ignored', () => {
        expect(resolveGridColumns({ base: 0, sm: 9, md: 2.5 as number })).toEqual({
            base: 2,
            sm: 2,
            md: 2,
            lg: 2,
            xl: 2,
            '2xl': 2,
        });
    });

    test('image widths shrink with columns and the panel, vw only', () => {
        const cols = { base: 2, sm: 3, md: 5, lg: 6, xl: 7, '2xl': 8 } as const;
        const without = getGridImageWidths(cols, false);
        const withPanel = getGridImageWidths(cols, true);
        expect(without).toHaveLength(6);
        expect(without.every((w) => /^\d+vw$/.test(w))).toBe(true);
        expect(parseInt(withPanel[5])).toBeLessThan(parseInt(without[5]));
        expect(withPanel.slice(0, 3)).toEqual(without.slice(0, 3));
        expect(parseInt(without[5])).toBeLessThan(parseInt(without[0]));
    });

    test('keeps legacy width anchors where the column count matches the legacy grid', () => {
        const cols = { base: 2, sm: 3, md: 5, lg: 6, xl: 7, '2xl': 8 } as const;
        expect(getGridImageWidths(cols, false).slice(0, 2)).toEqual(['40vw', '25vw']);
    });

    test('critical count validates and falls back', () => {
        expect(getCriticalCount(undefined, 4)).toBe(4);
        expect(getCriticalCount({ criticalCount: 7 }, 4)).toBe(7);
        expect(getCriticalCount({ criticalCount: 0 }, 4)).toBe(4);
        expect(getCriticalCount({ criticalCount: 2.5 }, 4)).toBe(4);
    });
});
