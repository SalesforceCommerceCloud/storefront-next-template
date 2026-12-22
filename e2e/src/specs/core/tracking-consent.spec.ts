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
import { expect } from 'chai';

Feature('Storefront Tracking Consent').tag('@core').tag('@analytics').tag('@tracking-consent').tag('@desktop');
const { trackingConsentPage } = inject();

Before(async () => {
    await trackingConsentPage.prepare();
});
After(async () => {
    await trackingConsentPage.cleanup();
});

// For interactive development: pnpm e2e --debug --grep '@tracking-consent'
Scenario(
    'Initial Accept preserves the campaign through SPA navigation and waits for session confirmation',
    async () => {
        trackingConsentPage.visitCampaign();
        const landing = await trackingConsentPage.snapshot();
        expect(landing.analyticsEnabled, 'Consent-gated Einstein page views must be enabled').to.be.true;
        expect(landing.attribution).to.include('utm_campaign=consent-e2e');
        expect(landing.attribution).to.include('gclid=consent-click');
        expect(landing.dnt).to.equal(null);
        trackingConsentPage.navigateHome();
        const navigated = await trackingConsentPage.snapshot();
        expect(navigated.document, 'The campaign navigation must remain in the same document').to.equal(
            landing.document
        );
        expect(new URL(navigated.url).search).to.equal('');

        await trackingConsentPage.choose('accept');
        const pending = await trackingConsentPage.snapshot();
        expect(pending.attribution).to.equal(landing.attribution);
        expect(pending.dnt).to.equal(null);
        expect(pending.beacons).to.equal(0);
        expect(await trackingConsentPage.releaseAction({ holdRevalidation: true })).to.equal(200);
        const confirming = await trackingConsentPage.snapshot();
        expect(confirming.dnt, 'The real action must persist Accepted before loader confirmation').to.equal('0');
        expect(confirming.attribution).to.equal(landing.attribution);
        expect(confirming.beacons, 'An action receipt alone must not enable tracking').to.equal(0);

        await trackingConsentPage.releaseRevalidation(true);
        const accepted = await trackingConsentPage.snapshot();
        expect(accepted.beacons, 'Confirmed acceptance must permit real adapter output').to.be.greaterThan(0);
        expect(accepted.attribution).to.equal(landing.attribution);
        await trackingConsentPage.reload(true);
        const reloaded = await trackingConsentPage.snapshot();
        expect(reloaded.document).not.to.equal(landing.document);
        expect(reloaded.dnt).to.equal('0');
        expect(reloaded.attribution).to.equal(landing.attribution);
        expect(reloaded.saves, 'Reload must not resubmit the consent mutation').to.equal(1);
    }
);

Scenario('Decline clears attribution while saving and persists across reload', async () => {
    trackingConsentPage.visitCampaign();
    const landing = await trackingConsentPage.snapshot();
    expect(landing.analyticsEnabled).to.be.true;
    expect(landing.attribution).not.to.equal(null);
    await trackingConsentPage.choose('decline');
    const pending = await trackingConsentPage.snapshot();
    expect(pending.attribution, 'Withdrawal must clear attribution before saving').to.equal(null);
    expect(pending.dnt).to.equal(null);
    expect(pending.beacons).to.equal(0);
    expect(await trackingConsentPage.releaseAction({ holdRevalidation: true })).to.equal(200);
    await trackingConsentPage.releaseRevalidation(false);
    expect((await trackingConsentPage.snapshot()).dnt).to.equal('1');
    await trackingConsentPage.reload(false);
    const reloaded = await trackingConsentPage.snapshot();
    expect(reloaded.dnt).to.equal('1');
    expect(reloaded.document).not.to.equal(landing.document);
    trackingConsentPage.navigateHome();
    await trackingConsentPage.observeNoTracking();
    const navigated = await trackingConsentPage.snapshot();
    expect(navigated.document, 'The hydrated header must navigate client-side').to.equal(reloaded.document);
    expect(navigated.attribution).to.equal(null);
    expect(navigated.beacons).to.equal(0);
});

Scenario('A refused Decline stays denied through SPA navigation despite an older Accepted cookie', async () => {
    trackingConsentPage.visitCampaign();
    const landing = await trackingConsentPage.snapshot();
    expect(landing.analyticsEnabled).to.be.true;
    expect(landing.attribution).not.to.equal(null);
    await trackingConsentPage.choose('decline');
    expect((await trackingConsentPage.snapshot()).attribution).to.equal(null);
    expect(await trackingConsentPage.releaseAction({ reject: true })).to.equal(400);
    trackingConsentPage.waitForRetryBanner();
    expect((await trackingConsentPage.snapshot()).dnt).to.equal(null);
    await trackingConsentPage.restoreStaleAcceptedCookie();
    trackingConsentPage.navigateHome();
    await trackingConsentPage.observeNoTracking();
    const denied = await trackingConsentPage.snapshot();
    expect(denied.document).to.equal(landing.document);
    expect(denied.dnt).to.equal('0');
    expect(denied.attribution).to.equal(null);
    expect(denied.beacons).to.equal(0);
    // Unsaved local denial intentionally ends with the document; the older saved preference wins after reload.
    await trackingConsentPage.reload(true);
    const reloaded = await trackingConsentPage.snapshot();
    expect(reloaded.document).not.to.equal(landing.document);
    expect(reloaded.dnt).to.equal('0');
    expect(reloaded.beacons).to.be.greaterThan(0);
});

export {};
