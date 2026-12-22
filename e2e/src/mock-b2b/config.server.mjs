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
import base from '../../../config.server.ts';
import { fixture } from './fixtures.ts';

/** Test application entry; the production configuration and runtime code do not import this file. */
export default {
    ...base,
    runtime: { ...base.runtime, integrations: [] },
    app: {
        ...base.app,
        commerce: {
            ...base.app.commerce,
            sitesFromDal: false,
            shopperAgent: { ...base.app.commerce.shopperAgent, enabled: false },
            b2b: {
                instanceUrl: fixture.origin,
                communityUrl: fixture.origin,
                apiVersion: 'v63.0',
                clientId: 'mock-client',
                siteId: fixture.site,
                webstoreId: fixture.store,
                callbackPath: '/oauth2/callback',
                paymentMethodSetDeveloperName: fixture.methodSet,
                imageBaseUrl: '',
                imageOrigins: [],
                featuredCategoryId: '',
            },
        },
        features: {
            ...base.app.features,
            passkey: { ...base.app.features.passkey, enabled: false },
            passwordlessLogin: { ...base.app.features.passwordlessLogin, enabled: false },
            socialLogin: { ...base.app.features.socialLogin, enabled: false },
            mrtBasedPageDesignerResolution: false,
        },
    },
};
