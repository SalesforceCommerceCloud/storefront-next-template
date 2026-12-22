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
 * Select the destination and HTTP status for an expired-session login redirect.
 * GET/HEAD retain the requested pathname without its query; other methods return to `/`
 * with 303 so the browser never replays a mutation body against the login route.
 *
 * @param request - The request whose authenticated session expired.
 * @param options.returnTo - An optional, already-validated document destination, including
 * its query. Supplying it always selects 303. The caller owns document validation,
 * deployment-base-path normalization, login URL construction and session cleanup.
 */
export function getSessionExpiredReturn(
    request: Request,
    { returnTo }: { returnTo?: string | null } = {}
): { path: string; status: 303 | 307 } {
    if (returnTo != null) {
        return { path: returnTo, status: 303 };
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
        return { path: new URL(request.url).pathname, status: 307 };
    }
    return { path: '/', status: 303 };
}
