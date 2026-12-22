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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { patchApisForPageDesignerParams } from './patchApisForPageDesignerParams';

const state = { mode: 'EDIT' as const, pdToken: 'tok' };

describe('patchApisForPageDesignerParams', () => {
    let cleanup: () => void;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        window.history.replaceState(null, '', '/?mode=EDIT&pdToken=tok');
        fetchMock = vi.fn(() => Promise.resolve(new Response('ok')));
        window.fetch = fetchMock as unknown as typeof fetch;
        cleanup = patchApisForPageDesignerParams(window, state);
    });

    afterEach(() => {
        cleanup();
        document.body.innerHTML = '';
    });

    describe('history', () => {
        it('keeps mode and token in the address bar on push and replace', () => {
            window.history.pushState({ idx: 1 }, '', '/category/shoes');
            expect(window.location.search).toBe('?pdMode=EDIT&pdToken=tok');
            expect(window.history.state).toEqual({ idx: 1 });

            window.history.replaceState(null, '', '/login?mode=passwordless');
            expect(new URLSearchParams(window.location.search).get('mode')).toBe('passwordless');
            expect(new URLSearchParams(window.location.search).get('pdMode')).toBe('EDIT');
        });

        it('leaves state-only updates alone', () => {
            window.history.replaceState({ idx: 2 }, '');
            expect(window.location.search).toBe('?mode=EDIT&pdToken=tok');
        });
    });

    describe('fetch', () => {
        it('adds pdMode but not pdToken to router action requests', async () => {
            await window.fetch('/action/cart-item-add.data', { method: 'POST' });
            const url = new URL(fetchMock.mock.calls[0][0] as string);
            expect(url.pathname).toBe('/action/cart-item-add.data');
            expect(url.searchParams.get('pdMode')).toBe('EDIT');
            expect(url.searchParams.has('pdToken')).toBe(false);
            expect(fetchMock.mock.calls[0][1]).toEqual({ method: 'POST' });
        });

        it('adds pdMode but not pdToken to other same-origin requests', async () => {
            await window.fetch('/api/thing');
            const url = new URL(fetchMock.mock.calls[0][0] as string);
            expect(url.searchParams.get('pdMode')).toBe('EDIT');
            expect(url.searchParams.has('pdToken')).toBe(false);
        });

        it('adds pdToken to router loader requests', async () => {
            await window.fetch('/category/shoes.data?_routes=routes%2Fcategory');
            const url = new URL(fetchMock.mock.calls[0][0] as string);
            expect(url.searchParams.get('pdMode')).toBe('EDIT');
            expect(url.searchParams.get('pdToken')).toBe('tok');
            expect(url.searchParams.get('_routes')).toBe('routes/category');
        });

        it('adds pdToken to loader Request inputs', async () => {
            await window.fetch(new Request(`${window.location.origin}/category/shoes.data`));
            const request = fetchMock.mock.calls[0][0] as Request;
            expect(new URL(request.url).searchParams.get('pdToken')).toBe('tok');
            expect(request.method).toBe('GET');
        });

        it('rewrites action Request inputs without pdToken and keeps their method', async () => {
            await window.fetch(new Request(`${window.location.origin}/cart.data`, { method: 'POST', body: 'x' }));
            const request = fetchMock.mock.calls[0][0] as Request;
            expect(new URL(request.url).searchParams.get('pdMode')).toBe('EDIT');
            expect(new URL(request.url).searchParams.has('pdToken')).toBe(false);
            expect(request.method).toBe('POST');
        });

        it('uses the init method over the Request method', async () => {
            await window.fetch(new Request(`${window.location.origin}/cart.data`), { method: 'POST', body: 'x' });
            const request = fetchMock.mock.calls[0][0] as Request;
            expect(new URL(request.url).searchParams.has('pdToken')).toBe(false);
        });

        it('leaves cross-origin requests alone', async () => {
            await window.fetch('https://api.example.com/x');
            expect(fetchMock.mock.calls[0][0]).toBe('https://api.example.com/x');
        });

        it('restores fetch on cleanup', () => {
            cleanup();
            expect(window.fetch).toBe(fetchMock);
            cleanup = () => {};
        });
    });

    describe('document navigations', () => {
        // Window listeners run after the helper's document listener; stop happy-dom from navigating.
        const stopNavigation = (event: Event) => event.preventDefault();
        beforeEach(() => {
            window.addEventListener('click', stopNavigation);
            window.addEventListener('submit', stopNavigation);
        });
        afterEach(() => {
            window.removeEventListener('click', stopNavigation);
            window.removeEventListener('submit', stopNavigation);
        });

        const click = (el: Element, init: MouseEventInit = {}) => {
            const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
            el.dispatchEvent(event);
            return event;
        };

        it('adds mode and token to raw anchors', () => {
            document.body.innerHTML = '<a href="/content/about"><span>About</span></a>';
            click(document.querySelector('span') as Element);
            const href = new URL((document.querySelector('a') as HTMLAnchorElement).href);
            expect(href.searchParams.get('pdMode')).toBe('EDIT');
            expect(href.searchParams.get('pdToken')).toBe('tok');
        });

        it('adds mode and token to SVG anchors', () => {
            document.body.innerHTML =
                '<svg xmlns="http://www.w3.org/2000/svg"><a href="/content/about"><text>About</text></a></svg>';
            click(document.querySelector('text') as Element);
            const href = new URL(document.querySelector('a')?.getAttribute('href') as string);
            expect(href.pathname).toBe('/content/about');
            expect(href.searchParams.get('pdMode')).toBe('EDIT');
            expect(href.searchParams.get('pdToken')).toBe('tok');
        });

        it('skips SVG anchors that open a new tab', () => {
            document.body.innerHTML =
                '<svg xmlns="http://www.w3.org/2000/svg"><a href="/t" target="_blank"><text>T</text></a></svg>';
            click(document.querySelector('text') as Element);
            expect(document.querySelector('a')?.getAttribute('href')).toBe('/t');
        });

        it('skips router-handled, new-tab and external anchors', () => {
            document.body.innerHTML =
                '<a id="r" href="/r"></a><a id="t" href="/t" target="_blank"></a><a id="x" href="https://other.example.com/"></a>';
            const routed = document.getElementById('r') as HTMLAnchorElement;
            routed.addEventListener('click', (e) => e.preventDefault());
            click(routed);
            click(document.getElementById('t') as Element);
            click(document.getElementById('x') as Element);
            expect(routed.getAttribute('href')).toBe('/r');
            expect(document.getElementById('t')?.getAttribute('href')).toBe('/t');
            expect(document.getElementById('x')?.getAttribute('href')).toBe('https://other.example.com/');
        });

        it('adds mode to POST form actions', () => {
            document.body.innerHTML = '<form method="post" action="/action/login"></form>';
            const form = document.querySelector('form') as HTMLFormElement;
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            expect(new URL(form.action).searchParams.get('pdMode')).toBe('EDIT');
        });

        it('adds hidden fields to GET forms', () => {
            document.body.innerHTML = '<form method="get" action="/search"><input name="q" /></form>';
            const form = document.querySelector('form') as HTMLFormElement;
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            const data = new FormData(form);
            expect(data.get('pdMode')).toBe('EDIT');
            expect(data.get('pdToken')).toBe('tok');
        });
    });

    describe('script navigations (Navigation API)', () => {
        const navigateEvent = (url: string, overrides: Record<string, unknown> = {}) =>
            Object.assign(new Event('navigate', { cancelable: true }), {
                navigationType: 'push',
                destination: { url: new URL(url, window.location.href).href },
                hashChange: false,
                formData: null,
                downloadRequest: null,
                ...overrides,
            });

        let navigation: EventTarget;
        let assign: ReturnType<typeof vi.fn>;
        let replace: ReturnType<typeof vi.fn>;
        let fakeWin: Window;

        beforeEach(() => {
            cleanup();
            navigation = new EventTarget();
            assign = vi.fn();
            replace = vi.fn();
            const location = {
                href: window.location.href,
                origin: window.location.origin,
                protocol: window.location.protocol,
                assign,
                replace,
            };
            fakeWin = {
                history: window.history,
                document,
                location,
                fetch: window.fetch,
                navigation,
            } as unknown as Window;
            cleanup = patchApisForPageDesignerParams(fakeWin, state);
        });

        it('restarts a location.href assignment with mode and token', () => {
            const event = navigateEvent('/fr-FR/');
            navigation.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
            const next = new URL(assign.mock.calls[0][0] as string);
            expect(next.pathname).toBe('/fr-FR/');
            expect(next.searchParams.get('pdMode')).toBe('EDIT');
            expect(next.searchParams.get('pdToken')).toBe('tok');
        });

        it('keeps replace as replace', () => {
            navigation.dispatchEvent(navigateEvent('/confirmation', { navigationType: 'replace' }));
            expect(replace).toHaveBeenCalledOnce();
            expect(assign).not.toHaveBeenCalled();
        });

        it.each([
            ['already carries mode', '/a?pdMode=EDIT&pdToken=tok', {}],
            ['is external', 'https://other.example.com/', {}],
            ['is back/forward', '/a', { navigationType: 'traverse' }],
            ['is a reload', '/a', { navigationType: 'reload' }],
            ['is a form POST', '/a', { formData: new FormData() }],
            ['is a hash change', '/#top', { hashChange: true }],
        ])('leaves a navigation alone when it %s', (_label, url, overrides) => {
            const event = navigateEvent(url, overrides);
            navigation.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(false);
            expect(assign).not.toHaveBeenCalled();
        });

        it('stops listening on cleanup', () => {
            cleanup();
            cleanup = () => {};
            const event = navigateEvent('/fr-FR/');
            navigation.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(false);
        });
    });
});
