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
import { expect, it } from 'vitest';
import CartSwapProgress from './cart-swap-progress';

it('updates the existing live region instead of mounting already populated progress', () => {
    const view = render(<CartSwapProgress announce active={false} />);
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();
    view.rerender(<CartSwapProgress announce active />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region).not.toBeEmptyDOMElement();
    view.rerender(<CartSwapProgress announce active={false} />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toBeEmptyDOMElement();
});

it('keeps background progress visual without a second live region', () => {
    render(<CartSwapProgress active />);
    expect(screen.getByText('Updating your basket…')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
