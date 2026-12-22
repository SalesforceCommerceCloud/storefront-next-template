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
import { expect, it, vi } from 'vitest';
import { handlePasswordlessLanding } from '@/lib/auth/passwordless-login.server';
import { handleResetPasswordLanding } from '@/lib/api/auth/reset-password.server';
import { createLoaderArgs } from '@/lib/test-utils/loader-action-args';
import { RouterContextProvider } from 'react-router';

// Keep the landing redirects independent of callback delivery in this suite.
vi.mock('@/lib/notify/notify.server', () => ({ sendNotification: vi.fn(), validateSlasCallbackToken: vi.fn() }));

it.each([
    [handlePasswordlessLanding, '?token=abc%2Bdef&redirectUrl=%2Fcart', '/login?token=abc%2Bdef&returnUrl=%2Fcart'],
    [handlePasswordlessLanding, '', '/login?token='],
    [handleResetPasswordLanding, '?token=abc%2Bdef&email=old%40example.com', '/reset-password?token=abc%2Bdef'],
    [handleResetPasswordLanding, '', '/reset-password?token='],
] as const)('retains the landing redirect to %s', (handler, query, destination) => {
    const response = handler(
        createLoaderArgs(new Request(`https://store.example/landing${query}`), new RouterContextProvider(), {
            pattern: '/landing',
        })
    );
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(destination);
});
