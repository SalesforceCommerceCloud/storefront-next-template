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
import { render, act, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, it, expect, vi } from 'vitest';
import { AuthContext } from '@/providers/auth';
import { TrackingConsentProvider } from '@/providers/tracking-consent';
import { useTrackingConsent } from '@/hooks/use-tracking-consent';
import { TrackingConsent } from '@/types/tracking-consent';

const { submit } = vi.hoisted(() => ({ submit: vi.fn() }));
vi.mock('@/hooks/use-auth-fetcher', () => ({
    useAuthFetcher: () => ({ state: 'idle', data: undefined, submit }),
}));

describe('consent submission errors', () => {
    it.each([
        'rejected promise',
        'synchronous throw',
    ] as const)('preserves the cause of a %s while retaining denial', async (mode) => {
        const cause = new Error('transport unavailable');
        if (mode === 'rejected promise') submit.mockRejectedValueOnce(cause);
        else
            submit.mockImplementationOnce(() => {
                throw cause;
            });
        let consent!: ReturnType<typeof useTrackingConsent>;
        function Probe() {
            consent = useTrackingConsent();
            return null;
        }
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AuthContext value={{ trackingConsent: TrackingConsent.Accepted }}>
                        <TrackingConsentProvider config={{ enabled: true }}>
                            <Probe />
                        </TrackingConsentProvider>
                    </AuthContext>
                ),
            },
        ]);
        const view = render(<RouterProvider router={router} />);
        try {
            let result!: Promise<unknown>;
            act(() => {
                result = consent.setTrackingConsent(TrackingConsent.Declined).catch((error: unknown) => error);
            });
            await waitFor(() => expect(consent.persistenceStatus).toBe('unknown'));
            expect(await result).toMatchObject({ message: 'Consent save could not be confirmed', cause });
            expect(consent.trackingConsent).toBe(TrackingConsent.Declined);
        } finally {
            view.unmount();
            router.dispose();
        }
    });
});
