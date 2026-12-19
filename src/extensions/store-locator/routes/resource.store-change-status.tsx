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
import type { LoaderFunctionArgs } from 'react-router';
import { getStoreChangeDiagnosticResponse } from '@/extensions/store-locator/lib/store-change-status.server';

/** Authenticated read-only inspection and diagnostics; explicit writes use the selection action. */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
    return getStoreChangeDiagnosticResponse(request, context);
}

/** Each retry explicitly loads its observation; later mutation revalidation must not repeat that read. */
export function shouldRevalidate() {
    return false;
}
