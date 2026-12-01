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

import { afterEach, describe, expect, it } from 'vitest';
import { supportsDataStore, supportsFetchCancellation } from './capabilities';
import { Runtime, registerRuntime } from './runtime';

afterEach(() => {
    registerRuntime(undefined);
});

describe('platform capabilities', () => {
    describe('default (nothing registered)', () => {
        it('supports the MRT data store', () => {
            expect(supportsDataStore()).toBe(true);
        });

        it('supports fetch cancellation', () => {
            expect(supportsFetchCancellation()).toBe(true);
        });
    });

    describe('MRT runtime registered', () => {
        it('reports MRT capabilities', () => {
            registerRuntime(Runtime.MRT);
            expect(supportsDataStore()).toBe(true);
            expect(supportsFetchCancellation()).toBe(true);
        });
    });

    describe('Cloudflare runtime registered', () => {
        it('does not support the MRT data store', () => {
            registerRuntime(Runtime.CLOUDFLARE);
            expect(supportsDataStore()).toBe(false);
        });

        it('does not support fetch cancellation', () => {
            registerRuntime(Runtime.CLOUDFLARE);
            expect(supportsFetchCancellation()).toBe(false);
        });
    });
});
