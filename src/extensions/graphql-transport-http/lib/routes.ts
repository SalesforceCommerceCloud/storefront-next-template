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
 * Paths of the backend-for-frontend API: the GraphQL endpoint and its GraphiQL explorer.
 * They are excluded from the site/locale prefix (`config.server.ts` → `url.excludeRoutes`), so they are served at one
 * path for all sites; clients pass site and locale as query parameters or headers (see `README-GRAPHQL.md`).
 */
export default {
    graphql: '/api/graphql',
    /**
     * The GraphiQL explorer; the dev server always registers the route, a build only with
     * `SFNEXT_GRAPHIQL=true` (see `route-config.ts`).
     */
    graphiql: '/api/graphiql',
    /** OAuth 2.1 authorization server in front of SLAS (`authorize`, `continue`, `token`, `revoke`). */
    oauth: '/api/v1/oauth',
} as const;

/**
 * OAuth discovery documents (RFC 8414), served at the origin root. Kept apart from the default export: they
 * are not under `/api`, and `config.server.ts` excludes `/.well-known/**` from the URL prefix as a whole.
 */
export const wellKnownRoutes = {
    authorizationServer: '/.well-known/oauth-authorization-server',
} as const;
