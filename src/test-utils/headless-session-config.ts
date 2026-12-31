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
 * Storefront config of the route integration tests. A module of its own, without imports, so that the `vi.mock` factory
 * of the config module can load it without a cycle.
 */
/** The storefront config the routes read: the SLAS client plus the given `features`. */
export const sessionTestConfig = (features: Record<string, unknown>) => ({
    commerce: {
        api: {
            shortCode: 'short-code',
            clientId: 'client-id',
            organizationId: 'organization-id',
            callback: '/callback',
        },
    },
    features,
    security: { sessions: { guest: true, credentials: true } },
    i18n: { fallbackLng: 'en-US' },
});
