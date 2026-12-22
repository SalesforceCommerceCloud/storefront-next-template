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
import type { MiddlewareFunction } from 'react-router';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import {
    isStoreCartReviewRequest,
    isStoreChangeStatusRequest,
} from '@/extensions/store-locator/lib/store-change-recovery-path';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { randomUUID } from 'node:crypto';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getAuth } from '@/middlewares/auth.server';
import { createCookie } from '@/lib/cookie-utils.server';
import { WISHLIST_SESSION_COOKIE } from '@/lib/wishlist/session-hint';

/** Publish the non-authorizing hint only on auth transitions. */
export const wishlistSessionMiddleware: MiddlewareFunction<Response> = async (args, next) => {
    const { context } = args;
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const prefix = getConfig(context).url?.prefix;
    if (isStoreCartReviewRequest(args.request, prefix) || isStoreChangeStatusRequest(args.request, prefix))
        return next();
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    if (!getConfig(context).auth.clientContextTokenEnabled) return next();
    const before = getAuth(context);
    const identity = (session: typeof before) =>
        JSON.stringify([session.authMode, session.userType, session.usid, session.customerId]);
    const beforeIdentity = identity(before);
    const response = await next();
    const after = getAuth(context);
    if (beforeIdentity === identity(after)) return response;
    const cookie = createCookie<string>(WISHLIST_SESSION_COOKIE, { httpOnly: false, sameSite: 'lax' }, context);
    response.headers.append('Set-Cookie', await cookie.serialize(randomUUID()));
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
};
