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
import type { ReactNode } from 'react';

export type TabBarItem = {
    id: string;
    /** Pre-translated label shown below the icon and used as the accessible name when no cart count is active. */
    label: string;
    to: string;
    icon: ReactNode;
    /** Set to `true` to show the live cart item count badge and use the `cartWithCount` i18n key as the accessible name. */
    showCartCount?: boolean;
};
