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
import { isRouteErrorResponse, useRouteError } from 'react-router';
import { useCartFulfillmentTranslation } from '@/lib/cart/use-cart-fulfillment-translation';
import { Button } from '@/components/ui/button';
import { Link } from '@/components/link';
import { routes } from '@/route-paths';
/**
 * Fetcher network errors bubble to the route boundary rather than rejecting submit(). Never
 * replay a possibly committed mutation. A document GET recovers current native cart state.
 * Preserve explicit server route responses for the application's existing error boundary.
 */
export default function CartMutationError() {
    const error = useRouteError();
    const tCart = useCartFulfillmentTranslation();
    // oxlint-disable-next-line typescript/only-throw-error -- Preserve React Router's status-bearing ErrorResponse control flow for the parent boundary.
    if (isRouteErrorResponse(error)) throw error;
    return (
        <section className="mx-auto max-w-2xl space-y-4 px-4 py-12" role="alert">
            <h1 className="text-2xl font-semibold">{tCart('substitutes.checkCart')}</h1>
            <p>{tCart('mutationUnconfirmed')}</p>
            <Button asChild>
                <Link to={routes.cart} reloadDocument>
                    {tCart('substitutes.refreshCart')}
                </Link>
            </Button>
        </section>
    );
}
