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
import { applyPageDesignerParams, getPageDesignerUrlState, preservePageDesignerRedirect } from './pageDesignerUrl';

const ORIGIN = 'https://shop.example.com';

describe('getPageDesignerUrlState', () => {
    it('reads mode and token', () => {
        expect(getPageDesignerUrlState(new URL(`${ORIGIN}/?mode=EDIT&pdToken=t`))).toEqual({
            mode: 'EDIT',
            pdToken: 't',
        });
        expect(getPageDesignerUrlState(new URL(`${ORIGIN}/?pdMode=PREVIEW`))).toEqual({
            mode: 'PREVIEW',
            pdToken: null,
        });
    });

    it('ignores business mode values', () => {
        expect(getPageDesignerUrlState(new URL(`${ORIGIN}/login?mode=password`))).toBeNull();
    });
});

describe('applyPageDesignerParams', () => {
    const state = { mode: 'EDIT' as const, pdToken: 't' };

    it('adds pdMode without touching business mode', () => {
        const target = new URL(`${ORIGIN}/login?mode=passwordless`);
        expect(applyPageDesignerParams(target, ORIGIN, state)).toBe(true);
        expect(target.searchParams.get('mode')).toBe('passwordless');
        expect(target.searchParams.get('pdMode')).toBe('EDIT');
        expect(target.searchParams.has('pdToken')).toBe(false);
    });

    it('adds pdToken only when asked and not already present', () => {
        const target = new URL(`${ORIGIN}/p`);
        applyPageDesignerParams(target, ORIGIN, state, { includeToken: true });
        expect(target.searchParams.get('pdToken')).toBe('t');

        const existing = new URL(`${ORIGIN}/p?pdToken=other`);
        applyPageDesignerParams(existing, ORIGIN, state, { includeToken: true });
        expect(existing.searchParams.getAll('pdToken')).toEqual(['other']);
    });

    it('leaves other origins alone', () => {
        const target = new URL('https://other.example.com/p');
        expect(applyPageDesignerParams(target, ORIGIN, state)).toBe(false);
        expect(target.search).toBe('');
    });

    it('does not duplicate pdMode', () => {
        const target = new URL(`${ORIGIN}/p?pdMode=EDIT`);
        expect(applyPageDesignerParams(target, ORIGIN, state)).toBe(false);
        expect(target.searchParams.getAll('pdMode')).toEqual(['EDIT']);
    });
});

describe('preservePageDesignerRedirect', () => {
    const redirect = (location: string, status = 302) =>
        new Response(null, { status, headers: { Location: location } });

    it('rewrites a relative Location and keeps it relative', () => {
        const request = new Request(`${ORIGIN}/action/login?pdMode=EDIT&pdToken=t`);
        const response = preservePageDesignerRedirect(request, redirect('/account?tab=1'));
        expect(response.headers.get('Location')).toBe('/account?tab=1&pdMode=EDIT&pdToken=t');
    });

    it('rewrites a same-origin absolute Location using the public origin', () => {
        const request = new Request('http://internal:3000/logout?mode=PREVIEW');
        const response = preservePageDesignerRedirect(request, redirect(`${ORIGIN}/`), ORIGIN);
        expect(response.headers.get('Location')).toBe(`${ORIGIN}/?pdMode=PREVIEW`);
    });

    it('keeps a relative Location path as written so it stays on this origin', () => {
        const request = new Request(`${ORIGIN}/action/site?pdMode=EDIT`);
        const location = preservePageDesignerRedirect(request, redirect('/.//evil.com')).headers.get('Location');
        expect(location).toBe('/.//evil.com?pdMode=EDIT');
        expect(new URL(location as string, ORIGIN).origin).toBe(ORIGIN);
    });

    it('replaces the query and keeps the hash of a relative Location', () => {
        const request = new Request(`${ORIGIN}/action/login?pdMode=EDIT`);
        const response = preservePageDesignerRedirect(request, redirect('account?tab=1#orders'));
        expect(response.headers.get('Location')).toBe('account?tab=1&pdMode=EDIT#orders');
    });

    it('keeps every Set-Cookie header', () => {
        const request = new Request(`${ORIGIN}/action/login?pdMode=EDIT`);
        const original = redirect('/');
        original.headers.append('Set-Cookie', 'a=1');
        original.headers.append('Set-Cookie', 'b=2');
        const response = preservePageDesignerRedirect(request, original);
        expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    });

    it('leaves external redirects, non-redirects and shopper traffic alone', () => {
        const pd = new Request(`${ORIGIN}/?pdMode=EDIT`);
        expect(preservePageDesignerRedirect(pd, redirect('https://idp.example.com/')).headers.get('Location')).toBe(
            'https://idp.example.com/'
        );
        const ok = new Response('ok');
        expect(preservePageDesignerRedirect(pd, ok)).toBe(ok);
        const shopper = new Request(`${ORIGIN}/login?mode=password`);
        expect(preservePageDesignerRedirect(shopper, redirect('/')).headers.get('Location')).toBe('/');
    });
});
