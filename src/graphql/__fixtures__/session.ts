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
/** An in-memory shopper session whose calls are spies, for extension tests. */
import { vi } from 'vitest';
import type { GraphqlSession, SessionTokens } from '@/graphql/context/types';

export interface FakeSessionOptions {
    /** `bearer` mimics a bearer session: no tracked basket, the explicit id wins, effects do nothing. Default cookie. */
    mode?: 'cookie' | 'bearer';
    /** The session's basket id (cookie mode). Default none. */
    basketId?: string | null;
    /** The tokens `signIn` resolves (bearer mode). Default none. */
    tokens?: SessionTokens | null;
    /** The registered customer the session belongs to. Default none (guest). */
    customer?: { customerId: string; login: string | null } | null;
    /** True for a registered session even without a resolvable customer. Defaults to whether `customer` is set. */
    registered?: boolean;
}

export function fakeSession({
    mode = 'cookie',
    basketId = null,
    tokens = null,
    customer = null,
    registered,
}: FakeSessionOptions = {}) {
    let current = basketId;
    const bearer = mode === 'bearer';
    return {
        basketId: vi.fn((explicit?: string | null) => (bearer ? explicit?.trim() || null : current)),
        apply: vi.fn((name: string, payload?: unknown) => {
            if (!bearer && name === 'basket') current = (payload as { basketId: string }).basketId;
            if (!bearer && name === 'basketCleared') current = null;
            return Promise.resolve();
        }),
        isRegistered: vi.fn(() => Promise.resolve(registered ?? customer !== null)),
        customer: vi.fn(() => Promise.resolve(customer)),
        signIn: vi.fn((_login: string, _password: string) => Promise.resolve(tokens)),
    } satisfies GraphqlSession;
}
