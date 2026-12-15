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
import type { RouterContextProvider } from 'react-router';
import type { ShopperBasketsV2 } from '@/scapi';

/** Current native basket/destination verification. A display flag or mismatched inventory alone is never sufficient. */
export async function canResolveRetainedCartLine(
    _context: Readonly<RouterContextProvider>,
    _basket: ShopperBasketsV2.schemas['Basket'],
    _line: ShopperBasketsV2.schemas['ProductItem'],
    _signal?: AbortSignal
): Promise<boolean> {
    let verified = false;
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const { isVerifiedRetainedStoreCartLine } = await import(
        '@/extensions/store-locator/lib/confirmed-store-change.server'
    );
    verified = await isVerifiedRetainedStoreCartLine(_context, _basket, _line, _signal);
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    return verified;
}
