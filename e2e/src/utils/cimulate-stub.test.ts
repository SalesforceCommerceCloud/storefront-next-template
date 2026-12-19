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

import { runInNewContext } from 'node:vm';
import type { Request, Route } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CIMULATE_E2E_CONFIG,
    CIMULATE_E2E_CREATION_HISTORY_KEY,
    getCapturedTokenBridgeRequests,
    installCimulateStubHooks,
} from './cimulate-stub';

describe('Cimulate E2E observations', () => {
    const state = {
        injectCalls: 1,
        authLinkKeyCalls: 1,
        completedTokenBridgeCalls: 1,
        endConversationCalls: 0,
        endingConversation: false,
        initialized: true,
        currentConversationId: 'conversation-b',
        startConversation: vi.fn(),
    };
    const routes: Record<string, (route: Route, request: Request) => Promise<void>> = {};
    const page = {
        route: vi.fn(async (matcher: string, handler: (route: Route, request: Request) => Promise<void>) => {
            routes[matcher] = handler;
        }),
        unroute: vi.fn(),
        evaluate: vi.fn(async (callback: (arg?: unknown) => unknown, arg?: unknown) => callback(arg)),
        waitForFunction: vi.fn(async (callback: (arg: never) => boolean, arg: never) => {
            while (!callback(arg)) await new Promise((resolve) => setTimeout(resolve, 10));
        }),
    };
    let beforeHook: () => Promise<void>;
    let afterHook: () => Promise<void>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.resetModules();
        vi.clearAllMocks();
        for (const matcher of Object.keys(routes)) delete routes[matcher];
        Object.assign(state, { authLinkKeyCalls: 1, completedTokenBridgeCalls: 1, endingConversation: false });
        vi.stubGlobal('window', { __cimulateFake: state });
        vi.stubGlobal('inject', () => ({
            I: { usePlaywrightTo: (_name: string, callback: (args: unknown) => unknown) => callback({ page }) },
        }));
        vi.stubGlobal('locate', () => ({ as: () => ({}) }));
        vi.stubGlobal('Before', (hook: () => Promise<void>) => {
            beforeHook = hook;
        });
        vi.stubGlobal('After', (hook: () => Promise<void>) => {
            afterHook = hook;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('includes a late duplicate and waits for its completed bridge call in the final count', async () => {
        const { default: cimulatePage } = await import('../pages/cimulate.page');
        let settled = false;
        const observation = cimulatePage.getSettledFakeState(1).then((snapshot) => {
            settled = true;
            return snapshot;
        });
        setTimeout(() => {
            state.authLinkKeyCalls = 2;
        }, 750);
        setTimeout(() => {
            state.completedTokenBridgeCalls = 2;
        }, 1150);

        await vi.advanceTimersByTimeAsync(1000);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(150);
        const snapshot = await observation;
        expect(snapshot.authLinkKeyCalls).toBe(2);
        expect(snapshot.completedTokenBridgeCalls).toBe(2);
    });

    it('does not start the stability window before the first bridge call completes', async () => {
        const { default: cimulatePage } = await import('../pages/cimulate.page');
        state.completedTokenBridgeCalls = 0;
        let settled = false;
        const observation = cimulatePage.getSettledFakeState(1).then(() => {
            settled = true;
        });
        setTimeout(() => {
            state.completedTokenBridgeCalls = 1;
        }, 500);

        await vi.advanceTimersByTimeAsync(1490);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(10);
        await observation;
        expect(settled).toBe(true);
    });

    it('does not credit the previous conversation bridge completion to an in-place replacement', async () => {
        const { default: cimulatePage } = await import('../pages/cimulate.page');
        let settled = false;
        const observation = cimulatePage.getSettledConversation('conversation-a', 2).then((snapshot) => {
            settled = true;
            return snapshot;
        });
        setTimeout(() => {
            state.authLinkKeyCalls = 2;
        }, 500);
        setTimeout(() => {
            state.completedTokenBridgeCalls = 2;
        }, 800);

        await vi.advanceTimersByTimeAsync(500);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(300);
        const snapshot = await observation;
        expect(snapshot.currentConversationId).toBe('conversation-b');
        expect(snapshot.authLinkKeyCalls).toBe(2);
        expect(snapshot.completedTokenBridgeCalls).toBe(2);
    });

    it('clears only fake SDK keys and owned context metadata without touching application storage', async () => {
        const id = `cim_af_conv_${CIMULATE_E2E_CONFIG.salesforceOrgId}_${CIMULATE_E2E_CONFIG.esDeveloperName}`;
        const token = `cim_af_ct_${CIMULATE_E2E_CONFIG.salesforceOrgId}_${CIMULATE_E2E_CONFIG.esDeveloperName}`;
        const keep = ['cart-preference', 'cim_af_conv_another-deployment'];
        const local = new Map(
            [...keep, id, token, `${id}_context_session`, CIMULATE_E2E_CREATION_HISTORY_KEY].map((key) => [
                key,
                'value',
            ])
        );
        const session = new Map(local);
        for (const [name, values] of [
            ['localStorage', local],
            ['sessionStorage', session],
        ] as const) {
            vi.stubGlobal(name, { removeItem: (key: string) => values.delete(key) });
        }
        const { default: cimulatePage } = await import('../pages/cimulate.page');

        await cimulatePage.clearConversationState();

        expect([...local.keys()]).toEqual(keep);
        expect([...session.keys()]).toEqual(keep);
    });

    it('captures headers and fulfills without evaluating the current document, using the same route/unroute matcher', async () => {
        installCimulateStubHooks();
        await beforeHook();
        const matcher = Object.keys(routes).find((key) => key.includes('cimulate-token-bridge')) ?? '';
        expect(matcher).not.toBe('');
        let finish!: () => void;
        const fulfilled = new Promise<void>((resolve) => {
            finish = resolve;
        });
        const request = {
            postData: () => '{"auth_link_key":"fake-key"}',
            allHeaders: async () => ({ cookie: 'same-origin-session', 'content-type': 'application/json' }),
        };
        const pending = routes[matcher](
            { fulfill: () => fulfilled } as unknown as Route,
            request as unknown as Request
        );
        await Promise.resolve();
        expect(state.completedTokenBridgeCalls).toBe(1);
        finish();
        await pending;
        expect(state.completedTokenBridgeCalls).toBe(1);
        expect(page.evaluate).not.toHaveBeenCalled();
        expect(getCapturedTokenBridgeRequests()).toEqual([
            { body: request.postData(), headers: await request.allHeaders() },
        ]);
        await afterHook();
        expect(page.unroute).toHaveBeenCalledWith(matcher);
    });

    describe('fake fetch completion', () => {
        const nativeFetch = vi.fn<typeof fetch>();
        const fakeWindow = {
            fetch: nativeFetch,
            location: { href: 'http://localhost:5173/' },
            __cimulateFake: { completedTokenBridgeCalls: 0 },
        };

        beforeEach(async () => {
            nativeFetch.mockReset().mockImplementation(async () => new Response('{"success":true}'));
            fakeWindow.fetch = nativeFetch;
            installCimulateStubHooks();
            await beforeHook();
            await routes[CIMULATE_E2E_CONFIG.commerceClientScriptSourceUrl](
                {
                    fulfill: async ({ body }: { body: string }) => {
                        runInNewContext(body, { window: fakeWindow, URL });
                    },
                } as unknown as Route,
                {} as Request
            );
        });

        it('credits only the originating fake when it is replaced while a bridge response is pending', async () => {
            let respond!: (response: Response) => void;
            nativeFetch.mockReturnValue(
                new Promise<Response>((resolve) => {
                    respond = resolve;
                })
            );
            const original = fakeWindow.__cimulateFake;
            const pending = fakeWindow.fetch('/resource/cimulate-token-bridge', { method: 'POST' });
            fakeWindow.__cimulateFake = { completedTokenBridgeCalls: 0 };

            respond(new Response('{"success":true}'));
            await pending;
            expect(original.completedTokenBridgeCalls).toBe(1);
            expect(fakeWindow.__cimulateFake.completedTokenBridgeCalls).toBe(0);
        });

        it('waits for the response body without consuming the response returned to the app', async () => {
            let finish!: () => void;
            const response = new Response('{"success":true}');
            const body = new Promise<string>((resolve) => {
                finish = () => resolve('{"success":true}');
            });
            const text = vi.fn(() => body);
            vi.spyOn(response, 'clone').mockReturnValue({ text } as unknown as Response);
            nativeFetch.mockResolvedValue(response);
            let settled = false;
            const pending = fakeWindow.fetch('/resource/cimulate-token-bridge', { method: 'POST' }).then((result) => {
                settled = true;
                return result;
            });
            await vi.advanceTimersByTimeAsync(0);
            expect(text).toHaveBeenCalledOnce();
            expect(settled).toBe(false);
            expect(fakeWindow.__cimulateFake.completedTokenBridgeCalls).toBe(0);

            finish();
            expect(await pending).toBe(response);
            expect(await response.json()).toEqual({ success: true });
            expect(fakeWindow.__cimulateFake.completedTokenBridgeCalls).toBe(1);
        });

        it.each([
            ['/resource/cimulate-token-bridge', 'GET'],
            ['/resource/cimulate-token-bridge-extra', 'POST'],
            ['/resource/cimulate-token-bridge/nested', 'POST'],
            ['/resource/other?next=/resource/cimulate-token-bridge', 'POST'],
            ['https://other.example/resource/cimulate-token-bridge', 'POST'],
        ])('does not count non-bridge requests: %s %s', async (url, method) => {
            const response = await fakeWindow.fetch(url, { method });
            expect(fakeWindow.__cimulateFake.completedTokenBridgeCalls).toBe(0);
            expect(nativeFetch).toHaveBeenCalledWith(url, { method });
            expect(await response.json()).toEqual({ success: true });
        });

        it.each([
            [new URL('http://localhost:5173/site/en-US/resource/cimulate-token-bridge'), { method: 'POST' }],
            [
                new globalThis.Request('http://localhost:5173/resource/cimulate-token-bridge', { method: 'POST' }),
                undefined,
            ],
        ])('counts same-origin bridge POSTs using URL and Request inputs', async (input, init) => {
            await fakeWindow.fetch(input, init);
            expect(fakeWindow.__cimulateFake.completedTokenBridgeCalls).toBe(1);
        });

        it('does not count a rejected fetch', async () => {
            nativeFetch.mockRejectedValue(new Error('document unloaded'));
            await expect(fakeWindow.fetch('/resource/cimulate-token-bridge', { method: 'POST' })).rejects.toThrow(
                'document unloaded'
            );
            expect(fakeWindow.__cimulateFake.completedTokenBridgeCalls).toBe(0);
        });
    });

    describe('prechat and reset lifecycle', () => {
        async function loadFake(storageValues?: { local: Map<string, string>; session: Map<string, string> }) {
            installCimulateStubHooks();
            await beforeHook();
            let script = '';
            await routes[CIMULATE_E2E_CONFIG.commerceClientScriptSourceUrl](
                {
                    fulfill: async ({ body }: { body: string }) => {
                        script = body;
                    },
                } as unknown as Route,
                {} as Request
            );
            const local = storageValues?.local ?? new Map<string, string>();
            const session = storageValues?.session ?? new Map<string, string>();
            const storage = (values: Map<string, string>) => ({
                getItem: (key: string) => values.get(key) ?? null,
                setItem: (key: string, value: string) => values.set(key, value),
                removeItem: (key: string) => values.delete(key),
            });
            type PrechatEvent = {
                type: string;
                detail: { setHiddenPrechatFields: (fields: Record<string, unknown>) => void; abort: () => void };
                preventDefault: () => void;
            };
            const dispatchEvent = vi.fn<(event: PrechatEvent) => boolean>(() => true);
            const fakeWindow = {
                dispatchEvent,
                fetch: vi.fn(),
                location: { href: 'http://localhost:5173/' },
            };
            const document: {
                getElementById: () => unknown;
                createElement?: () => unknown;
                body?: unknown;
            } = { getElementById: () => null };
            runInNewContext(script, {
                window: fakeWindow,
                document,
                localStorage: storage(local),
                sessionStorage: storage(session),
                CustomEvent: class {
                    defaultPrevented = false;
                    detail: PrechatEvent['detail'];
                    constructor(
                        public type: string,
                        options?: { detail: PrechatEvent['detail'] }
                    ) {
                        this.detail = options?.detail as PrechatEvent['detail'];
                    }
                    preventDefault() {
                        this.defaultPrevented = true;
                    }
                },
                setTimeout,
                URL,
            });
            const sdk = fakeWindow as typeof fakeWindow & {
                CimulateMessaging: {
                    injectMessagingWidget: (options: Record<string, unknown>) => void;
                    sendMessage: (
                        message: string
                    ) => Promise<
                        { outcome: 'success' } | { outcome: 'failure'; message: string } | { outcome: 'timeout' }
                    >;
                    eventHandlers: {
                        components: { toggleWidgetOpen: (open: boolean) => void };
                        session: {
                            resetConversation: () => void;
                            endConversation: () => void;
                            sendMessage: (
                                message: string
                            ) => Promise<
                                | { outcome: 'success' }
                                | { outcome: 'failure'; message: string }
                                | { outcome: 'timeout' }
                            >;
                        };
                    };
                };
                __cimulateFake: {
                    creationRoutingAttributes: Record<string, unknown>[];
                    resetConversationCalls: number;
                    initialized: boolean;
                    currentConversationId?: string;
                    sentMessages: { conversationId: string; message: string }[];
                    nextSendMessageResult?:
                        | { outcome: 'success' }
                        | { outcome: 'failure'; message: string }
                        | { outcome: 'timeout' };
                    nextSendMessageError?: Error;
                };
            };
            const idKey = `cim_af_conv_${CIMULATE_E2E_CONFIG.salesforceOrgId}_${CIMULATE_E2E_CONFIG.esDeveloperName}`;
            return { sdk, local, session, dispatchEvent, idKey, document };
        }

        it('keeps the SDK message portal through host removal and removes it on reset and end', async () => {
            const { sdk, document } = await loadFake();
            interface FakeNode {
                attributes: Record<string, string>;
                setAttribute: (key: string, value: string) => void;
                classList: { add: (name: string) => void };
                addEventListener: () => void;
                remove: () => void;
                textContent: string;
            }
            const hostChildren: FakeNode[] = [];
            const bodyChildren: FakeNode[] = [];
            document.getElementById = () => ({
                classList: { add: vi.fn() },
                appendChild: (node: FakeNode) => hostChildren.push(node),
            });
            document.body = { appendChild: (node: FakeNode) => bodyChildren.push(node) };
            document.createElement = () => {
                const node: FakeNode = {
                    attributes: {},
                    setAttribute: (key, value) => {
                        node.attributes[key] = value;
                    },
                    classList: { add: vi.fn() },
                    addEventListener: vi.fn(),
                    remove: () => {
                        bodyChildren.splice(bodyChildren.indexOf(node), 1);
                    },
                    textContent: '',
                };
                return node;
            };
            sdk.CimulateMessaging.injectMessagingWidget({
                elementId: 'widget',
                globalClassName: 'commerce-client-shopper-agent',
            });
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await Promise.resolve();
            const messages = () =>
                bodyChildren.filter((node) => node.attributes['data-testid'] === 'cimulate-fake-message');
            expect(messages()).toHaveLength(1);
            const launcher = bodyChildren.find((node) => node.attributes['aria-label'] === 'Open chat');
            expect(launcher).toBeDefined();
            const firstMessage = messages()[0];
            expect(firstMessage.classList.add).toHaveBeenCalledWith('commerce-client-shopper-agent');

            sdk.CimulateMessaging.eventHandlers.session.resetConversation();
            await vi.advanceTimersByTimeAsync(100);
            expect(messages()).toHaveLength(1);
            expect(messages()[0]).not.toBe(firstMessage);

            hostChildren.splice(0);
            document.getElementById = () => undefined;
            expect(messages()).toHaveLength(1);
            expect(bodyChildren).toContain(launcher);
            sdk.CimulateMessaging.eventHandlers.session.endConversation();
            await vi.advanceTimersByTimeAsync(100);
            expect(messages()).toHaveLength(0);
            expect(bodyChildren).toContain(launcher);
        });

        it('keeps a closed injected widget conversation-free until the shopper opens it', async () => {
            const { sdk, local, session, dispatchEvent } = await loadFake();
            const onSessionUpdate = vi.fn();
            sdk.CimulateMessaging.injectMessagingWidget({ messagingConfig: { onSessionUpdate } });
            await vi.advanceTimersByTimeAsync(1000);

            expect(local.size).toBe(0);
            expect(session.size).toBe(0);
            expect(dispatchEvent).not.toHaveBeenCalled();
            expect(onSessionUpdate).not.toHaveBeenCalled();

            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await Promise.resolve();
            expect(local.size).toBe(2);
            expect(session.has(CIMULATE_E2E_CREATION_HISTORY_KEY)).toBe(true);
            expect(onSessionUpdate).toHaveBeenCalledWith(expect.objectContaining({ reason: 'created' }));
            expect(dispatchEvent).toHaveBeenCalledWith(
                expect.objectContaining({
                    type: 'cimulate:ui-state-update',
                    detail: { property: 'isOpen', value: true },
                })
            );
        });

        it('a reset before SDK initialization clears state without creating a replacement conversation', async () => {
            const { sdk, local } = await loadFake();
            const onSessionUpdate = vi.fn();
            sdk.CimulateMessaging.injectMessagingWidget({ messagingConfig: { onSessionUpdate } });
            expect(sdk.CimulateMessaging.eventHandlers.session.resetConversation()).toBeUndefined();
            await vi.advanceTimersByTimeAsync(100);

            expect(local.size).toBe(0);
            expect(sdk.__cimulateFake.creationRoutingAttributes).toEqual([]);
            expect(onSessionUpdate).toHaveBeenCalledExactlyOnceWith({ reason: 'reset', snapshot: null });
        });

        it('emits created before the SDK initialized latch settles in a following microtask', async () => {
            const { sdk } = await loadFake();
            const onSessionUpdate = vi.fn((event: { reason: string }) => {
                if (event.reason === 'created') expect(sdk.__cimulateFake.initialized).toBe(false);
            });
            sdk.CimulateMessaging.injectMessagingWidget({ messagingConfig: { onSessionUpdate } });
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            expect(onSessionUpdate).toHaveBeenCalledWith(expect.objectContaining({ reason: 'created' }));
            expect(sdk.__cimulateFake.initialized).toBe(false);
            await Promise.resolve();
            expect(sdk.__cimulateFake.initialized).toBe(true);
        });

        it('records shopper messages with the conversation actually used to send them', async () => {
            const { sdk } = await loadFake();
            sdk.CimulateMessaging.injectMessagingWidget({});
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await expect(sdk.CimulateMessaging.eventHandlers.session.sendMessage('hello')).resolves.toEqual({
                outcome: 'success',
            });
            expect(sdk.__cimulateFake.sentMessages).toEqual([
                { conversationId: sdk.__cimulateFake.currentConversationId, message: 'hello' },
            ]);
        });

        it('exposes the audited session and top-level Promise API without a messaging alias', async () => {
            const { sdk } = await loadFake();
            expect(sdk.CimulateMessaging.eventHandlers).not.toHaveProperty('messaging');
            expect(sdk.CimulateMessaging.sendMessage).toBe(sdk.CimulateMessaging.eventHandlers.session.sendMessage);
            await expect(sdk.CimulateMessaging.sendMessage('before mount')).rejects.toThrow();
        });

        it('queues a send until the closed widget opens and initialization completes', async () => {
            const { sdk, local } = await loadFake();
            sdk.CimulateMessaging.injectMessagingWidget({});
            let settled = false;
            const pending = sdk.CimulateMessaging.eventHandlers.session.sendMessage('queued').then((result) => {
                settled = true;
                return result;
            });
            await Promise.resolve();
            expect(settled).toBe(false);
            expect(local.size).toBe(0);
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await expect(pending).resolves.toEqual({ outcome: 'success' });
            expect(sdk.__cimulateFake.sentMessages).toHaveLength(1);
        });

        it.each([
            { outcome: 'failure' as const, message: 'controlled SDK failure' },
            { outcome: 'timeout' as const },
        ])('returns $outcome once without replaying the message', async (result) => {
            const { sdk } = await loadFake();
            sdk.CimulateMessaging.injectMessagingWidget({});
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            sdk.__cimulateFake.nextSendMessageResult = result;
            await expect(sdk.CimulateMessaging.eventHandlers.session.sendMessage('once')).resolves.toEqual(result);
            expect(sdk.__cimulateFake.sentMessages).toHaveLength(1);
        });

        it('propagates an asynchronous send rejection without replaying it', async () => {
            const { sdk } = await loadFake();
            sdk.CimulateMessaging.injectMessagingWidget({});
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            sdk.__cimulateFake.nextSendMessageError = new Error('controlled SDK rejection');
            await expect(sdk.CimulateMessaging.eventHandlers.session.sendMessage('once')).rejects.toThrow(
                'controlled SDK rejection'
            );
            expect(sdk.__cimulateFake.sentMessages).toHaveLength(1);
        });

        it('does not replace a conversation when reset is dispatched inside created before the initialization latch', async () => {
            const { sdk, local } = await loadFake();
            sdk.CimulateMessaging.injectMessagingWidget({
                messagingConfig: {
                    onSessionUpdate: (event: { reason: string }) => {
                        if (event.reason === 'created') sdk.CimulateMessaging.eventHandlers.session.resetConversation();
                    },
                },
            });
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await vi.advanceTimersByTimeAsync(100);

            expect(sdk.__cimulateFake.creationRoutingAttributes).toHaveLength(1);
            expect(sdk.__cimulateFake.resetConversationCalls).toBe(1);
            expect(local.size).toBe(0);
            expect(sdk.__cimulateFake.initialized).toBe(false);
        });

        it('collects prechat fields before creating or saving a conversation', async () => {
            const { sdk, local, session, dispatchEvent } = await loadFake();
            const onSessionUpdate = vi.fn();
            dispatchEvent.mockImplementation((event) => {
                if (event.type !== 'onCimulateWidgetReady') return true;
                expect(local.size).toBe(0);
                expect(session.size).toBe(0);
                event.detail.setHiddenPrechatFields({ SiteId: 'BeautyNext', Locale: 'en-GB', Currency: 'GBP' });
                return true;
            });
            const merchantAttributes = { queue: 'sales', SiteId: 'MarketStreet' };
            sdk.CimulateMessaging.injectMessagingWidget({
                messagingConfig: { routingAttributes: merchantAttributes, onSessionUpdate },
            });
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await vi.advanceTimersByTimeAsync(10);
            expect(sdk.__cimulateFake.creationRoutingAttributes).toEqual([
                { queue: 'sales', SiteId: 'BeautyNext', Locale: 'en-GB', Currency: 'GBP' },
            ]);
            expect(merchantAttributes).toEqual({ queue: 'sales', SiteId: 'MarketStreet' });
            expect(onSessionUpdate).toHaveBeenCalledWith(
                expect.objectContaining({
                    reason: 'created',
                    snapshot: expect.objectContaining({ conversationId: expect.any(String) }),
                })
            );
        });

        it('does not create a conversation when prechat aborts', async () => {
            const { sdk, local, session, dispatchEvent } = await loadFake();
            const onSessionUpdate = vi.fn();
            dispatchEvent.mockImplementation((event) => {
                if (event.type !== 'onCimulateWidgetReady') return true;
                event.preventDefault();
                event.detail.abort();
                return false;
            });
            sdk.CimulateMessaging.injectMessagingWidget({ messagingConfig: { onSessionUpdate } });
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await vi.advanceTimersByTimeAsync(10);
            expect(local.size).toBe(0);
            expect(session.size).toBe(0);
            expect(onSessionUpdate).not.toHaveBeenCalled();
        });

        it('reports a resumed session without running prechat', async () => {
            const { sdk, local, dispatchEvent, idKey } = await loadFake();
            local.set(idKey, JSON.stringify({ conversationId: 'existing-id', storedAt: 1 }));
            local.set(idKey.replace('cim_af_conv_', 'cim_af_ct_'), JSON.stringify({ accessToken: 'matching-token' }));
            const onSessionUpdate = vi.fn();
            sdk.CimulateMessaging.injectMessagingWidget({ messagingConfig: { onSessionUpdate } });
            expect(onSessionUpdate).not.toHaveBeenCalled();
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await vi.advanceTimersByTimeAsync(10);
            expect(dispatchEvent.mock.calls.filter(([event]) => event.type === 'onCimulateWidgetReady')).toHaveLength(
                0
            );
            expect(onSessionUpdate).toHaveBeenCalledWith(
                expect.objectContaining({
                    reason: 'resumed',
                    snapshot: expect.objectContaining({
                        conversationId: 'existing-id',
                        continuationToken: 'matching-token',
                        lastEventId: 'fake-cursor-existing-id',
                    }),
                })
            );
        });

        it('retains a creation tuple by conversation ID when the next document resumes without prechat', async () => {
            const first = await loadFake();
            const attributes = { SiteId: 'BeautyNext', Locale: 'en-GB', Currency: 'GBP' };
            first.sdk.CimulateMessaging.injectMessagingWidget({ messagingConfig: { routingAttributes: attributes } });
            first.sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await Promise.resolve();
            const conversationId = first.sdk.__cimulateFake.currentConversationId;
            const historyKey = CIMULATE_E2E_CREATION_HISTORY_KEY;
            const expected = [{ conversationId, routingAttributes: { ...attributes } }];
            expect(JSON.parse(first.session.get(historyKey) ?? '[]')).toEqual(expected);

            const next = await loadFake({ local: first.local, session: first.session });
            const onSessionUpdate = vi.fn();
            next.sdk.CimulateMessaging.injectMessagingWidget({
                messagingConfig: {
                    onSessionUpdate,
                    routingAttributes: { ...attributes, Locale: 'en-US', Currency: 'USD' },
                },
            });
            next.sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await Promise.resolve();

            expect(next.sdk.__cimulateFake.currentConversationId).toBe(conversationId);
            expect(next.sdk.__cimulateFake.creationRoutingAttributes).toEqual([]);
            expect(next.dispatchEvent.mock.calls.filter(([event]) => event.type === 'onCimulateWidgetReady')).toEqual(
                []
            );
            expect(onSessionUpdate).toHaveBeenCalledWith(expect.objectContaining({ reason: 'resumed' }));
            expect(JSON.parse(next.session.get(historyKey) ?? '[]')).toEqual(expected);
        });

        it('reset dispatch returns before a distinct replacement chat is created', async () => {
            const { sdk, local, dispatchEvent, idKey } = await loadFake();
            let currency = 'USD';
            dispatchEvent.mockImplementation((event) => {
                if (event.type !== 'onCimulateWidgetReady') return true;
                event.detail.setHiddenPrechatFields({ SiteId: 'BeautyNext', Locale: 'en-US', Currency: currency });
                return true;
            });
            const onSessionUpdate = vi.fn();
            sdk.CimulateMessaging.injectMessagingWidget({ messagingConfig: { onSessionUpdate } });
            sdk.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
            await vi.advanceTimersByTimeAsync(10);
            const first = JSON.parse(local.get(idKey) ?? '{}').conversationId;
            expect(first).toEqual(expect.any(String));
            currency = 'GBP';
            expect(sdk.CimulateMessaging.eventHandlers.session.resetConversation()).toBeUndefined();
            expect(JSON.parse(local.get(idKey) ?? '{}').conversationId).toBe(first);
            await vi.advanceTimersByTimeAsync(100);
            expect(sdk.__cimulateFake.resetConversationCalls).toBe(1);
            expect(JSON.parse(local.get(idKey) ?? '{}').conversationId).not.toBe(first);
            expect(sdk.__cimulateFake.creationRoutingAttributes.map((attributes) => attributes.Currency)).toEqual([
                'USD',
                'GBP',
            ]);
            expect(onSessionUpdate.mock.calls.filter(([event]) => event.reason === 'created')).toHaveLength(2);
        });
    });

    it('models 1.39 endConversation as a void dispatch with delayed reset and no replacement', async () => {
        installCimulateStubHooks();
        await beforeHook();
        let script = '';
        await routes[CIMULATE_E2E_CONFIG.commerceClientScriptSourceUrl](
            {
                fulfill: async ({ body }: { body: string }) => {
                    script = body;
                },
            } as unknown as Route,
            {} as Request
        );
        const local = new Map<string, string>();
        const session = new Map<string, string>();
        const container = { innerHTML: '', appendChild: vi.fn(), classList: { add: vi.fn() } };
        const message = {
            setAttribute: vi.fn(),
            textContent: '',
            classList: { add: vi.fn() },
            addEventListener: vi.fn<(event: string, handler: () => void) => void>(),
        };
        const fakeWindow = { dispatchEvent: vi.fn(), fetch: vi.fn(), location: { href: 'http://localhost:5173/' } };
        const context = {
            window: fakeWindow,
            document: {
                getElementById: () => container,
                createElement: () => message,
            },
            localStorage: {
                getItem: (key: string) => local.get(key),
                setItem: (key: string, value: string) => local.set(key, value),
                removeItem: (key: string) => local.delete(key),
            },
            sessionStorage: {
                getItem: (key: string) => session.get(key) ?? null,
                setItem: (key: string, value: string) => session.set(key, value),
                removeItem: (key: string) => session.delete(key),
            },
            CustomEvent: class {
                constructor(public type: string) {}
            },
            setTimeout,
            URL,
        };
        runInNewContext(script, context);
        const sdk = fakeWindow as typeof fakeWindow & {
            CimulateMessaging: {
                injectMessagingWidget: (options: { elementId: string; globalClassName: string }) => void;
                eventHandlers: {
                    components: { toggleWidgetOpen: (open: boolean) => void };
                    session: { endConversation: () => void };
                };
            };
            __cimulateFake: {
                startConversation: () => void;
                endConversationCalls: number;
                endingConversation: boolean;
            };
        };
        sdk.CimulateMessaging.injectMessagingWidget({
            elementId: 'widget',
            globalClassName: 'commerce-client-shopper-agent',
        });
        expect(container.classList.add).toHaveBeenCalledWith('commerce-client-shopper-agent');
        expect(message.classList.add).toHaveBeenCalledWith('commerce-client-shopper-agent');
        expect(message.classList.add).toHaveBeenCalledWith('cim-widget-minimized-button');
        expect(local.size).toBe(0);
        const click = message.addEventListener.mock.calls.find(([event]) => event === 'click')?.[1];
        expect(click, 'the native minimized FAB opens chat on click').toEqual(expect.any(Function));
        click?.();
        await vi.advanceTimersByTimeAsync(10);
        expect(local.size).toBe(2);
        expect([...session.keys()]).toEqual([CIMULATE_E2E_CREATION_HISTORY_KEY]);
        expect(sdk.CimulateMessaging).not.toHaveProperty('endConversation');
        expect(sdk.CimulateMessaging.eventHandlers.session.endConversation()).toBeUndefined();
        expect(sdk.__cimulateFake.endConversationCalls).toBe(1);
        expect(local.size).toBe(2);
        expect(sdk.__cimulateFake.endingConversation).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(local.size).toBe(0);
        expect([...session.keys()]).toEqual([CIMULATE_E2E_CREATION_HISTORY_KEY]);
        expect(sdk.__cimulateFake.endingConversation).toBe(false);
        expect(fakeWindow.dispatchEvent).toHaveBeenCalledTimes(2);
        vi.stubGlobal('window', sdk);
        const { default: cimulatePage } = await import('../pages/cimulate.page');
        await cimulatePage.startFreshConversation();
        expect(local.size).toBe(2);
        expect([...session.keys()]).toEqual([CIMULATE_E2E_CREATION_HISTORY_KEY]);
        expect(fakeWindow.dispatchEvent).toHaveBeenCalledTimes(3);
    });
});
