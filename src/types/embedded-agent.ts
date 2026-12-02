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

export interface EmbeddedAgentConfig {
    enabled: string | boolean;
    scrt2Url: string;
    orgId: string;
    esDeveloperName: string;
    placeholder?: string;
    persistSession?: boolean;
    enableLogging?: boolean;
    cc_embeddedWidgetCdnVersion?: string;
    embeddedWidgetSourceUrl?: string;
    capabilitiesVersion?: string;
    /** Query-string key the widget should read the product id from (e.g. "pid"). */
    productIdParam?: string;
    /** Overrides `DEFAULT_PRODUCT_ID_PATTERN`. Regex, capture group 1 = product id. */
    productIdPattern?: string;
}
