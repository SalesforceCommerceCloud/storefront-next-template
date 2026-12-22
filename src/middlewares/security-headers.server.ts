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
import { type MiddlewareFunction } from 'react-router';
import { createSecurityHeadersMiddleware, defaultCspDirectives } from '@salesforce/storefront-next-runtime/security';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { isCimulateEnabled, resolveCartPageUrl, resolveShopperAgentConfig } from '@/components/cimulate/cimulate.utils';
import { createCimulateCspContributor } from './csp-contributors/cimulate.js';
import { createEmbeddedAgentCspContributor } from './csp-contributors/embedded-agent.js';
import { createData360CspContributor } from './csp-contributors/data360.js';
import { createTikTokAdsCspContributor } from './csp-contributors/tiktok-ads.js';
import { createTrustedAgentCspContributor } from './csp-contributors/trusted-agent.js';
import { getScapiBaseUrl } from '@/lib/utils';
// Imported via the `@/` alias (not a sibling-relative path) so a brand can override this contributor:
// the default is a no-op, and a brand that renders the boutique map ships its own always-active
// version permitting the OSM tile origin. A relative import would pin the default and leave those
// map tiles CSP-blocked.
import { createOpenStreetMapCspContributor } from '@/middlewares/csp-contributors/openstreetmap';
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import {
    isGraphiqlAllowed,
    isGraphiqlPageRequest,
    isGraphiqlRequest,
} from '@/extensions/graphql-transport-http/lib/graphql-guard.server';
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { mergeExtensionServerCsp } from './csp-contributors/extension-server-csp.js';

let middleware: MiddlewareFunction<Response> | null = null;

/**
 * Lazily-instantiated security headers middleware.
 *
 * Defers reading the resolved app config until the first request so env-var
 * overrides via `mergeEnvConfig` are picked up. Same pattern as
 * `i18nextMiddleware`.
 *
 * @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
 * The GraphiQL IDE page (a GET of `/api/graphiql` without a `query` parameter) gets no security headers while
 * `security.graphql.allowGraphiql` is true (default: only when `NODE_ENV` is `development`), so it can load. Operations sent to
 * `/api/graphiql` and everything on `/api/graphql` always get them.
 * @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
 */
export const securityHeadersMiddleware: MiddlewareFunction<Response> = async (args, next) => {
    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    // The GraphiQL IDE loads scripts and styles from a CDN and runs inline scripts that cannot carry the CSP nonce.
    if (
        isGraphiqlAllowed(args.context) &&
        isGraphiqlRequest(args.request, args.context) &&
        isGraphiqlPageRequest(args.request)
    ) {
        return next();
    }
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    if (!middleware) {
        const config = getConfig(args.context);
        const shopperAgent = resolveShopperAgentConfig(config);
        const contributors = [
            createCimulateCspContributor(shopperAgent),
            createEmbeddedAgentCspContributor(config.commerce?.embeddedAgent),
            createData360CspContributor(config.engagement?.adapters?.data360),
            createTikTokAdsCspContributor(config.engagement?.adapters?.tiktokAds),
            createOpenStreetMapCspContributor(),
            createTrustedAgentCspContributor(config.features?.trustedAgent, () =>
                getScapiBaseUrl(config.commerce.api.shortCode)
            ),
        ];
        let headers = mergeExtensionServerCsp(config.security?.headers ?? {}, config.serverExtension);
        if (
            headers.csp !== false &&
            isCimulateEnabled(shopperAgent?.enabled) &&
            resolveCartPageUrl(shopperAgent)?.startsWith('/')
        ) {
            // Contributors accept HTTPS origins. A relative cart page needs the base policy's 'self' source.
            const frameSrc = headers.csp?.directives?.['frame-src'] ?? defaultCspDirectives['frame-src'] ?? [];
            headers = {
                ...headers,
                csp: {
                    ...headers.csp,
                    directives: {
                        ...headers.csp?.directives,
                        'frame-src': Array.from(new Set([...frameSrc, "'self'"])),
                    },
                },
            };
        }
        middleware = createSecurityHeadersMiddleware(headers, contributors);
    }
    return middleware(args, next);
};
