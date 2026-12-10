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
import type { Recommendation } from '../types';

/** How each kind of bundle recommendation reads to a merchant. */
export const CHANGE_LABEL: Record<Recommendation['change'], string> = {
    'lazy-component': 'Load the component later',
    'dynamic-import': "Import it when it's needed",
    'narrower-import': 'Import less of it',
    replace: 'Replace it',
    remove: 'Remove it from the client',
};
export const TRIGGER_LABEL: Record<NonNullable<Recommendation['trigger']>, string> = {
    interaction: 'on interaction',
    visible: 'when it scrolls into view',
    navigation: 'with the route that uses it',
    idle: 'after load, when the browser is idle',
};
