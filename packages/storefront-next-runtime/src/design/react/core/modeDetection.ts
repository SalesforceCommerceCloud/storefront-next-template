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

/**
 * Utility functions for detecting active design/preview modes
 */

export type PageDesignerMode = 'EDIT' | 'PREVIEW';

/**
 * Query parameter Page Designer uses to put the storefront into EDIT or PREVIEW mode.
 * Shared with business features (e.g. login `mode=password`), so the storefront never writes it.
 */
export const PD_MODE_QUERY_PARAM = 'mode';

/**
 * Query parameter the storefront writes to carry the Page Designer mode onto later navigations,
 * fetches, and redirects without overwriting a business `mode` value.
 */
export const PD_MODE_TRANSPORT_PARAM = 'pdMode';

const isPageDesignerMode = (value: string | null): value is PageDesignerMode => value === 'EDIT' || value === 'PREVIEW';

const getSearchParams = (url?: string | URL | Request): URLSearchParams | null => {
    if (url) {
        return new URL(url instanceof Request ? url.url : url).searchParams;
    }
    if (typeof window === 'undefined') {
        return null;
    }
    return new URLSearchParams(window.location.search);
};

/**
 * Get the active Page Designer mode.
 *
 * Reads an exact `mode=EDIT|PREVIEW` first (set by Page Designer, and the freshest value on frame reload),
 * then falls back to an exact `pdMode=EDIT|PREVIEW` (carried by the storefront across navigations).
 * Any other value, including business `mode` values such as `password`, resolves to `null`.
 *
 * @param url - Optional URL string or Request object for server-side usage. If not provided, uses window.location on client-side
 * @returns The active Page Designer mode, or null
 */
export const getUrlMode = (url?: string | URL | Request): PageDesignerMode | null => {
    const searchParams = getSearchParams(url);
    if (!searchParams) {
        return null;
    }
    const mode = searchParams.get(PD_MODE_QUERY_PARAM);
    if (isPageDesignerMode(mode)) {
        return mode;
    }
    const transportMode = searchParams.get(PD_MODE_TRANSPORT_PARAM);
    return isPageDesignerMode(transportMode) ? transportMode : null;
};

/**
 * Check if design mode is active
 * @param url - Optional URL string or Request object for server-side usage
 * @returns True if mode=EDIT (or pdMode=EDIT) is present in URL
 */
export const isDesignModeActive = (url?: string | URL | Request): boolean => getUrlMode(url) === 'EDIT';

/**
 * Check if preview mode is active
 * @param url - Optional URL string or Request object for server-side usage
 * @returns True if mode=PREVIEW (or pdMode=PREVIEW) is present in URL
 */
export const isPreviewModeActive = (url?: string | URL | Request): boolean => getUrlMode(url) === 'PREVIEW';
