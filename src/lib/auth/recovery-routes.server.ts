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
import manifest from 'virtual:storefront-next/compiled-routes';
import {
    isSingleResourceLoaderRequest,
    matchCompiledRoute,
} from '@salesforce/storefront-next-runtime/routing/compiled-routes';
import { getBasePath } from '@/lib/utils';

/** Match compiled SDK metadata using the deployment basename.
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename, e.g. `/site-a`.
 */
export function matchRecoveryRoute(pathname: string) {
    return matchCompiledRoute(manifest.routes, pathname, getBasePath() || '/');
}

/** Recognize only the selected compiled resource, leaving framework serialization to React Router. */
export function isResourceLoaderRequest(request: Request): boolean {
    return isSingleResourceLoaderRequest(manifest.routes, request, getBasePath() || '/');
}
