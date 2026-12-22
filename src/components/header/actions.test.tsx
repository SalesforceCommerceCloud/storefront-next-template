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
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import HeaderActions from '@/components/header/actions';
import AuthProvider from '@/providers/auth';
import type { PublicSessionData } from '@/lib/api/types';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockSiteObject, mockBuildConfig } from '@/test-utils/config';

const siteId = mockBuildConfig.app.siteAliasMap?.[mockSiteObject.id] ?? mockSiteObject.id;
const prefix = `/${siteId}/${mockSiteObject.defaultLocale}`;

function show(session?: PublicSessionData) {
    const router = createMemoryRouter([
        {
            path: '/',
            element: (
                <AllProvidersWrapper>
                    <AuthProvider value={session}>
                        <HeaderActions />
                    </AuthProvider>
                </AllProvidersWrapper>
            ),
        },
        { path: `${prefix}/login`, element: <h1>Buyer sign-in</h1> },
    ]);
    render(<RouterProvider router={router} />);
    return router;
}

describe('retail header actions', () => {
    it('preserves the guest sign-in menu, registration link and guest wishlist', async () => {
        show({ userType: 'guest' });
        expect(screen.getByRole('link', { name: 'Wishlist' })).toHaveAttribute('href', `${prefix}/wishlist`);
        await userEvent.hover(screen.getByRole('button', { name: 'Sign In' }));
        expect(screen.getByRole('link', { name: 'Sign In' })).toHaveAttribute('href', `${prefix}/login`);
        expect(screen.getByRole('link', { name: 'Create account' })).toHaveAttribute('href', `${prefix}/signup`);
    });

    it('preserves registered account navigation and wishlist without requiring a customerId', async () => {
        show({ userType: 'registered' });
        expect(screen.getByRole('link', { name: 'Wishlist' })).toHaveAttribute('href', `${prefix}/account/wishlist`);
        await userEvent.hover(screen.getByRole('button', { name: 'My Account' }));
        for (const path of ['/account', '/account/orders', '/account/addresses', '/account/payment-methods']) {
            expect(document.querySelector(`a[href="${prefix}${path}"]`)).not.toBeNull();
        }
        expect(screen.getByRole('button', { name: 'Log Out' }).closest('form')).toHaveAttribute(
            'action',
            `${prefix}/logout`
        );
    });
});
