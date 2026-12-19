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
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { formatCurrency } from '@/lib/currency';
import DeliveryProgress, { type DeliveryProgressLabels } from './delivery-progress';

const labels: DeliveryProgressLabels = {
    remaining: (amount) => `${amount} away from free delivery`,
    threshold: (amount) => `Free delivery from ${amount}`,
    success: 'You have free delivery',
    progress: 'Progress toward free delivery',
};
const props = { labels, amount: 20, threshold: 50, currency: 'USD', locale: 'en-US' };

describe('DeliveryProgress', () => {
    it.each([
        { threshold: undefined },
        { threshold: -1 },
        { threshold: Infinity },
        { amount: undefined },
        { amount: NaN },
        { amount: -5 },
        { currency: '' },
        { currency: 'usd' },
    ])('hides unavailable or invalid monetary inputs instead of inventing progress', (invalid) => {
        const { container } = render(<DeliveryProgress {...props} {...invalid} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('shows a proportional accessible bar and remaining native currency amount', () => {
        render(<DeliveryProgress {...props} />);
        expect(screen.getByRole('status')).toHaveTextContent('$30.00 away from free delivery');
        expect(screen.getByText('Free delivery from $50.00')).toBeInTheDocument();
        const bar = screen.getByRole('progressbar', { name: labels.progress });
        expect(bar).toHaveAttribute('value', '40');
        expect(bar).toHaveAttribute('max', '100');
        expect(bar).toHaveAttribute('aria-valuetext', '$30.00 away from free delivery');
    });

    it('matches cart currency formatting for US dollars in the British locale', () => {
        render(<DeliveryProgress {...props} locale="en-GB" />);
        const remaining = labels.remaining(formatCurrency(30, 'en-GB', 'USD'));
        expect(screen.getByRole('status')).toHaveTextContent('$30.00 away from free delivery');
        expect(screen.getByText('Free delivery from $50.00')).toBeInTheDocument();
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', remaining);
    });

    it.each([50, 75])('shows success at and above the configured threshold, clamping the bar', (amount) => {
        render(<DeliveryProgress {...props} amount={amount} />);
        expect(screen.getByRole('status')).toHaveTextContent(labels.success);
        expect(screen.getByRole('progressbar')).toHaveAttribute('value', '100');
    });

    it('handles a configured zero threshold without dividing by zero', () => {
        render(<DeliveryProgress {...props} amount={0} threshold={0} />);
        expect(screen.getByRole('status')).toHaveTextContent(labels.success);
        expect(screen.getByRole('progressbar')).toHaveAttribute('value', '100');
    });

    it('uses the supplied currency precision and locale, without assuming cents', () => {
        render(<DeliveryProgress {...props} amount={200} threshold={500} currency="JPY" />);
        expect(screen.getByRole('status')).toHaveTextContent('¥300 away from free delivery');
    });

    it('hides the progress if the supplied locale cannot be formatted', () => {
        const { container } = render(<DeliveryProgress {...props} locale="not_a_valid_locale" />);
        expect(container).toBeEmptyDOMElement();
    });

    it('does not suppress errors from label callbacks', () => {
        const error = new RangeError('label failed');
        const brokenLabels = {
            ...labels,
            remaining: () => {
                throw error;
            },
        };
        expect(() => render(<DeliveryProgress {...props} labels={brokenLabels} />)).toThrow(error);
    });
});
