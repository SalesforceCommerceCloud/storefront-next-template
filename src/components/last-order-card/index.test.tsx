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
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { LastOrderCard } from './index';
import type { Order } from '@/components/account/order-list';
vi.mock('react-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router')>()),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
const order: Order = {
    orderNo: 'history-order',
    orderDate: '2026-11-23',
    status: 'created',
    itemCount: 0,
    total: 12,
    currency: 'EUR',
};
describe('last order native money', () => {
    it.each([
        { total: undefined, currency: 'EUR' },
        { total: 12, currency: undefined },
        { total: NaN, currency: 'EUR' },
    ])('does not fabricate missing amount or currency: %j', (missing) => {
        render(<LastOrderCard order={{ ...order, ...missing }} />, { wrapper: AllProvidersWrapper });
        expect(screen.getByText('—')).toBeVisible();
    });
    it.each([0, 12])('shows native EUR amount %s', (total) => {
        render(<LastOrderCard order={{ ...order, total }} />, { wrapper: AllProvidersWrapper });
        expect(
            screen.getByText(new Intl.NumberFormat('en-US', { style: 'currency', currency: 'EUR' }).format(total))
        ).toBeVisible();
    });
});
