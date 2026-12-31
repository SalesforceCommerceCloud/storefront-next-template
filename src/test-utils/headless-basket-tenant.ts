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
 * Fake SLAS and SCAPI for the integration tests of the routes that sign a headless client in with its guest basket
 * (`login`, `passwordless/authorize`, `passwordless/token`).
 */
import { jwt } from '@/test-utils/headless-session';
import { installNetwork, type Recorded } from '@/test-utils/headless-session-network';

export const GUEST_USID = 'guest-usid';
export const GUEST_CUSTOMER_ID = 'guest-customer';
export const REGISTERED_TOKEN = 'registered-access-token';

/** A guest token for the fake tenant; a non-empty `signature` yields a forged one with the same claims. */
export const guestJwt = (signature: string, expiresInSeconds = 1800) =>
    `${jwt({
        exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
        sub: `cc-slas::zzrf_001::scid:client-id::usid:${GUEST_USID}`,
        isb: `uido:slas::upn:Guest::uidn:Guest User::gcid:${GUEST_CUSTOMER_ID}::chid:site-id`,
    })}${signature}`;

/** The one guest token the fake SCAPI accepts; any other token is refused, as for a forged signature. */
export const GUEST_TOKEN = guestJwt('', 1800);

/**
 * Installs the fake network: SLAS login and token exchange (the issued `usid` is the one sent, as SLAS does) and
 * Shopper Baskets with a guest basket that transfers to the registered shopper.
 *
 * @returns the received requests, the SLAS and transfer requests among them, and a way to change the transfer answer
 */
export function installBasketTenant() {
    let loginUsid: string | undefined;
    let rejectReplayedCode = false;
    const redeemedCodes = new Set<string>();
    let distinctCodes = false;
    let issuedCodes = 0;
    let transfer = (): Response => Response.json({ basketId: 'basket-1', currency: 'USD' });

    const slas = (request: Recorded): Response | undefined => {
        const { pathname } = request.url;
        if (pathname.endsWith('/oauth2/passwordless/login')) return Response.json({ code: 200 });
        if (pathname.endsWith('/oauth2/login')) {
            return new Response(null, {
                status: 303,
                headers: {
                    location: `https://storefront.example.com/callback?code=${distinctCodes ? `auth-code-${++issuedCodes}` : 'auth-code'}&usid=${loginUsid ?? request.body.get('usid') ?? 'new-usid'}`,
                },
            });
        }
        if (pathname.endsWith('/oauth2/passwordless/token') || pathname.endsWith('/oauth2/token')) {
            const code = request.body.get('code') ?? '';
            if (rejectReplayedCode && redeemedCodes.has(code))
                return Response.json({ title: 'Invalid grant' }, { status: 400 });
            if (rejectReplayedCode) redeemedCodes.add(code);
            return Response.json({
                access_token: REGISTERED_TOKEN,
                refresh_token: 'registered-refresh-token',
                id_token: 'id',
                expires_in: 1800,
                refresh_token_expires_in: 7776000,
                usid: request.body.get('usid') ?? 'new-usid',
                customer_id: 'registered-customer',
                enc_user_id: 'enc',
                token_type: 'BEARER',
            });
        }
        return undefined;
    };

    const requests = installNetwork((request) => {
        const fromSlas = slas(request);
        if (fromSlas) return fromSlas;
        const { pathname } = request.url;
        if (pathname.endsWith(`/customers/${GUEST_CUSTOMER_ID}/baskets`)) {
            return request.authorization === `Bearer ${GUEST_TOKEN}`
                ? Response.json({ baskets: [], total: 0 })
                : Response.json({ title: 'Unauthorized' }, { status: 401 });
        }
        if (pathname.endsWith('/baskets/actions/transfer')) return transfer();
        if (/\/baskets\/basket-1$/.test(pathname)) {
            return Response.json({ basketId: 'basket-1', currency: 'USD', calculated: true });
        }
        throw new Error(`Unexpected request: ${request.method} ${pathname}`);
    });

    return {
        requests,
        rejectReplayedCodes: () => {
            rejectReplayedCode = true;
        },
        issueDistinctCodes: () => {
            distinctCodes = true;
        },
        setLoginUsid: (usid: string) => {
            loginUsid = usid;
        },
        slasCalls: () => requests.filter((r) => r.url.pathname.includes('/oauth2/')),
        transfers: () => requests.filter((r) => r.url.pathname.endsWith('/baskets/actions/transfer')),
        setTransfer: (answer: () => Response) => {
            transfer = answer;
        },
    };
}
