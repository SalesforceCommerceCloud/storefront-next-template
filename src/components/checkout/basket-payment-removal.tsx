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

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { buildUrl, isExcludedRoute, useSite } from '@salesforce/storefront-next-runtime/site-context';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { useAuthFetcher } from '@/hooks/use-auth-fetcher';
import { useAuth } from '@/providers/auth';
import { resourceRoutes } from '@/route-paths';

type Result = { success: true; version: string; removed: boolean } | { success: false; code: string };

/** Explicit removal of a reviewed native basket selection; never retries a store change. */
export default function BasketPaymentRemoval({ onRemoved }: { onRemoved: () => void }) {
    const { t } = useTranslation('checkout');
    const config = useConfig();
    const { site, locale, currency } = useSite();
    const auth = useAuth();
    const scope = JSON.stringify([site?.id, locale?.id, currency, auth?.authContextVersion]);
    const submittedScope = useRef(scope);
    const fetcher = useAuthFetcher<Result>();
    const seen = useRef<Result | undefined>(undefined);
    const [open, setOpen] = useState(false);
    const [result, setResult] = useState<Result>();
    const [pending, setPending] = useState(false);
    const action = buildUrl({
        to: resourceRoutes.basketPaymentSelection,
        urlConfig: isExcludedRoute(resourceRoutes.basketPaymentSelection, config.url)
            ? { ...config.url, prefix: undefined }
            : config.url,
        params: { siteId: site?.id, localeId: locale?.id },
    });
    useEffect(() => {
        if (fetcher.state !== 'idle' || !fetcher.data || seen.current === fetcher.data) return;
        seen.current = fetcher.data;
        setPending(false);
        if (submittedScope.current !== scope) {
            setOpen(false);
            setResult(undefined);
            return;
        }
        setResult(fetcher.data);
        if (fetcher.data.success && fetcher.data.removed) onRemoved();
    }, [fetcher.state, fetcher.data, scope, onRemoved]);
    const submit = (intent: 'review' | 'remove') => {
        if (pending) return;
        submittedScope.current = scope;
        setPending(true);
        void fetcher.submit(
            intent === 'remove' && result?.success
                ? { intent, reviewedVersion: result.version, acknowledge: 'true' }
                : { intent: 'review' },
            { method: 'POST', action }
        );
    };
    const removed = result?.success && result.removed;
    return (
        <Dialog
            open={open}
            onOpenChange={(value) => {
                if (!pending) setOpen(value);
            }}>
            <DialogTrigger asChild>
                <Button type="button" variant="outline" onClick={() => submit('review')}>
                    {t('payment.selectionRemoval.review')}
                </Button>
            </DialogTrigger>
            <DialogContent
                onEscapeKeyDown={(event) => {
                    if (pending) event.preventDefault();
                }}
                onInteractOutside={(event) => {
                    if (pending) event.preventDefault();
                }}>
                <DialogHeader>
                    <DialogTitle>{t('payment.selectionRemoval.title')}</DialogTitle>
                    <DialogDescription>{t('payment.selectionRemoval.description')}</DialogDescription>
                </DialogHeader>
                <p role="status" aria-atomic="true">
                    {pending
                        ? t('payment.selectionRemoval.pending')
                        : removed
                          ? t('payment.selectionRemoval.removed')
                          : ''}
                </p>
                {result && !result.success && (
                    <p role="alert">
                        {t(
                            result.code === 'PAYMENT_SELECTION_PROTECTED'
                                ? 'payment.selectionRemoval.protected'
                                : result.code === 'PAYMENT_SELECTION_STALE'
                                  ? 'payment.selectionRemoval.stale'
                                  : 'payment.selectionRemoval.unverified'
                        )}
                    </p>
                )}
                <DialogFooter>
                    <Button
                        type="button"
                        variant="outline"
                        aria-disabled={pending}
                        onClick={() => {
                            if (!pending) setOpen(false);
                        }}>
                        {t(removed ? 'payment.selectionRemoval.done' : 'payment.selectionRemoval.cancel')}
                    </Button>
                    <Button
                        type="button"
                        aria-disabled={pending || !!removed}
                        onClick={() => {
                            if (pending || removed) return;
                            submit(result?.success ? 'remove' : 'review');
                        }}>
                        {t(result?.success ? 'payment.selectionRemoval.remove' : 'payment.selectionRemoval.review')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
