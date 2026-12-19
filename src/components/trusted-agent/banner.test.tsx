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
import { fireEvent, render, waitFor } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import { AgentBannerView } from '@/components/trusted-agent/banner';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { SiteProvider } from '@salesforce/storefront-next-runtime/site-context';
import { mockConfig, mockSiteObject } from '@/test-utils/config';

describe('agent session banner', () => {
    it('submits End agent mode only once when clicked repeatedly', async () => {
        const Stub = createRoutesStub([
            {
                path: '/',
                Component: () => (
                    <AgentBannerView customerId="customer-1" status="active" entryUrl="/login/agent" endUrl="/logout" />
                ),
            },
        ]);
        const view = render(
            <ConfigProvider config={mockConfig}>
                <SiteProvider
                    site={mockSiteObject}
                    locale={mockSiteObject.supportedLocales[0]}
                    language="en-GB"
                    currency={mockSiteObject.defaultCurrency}>
                    <Stub initialEntries={['/']} />
                </SiteProvider>
            </ConfigProvider>
        );
        const end = await view.findByRole('button', { name: 'End agent mode' });
        const form = end.closest('form');
        if (!form) throw new Error('Missing end form');
        const submit = () => new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: end });
        const first = submit();
        fireEvent(form, first);
        const second = submit();
        fireEvent(form, second);
        expect(first.defaultPrevented).toBe(false);
        expect(second.defaultPrevented).toBe(true);
        expect(end).toBeDisabled();

        const restored = new Event('pageshow') as PageTransitionEvent;
        Object.defineProperty(restored, 'persisted', { value: true });
        fireEvent(window, restored);
        await waitFor(() => expect(end).not.toBeDisabled());
        const afterRestore = submit();
        fireEvent(form, afterRestore);
        expect(afterRestore.defaultPrevented).toBe(false);
    });
});
