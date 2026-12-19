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
import { createSharePreviewMiddleware } from '@salesforce/storefront-next-runtime/share-preview';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import { getLogger } from '@/lib/logger.server';

export const sharePreviewMiddleware = createSharePreviewMiddleware({
    enabled: (context) => getConfig(context).features.sharePreview.enabled,
    applyPreviewContext: async (context, token) => {
        const clients = createApiClients(context);
        await clients.shopperExperience.applyPreviewContext({
            params: { query: { locale: undefined } as Record<string, undefined> },
            body: { token },
        });
    },
    getLogger: (context) => getLogger(context),
});
