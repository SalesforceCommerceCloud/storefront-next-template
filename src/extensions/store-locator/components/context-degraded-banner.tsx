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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { useEffect, useId, useState } from 'react';
import { useRouteLoaderData } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { PublicContextReadiness } from '@/lib/auth/context-readiness.server';

type Degraded = Extract<PublicContextReadiness, { status: 'degraded' }>;

const MESSAGE_KEY = {
    transient: 'storeLocator.degraded.transient',
    conflict: 'storeLocator.degraded.conflict',
    'pending-confirmation': 'storeLocator.degraded.pendingConfirmation',
} as const;

/** Reads the readiness the root loader exposed; renders nothing while the store context is ready. */
export default function ContextDegradedBanner() {
    const readiness = useRouteLoaderData<{ contextReadiness?: PublicContextReadiness }>('root')?.contextReadiness;
    return readiness?.status === 'degraded' ? <DegradedNotice readiness={readiness} /> : null;
}

/** Static wait for the retry label ("30 seconds", "2 minutes"), localized without per-locale plural strings. */
function formatWait(seconds: number, language: string): string {
    const [value, unit] = seconds > 90 ? [Math.ceil(seconds / 60), 'minute'] : [seconds, 'second'];
    try {
        return new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' }).format(value);
    } catch {
        return `${value} ${unit === 'minute' ? 'min' : 's'}`;
    }
}

/**
 * Explains that store-specific data is unavailable and offers one user-initiated retry.
 *
 * Retry is a full document load: the server reconciles on that request, and a reload discards every response
 * from before the failure, so a stale payload cannot overwrite recovery. It never confirms a pending store
 * change. The button stays disabled for the upstream `Retry-After` window and there is no automatic retry.
 */
export function DegradedNotice({ readiness }: { readiness: Degraded }) {
    const { t, i18n } = useTranslation('extStoreLocator');
    const titleId = useId();
    const [waiting, setWaiting] = useState(Boolean(readiness.retryAfter));
    // The live region must exist empty before its text is set, or a notice inserted by a client-side navigation
    // is not announced. The labelled region below covers the server-rendered first load.
    const [announced, setAnnounced] = useState(false);
    useEffect(() => setAnnounced(true), []);
    useEffect(() => {
        // A revalidation can drop `Retry-After`; clear the wait instead of leaving the button disabled.
        if (!readiness.retryAfter) {
            setWaiting(false);
            return;
        }
        setWaiting(true);
        const timer = setTimeout(() => setWaiting(false), readiness.retryAfter * 1000);
        return () => clearTimeout(timer);
    }, [readiness.retryAfter]);

    return (
        // A labelled region covers the server-rendered load (a live region present at load is not announced). The
        // visually hidden status below announces a notice that appears later; the retry label swap stays outside it.
        <section
            aria-labelledby={titleId}
            className="border-b bg-muted px-4 py-3"
            data-testid="context-degraded-banner">
            <div role="status" className="sr-only">
                {announced ? `${t('storeLocator.degraded.title')} ${t(MESSAGE_KEY[readiness.kind])}` : ''}
            </div>
            <div className="mx-auto flex max-w-screen-xl flex-wrap items-center gap-x-4 gap-y-2">
                <p className="min-w-0 flex-1 text-sm">
                    <strong id={titleId} className="font-semibold">
                        {t('storeLocator.degraded.title')}
                    </strong>{' '}
                    {t(MESSAGE_KEY[readiness.kind])}
                </p>
                {readiness.kind !== 'conflict' && (
                    // `aria-disabled` keeps the button focusable so a screen-reader user hears its "try again shortly" label.
                    <Button
                        variant="outline"
                        size="sm"
                        aria-disabled={waiting || undefined}
                        className={waiting ? 'cursor-not-allowed opacity-50' : undefined}
                        onClick={() => {
                            if (!waiting) window.location.reload();
                        }}>
                        {waiting && readiness.retryAfter
                            ? t('storeLocator.degraded.retryWait', {
                                  wait: formatWait(readiness.retryAfter, i18n.language),
                              })
                            : t('storeLocator.degraded.retry')}
                    </Button>
                )}
            </div>
        </section>
    );
}
