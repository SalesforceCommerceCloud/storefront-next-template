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
import { describe, expect, it } from 'vitest';
import { getFirstPageCount, getNonCriticalSkeletonCount, MAX_RESERVED_SKELETONS } from './product-grid-skeleton-count';

describe('getFirstPageCount', () => {
    it('uses the limit when more results remain', () => {
        expect(getFirstPageCount(24, 100, 0)).toBe(24);
    });
    it('is bounded by what is left after the offset', () => {
        expect(getFirstPageCount(24, 30, 20)).toBe(10);
    });
    it('is 0 when offset is beyond total', () => {
        expect(getFirstPageCount(24, 5, 10)).toBe(0);
    });
    it('treats undefined total and offset as 0', () => {
        expect(getFirstPageCount(24, undefined, undefined)).toBe(0);
        expect(getFirstPageCount(24, 10, undefined)).toBe(10);
    });
});

describe('getNonCriticalSkeletonCount', () => {
    it('reserves the first page minus the critical hits', () => {
        expect(getNonCriticalSkeletonCount(24, 4)).toBe(20);
    });
    it('never goes negative', () => {
        expect(getNonCriticalSkeletonCount(2, 4)).toBe(0);
        expect(getNonCriticalSkeletonCount(0, 0)).toBe(0);
    });
    it('is bounded for very large limits', () => {
        expect(getNonCriticalSkeletonCount(100, 4)).toBe(MAX_RESERVED_SKELETONS);
    });
});
