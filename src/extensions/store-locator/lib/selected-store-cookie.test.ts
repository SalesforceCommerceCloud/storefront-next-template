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
import { describe, expect, it } from 'vitest';
import { SELECTED_STORE_COOKIE_NAME } from './selected-store-cookie';

describe('SELECTED_STORE_COOKIE_NAME', () => {
    it('is the wire name of the selected-store cookie, which shoppers already carry', () => {
        expect(SELECTED_STORE_COOKIE_NAME).toBe('selectedStoreInfo');
    });

    it('is a bare base name: a valid cookie token without the site suffix that `createCookie` appends', () => {
        expect(SELECTED_STORE_COOKIE_NAME).toMatch(/^[A-Za-z][A-Za-z0-9]*$/);
    });
});
