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
import type { CimulateStorefrontContext } from '@/components/cimulate/cimulate.utils';
import type { PublicSessionData } from '@/lib/api/types';

/** Reserved expectations are checked against the middleware's resolved canonical values. */
export const CIMULATE_RESTORE_SITE_PARAM = '__cimulate_site';
export const CIMULATE_RESTORE_LOCALE_PARAM = '__cimulate_locale';
export const CIMULATE_RESTORE_NONCE_PARAM = '__cimulate_restore';

/** Fresh public state used to decide whether a restored chat can safely continue. */
export interface CimulateRestoreContextResponse {
    nonce: string;
    storefrontContext: CimulateStorefrontContext;
    clientAuth: PublicSessionData;
}
