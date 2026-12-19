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
import { data } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext, type SiteContext } from '@salesforce/storefront-next-runtime/site-context';
import { serializeClearPreviewCookie } from '@salesforce/storefront-next-runtime/share-preview';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getLogger } from '@/lib/logger.server';
import type { Route } from './+types/action.exit-share-preview';

export type ExitSharePreviewResponse = { success: boolean; message?: string };

export async function action({
    context,
}: Route.ActionArgs): Promise<ReturnType<typeof data<ExitSharePreviewResponse>>> {
    const logger = getLogger(context);
    const config = getConfig(context);

    if (!config.features.sharePreview.enabled) {
        return data({ success: false, message: 'Share preview is disabled.' }, { status: 403 });
    }

    const session = getAuth(context);
    if (!session.usid) {
        return data({ success: false, message: 'No active session.' }, { status: 401 });
    }

    try {
        const clients = createApiClients(context);
        const { site } = context.get(siteContext) as SiteContext;
        await clients.shopperContext.deleteShopperContext({
            params: {
                path: {
                    organizationId: config.commerce.api.organizationId,
                    usid: session.usid,
                },
                query: {
                    siteId: site.id,
                },
            },
        });
        logger.info('SharePreview: exited successfully');
    } catch (error) {
        logger.warn('SharePreview: exit failed', {
            error: error instanceof Error ? error.message : String(error),
        });
        return data({ success: false, message: 'Failed to exit preview.' }, { status: 500 });
    }

    return data({ success: true }, { headers: { 'Set-Cookie': serializeClearPreviewCookie() } });
}
