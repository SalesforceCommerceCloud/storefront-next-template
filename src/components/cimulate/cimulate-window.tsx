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

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { CimulateCart } from './cimulate-cart';
import { buildCimulateContextKey } from './cimulate-context-session';
import { endCimulateConversation, linkCimulateIdentity } from './cimulate-identity-link';
import {
    buildMessagingWidgetOptions,
    SHOPPER_AGENT_DEFAULTS,
    type CimulateConfig,
    type CimulateStorefrontContext,
    type MessagingWidgetOptions,
} from './cimulate.utils';
import {
    isCimulateWidgetQuarantined,
    quarantineCimulateWidget,
    subscribeCimulateQuarantine,
} from './cimulate-availability';
import { getCimulateSessionController, type CimulateActiveConversation } from './cimulate-session-controller';
import { startSparklesFab } from './cimulate-fab';
import { startSearchOverlay } from './cimulate-layout';
import { startPagePush } from './cimulate-page-push';
import {
    buildCimulateComboKey,
    buildCimulateIdentityKey,
    buildConversationStorageKeys,
    classifyCimulateIdentityChange,
    clearCimulateLinkedCombo,
    enqueueCimulateLinkWork,
    getPreviousCimulateIdentity,
    hasCimulateComboLinked,
    isCurrentCimulateLinkGeneration,
    markCimulateComboLinked,
    nextCimulateLinkGeneration,
    readCimulateConversationToken,
    setLastAttemptedCimulateToken,
    setLastLinkedCimulateToken,
    setPreviousCimulateIdentity,
    waitForCimulateLinkDelay,
    type CimulateIdentitySnapshot,
} from './cimulate-conversation';
import { createLogger } from '@/lib/logger';

const logger = createLogger();

const MAX_IDENTITY_LINK_ATTEMPTS = 2;
const DEFAULT_IDENTITY_LINK_RETRY_MS = 1000;

type CimulateLinkReason = 'widget-ready' | 'resumed-conversation' | 'identity-change';

interface CimulateWindowProps {
    config: CimulateConfig;
    storefrontContext: CimulateStorefrontContext;
    /** Canonical active storefront locale, used when the merchant does not set `cc_locale`. */
    storefrontLocale?: string;
    /** Public shopper identity for current prechat fields and login/logout/session ownership checks. */
    identity?: CimulateIdentitySnapshot;
}

/**
 * Renders the Commerce Client (Cimulate) messaging widget.
 * Loads the UMD bundle and injects the widget into a container element.
 */
export function CimulateWindow({ config, storefrontLocale, identity, storefrontContext }: CimulateWindowProps) {
    const [scriptLoaded, setScriptLoaded] = useState(false);
    const [quarantined, setQuarantined] = useState(isCimulateWidgetQuarantined);
    const { t } = useTranslation('shopperAgent');

    const controller = useMemo(() => getCimulateSessionController(config), [config]);
    const controllerVersion = useSyncExternalStore(controller.subscribe, controller.getSnapshot, () => 0);
    const lastEvaluatedConversation = useRef<CimulateActiveConversation | undefined>(undefined);
    useLayoutEffect(() => {
        controller.updateDesired(config, storefrontContext, identity);
    }, [controller, config, storefrontContext, identity]);

    useEffect(() => subscribeCimulateQuarantine(() => setQuarantined(true)), []);

    const { commerceClientScriptSourceUrl, salesforceOrgId, esDeveloperName } = config;

    const headerText = t('headerText');
    const disclaimerMarkdown = t('disclaimerMarkdown');

    // Config → widget-option mapping lives in buildMessagingWidgetOptions (unit-testable, no DOM).
    const widgetOptions = useMemo<MessagingWidgetOptions>(() => {
        const options = buildMessagingWidgetOptions(
            config,
            storefrontLocale ?? storefrontContext.localeId,
            { headerText, disclaimerMarkdown },
            storefrontContext,
            identity
        );
        return {
            ...options,
            messagingConfig: { ...options.messagingConfig, onSessionUpdate: controller.onSessionUpdate },
        };
    }, [config, storefrontLocale, headerText, disclaimerMarkdown, storefrontContext, identity, controller]);

    const storageKeys = useMemo(
        () => buildConversationStorageKeys(salesforceOrgId, esDeveloperName),
        [salesforceOrgId, esDeveloperName]
    );

    // Load the Cimulate messaging UMD bundle
    useEffect(() => {
        if (typeof window === 'undefined') return;

        if (window.CimulateMessaging) {
            setScriptLoaded(true);
            return;
        }

        const existingScript = document.querySelector<HTMLScriptElement>(
            `script[src="${commerceClientScriptSourceUrl}"]`
        );
        if (existingScript) {
            if (window.CimulateMessaging) {
                setScriptLoaded(true);
            } else {
                existingScript.addEventListener('load', () => setScriptLoaded(true));
            }
            return;
        }

        const script = document.createElement('script');
        script.src = commerceClientScriptSourceUrl;
        script.async = true;
        script.onload = () => setScriptLoaded(true);
        script.onerror = () => {
            logger.error('Failed to load Cimulate messaging script');
        };
        document.body.appendChild(script);
    }, [commerceClientScriptSourceUrl]);

    // SDK-created/resumed confirmation owns the boundary. Identity linking can then proceed independently.
    useEffect(() => {
        if (!scriptLoaded || isCimulateWidgetQuarantined()) return;
        const active = controller.getActive();
        if (!active || !controller.isActive(active)) return;
        const newConversation = lastEvaluatedConversation.current !== active;
        lastEvaluatedConversation.current = active;
        const changeKind = identity ? classifyCimulateIdentityChange(getPreviousCimulateIdentity(), identity) : 'none';
        if (identity) setPreviousCimulateIdentity(identity);
        if (!newConversation && changeKind === 'none') return;

        const showSessionErrorToast = (): void => {
            toast.error(t('sessionError'));
        };
        const generation = nextCimulateLinkGeneration();
        setLastAttemptedCimulateToken(active.token);

        if (changeKind === 'logout') {
            clearCimulateLinkedCombo();
            controller.beginLogout();
            void (async () => {
                const ended = await endCimulateConversation();
                if (ended.success) {
                    controller.finishLogout();
                    return;
                }
                quarantineCimulateWidget();
                for (const store of [() => window.localStorage, () => window.sessionStorage]) {
                    for (const key of [storageKeys.conversationTokenKey, storageKeys.conversationIdKey]) {
                        try {
                            store().removeItem(key);
                        } catch {
                            /* Quarantine remains if storage is unavailable. */
                        }
                    }
                }
                logger.warn('Cimulate logout quarantined', { code: 'CONVERSATION_END_FAILED', reason: 'logout' });
                showSessionErrorToast();
            })();
            return;
        }

        const reason: CimulateLinkReason = newConversation
            ? active.reason === 'resumed'
                ? 'resumed-conversation'
                : 'widget-ready'
            : 'identity-change';
        const performIdentityLink = async (): Promise<void> => {
            if (!isCurrentCimulateLinkGeneration(generation) || !controller.isActive(active)) return;
            const comboKey = identity
                ? buildCimulateComboKey(
                      salesforceOrgId,
                      esDeveloperName,
                      identity.siteId,
                      active.id,
                      buildCimulateIdentityKey(identity)
                  )
                : undefined;
            if (comboKey && hasCimulateComboLinked(comboKey)) return;
            const correlationId = crypto.randomUUID();
            const startedAt = Date.now();
            for (let attempt = 1; attempt <= MAX_IDENTITY_LINK_ATTEMPTS; attempt++) {
                if (!isCurrentCimulateLinkGeneration(generation) || !controller.isActive(active)) return;
                const result = await (identity?.authContextVersion
                    ? linkCimulateIdentity({ authContextVersion: identity.authContextVersion })
                    : linkCimulateIdentity());
                if (!isCurrentCimulateLinkGeneration(generation) || !controller.isActive(active)) return;
                if (result.success) {
                    if (comboKey) markCimulateComboLinked(comboKey);
                    setLastLinkedCimulateToken(readCimulateConversationToken(storageKeys.conversationTokenKey));
                    controller.acknowledgeIdentity(identity, generation, active);
                    logger.info('Cimulate identity linked', {
                        reason,
                        changeKind,
                        userType: identity?.userType,
                        hasCustomerId: Boolean(identity?.customerId),
                        attempt,
                        durationMs: Date.now() - startedAt,
                        correlationId,
                    });
                    return;
                }
                if (result.error.retryable && attempt < MAX_IDENTITY_LINK_ATTEMPTS) {
                    const delay =
                        result.error.retryAfterSeconds === undefined
                            ? DEFAULT_IDENTITY_LINK_RETRY_MS
                            : result.error.retryAfterSeconds * 1000;
                    await waitForCimulateLinkDelay(delay, generation);
                    continue;
                }
                logger.error('Cimulate identity linking failed', {
                    code: result.error.code,
                    reason,
                    retryCount: attempt - 1,
                    durationMs: Date.now() - startedAt,
                    correlationId,
                });
                showSessionErrorToast();
                return;
            }
        };
        void enqueueCimulateLinkWork(performIdentityLink);
    }, [scriptLoaded, identity, controller, controllerVersion, storageKeys, salesforceOrgId, esDeveloperName, t]);

    useEffect(() => {
        if (!scriptLoaded || isCimulateWidgetQuarantined() || !controller.prepare()) return;
        try {
            const commerceClient = window.CimulateMessaging;
            if (!commerceClient || typeof commerceClient.injectMessagingWidget !== 'function') {
                controller.fail('WIDGET_INJECTION_UNAVAILABLE');
                return;
            }
            commerceClient.injectMessagingWidget(widgetOptions as unknown as Record<string, unknown>);
            controller.didInject();
        } catch {
            controller.fail('WIDGET_INJECTION_FAILED');
        }
    }, [scriptLoaded, widgetOptions, controller]);

    const unavailable = quarantined || controller.isHidden();
    const conversationContext = controller.getActive()?.session.context;
    const cartReady =
        conversationContext !== undefined &&
        buildCimulateContextKey(conversationContext) === buildCimulateContextKey(storefrontContext);
    const fabLabel = widgetOptions.theme.fabIconLabel;
    const { commerceClientDisplayMode = SHOPPER_AGENT_DEFAULTS.commerceClientDisplayMode } = config;
    const { isOpen, options: componentOptions } = widgetOptions.componentConfig;
    const dialogPosition = String(componentOptions.dialogPosition);
    const panelWidth = String(componentOptions.dialogWidth ?? '');
    const dialogFullHeight = componentOptions.dialogFullHeight !== false;

    // Remember live state independently of configuration/effect restarts.
    const liveOpen = useRef<boolean | undefined>(undefined);
    useEffect(() => {
        const onUiState = (event: Event): void => {
            const detail = (event as CustomEvent<{ property?: string; value?: unknown }>).detail;
            if (detail?.property === 'isOpen') liveOpen.current = Boolean(detail.value);
        };
        window.addEventListener('cimulate:ui-state-update', onUiState);
        return () => window.removeEventListener('cimulate:ui-state-update', onUiState);
    }, []);

    useEffect(() => {
        if (!scriptLoaded || unavailable) return;
        return startSearchOverlay();
    }, [scriptLoaded, unavailable]);

    useEffect(() => {
        if (!scriptLoaded || unavailable) return;
        return startPagePush({
            displayMode: commerceClientDisplayMode,
            position: dialogPosition,
            panelWidth,
            initialOpen: liveOpen.current ?? isOpen,
            fullHeight: dialogFullHeight,
        });
    }, [scriptLoaded, unavailable, commerceClientDisplayMode, panelWidth, dialogPosition, dialogFullHeight, isOpen]);

    useEffect(() => {
        if (!scriptLoaded || unavailable) return;
        return startSparklesFab(fabLabel, liveOpen.current ?? isOpen);
    }, [scriptLoaded, unavailable, fabLabel, isOpen]);

    return (
        <>
            {scriptLoaded && !unavailable && cartReady && (
                <CimulateCart identity={identity} direct={widgetOptions.messagingConfig.cartTransport === 'direct'} />
            )}
            <div
                id={widgetOptions.elementId}
                data-testid="cimulate-agent-widget"
                hidden={unavailable}
                inert={unavailable}
            />
        </>
    );
}
