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

import type { GlobalRequestParameters } from './createClient';

/**
 * Builds the request-time guard middleware for a single operation dispatch.
 *
 * The middleware validates the final request against the operation the caller
 * named: the origin is fixed, the path matches the operation template
 * segment-by-segment, query values are primitive and their keys injection-safe,
 * and the server-owned context (organizationId, siteId, locale) is pinned to the
 * configured values. It closes over the operation's merged options so a caller
 * cannot repoint a server-credentialed request at another resource, tenant,
 * site, or locale.
 */
export function createOperationGuardMiddleware(args: {
    path: string;
    // oxlint-disable-next-line @typescript-eslint/no-explicit-any
    mergedOptions: any;
    globalParams?: GlobalRequestParameters;
}) {
    const { path, mergedOptions, globalParams } = args;
    return {
        onRequest({ request, options: requestOptions }: { request: Request; options: { baseUrl: string } }) {
            const url = new URL(request.url);
            const base = new URL(requestOptions.baseUrl);
            if (url.origin !== base.origin || url.hash) {
                throw new TypeError('SCAPI request does not match its declared operation');
            }
            // Compare the final path to the operation template segment-by-segment.
            // encodeURIComponent reproduces openapi-fetch's own path serialization,
            // so any separator in a value stays inside one segment and cannot reach
            // another path.
            const expectedSegments = `${base.pathname.replace(/\/$/, '')}${path}`.split('/');
            const actualSegments = url.pathname.split('/');
            const pathParams = mergedOptions?.params?.path ?? {};
            if (expectedSegments.length !== actualSegments.length) {
                throw new TypeError('SCAPI request does not match its declared operation');
            }
            for (let index = 0; index < expectedSegments.length; index++) {
                const segment = expectedSegments[index];
                const parameter = /^\{(.+)\}$/.exec(segment);
                if (parameter) {
                    if (parameter[1] === 'organizationId') {
                        // organizationId is server-owned. Pin it to the configured org, not
                        // the caller's path value, so a caller-supplied org cannot pivot the
                        // request to another tenant. A client middleware may rewrite the
                        // configured org to its realm-prefixed form on non-auth endpoints, so
                        // accept that form too. Without configured context the SDK cannot know
                        // the expected org, so the segment is pinned by position only.
                        if (globalParams) {
                            const org = String(globalParams.organizationId);
                            if (
                                actualSegments[index] !== encodeURIComponent(org) &&
                                actualSegments[index] !== encodeURIComponent(`f_ecom_${org}`)
                            ) {
                                throw new TypeError('SCAPI request does not match its declared operation');
                            }
                        }
                        continue;
                    }
                    if (actualSegments[index] !== encodeURIComponent(String(pathParams[parameter[1]]))) {
                        throw new TypeError('SCAPI request does not match its declared operation');
                    }
                } else if (actualSegments[index] !== segment) {
                    throw new TypeError('SCAPI request does not match its declared operation');
                }
            }
            // Validate caller query parameters at their source rather than parsing the
            // final URL. openapi-fetch leaves query keys unencoded and percent-encodes
            // values, so the only injection vector is a caller-controlled key (a '&',
            // '=' or '%' splits into extra wire parameters) or a non-primitive value
            // that serializes into bracketed keys. Checking the declared params leaves
            // trusted middleware free to append its own keys (e.g. a classification flag)
            // to the request without tripping this guard.
            for (const [key, value] of Object.entries(mergedOptions?.params?.query ?? {})) {
                const primitiveValue =
                    value === undefined ||
                    value === null ||
                    typeof value === 'string' ||
                    typeof value === 'number' ||
                    typeof value === 'boolean' ||
                    (Array.isArray(value) &&
                        value.every(
                            (item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
                        ));
                if (encodeURIComponent(key) !== key || !primitiveValue) {
                    throw new TypeError('SCAPI request has an undeclared query parameter');
                }
            }
            if (globalParams) {
                const siteIds = url.searchParams.getAll('siteId');
                const locales = url.searchParams.getAll('locale');
                // siteId is required and must match. A locale may be omitted (operations
                // that do not accept one), but any present locale must equal the configured
                // value and never be duplicated — blocking a context pivot to another locale.
                if (
                    siteIds.length !== 1 ||
                    siteIds[0] !== globalParams.siteId ||
                    locales.length > 1 ||
                    (globalParams.locale && locales.length === 1 && locales[0] !== globalParams.locale)
                ) {
                    throw new TypeError('SCAPI request has invalid configured parameters');
                }
            }
            return request;
        },
    };
}
