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
import { StrictMode, useLayoutEffect } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryRouter, Outlet, redirect, RouterProvider, useLoaderData } from 'react-router';
import { AuthContext, useAuth } from '@/providers/auth';
import { useAuthFetcher } from '@/hooks/use-auth-fetcher';
import { TrackingConsent } from '@/types/tracking-consent';
import { resourceRoutes } from '@/route-paths';

const accepted = TrackingConsent.Accepted;
const declined = TrackingConsent.Declined;

function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

type Receipt = { success: boolean; trackingConsent?: TrackingConsent; error?: string };
type Write = {
    consent: TrackingConsent;
    request: Request;
    result: ReturnType<typeof deferred<unknown>>;
};
type Observation = {
    state: string;
    data: unknown;
    consent?: TrackingConsent;
    submit: (consent: TrackingConsent) => Promise<void>;
};
const routers: ReturnType<typeof createMemoryRouter>[] = [];
afterEach(() => {
    for (const router of routers.splice(0)) router.dispose();
});

/**
 * Real router and auth-bound fetcher; controlled route handlers model persistence and loader transport.
 * The in-memory server deliberately ignores abort, as backend work can outlive a canceled request.
 * This does not exercise HTTP, Set-Cookie, SLAS, or the actual consent action/middleware.
 */
async function mount() {
    let saved = accepted;
    let loaderGate: ReturnType<typeof deferred<TrackingConsent>> | undefined;
    let loaderCalls = 0;
    let latest!: Observation;
    const observations: Omit<Observation, 'submit'>[] = [];
    const writes: Write[] = [];

    function Probe() {
        const fetcher = useAuthFetcher<Receipt>();
        const consent = useAuth()?.trackingConsent;
        useLayoutEffect(() => {
            latest = {
                state: fetcher.state,
                data: fetcher.data,
                consent,
                submit: (choice) =>
                    fetcher.submit(
                        { trackingConsent: choice },
                        { method: 'POST', action: resourceRoutes.updateTrackingConsent }
                    ),
            };
            observations.push({ state: latest.state, data: latest.data, consent });
        });
        return (
            <output aria-label="transport">
                {fetcher.state}:{consent}
            </output>
        );
    }
    function Root() {
        const consent = useLoaderData<TrackingConsent>();
        return (
            <AuthContext value={{ trackingConsent: consent, authContextVersion: 'rendered-context' }}>
                <Probe />
                <Outlet />
            </AuthContext>
        );
    }
    const router = createMemoryRouter(
        [
            {
                id: 'root',
                path: '/',
                Component: Root,
                loader: () => {
                    loaderCalls++;
                    return loaderGate?.promise ?? saved;
                },
                ErrorBoundary: () => <p>Transport error</p>,
                children: [
                    { index: true, element: <p>Home</p> },
                    { path: 'next', element: <p>Next</p> },
                ],
            },
            {
                path: resourceRoutes.updateTrackingConsent,
                action: async ({ request }) => {
                    const consent = (await request.formData()).get('trackingConsent') as TrackingConsent;
                    const result = deferred<unknown>();
                    writes.push({ consent, request, result });
                    const response = await result.promise;
                    if (response instanceof Error) throw response;
                    if ((response as Receipt | null)?.success === true) saved = consent;
                    return response;
                },
            },
        ],
        { initialEntries: ['/'] }
    );
    routers.push(router);
    const rendered = render(
        <StrictMode>
            <RouterProvider router={router} />
        </StrictMode>
    );
    await screen.findByLabelText('transport');
    return {
        router,
        rendered,
        writes,
        observations,
        get latest() {
            return latest;
        },
        get saved() {
            return saved;
        },
        get loaderCalls() {
            return loaderCalls;
        },
        holdLoader() {
            loaderGate = deferred<TrackingConsent>();
            return loaderGate;
        },
        start(choice: TrackingConsent) {
            const outcome = { settled: false, rejected: false };
            let completion!: Promise<void>;
            act(() => {
                completion = latest.submit(choice).then(
                    () => {
                        outcome.settled = true;
                    },
                    () => {
                        outcome.settled = true;
                        outcome.rejected = true;
                    }
                );
            });
            return { outcome, completion };
        },
        async finish(index: number, response: unknown) {
            await act(async () => {
                writes[index].result.resolve(response);
                await writes[index].result.promise;
            });
        },
    };
}

describe('tracking consent transport characterization', () => {
    it('exposes action data during revalidation, but submit settles only after the loader finishes', async () => {
        const h = await mount();
        const gate = h.holdLoader();
        const operation = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        expect(new URL(h.writes[0].request.url).searchParams.get('__authContext')).toBe('rendered-context');
        expect(h.latest.state).toBe('submitting');
        expect(h.latest.consent).toBe(accepted);
        const receipt = { success: true, trackingConsent: declined };
        await h.finish(0, receipt);
        expect(h.latest.state).toBe('loading');
        expect(h.latest.data).toEqual(receipt);
        expect(h.latest.consent).toBe(accepted);
        expect(operation.outcome.settled).toBe(false);
        await act(async () => {
            gate.resolve(declined);
            await operation.completion;
        });
        expect(h.latest).toMatchObject({ state: 'idle', consent: declined, data: receipt });
        expect(operation.outcome).toEqual({ settled: true, rejected: false });
        expect(h.observations.map(({ state }) => state)).toEqual(
            expect.arrayContaining(['submitting', 'loading', 'idle'])
        );
    });

    it.each([
        ['application failure', { success: false, error: 'save failed' }],
        [
            'HTTP/auth-context rejection',
            Response.json({ success: false, error: 'AUTH_CONTEXT_CHANGED' }, { status: 409 }),
        ],
        ['missing action data', null],
        ['malformed action data', { unexpected: true }],
    ])('fulfills submit without proving persistence for %s', async (_name, response) => {
        const h = await mount();
        const expectedData = response instanceof Response ? await response.clone().json() : response;
        const operation = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await h.finish(0, response);
        await operation.completion;
        expect(operation.outcome).toEqual({ settled: true, rejected: false });
        expect(h.latest.state).toBe('idle');
        expect(h.latest.consent).toBe(accepted);
        expect(h.saved).toBe(accepted);
        expect(h.router.state.errors).toBeNull();
        expect(h.latest.data).toEqual(expectedData);
    });

    it('cannot prove freshness from success plus an already Accepted session snapshot', async () => {
        const h = await mount();
        const gate = h.holdLoader();
        const operation = h.start(accepted);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await h.finish(0, { success: true, trackingConsent: accepted });
        expect(h.latest.data).toEqual({ success: true, trackingConsent: accepted });
        expect(h.latest.consent).toBe(accepted);
        expect(operation.outcome.settled).toBe(false);
        await act(async () => {
            gate.resolve(accepted);
            await operation.completion;
        });
        expect(h.latest.state).toBe('idle');
        expect(h.loaderCalls).toBe(2);
    });

    it('fulfills submit even when completed revalidation contradicts a successful action receipt', async () => {
        const h = await mount();
        const gate = h.holdLoader();
        const operation = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await h.finish(0, { success: true, trackingConsent: declined });
        await act(async () => {
            gate.resolve(accepted);
            await operation.completion;
        });
        expect(h.latest).toMatchObject({
            state: 'idle',
            consent: accepted,
            data: { success: true, trackingConsent: declined },
        });
        expect(h.saved).toBe(declined);
        expect(operation.outcome.rejected).toBe(false);
    });

    it('does not confirm a save when post-action revalidation throws', async () => {
        const h = await mount();
        // A thenable loader rejection models an unsuccessful transport after a committed action.
        const gate = h.holdLoader();
        const operation = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await h.finish(0, { success: true, trackingConsent: declined });
        await act(async () => {
            gate.resolve(Promise.reject(new Error('revalidation failed')));
            await operation.completion;
        });
        await screen.findByText('Transport error');
        expect(h.saved).toBe(declined);
        expect(h.router.state.errors).not.toBeNull();
        expect(operation.outcome).toEqual({ settled: true, rejected: false });
    });

    it('retains previous action data while the next intent is submitting', async () => {
        const h = await mount();
        const first = h.start(accepted);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await h.finish(0, { success: true, trackingConsent: accepted });
        await first.completion;
        h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(2));
        expect(h.latest).toMatchObject({ state: 'submitting', data: { success: true, trackingConsent: accepted } });
        await h.finish(1, { success: false });
    });

    it('fulfills submit after a redirect without a consent success receipt', async () => {
        const h = await mount();
        const operation = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await h.finish(0, redirect('/next'));
        await operation.completion;
        await screen.findByText('Next');
        expect(operation.outcome).toEqual({ settled: true, rejected: false });
        expect(h.latest.data).toBeUndefined();
        expect(h.saved).toBe(accepted);
    });

    it('routes a thrown transport error to the boundary instead of rejecting submit', async () => {
        const h = await mount();
        const operation = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await h.finish(0, new Error('connection lost'));
        await operation.completion;
        await screen.findByText('Transport error');
        expect(operation.outcome).toEqual({ settled: true, rejected: false });
        expect(h.router.state.errors).not.toBeNull();
    });

    it('cancels an older fetcher request without preventing its later server commit', async () => {
        const h = await mount();
        const older = h.start(accepted);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        const newer = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(2));
        expect(h.writes[0].request.signal.aborted).toBe(true);
        await h.finish(1, { success: true, trackingConsent: declined });
        await newer.completion;
        expect(h.latest.consent).toBe(declined);
        await h.finish(0, { success: true, trackingConsent: accepted });
        await older.completion;
        expect(older.outcome).toEqual({ settled: true, rejected: false });
        expect(h.saved).toBe(accepted);
        expect(h.latest.consent).toBe(declined);
        expect(h.latest.data).toEqual({ success: true, trackingConsent: declined });
    });

    it('converges ordered successful writes when the next submission waits for full completion', async () => {
        const h = await mount();
        const older = h.start(accepted);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await h.finish(0, { success: true, trackingConsent: accepted });
        await older.completion;
        const newer = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(2));
        expect(h.writes[0].request.signal.aborted).toBe(false);
        await h.finish(1, { success: true, trackingConsent: declined });
        await newer.completion;
        expect(h.saved).toBe(declined);
        expect(h.latest.consent).toBe(declined);
    });

    it('keeps a root-owned fetcher alive across descendant SPA navigation', async () => {
        const h = await mount();
        const operation = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        await act(async () => {
            await h.router.navigate('/next');
        });
        expect(h.writes[0].request.signal.aborted).toBe(false);
        expect(operation.outcome.settled).toBe(false);
        await h.finish(0, { success: true, trackingConsent: declined });
        await operation.completion;
        expect(h.latest.consent).toBe(declined);
        expect(h.router.state.location.pathname).toBe('/next');
    });

    it('cannot infer rollback when the fetcher owner unmounts during a pending write', async () => {
        const h = await mount();
        const operation = h.start(declined);
        await waitFor(() => expect(h.writes).toHaveLength(1));
        h.rendered.unmount();
        await h.finish(0, { success: true, trackingConsent: declined });
        await operation.completion;
        expect(h.saved).toBe(declined);
        expect(operation.outcome.settled).toBe(true);
    });
});
