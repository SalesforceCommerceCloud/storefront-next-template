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
import type { ExtensionRouteConfig } from '@salesforce/storefront-next-runtime/routing';

/**
 * Which routes of this extension exist. `flatRoutes()` reads this file at route discovery (typegen, dev server, build)
 * and leaves the listed files out of the route tree.
 *
 * Environment variables:
 * - `NODE_ENV` (set by the tooling: `development` for the dev server, `production` for a build): the dev server always
 *   registers the `/api/graphiql` explorer route. Any other value, or none, counts as a build.
 * - `SFNEXT_GRAPHIQL` (optional, e.g. `true`): read only outside the dev server. `true` registers the route in a
 *   build; without it a build leaves the route out. Even when registered, it answers only while
 *   `security.graphql.allowGraphiql` is true (default: only when `NODE_ENV` is `development`).
 */
export default {
    ignoredRouteFiles:
        process.env.NODE_ENV === 'development' || process.env.SFNEXT_GRAPHIQL === 'true' ? [] : ['**/api.graphiql.ts'],
} satisfies ExtensionRouteConfig;
