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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import AgentEntryForm from '@/components/trusted-agent/entry-form';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { SiteProvider } from '@salesforce/storefront-next-runtime/site-context';
import { mockConfig, mockSiteObject } from '@/test-utils/config';
import type { AppConfig } from '@/types/config';

const widgetMounts = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/components/security/turnstile-widget', async () => {
    const { useState } = await import('react');
    return {
        TurnstileWidget: ({
            onSuccess,
            onRetryExhausted,
        }: {
            onSuccess: (token: string) => void;
            onRetryExhausted: () => void;
        }) => {
            const [mount] = useState(() => ++widgetMounts.count);
            return (
                <div data-testid="turnstile-widget" data-mount={mount}>
                    <button type="button" onClick={() => onSuccess('widget-token')}>
                        Solve
                    </button>
                    <button type="button" onClick={onRetryExhausted}>
                        Exhaust
                    </button>
                </div>
            );
        },
    };
});

const nonce = '11111111-1111-4111-8111-111111111111';

function challengeConfig(gateEnabled: boolean): AppConfig {
    const config = structuredClone(mockConfig);
    config.features.trustedAgent = {
        enabled: true,
        clientId: 'taob-client',
        callbackUri: '/login/agent/callback',
        turnstile: { enabled: gateEnabled },
    };
    config.security = {
        ...config.security,
        turnstile: {
            enabled: true,
            sites: { default: [{ siteKey: 'site-key', domains: [window.location.hostname] }] },
        },
    } as AppConfig['security'];
    return config;
}

function entry({
    config = mockConfig,
    mode = 'start',
    error,
    expired = false,
}: {
    config?: AppConfig;
    mode?: 'start' | 'renew';
    error?: 'invalid_login' | 'verification_failed';
    expired?: boolean;
} = {}) {
    const Stub = createRoutesStub([
        {
            path: '/',
            Component: () => (
                <AgentEntryForm
                    loginId="shopper@example.com"
                    nonce={nonce}
                    action="/login/agent"
                    returnUrl="/cart"
                    mode={mode}
                    pending={false}
                    failed={false}
                    expired={expired}
                    error={error}
                />
            ),
        },
    ]);
    return render(
        <ConfigProvider config={config}>
            <SiteProvider
                site={mockSiteObject}
                locale={mockSiteObject.supportedLocales[0]}
                language="en-GB"
                currency={mockSiteObject.defaultCurrency}>
                <Stub initialEntries={['/']} />
            </SiteProvider>
        </ConfigProvider>
    );
}
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('agent authorization popup coordination', () => {
    it('accepts completion only from the expected origin, source window, and correlation', async () => {
        vi.spyOn(window, 'open').mockReturnValue(window);
        const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
        const assign = vi.fn();
        vi.stubGlobal('location', { ...window.location, assign });
        const view = entry();
        const button = await view.findByRole('button', { name: 'Continue' });
        const form = button.closest('form');
        if (!form) throw new Error('Missing form');
        fireEvent(form, new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }));
        expect(form.target).toBe(`taob-${nonce}`);
        const message = { type: 'TAOB_AUTH_COMPLETE', correlation: nonce, status: 'error' };
        fireEvent(
            window,
            new MessageEvent('message', { origin: 'https://untrusted.example', source: window, data: message })
        );
        fireEvent(window, new MessageEvent('message', { origin: window.location.origin, source: null, data: message }));
        fireEvent(
            window,
            new MessageEvent('message', {
                origin: window.location.origin,
                source: window,
                data: { ...message, correlation: 'wrong' },
            })
        );
        expect(close).not.toHaveBeenCalled();
        await waitFor(() => expect(button).toBeDisabled());
        fireEvent(
            window,
            new MessageEvent('message', { origin: window.location.origin, source: window, data: message })
        );
        await waitFor(() => expect(close).toHaveBeenCalledOnce());
        await waitFor(() => expect(assign).toHaveBeenCalledOnce());
        const reloaded = new URL(assign.mock.calls[0][0]);
        expect(reloaded.pathname).toBe('/login/agent');
        expect(reloaded.searchParams.get('error')).toBe('authorization_failed');
        expect(reloaded.searchParams.get('returnUrl')).toBe('/cart');
    });

    it('reloads a fresh form with the expired notice when the popup reports an overdue form', async () => {
        vi.spyOn(window, 'open').mockReturnValue(window);
        vi.spyOn(window, 'close').mockImplementation(() => undefined);
        const assign = vi.fn();
        vi.stubGlobal('location', { ...window.location, assign });
        const view = entry();
        const button = await view.findByRole('button', { name: 'Continue' });
        const form = button.closest('form');
        if (!form) throw new Error('Missing form');
        fireEvent(form, new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }));
        fireEvent(
            window,
            new MessageEvent('message', {
                origin: window.location.origin,
                source: window,
                data: { type: 'TAOB_AUTH_COMPLETE', correlation: nonce, status: 'expired' },
            })
        );
        await waitFor(() => expect(assign).toHaveBeenCalledOnce());
        const reloaded = new URL(assign.mock.calls[0][0]);
        expect(reloaded.searchParams.get('error')).toBe('form_expired');
        expect(reloaded.searchParams.get('returnUrl')).toBe('/cart');
    });

    it('shows the expired notice on a form reloaded after an overdue submit', () => {
        const view = entry({ expired: true });
        expect(view.getByRole('alert')).toHaveTextContent('This form timed out');
    });

    it('falls back to a full-page form target when the popup is blocked', async () => {
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        const view = entry();
        const button = await view.findByRole('button', { name: 'Continue' });
        const form = button.closest('form');
        if (!form) throw new Error('Missing form');
        fireEvent(form, new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }));
        expect(open).toHaveBeenCalledOnce();
        expect(form.target).toBe('_self');
        expect(form.querySelector<HTMLInputElement>('input[name="popup"]')?.value).toBe('false');
    });
});

describe('agent entry bot challenge', () => {
    it('holds Continue until the challenge is solved, then submits the token', async () => {
        const view = entry({ config: challengeConfig(true) });
        const button = await view.findByRole('button', { name: 'Continue' });
        await waitFor(() => expect(button).toBeDisabled());
        fireEvent.click(view.getByRole('button', { name: 'Solve' }));
        expect(button).not.toBeDisabled();
        expect(button.closest('form')?.querySelector<HTMLInputElement>('input[name="turnstileToken"]')?.value).toBe(
            'widget-token'
        );
    });

    it('offers Try again in place of Continue when the challenge gives up', async () => {
        const view = entry({ config: challengeConfig(true) });
        fireEvent.click(await view.findByRole('button', { name: 'Exhaust' }));
        expect(await view.findByRole('alert')).toHaveTextContent(
            "We couldn't verify your information. Select Try again"
        );
        expect(view.queryByRole('button', { name: 'Continue' })).toBeNull();
        const exhaustedMount = view.getByTestId('turnstile-widget').dataset.mount;
        fireEvent.click(view.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(view.queryByRole('alert')).toBeNull());
        expect(view.getByTestId('turnstile-widget').dataset.mount).not.toBe(exhaustedMount);
        expect(view.queryByRole('button', { name: 'Try again' })).toBeNull();
        expect(view.getByRole('button', { name: 'Continue' })).toBeDisabled();
    });

    it('mounts a fresh challenge when the login is refocused after the challenge gives up', async () => {
        const view = entry({ config: challengeConfig(true) });
        fireEvent.click(await view.findByRole('button', { name: 'Exhaust' }));
        await view.findByRole('alert');
        const exhaustedMount = view.getByTestId('turnstile-widget').dataset.mount;
        fireEvent.focus(view.getByLabelText('Act on behalf of'));
        await waitFor(() => expect(view.queryByRole('alert')).toBeNull());
        expect(view.getByTestId('turnstile-widget').dataset.mount).not.toBe(exhaustedMount);
        expect(view.getByRole('button', { name: 'Continue' })).toBeDisabled();
    });

    it('keeps the form usable and shows the verification message when a popup submit fails the challenge', async () => {
        vi.spyOn(window, 'open').mockReturnValue(window);
        const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
        const assign = vi.fn();
        vi.stubGlobal('location', { ...window.location, assign });
        const view = entry({ config: challengeConfig(true) });
        fireEvent.click(await view.findByRole('button', { name: 'Solve' }));
        const button = view.getByRole('button', { name: 'Continue' });
        const form = button.closest('form');
        if (!form) throw new Error('Missing form');
        fireEvent(form, new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }));
        await waitFor(() => expect(button).toBeDisabled());
        fireEvent(
            window,
            new MessageEvent('message', {
                origin: window.location.origin,
                source: window,
                data: { type: 'TAOB_AUTH_COMPLETE', correlation: nonce, status: 'verification_failed' },
            })
        );
        expect(await view.findByRole('alert')).toHaveTextContent("We couldn't verify your information");
        expect(close).toHaveBeenCalledOnce();
        expect(assign).not.toHaveBeenCalled();
        // The challenge was reset on submit, so Continue waits for a fresh solve rather than staying locked.
        fireEvent.click(view.getByRole('button', { name: 'Solve' }));
        expect(button).not.toBeDisabled();
    });

    it('shows the generic verification message when the server rejects the challenge', async () => {
        const view = entry({ error: 'verification_failed' });
        expect(await view.findByRole('alert')).toHaveTextContent("We couldn't verify your information");
    });

    it.each([
        ['the trusted agent toggle is off', { config: challengeConfig(false) }],
        ['the agent is renewing the session login', { config: challengeConfig(true), mode: 'renew' as const }],
    ])('skips the challenge when %s', async (_case, options) => {
        const view = entry(options);
        const button = await view.findByRole('button', { name: 'Continue' });
        expect(view.queryByTestId('turnstile-widget')).toBeNull();
        expect(button).not.toBeDisabled();
    });
});
