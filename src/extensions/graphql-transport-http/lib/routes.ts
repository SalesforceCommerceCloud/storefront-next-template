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
 * Paths of the backend-for-frontend API: the GraphQL endpoint, its GraphiQL explorer and the headless session API.
 * They are excluded from the site/locale prefix (`config.server.ts` → `url.excludeRoutes`), so they are served at one
 * path for all sites; clients pass site and locale as query parameters or headers (see `README-GRAPHQL.md`).
 */
export default {
    graphql: '/api/graphql',
    /**
     * The GraphiQL explorer; the dev server always registers the route, a production build only with
     * `SFNEXT_GRAPHIQL=true` (see `route-config.ts`).
     */
    graphiql: '/api/graphiql',
    sessions: '/api/v1/sessions',
} as const;
