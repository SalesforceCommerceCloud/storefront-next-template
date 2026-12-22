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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CimulateStorefrontContext, CimulatePrechatDetail } from './cimulate.utils';

const loggerError = vi.hoisted(() => vi.fn());
const loggerInfo = vi.hoisted(() => vi.fn());
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: loggerError, warn: vi.fn(), info: loggerInfo }) }));

const config = {
    commerceClientScriptSourceUrl: 'https://cdn.search.cimulate.ai/copilot-widget/1.57.0/messaging.umd.js',
    scrt2Url: 'https://scrt.example.com',
    salesforceOrgId: 'org',
    esDeveloperName: 'agent',
};
const context: CimulateStorefrontContext = { siteId: 'RefArch', localeId: 'en-US', currency: 'USD' };
const identity = { siteId: 'RefArch', userType: 'guest' as const, usid: 'shopper' };

const expectedPrechatMetadata = {
    Language: 'en_US',
    DomainUrl: window.location.origin,
    OrganizationId: 'org',
    isCartMgmtSupported: 'false',
    UsId: 'shopper',
};

async function setup() {
    const conversation = await import('./cimulate-conversation');
    const metadata = await import('./cimulate-context-session');
    const { CimulateSessionController } = await import('./cimulate-session-controller');
    const keys = conversation.buildConversationStorageKeys('org', 'agent');
    const resetConversation = vi.fn();
    const sendMessage = vi.fn().mockResolvedValue({ outcome: 'success' });
    const toggleWidgetOpen = vi.fn();
    window.CimulateMessaging = {
        CIMULATE_WIDGET_READY_EVENT: 'ready',
        injectMessagingWidget: vi.fn(),
        eventHandlers: { session: { resetConversation, sendMessage }, components: { toggleWidgetOpen } },
    };
    const controller = new CimulateSessionController(config);
    const unsubscribe = controller.subscribe(() => {});
    controller.updateDesired(config, context, identity);
    const persist = (id: string, token = `token-${id}`) => {
        localStorage.setItem(keys.conversationIdKey, JSON.stringify({ conversationId: id }));
        sessionStorage.setItem(keys.conversationTokenKey, JSON.stringify({ accessToken: token }));
    };
    const ready = () => {
        const setHiddenPrechatFields = vi.fn();
        const detail: CimulatePrechatDetail = { setHiddenPrechatFields, abort: vi.fn(), done: vi.fn() };
        window.dispatchEvent(new CustomEvent('ready', { cancelable: true, detail }));
        return setHiddenPrechatFields;
    };
    const created = async (id: string, token?: string) => {
        persist(id, token);
        controller.onSessionUpdate({ reason: 'created', snapshot: { conversationId: id } });
        await vi.advanceTimersByTimeAsync(0);
    };
    return {
        controller,
        unsubscribe,
        keys,
        resetConversation,
        sendMessage,
        toggleWidgetOpen,
        persist,
        ready,
        created,
        metadata,
        conversation,
    };
}

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    loggerError.mockClear();
    loggerInfo.mockClear();
});
afterEach(async () => {
    (await import('./cimulate-availability')).quarantineCimulateWidget();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    document
        .querySelectorAll('[data-cimulate-context-pending], [data-cimulate-quarantine], [data-cimulate-restoring]')
        .forEach((element) => element.remove());
    document.querySelectorAll('[data-cimulate-controller-test]').forEach((element) => element.remove());
    delete window.CimulateMessaging;
});

describe('CimulateSessionController conversation boundaries', () => {
    it.each([
        { label: 'unknown', nextIdentity: undefined },
        { label: 'guest without public USID', nextIdentity: { siteId: 'RefArch', userType: 'guest' as const } },
        {
            label: 'registered without USID',
            nextIdentity: { siteId: 'RefArch', userType: 'registered' as const, customerId: 'current-customer' },
        },
    ])('clears a stale configured USID before $label conversation creation', async ({ nextIdentity }) => {
        const h = await setup();
        const currentConfig = {
            ...config,
            routingAttributes: {
                queue: 'sales',
                UsId: 'previous-shopper',
                OrganizationId: 'previous-org',
                DomainUrl: 'https://previous.example.com',
                Language: 'fr_FR',
            },
        };
        h.controller.updateDesired(currentConfig, context, nextIdentity);
        h.controller.prepare();
        const fields = h.ready();
        expect(fields).toHaveBeenCalledExactlyOnceWith({
            queue: 'sales',
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'USD',
            Language: 'en_US',
            OrganizationId: 'org',
            DomainUrl: window.location.origin,
            isCartMgmtSupported: 'false',
            UsId: '',
        });
        expect(loggerInfo).toHaveBeenCalledExactlyOnceWith('Shopper Agent prechat', {
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'USD',
        });
    });

    it('allows slow SDK authentication and conversation creation while keeping actions blocked until proof', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        h.controller.engage();
        await vi.advanceTimersByTimeAsync(20000);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(false);
        expect(h.controller.getActive()).toBeUndefined();
        expect(h.controller.isHidden()).toBe(true);
        h.ready();
        await vi.advanceTimersByTimeAsync(20000);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(false);
        await h.created('slow-creation');
        expect(h.controller.getActive()?.id).toBe('slow-creation');
        await vi.advanceTimersByTimeAsync(180000);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(false);
    });

    it('bounds stalled startup even when repeated open events arrive', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.engage();
        await vi.advanceTimersByTimeAsync(40000);
        h.controller.engage(true);
        await vi.advanceTimersByTimeAsync(40000);
        h.controller.engage(true);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(false);
        await vi.advanceTimersByTimeAsync(10000);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(true);
        expect(loggerError).toHaveBeenCalledWith('Cimulate context session unavailable', {
            code: 'CONVERSATION_STARTUP_TIMEOUT',
        });
    });

    it('bounds creation separately after prechat has supplied the current context', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.engage();
        await vi.advanceTimersByTimeAsync(80000);
        h.ready();
        await vi.advanceTimersByTimeAsync(74000);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(false);
        await vi.advanceTimersByTimeAsync(1000);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(true);
        expect(loggerError).toHaveBeenCalledWith('Cimulate context session unavailable', {
            code: 'CONVERSATION_CREATION_TIMEOUT',
        });
    });

    it('keeps the overall reset deadline when prechat starts near its end', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('old-context');
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        await vi.advanceTimersByTimeAsync(100000);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(false);
        h.ready();
        h.controller.engage(true);
        await vi.advanceTimersByTimeAsync(20000);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(true);
        expect(loggerError).toHaveBeenCalledWith('Cimulate context session unavailable', {
            code: 'CONVERSATION_RESET_TIMEOUT',
        });
    });

    it('waits for persisted creation proof before exposing UI or sending queued host messages', async () => {
        const h = await setup();
        const actions = await import('./cimulate.utils');
        actions.openAgentWidgetAndSendMessage('Find a coat.');
        expect(h.controller.prepare()).toBe(true);
        const fields = h.ready();
        expect(fields).toHaveBeenCalledWith({
            ...expectedPrechatMetadata,
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'USD',
            UsId: 'shopper',
        });
        h.persist('one');
        h.controller.onSessionUpdate({ reason: 'refreshed', snapshot: { conversationId: 'one' } });
        expect(h.controller.getActive()).toBeUndefined();
        expect(h.sendMessage).not.toHaveBeenCalled();
        await h.created('one');
        expect(h.controller.getActive()?.id).toBe('one');
        expect(h.sendMessage).toHaveBeenCalledExactlyOnceWith('Find a coat.');
        expect(h.metadata.readCimulateContextSession(h.keys)?.conversation).toEqual({ id: 'one' });
        h.controller.acknowledgeIdentity(identity, h.controller.getActive()?.generation ?? -1);
        expect(h.metadata.readCimulateContextSession(h.keys)?.conversation?.shopperKey).toBe(
            h.metadata.buildCimulateShopperKey(identity)
        );
    });

    it('resumes only metadata with matching current context, stored ID, and known shopper after SDK confirmation', async () => {
        const h = await setup();
        const session = h.metadata.observeCimulateContextSession(h.keys, context);
        h.metadata.rememberCimulateContextConversation(
            h.keys,
            session,
            'owned',
            h.metadata.buildCimulateShopperKey(identity)
        );
        h.persist('owned');
        expect(h.controller.prepare()).toBe(true);
        expect(h.conversation.readCimulateConversationId(h.keys.conversationIdKey)).toBe('owned');
        expect(h.controller.getActive()).toBeUndefined();
        h.controller.onSessionUpdate({ reason: 'refreshed', snapshot: { conversationId: 'owned' } });
        expect(h.controller.getActive()).toBeUndefined();
        h.controller.onSessionUpdate({ reason: 'resumed', snapshot: { conversationId: 'owned' } });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.controller.getActive()?.id).toBe('owned');
        expect(h.resetConversation).not.toHaveBeenCalled();
    });

    it.each([
        'legacy',
        'unknown-shopper',
        'other-shopper',
        'wrong-id',
    ])('starts fresh before initialization for %s saved state', async (kind) => {
        const h = await setup();
        const session = h.metadata.observeCimulateContextSession(h.keys, context);
        if (kind !== 'legacy')
            h.metadata.rememberCimulateContextConversation(
                h.keys,
                session,
                kind === 'wrong-id' ? 'different' : 'old',
                kind === 'unknown-shopper' ? undefined : 'other'
            );
        h.persist('old');
        h.controller.prepare();
        expect(h.conversation.readCimulateConversationId(h.keys.conversationIdKey)).toBeUndefined();
        expect(h.conversation.readCimulateConversationToken(h.keys.conversationTokenKey)).toBeUndefined();
        expect(h.resetConversation).not.toHaveBeenCalled();
        h.ready();
        await h.created('fresh');
        expect(h.controller.getActive()?.id).toBe('fresh');
    });

    it.each([
        { siteId: 'Global' },
        { localeId: 'fr-FR' },
        { currency: 'GBP' },
    ])('starts a new owned conversation when context changes by %j', async (change) => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('one');
        h.controller.updateDesired(config, { ...context, ...change }, identity);
        expect(h.resetConversation).toHaveBeenCalledOnce();
        expect(h.controller.getActive()).toBeUndefined();
        const fields = h.ready();
        expect(fields).toHaveBeenCalledWith({
            ...expectedPrechatMetadata,
            SiteId: change.siteId ?? 'RefArch',
            Locale: change.localeId ?? 'en-US',
            Language: change.localeId === 'fr-FR' ? 'fr_FR' : 'en_US',
            Currency: change.currency ?? 'USD',
            UsId: 'shopper',
        });
        h.persist('one', 'rotated-token');
        h.controller.onSessionUpdate({ reason: 'created', snapshot: { conversationId: 'one' } });
        expect(h.controller.getActive()).toBeUndefined();
        await h.created('two');
        expect(h.controller.getActive()?.id).toBe('two');
    });

    it('creates three IDs for A → B → A and does not reset unchanged values or a detached remount', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('A1');
        h.controller.updateDesired(config, { ...context }, identity);
        const unsubscribe = h.controller.subscribe(() => {});
        unsubscribe();
        expect(h.controller.prepare()).toBe(false);
        expect(h.resetConversation).not.toHaveBeenCalled();
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        h.ready();
        await h.created('B');
        h.controller.updateDesired(config, context, identity);
        h.ready();
        await h.created('A2');
        expect(h.resetConversation).toHaveBeenCalledTimes(2);
        expect(h.controller.getActive()?.id).toBe('A2');
        expect(h.metadata.readCimulateContextSession(h.keys)?.revision).toBe(2);
    });

    it('coalesces rapid changes and defers stale initial reconciliation until after the SDK initialized latch', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        h.controller.updateDesired(config, { ...context, currency: 'EUR' }, identity);
        expect(h.resetConversation).not.toHaveBeenCalled();
        let initialized = false;
        h.resetConversation.mockImplementation(() => {
            expect(initialized).toBe(true);
        });
        h.persist('initial');
        h.controller.onSessionUpdate({ reason: 'created', snapshot: { conversationId: 'initial' } });
        expect(h.resetConversation).not.toHaveBeenCalled();
        expect(h.controller.getActive()).toBeUndefined();
        initialized = true;
        await vi.advanceTimersByTimeAsync(0);
        expect(h.resetConversation).toHaveBeenCalledOnce();
        h.controller.updateDesired(config, { ...context, currency: 'CAD' }, identity);
        expect(h.ready()).toHaveBeenCalledWith({
            ...expectedPrechatMetadata,
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'CAD',
            UsId: 'shopper',
        });
        h.controller.updateDesired(config, { ...context, currency: 'JPY' }, identity);
        await h.created('stale-CAD');
        expect(h.controller.getActive()).toBeUndefined();
        expect(h.resetConversation).toHaveBeenCalledTimes(2);
        h.ready();
        await h.created('current-JPY');
        expect(h.controller.getActive()?.id).toBe('current-JPY');
    });

    it.each(['missing', 'throws', 'timeout'])('stays hidden and quarantines when reset %s', async (failure) => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('one');
        if (failure === 'missing') {
            if (window.CimulateMessaging?.eventHandlers?.session)
                delete window.CimulateMessaging.eventHandlers.session.resetConversation;
        }
        if (failure === 'throws')
            h.resetConversation.mockImplementation(() => {
                throw new Error('private');
            });
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        await vi.advanceTimersByTimeAsync(120000);
        expect(h.controller.getActive()).toBeUndefined();
        const availability = await import('./cimulate-availability');
        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
    });

    it('updates an already-owned token on refresh so identity checks and the next context reset remain valid', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('one');
        const active = h.controller.getActive();
        h.persist('one', 'refreshed-token');
        h.controller.onSessionUpdate({ reason: 'refreshed', snapshot: { conversationId: 'one' } });
        expect(active && h.controller.isActive(active)).toBe(true);
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        expect(h.resetConversation).toHaveBeenCalledOnce();
        h.ready();
        await h.created('two', 'new-context-token');
        expect(h.controller.getActive()?.id).toBe('two');
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(false);
    });

    it('accepts same-ID reconnect callbacks without a new confirmation or duplicate identity link', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('one');
        const active = h.controller.getActive();
        h.persist('one', 'reconnected-token');
        h.controller.onSessionUpdate({ reason: 'resumed', snapshot: { conversationId: 'one' } });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.controller.getActive()).toBe(active);
        expect(active?.token).toBe('reconnected-token');
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(false);
    });

    it('never establishes ownership from unknown or different-ID refresh callbacks', async () => {
        const h = await setup();
        h.controller.prepare();
        h.persist('unknown');
        h.controller.onSessionUpdate({ reason: 'refreshed', snapshot: { conversationId: 'unknown' } });
        expect(h.controller.getActive()).toBeUndefined();
        h.ready();
        await h.created('one');
        const active = h.controller.getActive();
        h.controller.onSessionUpdate({ reason: 'refreshed', snapshot: { conversationId: 'old' } });
        expect(h.controller.getActive()).toBe(active);
        expect(active?.token).toBe('token-one');
    });

    it('keeps logout hidden through asynchronous end dispatch and only engages a queued intent after end proof', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        h.ready();
        await h.created('registered');
        h.toggleWidgetOpen.mockClear();
        const actions = await import('./cimulate.utils');
        h.controller.beginLogout();
        h.controller.finishLogout();
        expect(h.controller.isHidden()).toBe(true);
        actions.openAgentWidgetAndSendMessage('Guest message.');
        expect(h.toggleWidgetOpen).not.toHaveBeenCalled();
        expect(h.sendMessage).not.toHaveBeenCalled();
        expect(h.controller.getActive()).toBeUndefined();
        localStorage.removeItem(h.keys.conversationIdKey);
        sessionStorage.removeItem(h.keys.conversationTokenKey);
        h.controller.onSessionUpdate({ reason: 'ended', snapshot: null });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.toggleWidgetOpen).toHaveBeenCalledExactlyOnceWith(true);
        h.ready();
        await h.created('guest');
        expect(h.sendMessage).toHaveBeenCalledExactlyOnceWith('Guest message.');
    });

    it('keeps logout unavailable when SDK storage cannot be read instead of treating errors as absence', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('private');
        h.controller.beginLogout();
        const read = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
            throw new Error('private storage');
        });
        const sessionRead = vi.spyOn(window.sessionStorage, 'getItem').mockImplementation(() => {
            throw new Error('private storage');
        });
        h.controller.finishLogout();
        expect(h.controller.isHidden()).toBe(true);
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(true);
        read.mockRestore();
        sessionRead.mockRestore();
    });

    it('accepts verified native end without erasing a later active session on a stale null callback', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('one');
        localStorage.removeItem(h.keys.conversationIdKey);
        sessionStorage.removeItem(h.keys.conversationTokenKey);
        h.controller.onSessionUpdate({ reason: 'ended', snapshot: null });
        expect(h.controller.getActive()).toBeUndefined();
        expect(h.controller.isHidden()).toBe(false);
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        expect(h.resetConversation).not.toHaveBeenCalled();
        h.ready();
        await h.created('two');
        h.controller.onSessionUpdate({ reason: 'ended', snapshot: null });
        expect(h.controller.getActive()?.id).toBe('two');
    });

    it('invalidates an idle prevalidated resume before the first engagement when context changes', async () => {
        const h = await setup();
        const session = h.metadata.observeCimulateContextSession(h.keys, context);
        h.metadata.rememberCimulateContextConversation(
            h.keys,
            session,
            'owned-A',
            h.metadata.buildCimulateShopperKey(identity)
        );
        h.persist('owned-A');
        h.controller.prepare();
        h.controller.didInject();
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        h.toggleWidgetOpen.mockImplementation(() => {
            expect(h.conversation.readCimulateConversationId(h.keys.conversationIdKey)).toBeUndefined();
            expect(h.conversation.readCimulateConversationToken(h.keys.conversationTokenKey)).toBeUndefined();
        });
        h.controller.engage();
        expect(h.toggleWidgetOpen).toHaveBeenCalledOnce();
        expect(h.resetConversation).not.toHaveBeenCalled();
        h.ready();
        await h.created('fresh-B');
        expect(h.controller.getActive()?.id).toBe('fresh-B');
    });

    it('does not replace a captured in-flight attempt when duplicate prechat arrives for a newer desired context', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        h.ready();
        await h.created('original-USD');
        expect(h.controller.getActive()).toBeUndefined();
        expect(h.resetConversation).toHaveBeenCalledOnce();
        h.ready();
        await h.created('current-GBP');
        expect(h.controller.getActive()?.session.context.currency).toBe('GBP');
    });

    it('does not erase known durable shopper ownership after an optional identity is temporarily unavailable', async () => {
        const h = await setup();
        h.controller.prepare();
        h.ready();
        await h.created('one');
        const generation = h.controller.getActive()?.generation ?? -1;
        h.controller.acknowledgeIdentity(identity, generation);
        h.controller.acknowledgeIdentity(undefined, generation);
        expect(h.metadata.readCimulateContextSession(h.keys)?.conversation?.shopperKey).toBe(
            h.metadata.buildCimulateShopperKey(identity)
        );
    });

    it.each([
        undefined,
        { siteId: 'RefArch', userType: 'registered' as const, customerId: 'other' },
    ])('revalidates the current shopper before engaging an idle resume candidate (%j)', async (nextIdentity) => {
        const h = await setup();
        const session = h.metadata.observeCimulateContextSession(h.keys, context);
        h.metadata.rememberCimulateContextConversation(
            h.keys,
            session,
            'owned',
            h.metadata.buildCimulateShopperKey(identity)
        );
        h.persist('owned');
        h.controller.prepare();
        h.controller.didInject();
        h.controller.updateDesired(config, context, nextIdentity);
        h.toggleWidgetOpen.mockImplementation(() => {
            expect(h.conversation.readCimulateConversationId(h.keys.conversationIdKey)).toBeUndefined();
        });
        h.controller.engage();
        expect(h.toggleWidgetOpen).toHaveBeenCalledOnce();
        expect(h.conversation.readCimulateConversationId(h.keys.conversationIdKey)).toBeUndefined();
        expect(h.resetConversation).not.toHaveBeenCalled();
    });

    it('quarantines an unowned resumed session without resetting or relabeling it', async () => {
        const h = await setup();
        h.controller.prepare();
        h.persist('foreign');
        h.controller.onSessionUpdate({ reason: 'resumed', snapshot: { conversationId: 'foreign' } });
        expect(h.resetConversation).not.toHaveBeenCalled();
        expect(h.controller.getActive()).toBeUndefined();
        expect((await import('./cimulate-availability')).isCimulateWidgetQuarantined()).toBe(true);
    });
});

describe('CimulateSessionController cached-page restoration', () => {
    it('pauses a stable active conversation and resumes it without injecting or resetting the SDK', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        h.ready();
        await h.created('stable');
        const active = h.controller.getActive();
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        expect(h.controller.getActive()).toBeUndefined();
        expect(h.controller.isHidden()).toBe(true);
        expect(availability.isCimulateWidgetQuarantined()).toBe(false);
        expect(availability.canResumeCimulateRestoration(epoch)).toBe(true);
        expect(availability.completeCimulateRestoration(epoch)).toBe(true);
        const resumed = h.controller.getActive();
        expect(resumed).toEqual({ ...active, sequence: (active?.sequence ?? 0) + 1 });
        expect(resumed).not.toBe(active);
        expect(active && h.controller.isActive(active)).toBe(false);
        expect(resumed && h.controller.isActive(resumed)).toBe(true);
        expect(h.controller.prepare()).toBe(false);
        expect(window.CimulateMessaging?.injectMessagingWidget).not.toHaveBeenCalled();
        expect(h.resetConversation).not.toHaveBeenCalled();
    });

    it('keeps a resumed active conversation hidden until the Window subscribes again', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        h.ready();
        await h.created('stable');
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        h.unsubscribe();
        expect(availability.completeCimulateRestoration(epoch)).toBe(true);
        expect(h.controller.getActive()).toBeUndefined();
        expect(h.controller.isHidden()).toBe(true);
        h.controller.subscribe(() => {});
        expect(h.controller.getActive()?.id).toBe('stable');
        expect(h.controller.isHidden()).toBe(false);
    });

    it('allows an unopened injected widget to resume and open only after validation', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        h.controller.engage();
        expect(h.toggleWidgetOpen).not.toHaveBeenCalled();
        expect(availability.completeCimulateRestoration(epoch)).toBe(true);
        expect(h.controller.isHidden()).toBe(false);
        h.controller.engage();
        expect(h.toggleWidgetOpen).toHaveBeenCalledExactlyOnceWith(true);
    });

    it.each([
        'startup',
        'creation',
        'settling',
        'reset',
        'logout',
    ])('refuses to resume an in-flight %s transition and cancels its frozen timers', async (transition) => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        if (transition === 'startup') h.controller.engage();
        else {
            h.ready();
            if (transition !== 'creation') {
                if (transition === 'settling') {
                    h.persist('pending');
                    h.controller.onSessionUpdate({ reason: 'created', snapshot: { conversationId: 'pending' } });
                } else {
                    await h.created('stable');
                    if (transition === 'reset')
                        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
                    else h.controller.beginLogout();
                }
            }
        }
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        expect(availability.canResumeCimulateRestoration(epoch)).toBe(false);
        await vi.advanceTimersByTimeAsync(300000);
        expect(h.controller.getActive()).toBeUndefined();
        expect(availability.isCimulateWidgetQuarantined()).toBe(false);
    });

    it('rejects replaced SDK ownership without resetting or changing the replacement storage', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        h.ready();
        await h.created('owned');
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        h.persist('foreign');
        expect(availability.completeCimulateRestoration(epoch)).toBe(false);
        expect(h.resetConversation).not.toHaveBeenCalled();
        expect(h.conversation.readCimulateConversationId(h.keys.conversationIdKey)).toBe('foreign');
    });

    it('rejects changes to the SDK fallback storage even when its preferred stored ID still matches', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        h.ready();
        await h.created('owned');
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        sessionStorage.setItem(h.keys.conversationIdKey, JSON.stringify({ conversationId: 'foreign' }));
        expect(h.conversation.readCimulateConversationId(h.keys.conversationIdKey)).toBe('owned');
        expect(availability.completeCimulateRestoration(epoch)).toBe(false);
        expect(h.resetConversation).not.toHaveBeenCalled();
    });

    it('keeps an unopened widget gated when SDK storage cannot be read', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
            throw new Error('storage unavailable');
        });
        expect(availability.completeCimulateRestoration(epoch)).toBe(false);
        expect(h.controller.isHidden()).toBe(true);
    });

    it('rejects a replaced SDK object while preserving its stored conversation', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        window.CimulateMessaging = { ...window.CimulateMessaging, injectMessagingWidget: vi.fn() };
        expect(availability.completeCimulateRestoration(epoch)).toBe(false);
        expect(h.resetConversation).not.toHaveBeenCalled();
    });

    it('refuses a session refresh during validation even if the stored ID and token are unchanged', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        h.ready();
        await h.created('owned');
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        expect(availability.canResumeCimulateRestoration(epoch)).toBe(true);
        h.controller.onSessionUpdate({ reason: 'refreshed', snapshot: { conversationId: 'owned' } });
        expect(availability.completeCimulateRestoration(epoch)).toBe(false);
        expect(h.controller.getActive()).toBeUndefined();
    });

    it('does not write frozen desired context or adopt callbacks while validation is pending', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        h.metadata.observeCimulateContextSession(h.keys, { ...context, currency: 'GBP' });
        h.controller.updateDesired(config, context, identity);
        expect(h.metadata.readCimulateContextSession(h.keys)?.context.currency).toBe('GBP');
        expect(availability.canResumeCimulateRestoration(epoch)).toBe(false);
        h.persist('unverified');
        h.controller.onSessionUpdate({ reason: 'created', snapshot: { conversationId: 'unverified' } });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.controller.getActive()).toBeUndefined();
        expect(h.metadata.readCimulateContextSession(h.keys)?.conversation).toBeUndefined();
    });

    it('prevents and aborts prechat that arrives during validation without using frozen fields', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        const detail: CimulatePrechatDetail = { setHiddenPrechatFields: vi.fn(), abort: vi.fn(), done: vi.fn() };
        const event = new CustomEvent('ready', { cancelable: true, detail });
        window.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(detail.abort).toHaveBeenCalledOnce();
        expect(detail.setHiddenPrechatFields).not.toHaveBeenCalled();
        expect(availability.canResumeCimulateRestoration(epoch)).toBe(false);
        expect(availability.isCimulateWidgetQuarantined()).toBe(false);
    });
});

describe('CimulateSessionController portal observation', () => {
    const portal = (merchantInert = false): HTMLDivElement => {
        const element = document.createElement('div');
        element.className = 'commerce-client-shopper-agent';
        element.setAttribute('data-cimulate-controller-test', '');
        if (merchantInert) element.setAttribute('inert', 'merchant');
        return element;
    };

    it('discovers once per hidden period and never rescans the document for unrelated mutations or repeated waits', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        const discover = vi.spyOn(document, 'querySelectorAll');
        const observe = vi.spyOn(MutationObserver.prototype, 'observe');
        h.controller.engage();
        expect(discover).toHaveBeenCalledExactlyOnceWith('.commerce-client-shopper-agent');
        expect(observe).toHaveBeenCalledOnce();
        h.controller.engage(true);
        h.ready();
        const unrelated = document.createElement('section');
        unrelated.setAttribute('data-cimulate-controller-test', '');
        unrelated.innerHTML = '<article>Unrelated storefront content</article>';
        document.body.appendChild(unrelated);
        await Promise.resolve();
        unrelated.firstChild?.appendChild(document.createTextNode('updated'));
        await Promise.resolve();
        unrelated.remove();
        await Promise.resolve();
        expect(discover).toHaveBeenCalledExactlyOnceWith('.commerce-client-shopper-agent');
        expect(observe).toHaveBeenCalledOnce();
    });

    it('gates direct, wrapped, and multiple late portals while retaining merchant inert ownership', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        const initial = portal();
        const merchant = portal(true);
        document.body.append(initial, merchant);
        h.controller.engage();
        expect(initial).toHaveAttribute('inert', '');
        expect(merchant).toHaveAttribute('inert', 'merchant');
        const direct = portal();
        const wrapper = document.createElement('section');
        wrapper.setAttribute('data-cimulate-controller-test', '');
        const nested = portal();
        const nestedMerchant = portal(true);
        wrapper.append(nested, nestedMerchant);
        document.body.append(direct, wrapper);
        // The existing CSS gate covers insertion before the mutation callback runs.
        expect(direct).not.toBeVisible();
        expect(nested).not.toBeVisible();
        await Promise.resolve();
        expect(direct).toHaveAttribute('inert', '');
        expect(nested).toHaveAttribute('inert', '');
        expect(nestedMerchant).toHaveAttribute('inert', 'merchant');
        const detached = portal();
        document.body.appendChild(detached);
        detached.remove();
        initial.remove();
        await Promise.resolve();
        expect(detached).not.toHaveAttribute('inert');
        h.ready();
        await h.created('available');
        for (const owned of [initial, direct, nested]) expect(owned).not.toHaveAttribute('inert');
        expect(merchant).toHaveAttribute('inert', 'merchant');
        expect(nestedMerchant).toHaveAttribute('inert', 'merchant');
        expect(direct).toBeVisible();
        expect(document.querySelector('[data-cimulate-context-pending]')).toBeNull();
    });

    it('disconnects while available and discovers existing portals again only for the next hidden period', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        const discover = vi.spyOn(document, 'querySelectorAll');
        const observe = vi.spyOn(MutationObserver.prototype, 'observe');
        const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
        h.ready();
        await h.created('first');
        expect(discover).toHaveBeenCalledExactlyOnceWith('.commerce-client-shopper-agent');
        expect(observe).toHaveBeenCalledOnce();
        expect(disconnect).toHaveBeenCalledOnce();
        const between = portal();
        document.body.appendChild(between);
        await Promise.resolve();
        expect(between).not.toHaveAttribute('inert');
        h.controller.updateDesired(config, { ...context, currency: 'GBP' }, identity);
        expect(between).toHaveAttribute('inert', '');
        h.controller.engage(true);
        h.ready();
        expect(discover).toHaveBeenCalledTimes(2);
        expect(observe).toHaveBeenCalledTimes(2);
        await h.created('second');
        expect(between).not.toHaveAttribute('inert');
        expect(disconnect).toHaveBeenCalledTimes(2);
    });

    it('disconnects on quarantine while preserving the permanent CSS and inert gate', async () => {
        const h = await setup();
        h.controller.prepare();
        const current = portal();
        document.body.appendChild(current);
        h.controller.engage();
        const discover = vi.spyOn(document, 'querySelectorAll');
        const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
        (await import('./cimulate-availability')).quarantineCimulateWidget();
        expect(disconnect).toHaveBeenCalledOnce();
        expect(current).toHaveAttribute('inert', '');
        expect(current).not.toBeVisible();
        const late = portal();
        document.body.appendChild(late);
        await Promise.resolve();
        expect(discover).not.toHaveBeenCalled();
        expect(late).not.toBeVisible();
    });

    it('observes late portals during a cached-page restore and releases only host-owned inert on resume', async () => {
        const h = await setup();
        h.controller.prepare();
        h.controller.didInject();
        h.ready();
        await h.created('stable');
        const availability = await import('./cimulate-availability');
        const epoch = availability.beginCimulateRestoration();
        const direct = portal();
        const merchant = portal(true);
        document.body.append(direct, merchant);
        await Promise.resolve();
        expect(direct).toHaveAttribute('inert', '');
        expect(merchant).toHaveAttribute('inert', 'merchant');
        expect(availability.completeCimulateRestoration(epoch)).toBe(true);
        expect(h.controller.getActive()?.id).toBe('stable');
        expect(direct).not.toHaveAttribute('inert');
        expect(merchant).toHaveAttribute('inert', 'merchant');
        expect(direct).toBeVisible();
    });
});
