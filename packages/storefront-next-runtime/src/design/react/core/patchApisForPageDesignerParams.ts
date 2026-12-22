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
import { PD_MODE_TRANSPORT_PARAM } from './modeDetection';
import { applyPageDesignerParams, PD_TOKEN_QUERY_PARAM, type PageDesignerUrlState } from './pageDesignerUrl';

/**
 * Keeps Page Designer mode on every same-origin request the storefront makes from the browser, so the
 * server keeps applying iframe cookie and framing policy after the first page load:
 *
 * - `history.pushState` / `replaceState`: client navigations keep `pdMode` and `pdToken` in the address
 *   bar, so back/forward and "Reload frame" stay in mode.
 * - `fetch`: router data requests, fetchers, actions and app fetches get `pdMode`. Only router loader
 *   requests (GET `*.data`) also get `pdToken`, since loaders are what read Page Designer content.
 * - Link clicks and form submissions the router doesn't handle (raw anchors, rich-text content, native
 *   forms) get `pdMode` and `pdToken` before the browser navigates.
 * - Full page loads from script (`window.location.href = ...`, `location.assign`, `location.replace`) are
 *   restarted with `pdMode` and `pdToken`, in browsers with the Navigation API.
 *
 * Only active while the storefront runs inside Page Designer. Returns a function that removes it.
 * Not covered: `window.location` assignments in browsers without the Navigation API,
 * `navigator.sendBeacon`, `XMLHttpRequest`, and code that keeps its own reference to `fetch`,
 * `pushState` or `replaceState` (e.g. `const f = window.fetch`) taken before this runs.
 * `PageDesignerProvider` installs it after the first render. React Router looks these up on
 * each call, so its requests are covered.
 */
export function patchApisForPageDesignerParams(win: Window, state: PageDesignerUrlState): () => void {
    const { history, document } = win;
    const origin = win.location.origin;
    if (win.location.protocol !== 'http:' && win.location.protocol !== 'https:') return noop;

    // Only loaders read Page Designer content, so of the fetches only router loader requests (GET `*.data`)
    // need the token. Actions also go to `*.data`, but by POST, and the router reloads loader data afterwards
    // with a separate GET.
    const withParams = (input: string | URL, includeToken: boolean | { method: string }): string | null => {
        const target = new URL(input, win.location.href);
        const token =
            typeof includeToken === 'boolean'
                ? includeToken
                : includeToken.method.toUpperCase() === 'GET' && target.pathname.endsWith('.data');
        return applyPageDesignerParams(target, origin, state, { includeToken: token }) ? target.href : null;
    };

    // --- history: keep mode in the address bar ---
    // Saved unbound on purpose: they're restored as-is and always called with the History `this`.
    // oxlint-disable-next-line typescript/unbound-method
    const originalPushState = history.pushState;
    // oxlint-disable-next-line typescript/unbound-method
    const originalReplaceState = history.replaceState;
    const wrapHistory = (original: History['pushState']): History['pushState'] =>
        function (this: History, data, unused, url) {
            const next = url == null ? url : (withParams(url, true) ?? url);
            return original.call(this, data, unused, next);
        };
    const pushState = wrapHistory(originalPushState);
    const replaceState = wrapHistory(originalReplaceState);
    history.pushState = pushState;
    history.replaceState = replaceState;

    // --- fetch: router data requests, fetchers, actions ---
    // Saved unbound on purpose: restored as-is and always called with `win` as `this`.
    // oxlint-disable-next-line typescript/unbound-method
    const originalFetch = win.fetch;
    const fetchWithMode: typeof fetch = async (input, init) => {
        if (input instanceof Request) {
            const next = withParams(input.url, { method: init?.method ?? input.method });
            if (!next) return originalFetch.call(win, input, init);
            // A Request's URL is read-only; copy it field by field onto the new URL.
            const hasBody = input.method !== 'GET' && input.method !== 'HEAD';
            const copy = new Request(next, {
                method: input.method,
                headers: input.headers,
                body: hasBody ? await input.blob() : undefined,
                credentials: input.credentials,
                cache: input.cache,
                redirect: input.redirect,
                referrer: input.referrer,
                integrity: input.integrity,
                keepalive: input.keepalive,
                signal: input.signal,
            });
            return originalFetch.call(win, copy, init);
        }
        const next = withParams(input, { method: init?.method ?? 'GET' });
        return originalFetch.call(win, next ?? input, init);
    };
    win.fetch = fetchWithMode;

    // --- document navigations the router doesn't handle ---
    // Bubble phase on the document runs after React's handlers, so router-handled clicks are
    // already defaultPrevented and are left alone. The browser reads href/action after dispatch.
    const onClick = (event: MouseEvent) => {
        if (event.defaultPrevented || event.button !== 0) return;
        // Attributes, not HTMLAnchorElement properties, so SVG <a> elements work too.
        const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
        if (!anchor || anchor.hasAttribute('download')) return;
        const target = anchor.getAttribute('target');
        if (target && target !== '_self') return;
        const next = withParams(new URL(anchor.getAttribute('href') ?? '', document.baseURI), true);
        if (next) anchor.setAttribute('href', next);
    };
    const onSubmit = (event: SubmitEvent) => {
        if (event.defaultPrevented) return;
        const form = event.target as HTMLFormElement;
        const method = (event.submitter?.getAttribute('formmethod') ?? form.method).toLowerCase();
        if (method === 'dialog') return;
        if (method === 'get') {
            // GET submissions replace the action's query, so carry mode as fields.
            const action = new URL(event.submitter?.getAttribute('formaction') ?? form.action, win.location.href);
            if (action.origin !== origin) return;
            addHiddenField(form, PD_MODE_TRANSPORT_PARAM, state.mode);
            if (state.pdToken) addHiddenField(form, PD_TOKEN_QUERY_PARAM, state.pdToken);
            return;
        }
        if (event.submitter?.hasAttribute('formaction')) {
            const next = withParams(event.submitter.getAttribute('formaction') as string, true);
            if (next) event.submitter.setAttribute('formaction', next);
            return;
        }
        const next = withParams(form.action, true);
        if (next) form.action = next;
    };
    document.addEventListener('click', onClick);
    document.addEventListener('submit', onSubmit);

    // --- full page loads from script, e.g. window.location.href = '/fr-FR/' ---
    // Only the Navigation API sees these. Cancel a push/replace that dropped mode and start it again
    // with mode. Back/forward and reload keep their URL, and form POSTs are handled on submit above.
    const navigation = (win as Window & { navigation?: NavigationLike }).navigation;
    const onNavigate = (event: NavigateEventLike) => {
        if (!event.cancelable || event.hashChange || event.formData || event.downloadRequest != null) return;
        if (event.navigationType !== 'push' && event.navigationType !== 'replace') return;
        const next = withParams(event.destination.url, true);
        if (!next) return;
        event.preventDefault();
        if (event.navigationType === 'replace') win.location.replace(next);
        else win.location.assign(next);
    };
    navigation?.addEventListener('navigate', onNavigate as EventListener);

    return () => {
        // Only restore what we still own, in case something wrapped these after us.
        if (history.pushState === pushState) history.pushState = originalPushState;
        if (history.replaceState === replaceState) history.replaceState = originalReplaceState;
        if (win.fetch === fetchWithMode) win.fetch = originalFetch;
        document.removeEventListener('click', onClick);
        document.removeEventListener('submit', onSubmit);
        navigation?.removeEventListener('navigate', onNavigate as EventListener);
    };
}

// Minimal Navigation API shapes; not yet in the TypeScript DOM lib this package builds against.
type NavigationLike = EventTarget;
type NavigateEventLike = Event & {
    navigationType: 'push' | 'replace' | 'reload' | 'traverse';
    destination: { url: string };
    hashChange: boolean;
    formData: FormData | null;
    downloadRequest: string | null;
};

const noop = () => {
    /* nothing to undo */
};

function addHiddenField(form: HTMLFormElement, name: string, value: string) {
    if (form.elements.namedItem(name)) return;
    const input = form.ownerDocument.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
}
