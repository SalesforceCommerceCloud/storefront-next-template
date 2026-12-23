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
 * The remote `execute`: the same call as the local one, answered by the executor endpoint of a BFF deployment
 * (`/api/graphql-remote`, see docs/README-GRAPHQL-EXECUTE.md). The storefront sends the access token and its session
 * state (basket id, currency); the executor answers with the effects the operation caused (a basket, a cleared
 * basket, new tokens), which this module applies to the router context before the result is returned. Loaders and
 * actions then write their cookies as they do for a local operation.
 *
 * A shopper's credentials travel as the access token (`Authorization: Bearer`) or, for a guest who authenticates with a
 * client context token and so has none, as the signed USID of the guest's session (`x-sfnext-graphql-guest-session`).
 * For service:// targets, set `remoteConnectionContext` in server middleware.
 *
 * Environment variables (server-only; read at runtime, never through `config.server.ts`):
 * - `SFNEXT_GRAPHQL_REMOTE_TARGET` (optional): the BFF's HTTP(S) or service:// target, e.g. `https://bff.example.com/api/graphql-remote`.
 *   When set, `execute` runs remotely; without it `execute` runs in this project.
 */
import type { RouterContextProvider } from 'react-router';
import { buildSchema, type GraphQLSchema } from 'graphql';
import { createInProcessExecutor, createRemoteEngine } from '@salesforce/storefront-next-runtime/graphql';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createOperationContext } from '@/graphql/context/operation-context.server';
import { correlationContext } from '@/lib/correlation';
import { authContext, scapiAuthenticationContext, signedUsidContext } from '@/middlewares/auth.utils';
import { getBasketSnapshot } from '@/middlewares/basket.server';
import type { GraphqlEffects } from '@/graphql/generated/effect-types';
import { EXECUTOR_GUEST_SESSION_HEADER } from './headers.server';
import type { GraphqlExecutorState } from './types';
import { remoteConnectionContext } from './connection.server';
import { effectHandlers } from './effects.server';

interface RemoteServices {
    routerContext: Readonly<RouterContextProvider>;
}

interface RemoteExecutorOptions {
    /** The executor target, e.g. `https://bff.example.com/api/graphql-remote`. */
    url: string;
    /** The BFF's schema (its `schema.graphql`); operations are validated against it before they are sent. */
    schema: GraphQLSchema;
}

/** Creates the `execute` function that runs its operations on the executor at `url`. */
export function createRemoteExecutor({ url, schema }: RemoteExecutorOptions) {
    const engine = createRemoteEngine<RemoteServices, GraphqlEffects>({
        schema,
        url,
        async request({ routerContext }) {
            const session = await routerContext.get(authContext).ref;
            const site = routerContext.get(siteContext);
            const authentication = routerContext.get(scapiAuthenticationContext);
            if (!site) {
                throw new Error(
                    'Remote GraphQL execution needs the site of the request (its currency and id); run it behind the site middleware.'
                );
            }
            const state: GraphqlExecutorState = {
                basketId: getBasketSnapshot(routerContext)?.basketId || null,
                currency: site.currency,
            };
            const headers = new Headers();
            if (session?.accessToken) {
                headers.set('authorization', `Bearer ${session.accessToken}`);
            } else {
                const signedUsid = session?.authMode === 'client-context-token' && routerContext.get(signedUsidContext);
                if (!signedUsid) {
                    throw new Error(
                        'Remote GraphQL execution needs an access token or a signed guest session; this request has neither.'
                    );
                }
                headers.set(EXECUTOR_GUEST_SESSION_HEADER, signedUsid);
                if (session?.trackingConsent) headers.set('sfdc_dw_dnt', session.trackingConsent);
            }
            headers.set('x-site-id', site.site.id);
            headers.set('accept-language', site.locale.id);
            const correlationId = routerContext.get(correlationContext);
            if (correlationId) headers.set('correlation-id', correlationId);
            if (authentication.type === 'bearer') {
                for (const [name, value] of Object.entries(authentication.contextHeaders ?? {})) {
                    headers.set(name, value);
                }
            }
            return { headers, state, resolveConnection: routerContext.get(remoteConnectionContext) ?? undefined };
        },
        effects: effectHandlers,
    });
    return createInProcessExecutor<Readonly<RouterContextProvider>, RemoteServices>(engine, {
        createContext: ({ request, context }) => createOperationContext(request, () => ({ routerContext: context })),
    });
}

/** The BFF's schema contract, inlined at build time; absent until the BFF's `schema.graphql` is copied into the project. */
const contractSources = import.meta.glob<string>('../generated/schema.graphql', {
    query: '?raw',
    import: 'default',
    eager: true,
});
const contractSource: string | undefined = Object.values(contractSources)[0];

/** Builds the schema operations are validated against; throws when the project has no contract file. */
export function buildContractSchema(source: string | undefined): GraphQLSchema {
    if (!source) {
        throw new Error(
            "The BFF schema contract is missing: copy the BFF project's src/graphql/generated/schema.graphql to src/graphql/generated/schema.graphql in this project."
        );
    }
    return buildSchema(source);
}

/** Creates the remote executor from the environment; `source` is the contract SDL (the project's contract file by default). */
export function createConfiguredRemoteExecutor(env: NodeJS.ProcessEnv = process.env, source = contractSource) {
    const url = env.SFNEXT_GRAPHQL_REMOTE_TARGET;
    if (!url) throw new Error('SFNEXT_GRAPHQL_REMOTE_TARGET is not set.');
    return createRemoteExecutor({
        url,
        schema: buildContractSchema(source),
    });
}
