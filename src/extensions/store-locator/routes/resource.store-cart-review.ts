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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { data, type LoaderFunctionArgs } from 'react-router';
import { readStoreCartReview } from '@/extensions/store-locator/lib/store-cart-review/resource.server';

export function loader({ request, context }: LoaderFunctionArgs) {
    return readStoreCartReview(request, context);
}

export function action() {
    return data(
        { success: false as const, code: 'METHOD_NOT_ALLOWED' },
        { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'private, no-store' } }
    );
}
