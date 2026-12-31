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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
// jsdom does not ship TypeScript declarations; this test exercises the real DOM implementation.
// @ts-expect-error jsdom has no declarations in this project.
import { JSDOM } from 'jsdom';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import {
    authorizeParams,
    CHALLENGE,
    oauthContext,
    REDIRECT_URI,
} from '@/extensions/graphql-transport-http/test-utils/oauth';
import { sealGuestOAuthContext } from '@/extensions/graphql-transport-http/lib/oauth/guest-context.server';
import { guestContextCookie } from '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server';
import graphqlGuardMiddleware from '@/extensions/graphql-transport-http/lib/graphql-guard.server';
import { action, loader } from './api.v1.oauth.bootstrap';
import { loader as script } from './api.v1.oauth.bootstrap-script';

vi.mock('@/lib/api-clients.server', () => ({ getSlasClientSecret: () => undefined }));
vi.mock('@/lib/origin', () => ({ getAppOrigin: () => 'https://shop.example' }));
const auditWarn = vi.hoisted(() => vi.fn());
vi.mock('@/lib/logger.server', () => ({
    getLogger: () => ({ debug: vi.fn(), warn: auditWarn, error: vi.fn(), info: vi.fn() }),
}));

beforeEach(() => vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', 'bootstrap-test-secret-at-least-32-bytes'));
afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

async function requestArgs(options: { state?: string; origin?: string; artifact?: string } = {}) {
    const context = oauthContext();
    const artifact =
        options.artifact ??
        (await sealGuestOAuthContext(context, {
            usid: 'guest-123',
            clientId: 'app',
            redirectUri: REDIRECT_URI,
            codeChallenge: CHALLENGE,
            state: 'xyz',
        }));
    const params = authorizeParams(options.state ? { state: options.state } : {});
    const request = new Request(`https://shop.example/api/v1/oauth/bootstrap?${params}`, {
        method: 'POST',
        headers: {
            Origin: options.origin ?? 'https://shop.example',
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ guest_context: artifact }),
    });
    return { request, context, params: {}, artifact };
}

test('guest context refuses a configured OAuth code secret shorter than 32 bytes', async () => {
    vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', 'too-short');
    await expect(requestArgs()).rejects.toThrow('OAuth guest context requires an OAuth code secret');
});

test('browser bootstrap page uses a same-origin script without reflecting a guest context', async () => {
    const context = oauthContext();
    const response = await loader({
        request: new Request(`https://shop.example/api/v1/oauth/bootstrap?${authorizeParams()}`),
        context,
        params: {},
    } as never);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    const html = await response.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta name="referrer" content="strict-origin">');
    expect(html).toContain('bootstrap-script');
    const js = script({ context } as never);
    const source = await js.text();
    expect(source).toContain('history.replaceState');
    expect(source).toContain('guest_context');
});

test.each([null, { enabled: false }])('bootstrap script is unavailable when OAuth is disabled', (settings) => {
    const response = script({ context: oauthContext(settings) } as never);
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
});

test('bootstrap script URL works under a deployment base path and trailing slash', async () => {
    const context = oauthContext();
    const response = await loader({
        request: new Request(`https://shop.example/shop/api/v1/oauth/bootstrap/?${authorizeParams()}`),
        context,
        params: {},
    } as never);
    expect(await response.text()).toContain('src="/shop/api/v1/oauth/bootstrap-script"');
});

test('valid bootstrap installs a protected HttpOnly cookie and removes context from redirects', async () => {
    const args = await requestArgs();
    const response = await action(args as never);
    expect(response.status).toBe(303);
    const cookie = response.headers.get('Set-Cookie') ?? '';
    expect(cookie).toMatch(/^sfcc_oauth_guest_[A-Za-z0-9_-]{43}_RefArch=/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Domain=');
    expect(cookie).not.toContain('guest-123');
    const location = response.headers.get('Location') ?? '';
    expect(location).toContain('/api/v1/oauth/authorize?');
    expect(location).not.toContain(args.artifact);
    expect(location).not.toContain('guest_context');
});

test('bootstrap cookie uses the global cookie domain and resolved site ID', async () => {
    const args = await requestArgs();
    const config = args.context.get(appConfigContext);
    args.context.set(appConfigContext, { ...config, cookies: { domain: '.example.com' } });
    const response = await action(args as never);
    expect(response.status).toBe(303);
    expect(response.headers.get('Set-Cookie')).toMatch(/^sfcc_oauth_guest_[A-Za-z0-9_-]{43}_RefArch=/);
    expect(response.headers.get('Set-Cookie')).toContain('Domain=.example.com');
});

test('bootstrap cookie gives the site cookie domain precedence over the global domain', async () => {
    const args = await requestArgs();
    const config = args.context.get(appConfigContext);
    args.context.set(appConfigContext, { ...config, cookies: { domain: '.example.com' } });
    args.context.set(siteContext, { site: { id: 'RefArch', cookies: { domain: '.example.org' } } } as never);
    const response = await action(args as never);
    expect(response.status).toBe(303);
    expect(response.headers.get('Set-Cookie')).toContain('Domain=.example.org');
    expect(response.headers.get('Set-Cookie')).not.toContain('Domain=.example.com');
});

test('an unexpired protected context can bootstrap the same attempt again', async () => {
    const first = await requestArgs();
    const second = await requestArgs({ artifact: first.artifact });
    const responses = await Promise.all([action(first as never), action(second as never)]);
    expect(responses.map((response) => response.status)).toEqual([303, 303]);
    expect(responses.every((response) => response.headers.has('Set-Cookie'))).toBe(true);
});

test('bootstrap script removes the fragment before submitting context only in the POST body', async () => {
    const artifact = 'protected-context-value';
    const query = authorizeParams().toString();
    const url = `https://shop.example/api/v1/oauth/bootstrap?${query}#guest_context=${artifact}`;
    const dom = new JSDOM('<!doctype html><body></body>', { url, runScripts: 'outside-only' });
    const submitted: Array<{ url: string; method: string; body: string; currentUrl: string }> = [];
    dom.window.HTMLFormElement.prototype.submit = function () {
        submitted.push({
            url: this.action,
            method: this.method,
            body: new dom.window.URLSearchParams(new dom.window.FormData(this) as never).toString(),
            currentUrl: dom.window.location.href,
        });
    };
    try {
        const response = script({ context: oauthContext() } as never);
        expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
        dom.window.eval(await response.text());
        expect(submitted).toHaveLength(1);
        expect(submitted[0].method.toLowerCase()).toBe('post');
        expect(submitted[0].body).toBe(`guest_context=${artifact}`);
        expect(submitted[0].url).not.toContain(artifact);
        expect(submitted[0].currentUrl).not.toContain(artifact);
        expect(dom.window.location.hash).toBe('');
    } finally {
        dom.window.close();
    }
});

test('a cross-origin post is rejected without setting a cookie', async () => {
    auditWarn.mockClear();
    const response = await action((await requestArgs({ origin: 'https://evil.example' })) as never);
    expect(response.status).toBe(403);
    expect(auditWarn).toHaveBeenCalledWith(
        'Auth audit',
        expect.objectContaining({
            actor: 'anonymous',
            action: 'oauth-request',
            target: '/api/v1/oauth/bootstrap',
            outcome: 'denied',
            reason: 'invalid-origin',
            timestamp: expect.any(String),
        })
    );
    expect(response.headers.has('Set-Cookie')).toBe(false);
});

test('a request with no Origin is rejected without setting a cookie', async () => {
    const args = await requestArgs();
    args.request.headers.delete('Origin');
    const response = await action(args as never);
    expect(response.status).toBe(403);
    expect(response.headers.has('Set-Cookie')).toBe(false);
});

test('a request whose browser fetch metadata says cross-site is rejected', async () => {
    const args = await requestArgs();
    args.request.headers.set('Sec-Fetch-Site', 'cross-site');
    const response = await action(args as never);
    expect(response.status).toBe(403);
    expect(response.headers.has('Set-Cookie')).toBe(false);
});

test('different OAuth attempts have different cookie names', async () => {
    const first = await guestContextCookie(oauthContext(), 'state-1', CHALLENGE, true);
    const second = await guestContextCookie(oauthContext(), 'state-2', CHALLENGE, true);
    expect(first.name).not.toBe(second.name);
});

test('the attempt cookie can only be read by the matching site and attempt', async () => {
    const context = oauthContext();
    const attempt = await guestContextCookie(context, 'state-1', CHALLENGE, true);
    const header = (await attempt.serialize('protected')).split(';')[0];
    const otherAttempt = await guestContextCookie(context, 'state-2', CHALLENGE, true);
    const otherSite = oauthContext();
    otherSite.set(siteContext, { site: { id: 'OtherSite' } } as never);
    const otherSiteAttempt = await guestContextCookie(otherSite, 'state-1', CHALLENGE, true);
    await expect(attempt.parse(header)).resolves.toBe('protected');
    await expect(otherAttempt.parse(header)).resolves.toBeNull();
    await expect(otherSiteAttempt.parse(header)).resolves.toBeNull();
});

test('a context from another site is rejected', async () => {
    const args = await requestArgs();
    args.context.set(siteContext, { site: { id: 'OtherSite' } } as never);
    const response = await action(args as never);
    expect(response.status).toBe(400);
    expect(response.headers.has('Set-Cookie')).toBe(false);
});

test('a mismatched authorization transaction cannot adopt a guest context', async () => {
    const response = await action((await requestArgs({ state: 'other' })) as never);
    expect(response.status).toBe(400);
    expect(response.headers.has('Set-Cookie')).toBe(false);
});

test('tampered guest context cannot be adopted', async () => {
    const response = await action((await requestArgs({ artifact: 'invalid' })) as never);
    expect(response.status).toBe(400);
    expect(response.headers.has('Set-Cookie')).toBe(false);
});

test('real guard and action preserve the scoped cookie and deployment base path', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
    const context = oauthContext();
    const config = context.get(appConfigContext);
    context.set(appConfigContext, {
        ...config,
        cookies: { domain: '.example.com' },
        url: { ...config.url, excludeRoutes: ['/api/**'] },
    });
    const artifact = await sealGuestOAuthContext(context, {
        usid: 'guest-123',
        clientId: 'app',
        redirectUri: REDIRECT_URI,
        codeChallenge: CHALLENGE,
        state: 'xyz',
    });
    const request = new Request(`https://shop.example/shop/api/v1/oauth/bootstrap?${authorizeParams()}`, {
        method: 'POST',
        headers: {
            Origin: 'https://shop.example',
            'Content-Type': 'application/x-www-form-urlencoded',
            Cookie: 'cc-at=unrelated',
        },
        body: new URLSearchParams({ guest_context: artifact }),
    });
    const args = { request, context, params: {}, pattern: '/', url: new URL(request.url) };
    const response = (await graphqlGuardMiddleware(args as never, () => action(args as never))) as Response;
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toMatch(/^\/shop\/api\/v1\/oauth\/authorize\?/);
    expect(response.headers.get('Location')).not.toContain(artifact);
    expect(response.headers.getSetCookie()).toHaveLength(1);
    expect(response.headers.getSetCookie()[0]).toMatch(/^sfcc_oauth_guest_[A-Za-z0-9_-]{43}_RefArch=/);
    expect(response.headers.getSetCookie()[0]).toContain('Domain=.example.com');
    expect(request.headers.has('Cookie')).toBe(false);
});
