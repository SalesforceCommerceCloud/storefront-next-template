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
import { render, renderHook, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import InventoryMessage from '@/components/inventory-message';
import { useContextDegraded } from '@/hooks/use-context-degraded';
import type { ShopperProducts } from '@/scapi';

function renderAtRoot(ui: React.ReactElement, contextReadiness?: unknown) {
    const router = createMemoryRouter([
        { id: 'root', path: '/', loader: () => ({ contextReadiness }), Component: () => ui },
    ]);
    return render(
        <AllProvidersWrapper>
            <RouterProvider router={router} />
        </AllProvidersWrapper>
    );
}

// Inventory fields are absent, as they are when the server withheld them.
const product = { id: 'p1', name: 'Apple', type: { item: true } } as ShopperProducts.schemas['Product'];

describe('useContextDegraded', () => {
    it('is false outside a data router', () => {
        expect(renderHook(() => useContextDegraded()).result.current).toBe(false);
    });

    it('follows the root loader readiness', async () => {
        const Probe = () => <p>{useContextDegraded() ? 'degraded' : 'ready'}</p>;
        renderAtRoot(<Probe />, { status: 'degraded', kind: 'transient', code: 'STORE_CONTEXT_UNAVAILABLE' });
        expect(await screen.findByText('degraded')).toBeInTheDocument();
    });
});

describe('InventoryMessage while degraded', () => {
    it('reports inventory as unavailable instead of out of stock', async () => {
        renderAtRoot(<InventoryMessage product={product} />, { status: 'degraded', kind: 'transient', code: 'X' });
        expect(await screen.findByText('Inventory unavailable')).toBeInTheDocument();
        expect(screen.queryByText(/out of stock/i)).not.toBeInTheDocument();
    });

    it('stays silent for unknown inventory when ready', async () => {
        renderAtRoot(<InventoryMessage product={product} />, { status: 'ready' });
        await screen.findByRole('status');
        expect(screen.queryByText('Inventory unavailable')).not.toBeInTheDocument();
    });
});
