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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthoritativeSlotStore } from './use-authoritative-slot-store';

const mock = vi.hoisted(() => ({
    state: {
        selectedStoreInfo: { id: 'A' },
        selectionPending: false,
        selectionError: null as string | null,
        selectionRevision: 0,
        identityScope: 'shopper',
        generation: 1,
    },
    source: null as null | {
        scope: string;
        generation: number;
        revision: number;
        promise: Promise<{ error: string | null; authError?: boolean }>;
    },
}));
vi.mock('@/extensions/store-locator/providers/store-locator', () => ({
    useOptionalStoreLocatorApi: () => ({ getState: () => mock.state, subscribe: () => () => {} }),
    useSelectedStoreSource: () => mock.source,
}));
function Probe() {
    return <output>{useAuthoritativeSlotStore() ?? 'unresolved'}</output>;
}

describe('authoritative slot store', () => {
    beforeEach(() => {
        mock.state = {
            selectedStoreInfo: { id: 'A' },
            selectionPending: false,
            selectionError: null,
            selectionRevision: 0,
            identityScope: 'shopper',
            generation: 1,
        };
        mock.source = null;
    });
    it('fails closed while the authoritative store is loading or fails', async () => {
        let resolve!: (value: { error: string | null }) => void;
        const promise = new Promise<{ error: string | null }>((done) => {
            resolve = done;
        });
        mock.source = { scope: 'shopper', generation: 1, revision: 0, promise };
        render(<Probe />);
        expect(screen.getByText('unresolved')).toBeInTheDocument();
        await act(async () => {
            resolve({ error: 'store' });
            await promise;
        });
        expect(screen.getByText('unresolved')).toBeInTheDocument();
    });
    it('allows a settled matching source, and blocks pending or failed writes', async () => {
        const promise = Promise.resolve({ error: null });
        mock.source = { scope: 'shopper', generation: 1, revision: 0, promise };
        const view = render(<Probe />);
        await act(async () => {
            await promise;
        });
        expect(screen.getByText('A')).toBeInTheDocument();
        mock.state = { ...mock.state, selectionPending: true };
        view.rerender(<Probe />);
        expect(screen.getByText('unresolved')).toBeInTheDocument();
        mock.state = { ...mock.state, selectionPending: false, selectionError: 'outcome_unknown' };
        view.rerender(<Probe />);
        expect(screen.getByText('unresolved')).toBeInTheDocument();
    });
});
