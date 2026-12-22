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
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TrackingConsentBanner } from '@/components/tracking-consent-banner';
import { TrackingConsent } from '@/types/tracking-consent';
import { mockConfig } from '@/test-utils/config';

vi.mock('@/hooks/use-tracking-consent', () => ({
    useTrackingConsent: () => ({
        isTrackingConsentEnabled: true,
        defaultTrackingConsent: TrackingConsent.Declined,
        setTrackingConsent: vi.fn(),
    }),
}));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ useConfig: () => mockConfig }));
vi.mock('react-router', () => ({ useRouteLoaderData: () => ({ pageDesignerMode: false }) }));
beforeEach(() => { document.cookie = 'dw_dnt=; Max-Age=0; path=/'; });
describe('Tracking consent banner snapshots', () => {
    it('renders the existing initial consent choices', () => {
        const { container } = render(<TrackingConsentBanner />);
        expect(container).toMatchSnapshot();
    });
});
