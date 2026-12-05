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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
'use client';

import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { getPreConfirmedCache, readPreSelectedSlot } from '../lib/pre-selected-slot-cookie';

/**
 * Secondary summary line rendered inside the ShippingOptions ToggleCardSummary
 * when a delivery slot has been confirmed. Shows store name, mode, and time window.
 */
export default function DeliverySlotShippingSummary(): ReactElement | null {
    const { t } = useTranslation('extDeliverySlots');
    const pre = readPreSelectedSlot() ?? getPreConfirmedCache();
    if (!pre?.window) return null;

    const [startIso, endIso] = pre.window.split('--');
    const formatTime = (iso: string) =>
        new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const formatDate = (iso: string) =>
        new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

    const timeDisplay =
        startIso && endIso ? `${formatDate(startIso)} · ${formatTime(startIso)}–${formatTime(endIso)}` : pre.window;

    const modeLabel =
        pre.mode === 'collect'
            ? t('deliverySlots.modeCollectAt', 'Collect at store')
            : t('deliverySlots.modeDeliverFrom', 'Deliver from store');

    return (
        <div className="mt-1 space-y-0.5">
            {pre.storeName && <p className="text-sm font-medium">{pre.storeName}</p>}
            <p className="text-sm text-muted-foreground">
                {modeLabel}
                {' · '}
                {timeDisplay}
            </p>
        </div>
    );
}
