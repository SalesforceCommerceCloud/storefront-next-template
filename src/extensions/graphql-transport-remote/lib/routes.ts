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
 * Path of the executor endpoint, the one a storefront's remote `execute` calls (see `docs/README-GRAPHQL-EXECUTE.md`).
 * It is excluded from the site/locale prefix (`config.server.ts` → `url.excludeRoutes`), so it is served at one path
 * for all sites; the caller names the site and locale in headers. It does not start with `/api/graphql/`, so the HTTP
 * endpoint's guard never matches it.
 */
export default {
    executor: '/api/graphql-remote',
} as const;
