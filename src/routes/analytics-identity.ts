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
import type { LoaderFunctionArgs } from 'react-router';
import { getAuth } from '@/middlewares/auth.server';
import { createApiClients } from '@/lib/api-clients.server';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';

/** Return only the current server-verified identity; the response must never enter a shared cache. */
export function loader({ context }: LoaderFunctionArgs): Response {
    const session = getAuth(context);
    const siteId = context.get(siteContext)?.site.id;
    const customerId =
        session.authMode === 'client-context-token'
            ? session.usid
                ? createApiClients(context).auth.normalizeUUID(session.usid)
                : undefined
            : session.customerId;
    return Response.json(
        {
            siteId,
            userType: session.userType,
            usid: session.usid,
            customerId,
            expiresAt: session.usidExpiresAt,
            trackingConsent: session.trackingConsent,
            encUserId: session.authMode === 'client-context-token' ? undefined : session.encUserId,
        },
        { headers: { 'Cache-Control': 'private, no-store' } }
    );
}
