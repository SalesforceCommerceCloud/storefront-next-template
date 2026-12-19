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
import type { Meta, StoryObj } from '@storybook/react-vite';
import { GuestOrderDetails } from '../guest-order-details-base';
import sharedMeta, {
    Default as SharedDefault,
    MinimalFields as SharedMinimalFields,
} from './guest-order-details.stories';

const meta: Meta<typeof GuestOrderDetails> = {
    ...sharedMeta,
    title: 'Account/Orders/Guest Order Details/Base Renderer',
    component: GuestOrderDetails,
};

export default meta;
type Story = StoryObj<typeof meta>;

/** Render the extracted implementation with the existing fixtures, decorators and interaction assertions. */
export const Default: Story = { ...SharedDefault };
export const MinimalFields: Story = { ...SharedMinimalFields };
