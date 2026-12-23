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
 * Types of the wire contract between a storefront's remote `execute` and the executor endpoint of a BFF
 * deployment (`POST /api/graphql-remote`). The storefront sends its session state in; the executor answers with the
 * session effects the operation caused (see `src/graphql/execute/effects.server.ts`), before the result they belong to. Cookies
 * are written only by the storefront.
 */
import type { RouterContextProvider } from 'react-router';
import type { InProcessExecutor } from '@salesforce/storefront-next-runtime/graphql';

/** `execute` as a loader or action calls it. */
export type GraphqlExecutor = InProcessExecutor<Readonly<RouterContextProvider>>;

/** The session state the storefront sends, as the request's `extensions.state`. */
export interface GraphqlExecutorState {
    /** The id of the basket the storefront's session tracks, or null when it has none. */
    basketId: string | null;
    /** The currency (ISO 4217) of the storefront request's site context. */
    currency: string;
}
