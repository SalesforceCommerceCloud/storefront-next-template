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
import Cookies from 'js-cookie';
import { TrackingConsent } from '@/types/tracking-consent';

let declineBlocked = false;
let revision = 0;

/** Block analytics immediately while a shopper's decline is being persisted. */
export function beginAnalyticsConsentUpdate(consent: TrackingConsent): number {
    revision += 1;
    if (consent === TrackingConsent.Declined) declineBlocked = true;
    return revision;
}

/** Only release the block when the latest selection is reflected in the cookie. */
export function finishAnalyticsConsentUpdate(current: number, consent: TrackingConsent): void {
    if (current === revision && Cookies.get('dw_dnt') === consent) declineBlocked = false;
}

export const isAnalyticsConsentBlocked = () => declineBlocked;
