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
import { describe, expect, it, vi } from 'vitest';
import { getAuth } from '@/middlewares/auth.server';
import { createApiClients } from '@/lib/api-clients.server';
import { loader } from './analytics-identity';

vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));

describe('analytics identity resource', () => {
    it('returns the verified CCT identity without allowing the response to be cached', async () => {
        vi.mocked(getAuth).mockReturnValue({
            authMode: 'client-context-token',
            userType: 'guest',
            usid: 'verified-usid',
            usidExpiresAt: 12345,
        } as never);
        vi.mocked(createApiClients).mockReturnValue({ auth: { normalizeUUID: () => 'normalized-customer' } } as never);
        const response = loader({ context: { get: () => ({ site: { id: 'site-a' } }) } } as never);
        expect(response.headers.get('Cache-Control')).toContain('no-store');
        expect(await response.json()).toEqual({
            siteId: 'site-a',
            userType: 'guest',
            usid: 'verified-usid',
            customerId: 'normalized-customer',
            expiresAt: 12345,
        });
    });

    it('uses the existing identity for token-backed sessions', async () => {
        vi.mocked(getAuth).mockReturnValue({
            userType: 'registered',
            usid: 'slas-usid',
            customerId: 'registered-id',
        } as never);
        const response = loader({ context: { get: () => ({ site: { id: 'site-a' } }) } } as never);
        expect(await response.json()).toEqual({
            siteId: 'site-a',
            userType: 'registered',
            usid: 'slas-usid',
            customerId: 'registered-id',
        });
    });

    it('does not expose a stale customer ID or encrypted user ID for a CCT session', async () => {
        vi.mocked(getAuth).mockReturnValue({
            authMode: 'client-context-token',
            userType: 'guest',
            customerId: 'stale-id',
            encUserId: 'stale-user',
        } as never);
        const response = loader({ context: { get: () => ({ site: { id: 'site-a' } }) } } as never);
        expect(await response.json()).toEqual({ siteId: 'site-a', userType: 'guest' });
    });
});
