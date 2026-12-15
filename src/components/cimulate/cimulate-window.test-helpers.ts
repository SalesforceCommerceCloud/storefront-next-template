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

import { vi } from 'vitest';
import type {
    CimulatePrechatDetail,
    CimulateSessionUpdate,
    CimulateStorefrontContext,
    MessagingWidgetOptions,
} from './cimulate.utils';
import type { CimulateIdentitySnapshot } from './cimulate-conversation';

export const testConfig = {
    enabled: true,
    commerceClientScriptSourceUrl: 'https://cdn.search.cimulate.ai/copilot-widget/1.57.0/messaging.umd.js',
    scrt2Url: 'https://example.salesforce-scrt.com',
    salesforceOrgId: '00D000000000001',
    esDeveloperName: 'Commerce_Agent',
};
export const testContext = { siteId: 'RefArch', localeId: 'en-US', currency: 'USD' };
export const guestIdentity = (suffix = '1') => ({
    siteId: 'RefArch',
    userType: 'guest' as const,
    usid: `usid-${suffix}`,
});
export const registeredIdentity = (suffix = '1') => ({
    siteId: 'RefArch',
    userType: 'registered' as const,
    customerId: `customer-${suffix}`,
});
export const conversationIdKey = 'cim_af_conv_00D000000000001_Commerce_Agent';
export const tokenKey = 'cim_af_ct_00D000000000001_Commerce_Agent';

/** SDK-shaped fixture: prechat precedes persistence, and created precedes the initialized latch. */
export function installTestSdk() {
    let options: MessagingWidgetOptions | undefined;
    let initialized = false;
    const inject = vi.fn();
    const reset = vi.fn();
    const end = vi.fn();
    const toggleOpen = vi.fn();
    const toggleMinimized = vi.fn();
    const send = vi.fn().mockResolvedValue({ outcome: 'success' });
    const getAuthLinkKey = vi.fn().mockResolvedValue('auth-link-key');
    const update = (value: CimulateSessionUpdate) => {
        const callback = options?.messagingConfig.onSessionUpdate as
            | ((event: CimulateSessionUpdate) => void)
            | undefined;
        if (!callback) throw new Error('SDK session callback was not installed');
        callback(value);
    };
    const ready = (overrides: Partial<CimulatePrechatDetail> = {}, cancelable = true) => {
        const fields = vi.fn();
        const abort = vi.fn();
        const done = vi.fn();
        const event = new CustomEvent('onCimulateWidgetReady', {
            cancelable,
            detail: { routingAttributes: {}, setHiddenPrechatFields: fields, abort, done, ...overrides },
        });
        window.dispatchEvent(event);
        return { event, fields, abort, done };
    };
    const persist = (id: string, token = `token-${id}`) => {
        localStorage.setItem(conversationIdKey, JSON.stringify({ conversationId: id, storedAt: 1 }));
        sessionStorage.setItem(tokenKey, JSON.stringify({ accessToken: token }));
    };
    window.CimulateMessaging = {
        CIMULATE_WIDGET_READY_EVENT: 'onCimulateWidgetReady',
        injectMessagingWidget: (value) => {
            options = value as unknown as MessagingWidgetOptions;
            inject(value);
        },
        getAuthLinkKey,
        eventHandlers: {
            session: { resetConversation: reset, endConversation: end, sendMessage: send },
            components: { toggleWidgetOpen: toggleOpen, toggleWidgetMinimized: toggleMinimized },
        },
    };
    return {
        inject,
        reset,
        end,
        toggleOpen,
        toggleMinimized,
        send,
        getAuthLinkKey,
        ready,
        persist,
        update,
        get options() {
            return options;
        },
        get initialized() {
            return initialized;
        },
        created(id: string, token?: string) {
            persist(id, token);
            initialized = false;
            update({ reason: 'created', snapshot: { conversationId: id } });
            initialized = true;
        },
        resumed(id: string, token?: string) {
            persist(id, token);
            update({ reason: 'resumed', snapshot: { conversationId: id } });
            initialized = true;
        },
        ended(reason = 'ended') {
            for (const storage of [localStorage, sessionStorage]) {
                storage.removeItem(conversationIdKey);
                storage.removeItem(tokenKey);
            }
            update({ reason, snapshot: null });
            initialized = false;
        },
    };
}

export async function seedOwnedConversation(
    id: string,
    identity: CimulateIdentitySnapshot = guestIdentity(),
    context: CimulateStorefrontContext = testContext
) {
    const metadata = await import('./cimulate-context-session');
    const keys = { conversationIdKey, conversationTokenKey: tokenKey };
    const session = metadata.observeCimulateContextSession(keys, context);
    metadata.rememberCimulateContextConversation(keys, session, id, metadata.buildCimulateShopperKey(identity));
}
