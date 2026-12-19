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
import { useContext } from 'react';
import { UNSAFE_DataRouterStateContext } from 'react-router';

/**
 * True while the server rendered this page without store-dependent data because native Shopper Context
 * reconciliation was unavailable. Prices, promotions and inventory are then unknown, not zero: components must show
 * an explicit unavailable state and must not infer "out of stock" or a default price.
 *
 * Reads the root loader's `contextReadiness`, or the marker on a product the server projected while degraded (which
 * stays correct after a client navigation that did not refetch root). Returns false when the root loader does not expose it (for example
 * when the store-locator extension is not installed).
 */
export function useContextDegraded(product?: object | null): boolean {
    // Not `useRouteLoaderData`: that throws outside a data router (isolated component renders, Storybook).
    // `UNSAFE_DataRouterStateContext` is internal React Router API. On a React Router upgrade, confirm that
    // `loaderData.root` is still where the root loader's data lives; a changed shape reads as "not degraded" with no
    // error. The hook's test renders a real data router so that regression fails loudly.
    const root = useContext(UNSAFE_DataRouterStateContext)?.loaderData?.root as
        | { contextReadiness?: { status?: string } }
        | undefined;
    return (
        (product as { contextDegraded?: boolean } | null | undefined)?.contextDegraded === true ||
        root?.contextReadiness?.status === 'degraded'
    );
}
