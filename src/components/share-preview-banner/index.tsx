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
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useRevalidator } from 'react-router';
import { Button } from '@/components/ui/button';
import { InfoIcon } from 'lucide-react';
import { useAuthFetcher } from '@/hooks/use-auth-fetcher';
import { resourceRoutes } from '@/route-paths';
import { formatTimeRemaining } from './format-time-remaining';

export default function SharePreviewBanner({ expiry }: { expiry?: number }) {
    const { t } = useTranslation('sharePreview');
    const fetcher = useAuthFetcher();
    const revalidator = useRevalidator();
    const isExiting = fetcher.state !== 'idle';

    useEffect(() => {
        if (fetcher.data?.success) {
            void revalidator.revalidate();
        }
    }, [fetcher.data?.success]); // oxlint-disable-line react-hooks/exhaustive-deps

    if (fetcher.data?.success) {
        return null;
    }

    const expiryText = expiry ? formatTimeRemaining(expiry) : undefined;

    return (
        <div
            role="status"
            className="bg-info-foreground border-b border-info/20 px-4 py-3"
            data-testid="share-preview-banner">
            <div className="section-container flex items-center justify-between gap-4">
                <div className="flex items-center gap-2 min-w-0">
                    <InfoIcon className="size-5 text-info shrink-0" aria-hidden="true" />
                    <p className="text-sm text-info">
                        <span className="font-semibold">
                            {expiryText
                                ? t('banner.titleWithExpiry', { timeRemaining: expiryText })
                                : t('banner.title')}
                        </span>{' '}
                        <span className="opacity-80">{t('banner.description')}</span>
                    </p>
                </div>
                <fetcher.Form method="post" action={resourceRoutes.exitSharePreview}>
                    <Button
                        type="submit"
                        variant="outline"
                        size="sm"
                        disabled={isExiting}
                        className="shrink-0 whitespace-nowrap [--ui-radius:9999px] border-info text-info hover:bg-info/10">
                        {isExiting ? t('banner.exiting') : t('banner.exitButton')}
                    </Button>
                </fetcher.Form>
            </div>
        </div>
    );
}
