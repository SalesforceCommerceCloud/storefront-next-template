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
import { renderToStaticMarkup } from 'react-dom/server';
import { RootAuthEffects, RootAuthProvider } from '@/lib/auth/root';
import type { PropsWithChildren } from 'react';
import { render, waitFor } from '@testing-library/react';
const { pending, passkey } = vi.hoisted(() => ({ pending: vi.fn(), passkey: vi.fn() }));
vi.mock('@/providers/passkey-registration', () => ({
    PasskeyRegistrationProvider: ({ children }: PropsWithChildren) => <section>{children}</section>,
}));
vi.mock('@/hooks/use-execute-pending-action', () => ({ useExecutePendingAction: pending }));
vi.mock('@/hooks/use-passkey-registration', () => ({ usePasskeyRegistration: passkey }));
it('retains retail auth effects and lazily mounts passkey context only when enabled', async () => {
    const view = render(
        <RootAuthProvider passkeyEnabled>
            <RootAuthEffects passkeyEnabled />
            <main />
        </RootAuthProvider>
    );
    expect(view.container.querySelector('section > main')).toBeInTheDocument();
    await waitFor(() => expect(passkey).toHaveBeenCalledOnce());
    expect(pending).toHaveBeenCalledOnce();
    expect(
        renderToStaticMarkup(
            <RootAuthProvider passkeyEnabled={false}>
                <main />
            </RootAuthProvider>
        )
    ).toBe('<main></main>');
});
