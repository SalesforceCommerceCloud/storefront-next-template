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
import { RouterContextProvider } from 'react-router';
import { loadProductPurchaseData } from './purchase-data.server';

describe('ordinary product purchase-data extension', () => {
    it('is a no-op for ordinary canonical products', async () => {
        const context = new RouterContextProvider();
        const request = new Request('https://store.test/global/en-US/p/pack?quantity=2');
        await expect(
            loadProductPurchaseData({ context, request }, { id: 'pack', unit: 'ea' })
        ).resolves.toBeUndefined();
    });
});
