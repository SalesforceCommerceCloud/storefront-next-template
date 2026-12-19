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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildConversationStorageKeys } from './cimulate-conversation';
import {
    buildCimulateContextKey,
    buildCimulateShopperKey,
    CIMULATE_CONTEXT_OBSERVED_EVENT,
    observeCimulateContextSession,
    readCimulateContextSession,
    rememberCimulateContextConversation,
} from './cimulate-context-session';

const keys = buildConversationStorageKeys('org', 'agent');
const metadataKey = `${keys.conversationIdKey}_context_session`;
const context = { siteId: 'RefArchGlobal', localeId: 'en-GB', currency: 'GBP' };

afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
});

describe('Cimulate context session', () => {
    it('uses a value tuple without delimiter collisions', () => {
        expect(buildCimulateContextKey(context)).toBe(JSON.stringify(['RefArchGlobal', 'en-GB', 'GBP']));
        expect(buildCimulateContextKey({ siteId: 'a:b', localeId: 'c', currency: 'd' })).not.toBe(
            buildCimulateContextKey({ siteId: 'a', localeId: 'b:c', currency: 'd' })
        );
    });

    it('records an unknown browser context at revision zero without adopting an SDK conversation', () => {
        sessionStorage.setItem(keys.conversationTokenKey, 'secret-token');
        localStorage.setItem(keys.conversationIdKey, JSON.stringify({ conversationId: 'legacy-conversation' }));

        expect(observeCimulateContextSession(keys, context)).toEqual({ version: 1, context, revision: 0 });
        expect(readCimulateContextSession(keys)).toEqual({ version: 1, context, revision: 0 });
        expect(localStorage.getItem(metadataKey)).toBeNull();
        expect(sessionStorage.getItem(metadataKey)).not.toContain('secret-token');
        expect(sessionStorage.getItem(keys.conversationTokenKey)).toBe('secret-token');
        expect(localStorage.getItem(keys.conversationIdKey)).toContain('legacy-conversation');
    });

    it('does not revise or write an unchanged value tuple', () => {
        const first = observeCimulateContextSession(keys, context);
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        expect(observeCimulateContextSession(keys, { ...context })).toEqual(first);
        expect(write).not.toHaveBeenCalled();
    });

    it('announces only successfully persisted context changes to the existing same-document controller', () => {
        const observed = vi.fn((event: Event) => {
            expect(event.type).toBe(CIMULATE_CONTEXT_OBSERVED_EVENT);
            expect(readCimulateContextSession(keys)).toBeDefined();
        });
        window.addEventListener(CIMULATE_CONTEXT_OBSERVED_EVENT, observed);
        try {
            observeCimulateContextSession(keys, context);
            expect(observed).toHaveBeenCalledTimes(1);
            expect(observed.mock.calls[0][0]).toHaveProperty('detail', {
                conversationIdKey: keys.conversationIdKey,
            });

            observeCimulateContextSession(keys, { ...context });
            expect(observed).toHaveBeenCalledTimes(1);
            observeCimulateContextSession(keys, { ...context, currency: 'EUR' });
            expect(observed).toHaveBeenCalledTimes(2);
        } finally {
            window.removeEventListener(CIMULATE_CONTEXT_OBSERVED_EVENT, observed);
        }
    });

    it('does not announce a context whose storage write failed', () => {
        const observed = vi.fn();
        window.addEventListener(CIMULATE_CONTEXT_OBSERVED_EVENT, observed);
        vi.spyOn(sessionStorage, 'setItem').mockImplementationOnce(() => {
            throw new Error('storage full');
        });
        try {
            expect(() => observeCimulateContextSession(keys, context)).toThrow('storage full');
            expect(observed).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener(CIMULATE_CONTEXT_OBSERVED_EVENT, observed);
        }
    });

    it('retires a remembered conversation on each context transition and keeps it across unopened visits', () => {
        const first = observeCimulateContextSession(keys, context);
        expect(rememberCimulateContextConversation(keys, first, 'conversation-a', 'shopper-a')).toBe(true);

        expect(observeCimulateContextSession(keys, { ...context, siteId: 'OtherSite' })).toEqual({
            version: 1,
            context: { ...context, siteId: 'OtherSite' },
            revision: 1,
            retiredConversationId: 'conversation-a',
        });
        expect(observeCimulateContextSession(keys, context)).toEqual({
            version: 1,
            context,
            revision: 2,
            retiredConversationId: 'conversation-a',
        });
        expect(rememberCimulateContextConversation(keys, first, 'late-conversation', 'shopper-a')).toBe(false);
        expect(readCimulateContextSession(keys)?.conversation).toBeUndefined();
    });

    it.each(['siteId', 'localeId', 'currency'] as const)('revises when %s changes', (field) => {
        observeCimulateContextSession(keys, context);
        const next = { ...context, [field]: 'changed' };
        expect(observeCimulateContextSession(keys, next)).toEqual({ version: 1, context: next, revision: 1 });
    });

    it('requires both the current revision and tuple before remembering a conversation', () => {
        const session = observeCimulateContextSession(keys, context);
        expect(rememberCimulateContextConversation(keys, { ...session, revision: 1 }, 'stale')).toBe(false);
        expect(
            rememberCimulateContextConversation(keys, { ...session, context: { ...context, currency: 'USD' } }, 'stale')
        ).toBe(false);
        expect(rememberCimulateContextConversation(keys, session, 'current', 'owner')).toBe(true);
        expect(readCimulateContextSession(keys)?.conversation).toEqual({ id: 'current', shopperKey: 'owner' });
    });

    it('retains the retired ID after a new conversation is remembered for late snapshot rejection', () => {
        const first = observeCimulateContextSession(keys, context);
        rememberCimulateContextConversation(keys, first, 'retired');
        const next = observeCimulateContextSession(keys, { ...context, currency: 'EUR' });
        expect(rememberCimulateContextConversation(keys, next, 'current')).toBe(true);
        expect(readCimulateContextSession(keys)).toEqual({
            ...next,
            conversation: { id: 'current' },
            retiredConversationId: 'retired',
        });
    });

    it('rejects a retired conversation even when its late snapshot reaches the current context handler', () => {
        const first = observeCimulateContextSession(keys, context);
        rememberCimulateContextConversation(keys, first, 'conversation-a');
        const current = observeCimulateContextSession(keys, { ...context, currency: 'EUR' });

        expect(rememberCimulateContextConversation(keys, current, 'conversation-a', 'shopper-a')).toBe(false);
        expect(readCimulateContextSession(keys)).toEqual(current);
    });

    it('isolates deployments while sharing no metadata through localStorage', () => {
        observeCimulateContextSession(keys, context);
        expect(readCimulateContextSession(buildConversationStorageKeys('other-org', 'agent'))).toBeUndefined();
        sessionStorage.clear();
        localStorage.setItem(metadataKey, JSON.stringify({ version: 1, context, revision: 0 }));
        expect(readCimulateContextSession(keys)).toBeUndefined();
    });

    it.each([
        'not-json',
        'null',
        '[]',
        JSON.stringify({ version: 2, context, revision: 0 }),
        JSON.stringify({ version: 1, context, revision: -1 }),
        JSON.stringify({ version: 1, context, revision: 0.5 }),
        JSON.stringify({ version: 1, context: { ...context, currency: ' ' }, revision: 0 }),
        JSON.stringify({ version: 1, context, revision: 0, conversation: { id: '' } }),
        JSON.stringify({ version: 1, context, revision: 0, conversation: { id: 'id', shopperKey: 42 } }),
        JSON.stringify({ version: 1, context, revision: 0, retiredConversationId: false }),
        JSON.stringify({ version: 1, context, revision: 0, accessToken: 'must-not-archive' }),
        JSON.stringify({ version: 1, context, revision: 0, conversation: { id: 'id', token: 'must-not-archive' } }),
    ])('rejects malformed metadata: %s', (raw) => {
        sessionStorage.setItem(metadataKey, raw);
        expect(readCimulateContextSession(keys)).toBeUndefined();
    });

    it('propagates storage access and write errors for the caller to fail closed', () => {
        vi.spyOn(sessionStorage, 'getItem').mockImplementationOnce(() => {
            throw new Error('storage blocked');
        });
        expect(() => readCimulateContextSession(keys)).toThrow('storage blocked');
        vi.spyOn(sessionStorage, 'setItem').mockImplementationOnce(() => {
            throw new Error('storage full');
        });
        expect(() => observeCimulateContextSession(keys, context)).toThrow('storage full');
    });
});

describe('buildCimulateShopperKey', () => {
    it('uses the identity subject and type independently of the site', () => {
        expect(
            buildCimulateShopperKey({ siteId: 'one', userType: 'registered', customerId: 'customer', usid: 'usid' })
        ).toBe(JSON.stringify(['registered', 'customer']));
        expect(buildCimulateShopperKey({ siteId: 'two', userType: 'registered', customerId: 'customer' })).toBe(
            JSON.stringify(['registered', 'customer'])
        );
        expect(
            buildCimulateShopperKey({ siteId: 'one', userType: 'guest', usid: 'guest-usid', customerId: 'ignored' })
        ).toBe(JSON.stringify(['guest', 'guest-usid']));
    });

    it('leaves an unknown or blank subject undefined', () => {
        expect(buildCimulateShopperKey()).toBeUndefined();
        expect(buildCimulateShopperKey({ siteId: 'one', userType: 'registered', usid: 'guest' })).toBeUndefined();
        expect(buildCimulateShopperKey({ siteId: 'one', userType: 'registered', customerId: ' ' })).toBeUndefined();
        expect(buildCimulateShopperKey({ siteId: 'one', userType: 'guest', usid: '' })).toBeUndefined();
    });
});
