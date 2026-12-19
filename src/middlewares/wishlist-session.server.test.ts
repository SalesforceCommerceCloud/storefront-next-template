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
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createLoaderArgs, createTestContext } from '@/lib/test-utils';
import { getAuth } from '@/middlewares/auth.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getWishlistSessionKey } from '@/lib/api/wishlist.server';
import { wishlistSessionMiddleware } from './wishlist-session.server';

vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original()),
    getConfig: vi.fn(),
}));
vi.mock('@/lib/api/wishlist.server', () => ({ getWishlistSessionKey: vi.fn() }));

describe('wishlist session hint middleware', () => {
    const context = createTestContext();
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getConfig).mockReturnValue({ auth: { clientContextTokenEnabled: true } } as never);
        vi.mocked(getAuth).mockReturnValue({
            userType: 'guest',
            authMode: 'client-context-token',
            usid: 'guest-usid',
            usidExpiresAt: Date.UTC(2030, 0, 1),
        } as never);
        vi.mocked(getWishlistSessionKey).mockResolvedValue('opaque-key');
    });
    test('does not set a cookie on a wishlist read', async () => {
        const args = createLoaderArgs(new Request('https://example.com/action/wishlist-state'), context, {
            pattern: '',
        });
        const result = (await wishlistSessionMiddleware(args, () => Promise.resolve(new Response('ok')))) as Response;
        expect(result.headers.get('Set-Cookie')).toBeNull();
    });
    test('updates the hint when an action changes registered accounts', async () => {
        const args = createLoaderArgs(new Request('https://example.com/action/login', { method: 'POST' }), context, {
            pattern: '',
        });
        vi.mocked(getAuth)
            .mockReturnValueOnce({ userType: 'registered', customerId: 'old' } as never)
            .mockReturnValue({
                userType: 'registered',
                customerId: 'new',
                accessTokenExpiry: Date.UTC(2030, 0, 1),
            } as never);
        const result = (await wishlistSessionMiddleware(args, () => Promise.resolve(new Response('ok')))) as Response;
        expect(result.headers.get('Set-Cookie')).toContain('__sfdc_wishlist_session_');
    });
    test('clears the hint when logout destroys the session', async () => {
        const args = createLoaderArgs(new Request('https://example.com/action/logout', { method: 'POST' }), context, {
            pattern: '',
        });
        vi.mocked(getAuth)
            .mockReturnValueOnce({ userType: 'registered', customerId: 'old' } as never)
            .mockReturnValue({} as never);
        vi.mocked(getWishlistSessionKey).mockResolvedValue(undefined);
        const result = (await wishlistSessionMiddleware(args, () => Promise.resolve(new Response('ok')))) as Response;
        expect(result.headers.get('Set-Cookie')).toContain('__sfdc_wishlist_session_');
        expect(result.headers.get('Cache-Control')).toContain('no-store');
    });

    test('does not set a shopper-specific cookie on an unchanged shared document', async () => {
        const args = createLoaderArgs(new Request('https://example.com/'), context, { pattern: '' });
        const result = (await wishlistSessionMiddleware(args, () => Promise.resolve(new Response('ok')))) as Response;
        expect(result.headers.get('Set-Cookie')).toBeNull();
    });
    test('leaves the legacy path alone when CCT is disabled', async () => {
        vi.mocked(getConfig).mockReturnValue({ auth: { clientContextTokenEnabled: false } } as never);
        const args = createLoaderArgs(new Request('https://example.com/action/wishlist-state'), context, {
            pattern: '',
        });
        const result = (await wishlistSessionMiddleware(args, () => Promise.resolve(new Response('ok')))) as Response;
        expect(result.headers.get('Set-Cookie')).toBeNull();
        expect(getWishlistSessionKey).not.toHaveBeenCalled();
    });
});
