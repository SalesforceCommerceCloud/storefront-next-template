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
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import {
    resolveLocaleDetectionConfig,
    resolveSiteDetectionConfig,
} from '@salesforce/storefront-next-runtime/site-context';
import type { PublicSessionData } from '@/lib/api/types';
import { parseCurrencyCookie, validateCurrency } from '@/lib/currency/cookie';
import { getBasePath } from '@/lib/utils';
import { resourceRoutes } from '@/route-paths';
import {
    CIMULATE_RESTORE_LOCALE_PARAM,
    CIMULATE_RESTORE_NONCE_PARAM,
    CIMULATE_RESTORE_SITE_PARAM,
    type CimulateRestoreContextResponse,
} from '@/lib/cimulate/restore-context.types';
import { buildConversationStorageKeys, type CimulateIdentitySnapshot } from './cimulate-conversation';
import {
    buildCimulateContextKey,
    buildCimulateShopperKey,
    readCimulateContextSession,
    type CimulateContextSession,
} from './cimulate-context-session';
import {
    beginCimulateRestoration,
    canResumeCimulateRestoration,
    completeCimulateRestoration,
    isCimulateRestoring,
    quarantineCimulateWidget,
    subscribeCimulateRestoration,
} from './cimulate-availability';
import type { CimulateConfig, CimulateStorefrontContext } from './cimulate.utils';

export interface CimulateRestoreConfig {
    siteDetectionConfig?: Parameters<typeof resolveSiteDetectionConfig>[0];
    localeDetectionConfig?: Parameters<typeof resolveLocaleDetectionConfig>[0];
    siteContext?: { currencyCookieName?: string };
}

export interface CimulateRestoreInputs {
    context: CimulateStorefrontContext;
    identity?: CimulateIdentitySnapshot;
    publicSession?: PublicSessionData;
    config?: CimulateConfig;
    appConfig?: CimulateRestoreConfig;
    supportedCurrencies: string[];
    enabled: boolean;
}

interface Baseline {
    inputs: CimulateRestoreInputs;
    metadata: CimulateContextSession | undefined;
    location: string;
    epoch: number;
}

/** A type hint cannot establish ownership; require the public shopper subject as well. */
export function cimulateRestoreIdentityKey(
    identity: CimulateIdentitySnapshot | undefined,
    session: PublicSessionData | undefined
): string | undefined {
    const subject = buildCimulateShopperKey(identity);
    if (!subject) return undefined;
    return JSON.stringify([
        subject,
        identity?.siteId,
        identity?.customerId,
        identity?.usid,
        identity?.authContextVersion,
        session?.authMode,
        session?.actingAgent?.agentId,
        session?.actingAgent?.contextVersion,
        session?.actingAgent?.status,
    ]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Cache-busted, private resource read; never send the frozen document's auth-context header. */
export async function fetchCimulateRestoreContext(
    context: CimulateStorefrontContext,
    config: CimulateRestoreConfig | undefined,
    nonce: string,
    signal: AbortSignal
): Promise<CimulateRestoreContextResponse> {
    const site = resolveSiteDetectionConfig(config?.siteDetectionConfig);
    const locale = resolveLocaleDetectionConfig(config?.localeDetectionConfig);
    const reserved: string[] = [
        CIMULATE_RESTORE_SITE_PARAM,
        CIMULATE_RESTORE_LOCALE_PARAM,
        CIMULATE_RESTORE_NONCE_PARAM,
    ];
    const url = new URL(`${getBasePath()}${resourceRoutes.cimulateContext}`, window.location.origin);
    url.searchParams.set(CIMULATE_RESTORE_SITE_PARAM, context.siteId);
    url.searchParams.set(CIMULATE_RESTORE_LOCALE_PARAM, context.localeId);
    url.searchParams.set(CIMULATE_RESTORE_NONCE_PARAM, nonce);
    const hints = [
        [site.lookupQuerystring, context.siteId],
        [locale.lookupQuerystring, context.localeId],
    ];
    const used = new Set<string>();
    for (const [key, value] of hints) {
        if (!key) continue;
        if (reserved.includes(key) || used.has(key)) throw new Error('RESTORE_DETECTION_INVALID');
        used.add(key);
        url.searchParams.set(key, value);
    }
    const headers = new Headers({ Accept: 'application/json' });
    const headerNames = new Set<string>();
    for (const [key, value] of [
        [site.lookupHeader, context.siteId],
        [locale.lookupHeader, context.localeId],
    ]) {
        if (!key) continue;
        if (headerNames.has(key.toLowerCase())) throw new Error('RESTORE_DETECTION_INVALID');
        headerNames.add(key.toLowerCase());
        headers.set(key, value);
    }
    const response = await fetch(url.href, {
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrer: `${window.location.origin}/`,
        referrerPolicy: 'same-origin',
        signal,
    });
    if (!response.ok) throw new Error('RESTORE_CONTEXT_UNAVAILABLE');
    const data: unknown = await response.json();
    if (!isRecord(data) || data.nonce !== nonce || !isRecord(data.storefrontContext) || !isRecord(data.clientAuth))
        throw new Error('RESTORE_CONTEXT_INVALID');
    const fresh = data.storefrontContext;
    const auth = data.clientAuth;
    if (
        ![fresh.siteId, fresh.localeId, fresh.currency].every((value) => typeof value === 'string' && value.trim()) ||
        (auth.userType !== 'guest' && auth.userType !== 'registered') ||
        ['customerId', 'usid', 'authContextVersion'].some(
            (key) => auth[key] !== undefined && typeof auth[key] !== 'string'
        ) ||
        ['accessToken', 'refreshToken', 'idToken', 'codeVerifier'].some((key) => Object.hasOwn(auth, key))
    )
        throw new Error('RESTORE_CONTEXT_INVALID');
    return data as unknown as CimulateRestoreContextResponse;
}

/** A changed revision also rejects A → B → A, even when the final tuple matches. */
export function sameCimulateRestoreMetadata(a?: CimulateContextSession, b?: CimulateContextSession): boolean {
    return Boolean(
        a &&
            b &&
            a.version === b.version &&
            a.revision === b.revision &&
            buildCimulateContextKey(a.context) === buildCimulateContextKey(b.context) &&
            a.conversation?.id === b.conversation?.id &&
            a.conversation?.shopperKey === b.conversation?.shopperKey &&
            a.retiredConversationId === b.retiredConversationId
    );
}

export function matchesCimulateRestoreIdentity(
    inputs: CimulateRestoreInputs,
    fresh: CimulateRestoreContextResponse
): boolean {
    const expected = cimulateRestoreIdentityKey(inputs.identity, inputs.publicSession);
    const userType = fresh.clientAuth.userType;
    if (userType !== 'guest' && userType !== 'registered') return false;
    const identity: CimulateIdentitySnapshot = {
        siteId: fresh.storefrontContext.siteId,
        userType,
        customerId: fresh.clientAuth.customerId,
        usid: fresh.clientAuth.usid,
        authContextVersion: fresh.clientAuth.authContextVersion,
    };
    return expected !== undefined && expected === cimulateRestoreIdentityKey(identity, fresh.clientAuth);
}

const subscribe = (notify: () => void) =>
    subscribeCimulateRestoration(() => {
        notify();
    });
const getServerSnapshot = () => false;
const pageLocation = () => `${window.location.origin}${window.location.pathname}${window.location.search}`;

/** Retain a cached document only when its providers and owned conversation are still current. */
export function useCimulateRestoration(inputs: CimulateRestoreInputs): boolean {
    const pending = useSyncExternalStore(subscribe, isCimulateRestoring, getServerSnapshot);
    const latest = useRef(inputs);
    const baseline = useRef<Baseline | undefined>(undefined);
    const operation = useRef<{ controller: AbortController; timer: ReturnType<typeof setTimeout> } | undefined>(
        undefined
    );
    useLayoutEffect(() => {
        latest.current = inputs;
    });

    const org = inputs.config?.salesforceOrgId;
    const deployment = inputs.config?.esDeveloperName;
    useEffect(() => {
        if (!inputs.enabled || !org || !deployment) return;
        const keys = buildConversationStorageKeys(org, deployment);
        const cancel = () => {
            const previous = operation.current;
            operation.current = undefined;
            if (previous) {
                clearTimeout(previous.timer);
                previous.controller.abort();
            }
        };
        const reload = () => {
            cancel();
            quarantineCimulateWidget();
            window.location.reload();
        };
        const capture = (event: PageTransitionEvent) => {
            if (!event.persisted) return;
            cancel();
            let metadata: CimulateContextSession | undefined;
            try {
                metadata = readCimulateContextSession(keys);
            } catch {
                /* Unknown state uses fresh bootstrap. */
            }
            baseline.current = {
                inputs: latest.current,
                metadata,
                location: pageLocation(),
                epoch: beginCimulateRestoration(),
            };
        };
        const restore = (event: PageTransitionEvent) => {
            if (!event.persisted || operation.current) return;
            const captured = baseline.current;
            if (!captured) {
                beginCimulateRestoration();
                reload();
                return;
            }
            const unchanged = () => {
                const current = latest.current;
                const previous = captured.inputs;
                return (
                    pageLocation() === captured.location &&
                    buildCimulateContextKey(current.context) === buildCimulateContextKey(previous.context) &&
                    cimulateRestoreIdentityKey(current.identity, current.publicSession) ===
                        cimulateRestoreIdentityKey(previous.identity, previous.publicSession) &&
                    sameCimulateRestoreMetadata(captured.metadata, readCimulateContextSession(keys)) &&
                    (!captured.metadata?.conversation ||
                        captured.metadata.conversation.shopperKey === buildCimulateShopperKey(previous.identity)) &&
                    canResumeCimulateRestoration(captured.epoch)
                );
            };
            try {
                if (!unchanged()) {
                    reload();
                    return;
                }
            } catch {
                reload();
                return;
            }
            const controller = new AbortController();
            const current = { controller, timer: setTimeout(() => controller.abort(), 15000) };
            operation.current = current;
            void (async () => {
                try {
                    const previous = captured.inputs;
                    const fresh = await fetchCimulateRestoreContext(
                        previous.context,
                        previous.appConfig,
                        crypto.randomUUID(),
                        controller.signal
                    );
                    if (operation.current !== current) return;
                    const cookieName = previous.appConfig?.siteContext?.currencyCookieName;
                    const cookieCurrency =
                        cookieName === ''
                            ? null
                            : validateCurrency(
                                  parseCurrencyCookie(document.cookie, cookieName),
                                  previous.supportedCurrencies
                              );
                    if (
                        !unchanged() ||
                        buildCimulateContextKey(fresh.storefrontContext) !==
                            buildCimulateContextKey(previous.context) ||
                        !matchesCimulateRestoreIdentity(previous, fresh) ||
                        (cookieCurrency !== null && cookieCurrency !== fresh.storefrontContext.currency) ||
                        !completeCimulateRestoration(captured.epoch)
                    ) {
                        reload();
                        return;
                    }
                    baseline.current = undefined;
                } catch {
                    if (operation.current === current) reload();
                } finally {
                    clearTimeout(current.timer);
                    if (operation.current === current) operation.current = undefined;
                }
            })();
        };
        // An interrupted validation whose host was replaced cannot authorize the new host's providers.
        if (isCimulateRestoring() && !baseline.current) reload();
        window.addEventListener('pagehide', capture, true);
        window.addEventListener('pageshow', restore, true);
        return () => {
            cancel();
            window.removeEventListener('pagehide', capture, true);
            window.removeEventListener('pageshow', restore, true);
        };
        // The persistent handlers read committed values through latest; context changes must not discard a frozen baseline.
    }, [inputs.enabled, org, deployment]);
    return pending;
}
