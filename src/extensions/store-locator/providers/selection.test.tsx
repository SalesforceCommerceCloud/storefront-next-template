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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import englishSelection from '@/extensions/store-locator/locales/en-GB/translations.json';
import { memo, createContext, type PropsWithChildren } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import StoreLocatorProvider, { useStoreLocator, useStoreLocatorApi } from './store-locator';
import { useStoreSelection } from './selection';
import StoreLocator from '@/extensions/store-locator/components/store-locator';
import { StoreLocatorLayoutProvider } from '@/extensions/store-locator/context/layout';
import ChangeStoreButton from '@/components/store-preferences/preferred-store/change-store-button';

vi.mock('@salesforce/storefront-next-runtime/config', () => ({ useConfig: () => ({ features: {} }) }));
const mocks = vi.hoisted(() => ({
    site: 'site',
    preference: { state: 'idle', data: undefined as unknown, submit: vi.fn() },
    pickup: { state: 'idle', data: undefined as unknown, submit: vi.fn() },
    search: {} as Record<string, unknown>,
    revalidate: vi.fn(),
    reconciliation: {
        status: 'idle' as 'idle' | 'reconciling' | 'unresolved',
        scope: {},
        isCurrentScope: vi.fn<(scope: object) => boolean>(),
        reconcile: vi.fn<(scope?: object) => Promise<undefined>>(),
    },
}));
vi.mock('@/components/link', () => ({
    Link: ({
        to,
        children,
        onClick,
        className,
    }: PropsWithChildren<{ to: string; onClick?: () => void; className?: string }>) => (
        <a href={to} onClick={onClick} className={className}>
            {children}
        </a>
    ),
}));
vi.mock('@/providers/basket', () => ({ useBasketReconciliation: () => mocks.reconciliation }));
vi.mock('@/extensions/store-locator/components/store-locator/form', () => ({ default: () => null }));
vi.mock('@/extensions/store-locator/hooks/use-store-locator-list', () => ({
    useStoreLocatorList: () => ({
        mode: 'device',
        config: { supportedCountries: [], radius: 10, radiusUnit: 'mi' },
        hasSearched: true,
        stores: [],
        storesPaginated: [],
        ...mocks.search,
    }),
}));
vi.mock('@/extensions/store-locator/hooks/use-luxury-store-locator-list', () => ({
    useStoreLocatorList: () => ({ stores: [], ...mocks.search }),
}));
vi.mock('react-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router')>()),
    UNSAFE_DataRouterContext: createContext({}),
    useRevalidator: () => ({ revalidate: mocks.revalidate, state: 'idle' }),
    useFormAction: () => '/',
    useFetcher: ({ key = '' }: { key?: string } = {}) => ({
        ...(key.startsWith('store-locator-selected-store:') ? mocks.preference : mocks.pickup),
    }),
}));
vi.mock('@salesforce/storefront-next-runtime/site-context', () => ({
    useSite: () => ({ site: { id: mocks.site } }),
    buildUrl: ({ to }: { to: string }) => to,
    isExcludedRoute: () => true,
}));

function Chooser() {
    const { select } = useStoreSelection();
    return <button onClick={() => select({ id: 'new', inventoryId: 'untrusted' })}>Save</button>;
}
function Initiator() {
    const open = useStoreLocator((state) => state.openChooser);
    return (
        <button
            onClick={() =>
                open({
                    owner: 'pickup-caller',
                })
            }>
            Pickup
        </button>
    );
}
function Observer() {
    const selected = useStoreLocator((state) => state.selectedStoreInfo);
    const open = useStoreLocator((state) => state.open);
    const close = useStoreLocator((state) => state.close);
    const { select } = useStoreSelection();
    return (
        <>
            <output>{selected?.id ?? 'none'}</output>
            <button onClick={() => open()}>Open</button>
            <button onClick={() => close()}>Close</button>
            <button onClick={() => select(null)}>Clear</button>
        </>
    );
}

describe('mounted selection coordinator', () => {
    it.each([
        true,
        false,
    ])('updates whole-basket request policy when currency capability changes from %s', (initial) => {
        const shell = (enabled: boolean) => (
            <StoreLocatorProvider
                contextRevision="opaque-A"
                confirmedChangesEnabled={enabled}
                identity={enabled ? 'GBP' : 'EUR'}>
                <Chooser />
            </StoreLocatorProvider>
        );
        const { rerender } = render(shell(initial));
        rerender(shell(!initial));
        fireEvent.click(screen.getByText('Save'));
        const submitted = mocks.preference.submit.mock.lastCall?.[0] as FormData | undefined;
        if (initial) expect(submitted?.get('operationId')).toBeNull();
        else expect(submitted?.get('operationId')).toEqual(expect.any(String));
    });

    it('inspects an existing basket before the first confirmed selection without a revision', async () => {
        Object.assign(mocks.pickup, { load: vi.fn(() => Promise.resolve()), reset: vi.fn() });
        render(
            <StoreLocatorProvider confirmedChangesEnabled>
                <Chooser />
            </StoreLocatorProvider>
        );
        fireEvent.click(screen.getByText('Save'));
        await act(async () => {
            await Promise.resolve();
        });
        expect((mocks.pickup as typeof mocks.pickup & { load: ReturnType<typeof vi.fn> }).load).toHaveBeenCalledOnce();
        expect(mocks.preference.submit).not.toHaveBeenCalled();
    });
    it.each([0, 2])('submits the first explicit store choice after inspecting a %s-line basket', async (lineCount) => {
        mocks.preference.submit.mockClear();
        Object.assign(mocks.pickup, {
            state: 'idle',
            data: {
                status: 'observed',
                lineCount,
                ...(lineCount
                    ? {
                          choices: {
                              expectedRevision: 'fresh-first-choice',
                              stores: [{ id: 'new' }],
                              modes: ['pickup'],
                          },
                      }
                    : {}),
            },
            load: vi.fn(() => Promise.resolve()),
            reset: vi.fn(),
        });
        function FirstChoice() {
            const { select } = useStoreSelection();
            return <button onClick={() => select({ id: 'new', fulfillmentMode: 'pickup' })}>First store</button>;
        }
        render(
            <StoreLocatorProvider confirmedChangesEnabled>
                <FirstChoice />
            </StoreLocatorProvider>
        );
        fireEvent.click(screen.getByText('First store'));
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(mocks.preference.submit).toHaveBeenCalledOnce();
        const submitted = mocks.preference.submit.mock.calls[0][0] as FormData;
        expect(submitted.get('storeId')).toBe('new');
        expect(submitted.get('fulfillmentMode')).toBe('pickup');
        if (lineCount) expect(submitted.get('expectedRevision')).toBe('fresh-first-choice');
    });
    it('cancels first-choice inspection when the chooser closes and allows another explicit choice', async () => {
        let finish: (() => void) | undefined;
        const load = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                })
        );
        Object.assign(mocks.pickup, {
            state: 'idle',
            data: { status: 'observed', lineCount: 0 },
            load,
            reset: vi.fn(),
        });
        mocks.preference.submit.mockClear();
        render(
            <StoreLocatorProvider confirmedChangesEnabled>
                <Chooser />
                <Observer />
            </StoreLocatorProvider>
        );
        fireEvent.click(screen.getByText('Open'));
        fireEvent.click(screen.getByText('Save'));
        expect(load).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByText('Close'));
        await act(async () => {
            finish?.();
            await Promise.resolve();
        });
        expect(mocks.preference.submit).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Open'));
        fireEvent.click(screen.getByText('Save'));
        expect(load).toHaveBeenCalledTimes(2);
    });
    it('renders one account retry and suppresses the provider fallback', () => {
        const account = () => (
            <StoreLocatorProvider>
                <Observer />
                <ChangeStoreButton />
            </StoreLocatorProvider>
        );
        const { rerender } = render(account());
        fireEvent.click(screen.getByText('Clear'));
        mocks.preference.data = { success: false };
        rerender(account());
        expect(screen.getAllByRole('alert')).toHaveLength(1);
        expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
    });

    it('keeps keyboard focus on the account retry while a failed clear is retried and fails again', () => {
        const account = () => (
            <StoreLocatorProvider>
                <Observer />
                <ChangeStoreButton />
            </StoreLocatorProvider>
        );
        const { rerender } = render(account());
        fireEvent.click(screen.getByText('Clear'));
        mocks.preference.data = { success: false };
        rerender(account());
        const retry = screen.getByRole('button', { name: 'Try again' });
        retry.focus();
        fireEvent.click(retry);
        const pendingRetry = screen.getByRole('button', { name: 'Try again' });
        expect(pendingRetry).toBe(retry);
        expect(pendingRetry).toHaveFocus();
        expect(pendingRetry).toHaveAttribute('aria-disabled', 'true');
        mocks.preference.data = { success: false };
        rerender(account());
        expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    });

    it('does not rerender action-only consumers or change callbacks on fetcher/context host updates', () => {
        const renders: ReturnType<typeof useStoreSelection>[] = [];
        const Consumer = memo(function Consumer() {
            const actions = useStoreSelection();
            renders.push(actions);
            return <button onClick={() => actions.select({ id: 'new' })}>Stable save</button>;
        });
        const child = <Consumer />;
        const tree = () => <StoreLocatorProvider>{child}</StoreLocatorProvider>;
        const { rerender } = render(tree());
        const initial = renders.length;
        mocks.preference.state = 'submitting';
        rerender(tree());
        mocks.pickup.state = 'loading';
        rerender(tree());
        expect(renders).toHaveLength(initial);
        expect(renders.at(-1)?.select).toBe(renders[0].select);
        expect(renders.at(-1)?.retry).toBe(renders[0].retry);
        const latestSubmit = vi.fn();
        mocks.preference.submit = latestSubmit;
        mocks.preference.state = mocks.pickup.state = 'idle';
        rerender(tree());
        fireEvent.click(screen.getByText('Stable save'));
        expect(latestSubmit).toHaveBeenCalledTimes(1);
    });
    const confirmed = { id: 'old' };
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.site = 'site';
        mocks.preference.state = mocks.pickup.state = 'idle';
        mocks.preference.data = mocks.pickup.data = undefined;
        mocks.search = {};
        mocks.reconciliation.scope = {};
        mocks.reconciliation.status = 'idle';
        mocks.reconciliation.isCurrentScope.mockImplementation((scope) => scope === mocks.reconciliation.scope);
        mocks.reconciliation.reconcile.mockResolvedValue(undefined);
    });
    const tree = (identity = 'A', chooser = true, initiator = true, resolutionError = false) => (
        <StoreLocatorProvider
            identity={identity}
            selectedStoreInfo={resolutionError ? null : confirmed}
            resolutionError={resolutionError}>
            <Observer />
            {chooser && <Chooser />}
            {initiator && <Initiator />}
        </StoreLocatorProvider>
    );

    it('holds preference pending across unmount and cancels notification on manual close', () => {
        const { rerender } = render(tree());
        expect(mocks.preference.submit).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Pickup'));
        fireEvent.click(screen.getByText('Save'));
        expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('old');
        mocks.preference.state = 'submitting';
        rerender(tree());
        fireEvent.click(screen.getByText('Close'));
        rerender(tree('A', false, false));
        fireEvent.click(screen.getByText('Clear'));
        expect(mocks.preference.submit).toHaveBeenCalledTimes(1);
        mocks.preference.data = { success: true, selectedStoreInfo: { id: 'new', inventoryId: 'canonical' } };
        mocks.preference.state = 'loading';
        rerender(tree('A', false, false));
        expect(mocks.pickup.submit).not.toHaveBeenCalled();
        mocks.preference.state = 'idle';
        rerender(tree('A', false, false));
        expect(screen.getByText('new')).toBeInTheDocument();
        expect(mocks.pickup.submit).not.toHaveBeenCalled();
        mocks.preference.state = 'idle';
        rerender(tree('A', false, false));
        expect(mocks.pickup.submit).not.toHaveBeenCalled();
    });

    it('leaves selection/basket unchanged on failure and exposes retry after closing', () => {
        const { rerender } = render(tree());
        fireEvent.click(screen.getByText('Pickup'));
        fireEvent.click(screen.getByText('Save'));
        fireEvent.click(screen.getByText('Close'));
        mocks.preference.data = { success: false, error: 'persistence_failed' };
        rerender(tree('A', false, false));
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(screen.getByText('old')).toBeInTheDocument();
        expect(mocks.pickup.submit).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(mocks.preference.submit).toHaveBeenCalledTimes(2);
    });

    it.each(['identity', 'site'])('ignores old %s responses and pickup intentions', (scope) => {
        const { rerender } = render(tree());
        fireEvent.click(screen.getByText('Pickup'));
        fireEvent.click(screen.getByText('Save'));
        if (scope === 'site') mocks.site = 'other';
        rerender(tree(scope === 'identity' ? 'B' : 'A'));
        mocks.preference.data = { success: true, selectedStoreInfo: { id: 'new', inventoryId: 'canonical' } };
        rerender(tree(scope === 'identity' ? 'B' : 'A'));
        expect(screen.getByText('old')).toBeInTheDocument();
        expect(mocks.pickup.submit).not.toHaveBeenCalled();
    });

    it('retains same-scope confirmed selection on transient root resolution errors', () => {
        const { rerender } = render(tree());
        act(() => rerender(tree('A', true, true, true)));
        expect(screen.getByText('old')).toBeInTheDocument();
    });

    it('never submits basket operations for a preference-only chooser', () => {
        const { rerender } = render(tree());
        fireEvent.click(screen.getByText('Open'));
        fireEvent.click(screen.getByText('Save'));
        mocks.preference.data = { success: true, selectedStoreInfo: { id: 'new', inventoryId: 'canonical' } };
        rerender(tree());
        expect(screen.getByText('new')).toBeInTheDocument();
        expect(mocks.pickup.submit).not.toHaveBeenCalled();
    });

    it('never inherits canceled pickup intent on a standalone-page selection', () => {
        const { rerender } = render(tree());
        fireEvent.click(screen.getByText('Pickup'));
        fireEvent.click(screen.getByText('Close'));
        fireEvent.click(screen.getByText('Save'));
        mocks.preference.data = { success: true, selectedStoreInfo: { id: 'new', inventoryId: 'canonical' } };
        rerender(tree());
        expect(mocks.pickup.submit).not.toHaveBeenCalled();
    });

    it.each([
        { hasSearched: false },
        { isLoading: true },
        { hasError: true },
        { geoError: true },
        { stores: [], storesPaginated: [] },
    ])('keeps exactly one accessible retry in the chooser shell for search state %j', (search) => {
        mocks.search = search;
        const shell = () => (
            <StoreLocatorProvider>
                <Observer />
                <Chooser />
                <StoreLocator />
                <StoreLocatorLayoutProvider forceMobile>
                    <StoreLocator />
                </StoreLocatorLayoutProvider>
            </StoreLocatorProvider>
        );
        const { rerender } = render(shell());
        fireEvent.click(screen.getByText('Open'));
        fireEvent.click(screen.getByText('Save'));
        mocks.preference.data = { success: false };
        rerender(shell());
        expect(screen.getAllByRole('alert')).toHaveLength(1);
        expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
        fireEvent.click(screen.getByText('Close'));
        expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(mocks.preference.submit).toHaveBeenCalledTimes(2);
    });
    it.each([
        'en-GB',
        'fr-FR',
    ])('requires a separate accessible confirmation and supports cancellation with %s fallback', async (locale) => {
        const i18n = createInstance();
        await i18n.init({
            lng: locale,
            fallbackLng: 'en-GB',
            initImmediate: false,
            resources: { 'en-GB': { extStoreLocator: englishSelection }, 'fr-FR': { extStoreLocator: {} } },
        });
        const shell = () => (
            <I18nextProvider i18n={i18n}>
                <StoreLocatorProvider contextRevision="opaque-A" confirmedChangesEnabled>
                    <Chooser />
                    <Observer />
                </StoreLocatorProvider>
            </I18nextProvider>
        );
        const { rerender } = render(shell());
        fireEvent.click(screen.getByText('Save'));
        mocks.preference.data = {
            success: false,
            code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
            paymentReset: { version: 'reviewed-native-version', storeName: 'Store B' },
        };
        rerender(shell());
        expect(await screen.findByRole('alertdialog')).toHaveAccessibleName('Switch to Store B and reset payment?');
        expect(screen.getByText(/Saved cards in your account stay available/)).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: 'Keep current store' }));
        expect(mocks.preference.submit).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        expect(screen.getByText('none')).toBeInTheDocument();
    });
    it('submits the server confirmation only after the explicit reset button is pressed', async () => {
        const shell = () => (
            <StoreLocatorProvider contextRevision="opaque-A" confirmedChangesEnabled>
                <Chooser />
                <Observer />
            </StoreLocatorProvider>
        );
        const { rerender } = render(shell());
        fireEvent.click(screen.getByText('Save'));
        mocks.preference.data = {
            success: false,
            code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
            paymentReset: { version: 'reviewed-native-version', storeName: 'Store B' },
        };
        rerender(shell());
        fireEvent.click(await screen.findByRole('button', { name: 'Switch store and re-enter payment' }));
        expect(mocks.preference.submit).toHaveBeenCalledTimes(2);
        expect((mocks.preference.submit.mock.calls[1][0] as FormData).get('paymentResetConfirmed')).toBe('true');
        expect((mocks.preference.submit.mock.calls[1][0] as FormData).get('paymentResetVersion')).toBe(
            'reviewed-native-version'
        );
    });

    it.each([
        ['STORE_CHANGE_PAYMENT_BLOCKED', 'Your current payment selection prevents a store change.'],
        ['STORE_CHANGE_MULTIPLE_DELIVERY_GROUPS', 'This basket has more than one delivery group.'],
    ])('offers actionable checkout navigation for %s without clearing payment or retrying a write', async (code, text) => {
        const i18n = createInstance();
        await i18n.init({
            lng: 'en-GB',
            resources: { 'en-GB': { extStoreLocator: englishSelection } },
            initImmediate: false,
        });
        const shell = () => (
            <I18nextProvider i18n={i18n}>
                <StoreLocatorProvider contextRevision="opaque-A" confirmedChangesEnabled>
                    <Chooser />
                    <Observer />
                </StoreLocatorProvider>
            </I18nextProvider>
        );
        const { rerender } = render(shell());
        fireEvent.click(screen.getByText('Save'));
        mocks.preference.data = { success: false, code };
        rerender(shell());
        const link = await screen.findByRole('link', { name: 'Return to checkout' });
        expect(link).toHaveAttribute('href', '/checkout');
        expect(screen.getByRole('alert')).toHaveTextContent(text);
        expect(screen.queryByText(/cancel your current payment/i)).not.toBeInTheDocument();
        expect(mocks.preference.submit).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByText('Save'));
        expect(screen.queryByRole('link', { name: 'Return to checkout' })).not.toBeInTheDocument();
    });
});

it('waits for the submission promise before treating an idle render without fresh data as a failed selection', async () => {
    let finish!: () => void;
    let api!: ReturnType<typeof useStoreLocatorApi>;
    mocks.preference.submit.mockReturnValue(
        new Promise<void>((resolve) => {
            finish = resolve;
        })
    );
    function State() {
        api = useStoreLocatorApi();
        return null;
    }
    const shell = () => (
        <StoreLocatorProvider contextRevision="known" confirmedChangesEnabled>
            <Chooser />
            <State />
        </StoreLocatorProvider>
    );
    const { rerender } = render(shell());
    fireEvent.click(screen.getByText('Save'));
    mocks.preference.state = 'submitting';
    rerender(shell());
    mocks.preference.state = 'idle';
    rerender(shell());
    expect(api.getState().selectionPending).toBe(true);
    expect(api.getState().selectionError).toBeNull();
    mocks.preference.data = { success: true, selectedStoreInfo: { id: 'new', inventoryId: 'native' } };
    await act(async () => {
        finish();
        await Promise.resolve();
    });
    rerender(shell());
    expect(api.getState().selectionPending).toBe(false);
    expect(api.getState().selectionError).toBeNull();
    expect(api.getState().selectedStoreInfo?.id).toBe('new');
});
