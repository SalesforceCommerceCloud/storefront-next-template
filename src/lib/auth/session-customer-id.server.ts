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
import type { RouterContextProvider } from 'react-router';
import { getAuth } from '@/middlewares/auth.server';
import { hasUsableShopperSession } from '@/middlewares/auth.utils';
import { createApiClients } from '@/lib/api-clients.server';

/** Resolve a customer ID from the current server-authenticated shopper session. */
export function getSessionCustomerId(
    context: Readonly<RouterContextProvider>,
    clients?: ReturnType<typeof createApiClients>
): string | undefined {
    const session = getAuth(context);
    if (session.authMode !== 'client-context-token') return session.customerId;
    return session.usid ? (clients ?? createApiClients(context)).auth.normalizeUUID(session.usid) : undefined;
}

/** Check the server-authenticated session in either SLAS or CCT guest mode.
 * CCT uses the middleware-verified signed USID, without a shopper access token or customerId.
 * This does not authorize basket ownership; native requests must still verify their owner.
 */
export function hasCurrentShopperSession(context: Readonly<RouterContextProvider>): boolean {
    const session = getAuth(context);
    return (
        !!session.usid &&
        (session.authMode === 'client-context-token' ? session.userType === 'guest' : hasUsableShopperSession(session))
    );
}
