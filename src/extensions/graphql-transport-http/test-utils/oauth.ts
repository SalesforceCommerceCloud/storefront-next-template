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
/** Shared fixtures for the `/api/v1/oauth*` route tests. */
import { RouterContextProvider } from 'react-router';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { mockConfig } from '@/test-utils/config';

export const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
export const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
export const REDIRECT_URI = 'com.acme.app://callback';

export const authorizeParams = (overrides: Record<string, string> = {}) =>
    new URLSearchParams({
        response_type: 'code',
        client_id: 'app',
        redirect_uri: REDIRECT_URI,
        code_challenge: CHALLENGE,
        code_challenge_method: 'S256',
        state: 'xyz',
        ...overrides,
    });

/** A context whose config registers the client `app`; `oauth: null` leaves OAuth unconfigured. */
export function oauthContext(oauth: Record<string, unknown> | null = {}): RouterContextProvider {
    const context = new RouterContextProvider();
    const config = structuredClone(mockConfig);
    if (oauth) {
        config.security = {
            ...config.security,
            oauth: {
                enabled: true,
                schemePrefixes: ['com.acme'],
                clients: [{ clientId: 'app', name: 'Acme', redirectUris: [REDIRECT_URI] }],
                ...oauth,
            } as never,
        };
    }
    context.set(appConfigContext, config);
    context.set(siteContext, { site: { id: 'RefArch' } } as never);
    return context;
}

export const formRequest = (url: string, fields: Record<string, string>) =>
    new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields),
    });
