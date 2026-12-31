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
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { getAppOrigin } from '@/lib/origin';
import { getOAuthSettings, resolveClient } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import { openGuestOAuthContext } from '@/extensions/graphql-transport-http/lib/oauth/guest-context.server';
import { guestContextCookie } from '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server';
import { getLogger } from '@/lib/logger.server';
import { auditDenied } from '@/lib/auth/bearer-auth.server';
import { parseAuthorizationRequest } from '@/extensions/graphql-transport-http/lib/oauth/request.server';
import { oauthErrorPage, oauthHeaders } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';
import { readForm } from '@/extensions/graphql-transport-http/lib/oauth/token.server';

/** Serve a script-only bootstrap without reflecting the protected context into HTML or server URLs. */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
    const settings = getOAuthSettings(context);
    if (!settings.enabled) return oauthErrorPage('Not found', 404);
    const parsed = await parseAuthorizationRequest(new URL(request.url).searchParams, (id) =>
        resolveClient(settings, id)
    );
    if ('rejection' in parsed || !parsed.request.state) return oauthErrorPage('Invalid authorization request');
    const scriptPath = new URL(request.url).pathname
        .replace(/\/bootstrap\/?$/i, '/bootstrap-script')
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
    const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="strict-origin"><title>Sign in</title><script src="${scriptPath}" defer></script></head><body><p>Preparing sign-in…</p><noscript>JavaScript is required to sign in.</noscript></body></html>`;
    return new Response(page, { headers: oauthHeaders({ 'Content-Type': 'text/html; charset=utf-8' }) });
}

/** Consume the fragment bootstrap via a same-origin POST and create a short-lived attempt-scoped cookie. */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
    const settings = getOAuthSettings(context);
    if (!settings.enabled) return oauthErrorPage('Not found', 404);
    if (request.method !== 'POST') return oauthErrorPage('Method not allowed', 405);
    const origin = getAppOrigin(context);
    if (
        request.headers.get('Origin') !== origin ||
        (request.headers.has('Sec-Fetch-Site') && request.headers.get('Sec-Fetch-Site') !== 'same-origin')
    ) {
        auditDenied(getLogger(context), 'oauth-request', '/api/v1/oauth/bootstrap', 'invalid-origin');
        return oauthErrorPage('Forbidden', 403);
    }
    if (!/^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(request.headers.get('Content-Type') ?? ''))
        return oauthErrorPage('Invalid content type', 415);
    const url = new URL(request.url);
    const parsed = await parseAuthorizationRequest(url.searchParams, (id) => resolveClient(settings, id));
    if ('rejection' in parsed || !parsed.request.state) return oauthErrorPage('Invalid authorization request');
    const form = await readForm(request);
    if (!form || [...form.keys()].length !== 1) return oauthErrorPage('Invalid guest context');
    const protectedContext = form.get('guest_context');
    if (!protectedContext || protectedContext.length > 4096) return oauthErrorPage('Invalid guest context');
    const guest = await openGuestOAuthContext(context, protectedContext);
    const { client, redirectUri, codeChallenge, state } = parsed.request;
    if (
        !guest ||
        guest.clientId !== client.clientId ||
        guest.redirectUri !== redirectUri ||
        guest.codeChallenge !== codeChallenge ||
        guest.state !== state
    )
        return oauthErrorPage('Invalid guest context');
    const cookie = await guestContextCookie(context, guest.state, guest.codeChallenge, origin.startsWith('https://'));
    const maxAge = Math.max(0, guest.exp - Math.floor(Date.now() / 1000));
    if (!maxAge) return oauthErrorPage('Guest context expired');
    url.searchParams.set('guest', '1');
    const location = `${url.pathname.replace(/\/bootstrap\/?$/i, '/authorize')}${url.search}`;
    return new Response(null, {
        status: 303,
        headers: oauthHeaders({
            Location: location,
            'Set-Cookie': await cookie.serialize(protectedContext, { maxAge }),
        }),
    });
}
