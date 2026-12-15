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
import { useTranslation } from 'react-i18next';
import { Spinner } from '@/components/spinner';

/** A stable live region announces changing progress and remains outside inert controls. Only the active picker announces progress. */
export default function CartSwapProgress({
    active = true,
    announce = false,
}: {
    active?: boolean;
    announce?: boolean;
}) {
    const { t } = useTranslation('cart');
    return (
        <div
            role={announce ? 'status' : undefined}
            aria-label={announce ? t('substitutes.updatingBasket') : undefined}
            aria-live={announce ? 'polite' : undefined}
            aria-atomic="true"
            data-slot="cart-swap-progress"
            className={
                active
                    ? 'sticky top-0 z-10 flex shrink-0 items-center justify-center gap-3 border-b border-border bg-background px-6 py-4 font-semibold'
                    : 'sr-only'
            }>
            {active && (
                <>
                    <Spinner size="sm" aria-hidden="true" className="motion-reduce:animate-none" />
                    {t('substitutes.updatingBasket')}
                </>
            )}
        </div>
    );
}
