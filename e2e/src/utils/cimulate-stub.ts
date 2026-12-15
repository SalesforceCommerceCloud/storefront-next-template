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
 * Deterministic stub for the Commerce Client (Cimulate) messaging widget.
 *
 * `<CimulateAgent>` only mounts when `commerce.shopperAgent` is enabled in the storefront
 * app's SERVER-rendered config (`root.tsx` reads it from `useRouteLoaderData('root')`, which
 * wins over any `window.__APP_CONFIG__` override injected client-side). Unlike Turnstile's E2E
 * suite, a Playwright `addInitScript` config override cannot toggle this widget on — the app's
 * `.env` must already have it enabled. This module instead fakes the CDN bundle itself and the
 * same-origin Token Bridge route via `page.route()`, so once the widget is enabled, every
 * identity-lifecycle scenario is deterministic (no real SCRT2/Core calls).
 *
 * Prerequisite (storefront app `.env`, NOT `e2e/.env`):
 *   PUBLIC__app__commerce__shopperAgent={"enabled":"true","provider":"commerce-client","commerceClientScriptSourceUrl":"https://cdn.search.cimulate.ai/e2e-fake-bundle.js","scrt2Url":"https://e2e-fake.salesforce-scrt.com","salesforceOrgId":"00De2e0000000001","esDeveloperName":"E2E_Fake_Agent"}
 * (`CIMULATE_E2E_CONFIG` below is the parsed form of that same JSON — keep them in sync.)
 */

import type { Route, Request } from 'playwright';

export const CIMULATE_E2E_CONFIG = {
    enabled: 'true',
    provider: 'commerce-client',
    commerceClientScriptSourceUrl: 'https://cdn.search.cimulate.ai/e2e-fake-bundle.js',
    scrt2Url: 'https://e2e-fake.salesforce-scrt.com',
    salesforceOrgId: '00De2e0000000001',
    esDeveloperName: 'E2E_Fake_Agent',
};

const CONVERSATION_ID_KEY = `cim_af_conv_${CIMULATE_E2E_CONFIG.salesforceOrgId}_${CIMULATE_E2E_CONFIG.esDeveloperName}`;
const CONVERSATION_TOKEN_KEY = `cim_af_ct_${CIMULATE_E2E_CONFIG.salesforceOrgId}_${CIMULATE_E2E_CONFIG.esDeveloperName}`;
/** Fake-only journal survives document navigation without treating resume as a new creation. */
export const CIMULATE_E2E_CREATION_HISTORY_KEY = `${CONVERSATION_ID_KEY}_e2e_creations`;

export interface CapturedCimulateCreation {
    conversationId: string;
    routingAttributes: Record<string, unknown>;
}

const TOKEN_BRIDGE_PATH = '/resource/cimulate-token-bridge';
const TOKEN_BRIDGE_ROUTE = `**${TOKEN_BRIDGE_PATH}`;

/** Captured request bodies the Token Bridge stub has seen, for the "never ships SLAS tokens" assertion. */
export interface CapturedTokenBridgeRequest {
    body: string;
    headers: Record<string, string>;
}

let capturedTokenBridgeRequests: CapturedTokenBridgeRequest[] = [];

/** Fake UMD bundle body: defines `window.CimulateMessaging` and tracks calls on `window.__cimulateFake`. */
function buildFakeBundleScript(): string {
    return `
        window.__cimulateFake = {
            injectCalls: 0,
            authLinkKeyCalls: 0,
            completedTokenBridgeCalls: 0,
            endConversationCalls: 0,
            resetConversationCalls: 0,
            creationRoutingAttributes: [],
            createdConversations: [],
            sentMessages: [],
            pendingMessages: [],
            conversationCounter: 0,
            currentConversationId: undefined,
            initialized: false,
            initializing: false,
            isOpen: false,
            messagingConfig: {},
            endingConversation: false,
            elementId: undefined,
        };
        (function () {
            var nativeFetch = window.fetch.bind(window);
            window.fetch = async function (input, init) {
                // Keep completion on the originating fake, even if it is replaced while fetch is pending.
                var fake = window.__cimulateFake;
                var url = new URL(input.url || input, window.location.href);
                var method = (init && init.method) || input.method || 'GET';
                var isBridgePost = url.origin === new URL(window.location.href).origin &&
                    url.pathname.endsWith(${JSON.stringify(TOKEN_BRIDGE_PATH)}) && method.toUpperCase() === 'POST';
                var response = await nativeFetch(input, init);
                if (isBridgePost) {
                    await response.clone().text();
                    fake.completedTokenBridgeCalls += 1;
                }
                return response;
            };
        })();
        window.__cimulateFake.notifySession = function (reason, snapshot) {
            var callback = window.__cimulateFake.messagingConfig.onSessionUpdate;
            if (typeof callback === 'function') callback({ reason: reason, snapshot: snapshot });
        };
        window.__cimulateFake.renderMessage = function () {
            var fake = window.__cimulateFake;
            var container = document.getElementById(fake.elementId);
            var portalHost = document.body || container;
            if (!portalHost) return;
            var msg = document.createElement('div');
            if (fake.globalClassName) msg.classList.add(fake.globalClassName);
            msg.setAttribute('data-testid', 'cimulate-fake-message');
            msg.textContent = 'fake-chat-message';
            fake.messageElement = msg;
            portalHost.appendChild(msg);
        };
        window.__cimulateFake.finishInitialization = function (reason, snapshot) {
            var fake = window.__cimulateFake;
            fake.currentConversationId = snapshot.conversationId;
            fake.renderMessage();
            // The real SDK notifies the host before its initialized latch is committed.
            fake.notifySession(reason, snapshot);
            Promise.resolve().then(function () {
                if (fake.currentConversationId !== snapshot.conversationId) return;
                fake.initialized = true;
                fake.initializing = false;
                fake.pendingMessages.splice(0).forEach(fake.completeSend);
            });
        };
        window.__cimulateFake.completeSend = function (pending) {
            var fake = window.__cimulateFake;
            fake.sentMessages.push({ conversationId: fake.currentConversationId, message: pending.message });
            var error = fake.nextSendMessageError;
            var result = fake.nextSendMessageResult || { outcome: 'success' };
            fake.nextSendMessageError = undefined;
            fake.nextSendMessageResult = undefined;
            if (error) pending.reject(error);
            else pending.resolve(result);
        };
        window.__cimulateFake.startConversation = function () {
            var fake = window.__cimulateFake;
            fake.initializing = true;
            var attributes = Object.assign({}, fake.messagingConfig.routingAttributes || {});
            var aborted = false;
            var completed = false;
            var dispatched = false;
            var done = false;
            var create = function () {
                if (aborted || completed) return;
                completed = true;
                fake.conversationCounter += 1;
                var conversationId = 'fake-conv-' + Date.now() + '-' + fake.conversationCounter;
                var accessToken = 'fake-token-' + Date.now() + '-' + fake.conversationCounter;
                fake.creationRoutingAttributes.push(Object.assign({}, attributes));
                var creation = { conversationId: conversationId, routingAttributes: Object.assign({}, attributes) };
                fake.createdConversations.push(creation);
                var creations = JSON.parse(sessionStorage.getItem(${JSON.stringify(CIMULATE_E2E_CREATION_HISTORY_KEY)}) || '[]');
                creations.push(creation);
                sessionStorage.setItem(${JSON.stringify(CIMULATE_E2E_CREATION_HISTORY_KEY)}, JSON.stringify(creations));
                localStorage.setItem(
                    ${JSON.stringify(CONVERSATION_ID_KEY)},
                    JSON.stringify({ conversationId: conversationId, storedAt: Date.now() })
                );
                localStorage.setItem(
                    ${JSON.stringify(CONVERSATION_TOKEN_KEY)},
                    JSON.stringify({ accessToken: accessToken })
                );
                fake.finishInitialization('created', {
                    conversationId: conversationId,
                    continuationToken: accessToken,
                    lastEventId: 'fake-cursor-' + conversationId,
                    storedAt: Date.now(),
                });
            };
            var event = new CustomEvent('onCimulateWidgetReady', {
                cancelable: true,
                detail: {
                    routingAttributes: attributes,
                    setHiddenPrechatFields: function (fields) { Object.assign(attributes, fields); },
                    done: function () { done = true; if (dispatched) create(); },
                    abort: function () { aborted = true; fake.initializing = false; fake.pendingMessages = []; },
                },
            });
            window.dispatchEvent(event);
            dispatched = true;
            if (!event.defaultPrevented || done) create();
        };
        window.__cimulateFake.engage = function () {
            var fake = window.__cimulateFake;
            if (fake.initialized || fake.initializing) return;
            fake.initializing = true;
            var storedId = localStorage.getItem(${JSON.stringify(CONVERSATION_ID_KEY)});
            var storedToken = localStorage.getItem(${JSON.stringify(CONVERSATION_TOKEN_KEY)});
            if (storedId && storedToken) {
                var conversation = JSON.parse(storedId);
                fake.finishInitialization('resumed', {
                    conversationId: conversation.conversationId,
                    continuationToken: JSON.parse(storedToken).accessToken,
                    lastEventId: 'fake-cursor-' + conversation.conversationId,
                    storedAt: conversation.storedAt,
                });
            } else {
                fake.startConversation();
            }
        };
        window.__cimulateFake.clearConversation = function () {
            var fake = window.__cimulateFake;
            var container = document.getElementById(fake.elementId);
            if (fake.messageElement && typeof fake.messageElement.remove === 'function') {
                fake.messageElement.remove();
            } else if (container && typeof container.querySelector === 'function') {
                var message = container.querySelector('[data-testid="cimulate-fake-message"]');
                if (message) message.remove();
            } else if (container) container.innerHTML = '';
            fake.messageElement = undefined;
            localStorage.removeItem(${JSON.stringify(CONVERSATION_ID_KEY)});
            localStorage.removeItem(${JSON.stringify(CONVERSATION_TOKEN_KEY)});
            fake.currentConversationId = undefined;
            fake.initialized = false;
            fake.initializing = false;
            fake.pendingMessages = [];
        };
        window.CimulateMessaging = {
            CIMULATE_WIDGET_READY_EVENT: 'onCimulateWidgetReady',
            injectMessagingWidget: function (options) {
                window.__cimulateFake.injectCalls += 1;
                window.__cimulateFake.elementId = options && options.elementId;
                window.__cimulateFake.messagingConfig = (options && options.messagingConfig) || {};
                window.__cimulateFake.globalClassName = options && options.globalClassName;
                var container = document.getElementById(window.__cimulateFake.elementId);
                if (container) {
                    var button = document.createElement('button');
                    if (options && options.globalClassName) {
                        container.classList.add(options.globalClassName);
                        button.classList.add(options.globalClassName);
                    }
                    button.classList.add('cim-widget-minimized-button');
                    button.setAttribute('type', 'button');
                    button.setAttribute('aria-label', 'Open chat');
                    button.textContent = 'Chat';
                    if (typeof button.addEventListener === 'function') {
                        button.addEventListener('click', function () {
                            window.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
                        });
                    }
                    (document.body || container).appendChild(button);
                }
                if (options && options.componentConfig && options.componentConfig.isOpen) {
                    window.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(true);
                }
            },
            getAuthLinkKey: function () {
                window.__cimulateFake.authLinkKeyCalls += 1;
                return Promise.resolve('fake-auth-link-key-' + window.__cimulateFake.authLinkKeyCalls);
            },
            eventHandlers: {
                components: {
                    toggleWidgetOpen: function (open) {
                        window.__cimulateFake.isOpen = !!open;
                        window.dispatchEvent(new CustomEvent('cimulate:ui-state-update', {
                            detail: { property: 'isOpen', value: !!open },
                        }));
                        if (open) window.__cimulateFake.engage();
                    },
                    toggleWidgetMinimized: function (minimized) {
                        window.CimulateMessaging.eventHandlers.components.toggleWidgetOpen(!minimized);
                    },
                },
                session: {
                    sendMessage: function (message) {
                        var fake = window.__cimulateFake;
                        return new Promise(function (resolve, reject) {
                            if (!fake.injectCalls) {
                                reject(new Error('Messaging widget has not been injected'));
                                return;
                            }
                            var pending = { message: message, resolve: resolve, reject: reject };
                            if (fake.initialized) fake.completeSend(pending);
                            else fake.pendingMessages.push(pending);
                        });
                    },
                    resetConversation: function () {
                        window.__cimulateFake.resetConversationCalls += 1;
                        var wasInitialized = window.__cimulateFake.initialized;
                        // Like the SDK dispatcher: returns before reset and replacement creation finish.
                        setTimeout(function () {
                            window.__cimulateFake.clearConversation();
                            window.__cimulateFake.notifySession('reset', null);
                            if (wasInitialized) window.__cimulateFake.startConversation();
                        }, 100);
                    },
                    endConversation: function () {
                        window.__cimulateFake.endConversationCalls += 1;
                        window.__cimulateFake.endingConversation = true;
                        // 1.39 dispatch returns void; storage and chat reset asynchronously, without ready.
                        setTimeout(function () {
                            window.__cimulateFake.clearConversation();
                            window.__cimulateFake.endingConversation = false;
                            window.__cimulateFake.notifySession('ended', null);
                        }, 100);
                    },
                },
            },
        };
        window.CimulateMessaging.sendMessage = window.CimulateMessaging.eventHandlers.session.sendMessage;
    `;
}

/** Installs the fake CDN bundle route. Must run before navigation (via `Before` hook). */
async function stubCimulateBundle(): Promise<void> {
    const { I } = inject();
    await I.usePlaywrightTo('stub Cimulate messaging bundle', async ({ page }) => {
        await page.route(CIMULATE_E2E_CONFIG.commerceClientScriptSourceUrl, async (route: Route) => {
            await route.fulfill({
                status: 200,
                headers: { 'content-type': 'application/javascript; charset=utf-8' },
                body: buildFakeBundleScript(),
            });
        });
    });
}

/** Installs the Token Bridge resource-route stub, capturing requests for later assertion. */
async function stubCimulateTokenBridge(): Promise<void> {
    const { I } = inject();
    capturedTokenBridgeRequests = [];
    await I.usePlaywrightTo('stub Cimulate Token Bridge resource route', async ({ page }) => {
        await page.route(TOKEN_BRIDGE_ROUTE, async (route: Route, request: Request) => {
            capturedTokenBridgeRequests.push({
                body: request.postData() ?? '',
                headers: await request.allHeaders(),
            });
            await route.fulfill({
                status: 200,
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ success: true }),
            });
        });
    });
}

/** Removes both route stubs installed by `stubCimulateBundle`/`stubCimulateTokenBridge`. */
async function clearCimulateStubs(): Promise<void> {
    const { I } = inject();
    await I.usePlaywrightTo('clear Cimulate stubs', async ({ page }) => {
        await page.unroute(CIMULATE_E2E_CONFIG.commerceClientScriptSourceUrl);
        await page.unroute(TOKEN_BRIDGE_ROUTE);
    });
}

/** Register a Before/After pair that installs both Cimulate stubs for every scenario in the spec. */
export function installCimulateStubHooks(): void {
    Before(async () => {
        await stubCimulateBundle();
        await stubCimulateTokenBridge();
    });
    After(async () => {
        await clearCimulateStubs();
    });
}

/** Requests captured by the Token Bridge stub so far in the current scenario. */
export function getCapturedTokenBridgeRequests(): CapturedTokenBridgeRequest[] {
    return capturedTokenBridgeRequests;
}
