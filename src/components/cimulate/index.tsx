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

import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useRouteLoaderData } from 'react-router';
import type { PublicSessionData } from '@/lib/api/types';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useAuth } from '@/providers/auth';
import { createLogger } from '@/lib/logger';
import { CIMULATE_LOAD_EVENT, setCimulateActionsBlocked, type CimulateConfig } from './cimulate.utils';
import { buildConversationStorageKeys, type CimulateIdentitySnapshot } from './cimulate-conversation';
import { observeCimulateContextSession } from './cimulate-context-session';
import { isCimulateRestoring, quarantineCimulateWidget } from './cimulate-availability';
import { useCimulateRestoration, type CimulateRestoreConfig } from './cimulate-restoration';

const CimulateUI = lazy(() => import('@/components/cimulate/cimulate-ui'));

const IDLE_TIMEOUT_MS = 2000;
const logger = createLogger();
const subscribeClientReady = () => () => undefined;
const getClientReady = () => true;
const getServerReady = () => false;

function scheduleIdle(callback: IdleRequestCallback, options?: IdleRequestOptions): number {
    if (typeof window.requestIdleCallback === 'function') {
        return window.requestIdleCallback(callback, { timeout: IDLE_TIMEOUT_MS, ...options });
    }
    return window.setTimeout(
        () => callback({ didTimeout: true, timeRemaining: () => 0 }),
        options?.timeout ?? IDLE_TIMEOUT_MS
    ) as unknown as number;
}

function cancelIdle(handle: number): void {
    if (typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(handle);
    } else {
        clearTimeout(handle);
    }
}

interface CimulateAgentProps {
    cimulateConfiguration?: CimulateConfig;
    disabled?: boolean;
}

/**
 * Cimulate (Commerce Client) agent wrapper: defers loading the chunk until the browser
 * is idle via requestIdleCallback, so initial hydration is not blocked. If the user
 * clicks the agent button before idle fires, we load on demand.
 */
function CimulateAgent({ cimulateConfiguration, disabled = false }: CimulateAgentProps) {
    const [deferReady, setDeferReady] = useState(false);
    const [contextObserved, setContextObserved] = useState(false);
    const [storageFailed, setStorageFailed] = useState(false);
    const idleHandleRef = useRef<number | null>(null);
    const { site, locale, currency } = useSite();
    const session = useAuth();
    const rootData = useRouteLoaderData<{ clientAuth?: PublicSessionData; appConfig?: CimulateRestoreConfig }>('root');
    const loaderSession = rootData?.clientAuth;
    // Match useCurrency's post-hydration correction before recording any cached shell values.
    const clientReady = useSyncExternalStore(subscribeClientReady, getClientReady, getServerReady);
    const salesforceOrgId = cimulateConfiguration?.salesforceOrgId;
    const esDeveloperName = cimulateConfiguration?.esDeveloperName;

    const identity: CimulateIdentitySnapshot | undefined = useMemo(() => {
        if (!session?.userType) return undefined;
        if (session.userType === 'registered' && !session.customerId) return undefined;
        // AuthProvider's cookie hint changes only userType. Guest sessions also have customer IDs,
        // so wait while a registered hint still carries the authoritative loader's guest subject.
        if (
            session.userType === 'registered' &&
            !session.authContextVersion &&
            session.authMode !== 'trusted-agent' &&
            loaderSession?.userType === 'guest' &&
            loaderSession.customerId &&
            session.customerId === loaderSession.customerId &&
            session.usid === loaderSession.usid
        )
            return undefined;
        return {
            siteId: site.id,
            userType: session.userType,
            usid: session.usid,
            customerId: session.customerId,
            ...(session.authContextVersion && { authContextVersion: session.authContextVersion }),
        };
    }, [
        site.id,
        session?.userType,
        session?.usid,
        session?.customerId,
        session?.authContextVersion,
        session?.authMode,
        loaderSession?.userType,
        loaderSession?.customerId,
        loaderSession?.usid,
    ]);

    const restoring = useCimulateRestoration({
        context: { siteId: site.id, localeId: locale.id, currency },
        identity,
        publicSession: session,
        config: cimulateConfiguration,
        appConfig: rootData?.appConfig,
        supportedCurrencies: site.supportedCurrencies,
        enabled: clientReady,
    });

    useEffect(() => {
        if (disabled) setCimulateActionsBlocked(true, true);
    }, [disabled, site.id, locale.id, currency]);

    useEffect(() => {
        if (!clientReady || !salesforceOrgId || !esDeveloperName || isCimulateRestoring()) return;
        const observeContext = (): void => {
            try {
                observeCimulateContextSession(buildConversationStorageKeys(salesforceOrgId, esDeveloperName), {
                    siteId: site.id,
                    localeId: locale.id,
                    currency,
                });
                setContextObserved(true);
            } catch {
                logger.error('Cimulate context tracking failed', { code: 'cimulate_context_storage_unavailable' });
                quarantineCimulateWidget();
                setStorageFailed(true);
            }
        };
        if (!storageFailed) observeContext();
    }, [clientReady, salesforceOrgId, esDeveloperName, site.id, locale.id, currency, storageFailed, restoring]);

    useEffect(() => {
        if (typeof window === 'undefined' || restoring) return;

        let cancelled = false;

        const startLoad = (): void => {
            if (cancelled || isCimulateRestoring()) return;
            if (idleHandleRef.current != null) {
                cancelIdle(idleHandleRef.current);
                idleHandleRef.current = null;
            }
            if (!cancelled) setDeferReady(true);
        };

        idleHandleRef.current = scheduleIdle(
            () => {
                idleHandleRef.current = null;
                startLoad();
            },
            { timeout: IDLE_TIMEOUT_MS }
        );

        const handleLoadEvent = (): void => {
            startLoad();
        };
        window.addEventListener(CIMULATE_LOAD_EVENT, handleLoadEvent);

        return () => {
            cancelled = true;
            if (idleHandleRef.current != null) {
                cancelIdle(idleHandleRef.current);
                idleHandleRef.current = null;
            }
            window.removeEventListener(CIMULATE_LOAD_EVENT, handleLoadEvent);
        };
    }, [restoring]);

    if (disabled || !deferReady || !contextObserved || storageFailed) {
        return null;
    }

    return (
        <Suspense fallback={null}>
            <CimulateUI cimulateConfiguration={cimulateConfiguration} identity={identity} />
        </Suspense>
    );
}

export default CimulateAgent;

/* oxlint-disable react-refresh/only-export-components -- barrel re-exports */
export {
    openCimulateWidget,
    openAgentWidget,
    openAgentWidgetAndSendMessage,
    validateCimulateConfig,
    isCimulateEnabled,
    resolveShopperAgentConfig,
    CIMULATE_LOAD_EVENT,
} from './cimulate.utils';
export type { CimulateConfig } from './cimulate.utils';
/* oxlint-enable react-refresh/only-export-components */
