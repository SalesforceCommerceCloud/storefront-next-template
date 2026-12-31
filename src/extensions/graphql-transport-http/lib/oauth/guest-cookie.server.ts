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
import { createCookie, getCookieNameWithSiteId } from '@/lib/cookie-utils.server';
import { s256Challenge } from '@/extensions/graphql-transport-http/lib/oauth/pkce.server';

/** A separate cookie per authorization attempt prevents concurrent attempts replacing each other's context. */
export async function guestContextCookie(
    context: Readonly<RouterContextProvider>,
    state: string,
    challenge: string,
    secure: boolean
) {
    const suffix = await s256Challenge(`${state}:${challenge}`);
    const baseName = `sfcc_oauth_guest_${suffix}`;
    return {
        ...createCookie<string>(baseName, { path: '/', httpOnly: true, sameSite: 'lax', secure }, context),
        name: getCookieNameWithSiteId(baseName, context),
    };
}
