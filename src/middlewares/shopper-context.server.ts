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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getAuth } from './auth.server';
import {
    isPageDesignerMode,
    extractQualifiersFromUrl,
    updateShopperContext,
} from '@/lib/shopper-context/server-utils.server';
import { getLogger } from '@/lib/logger.server';
import { getHttpAuthErrorStatus } from '@/lib/api/normalized-api-error';
import { trustedAgentContext } from '@/lib/auth/trusted-agent/session.server';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import {
    isStoreChangeStatusRequest,
    isStoreCartReviewRequest,
} from '@/extensions/store-locator/lib/store-change-recovery-path';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
/**
 * Server-side middleware to update shopper context based on URL query parameters and cookies.
 * Runs after auth middleware to ensure USID is available.
 * Reuses updateShopperContext for API update and cookie serialization.
 */
const shopperContextMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
    if (context.get(trustedAgentContext)?.lifecycleRoute) return next();
    const logger = getLogger(context);
    const url = new URL(request.url);
    const config = getConfig(context);
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    if (
        isStoreChangeStatusRequest(request, config.url?.prefix) ||
        isStoreCartReviewRequest(request, config.url?.prefix)
    )
        return next();
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    let response: Response | undefined;

    // Check feature flag - skip if shopper context is disabled
    if (!config.features.shopperContext.enabled) {
        logger.debug('ShopperContext: skipped, feature disabled');
        return await next();
    }

    // Skip if Page Designer edit/preview mode
    if (isPageDesignerMode(url)) {
        logger.debug('ShopperContext: skipped, Page Designer mode');
        return await next();
    }

    const session = getAuth(context);
    if (!session.usid) {
        logger.debug('ShopperContext: skipped, no USID');
        return await next();
    }

    let updatingContext = true;
    try {
        const { qualifiers: newShopperContext, sourceCodeQualifiers } = extractQualifiersFromUrl(url);
        // A source code attributes the order to a campaign, which would misattribute an agent-placed order.
        const newSourceCodeContext = session.authMode === 'trusted-agent' ? {} : sourceCodeQualifiers;

        const { setCookieHeaders } = await updateShopperContext({
            context,
            usid: session.usid,
            newShopperContext,
            newSourceCodeContext,
            cookieHeader: request.headers.get('Cookie'),
        });

        updatingContext = false;
        response = await next();

        for (const header of setCookieHeaders) {
            response.headers.append('Set-Cookie', header);
        }

        logger.debug('ShopperContext: middleware succeeded');
        return response;
    } catch (error) {
        logger.error(
            'ShopperContext: middleware failed',
            session.authMode === 'client-context-token'
                ? { url: new URL(request.url).pathname }
                : { error, usid: session.usid, url: new URL(request.url).pathname }
        );
        if (session.authMode === 'client-context-token' && updatingContext) {
            const status = getHttpAuthErrorStatus(error);
            return new Response(
                status ? 'Shopper Context authorization failed.' : 'Unable to update shopper context.',
                {
                    status: status ?? 500,
                }
            );
        }
        return response ?? (await next());
    }
};

export default shopperContextMiddleware;
