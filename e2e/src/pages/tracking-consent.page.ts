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
const { I } = inject();
import { EventEmitter, once } from 'node:events';
import type { Page } from '@playwright/test';
import { buildSitePath } from '../utils/url-utils';

interface ConsentSnapshot {
    attribution: string | null;
    dnt: string | null;
    beacons: number;
    saves: number;
    document: number;
    url: string;
    analyticsEnabled: boolean;
}

type ConfigWindow = Window & {
    __APP_CONFIG__?: {
        engagement?: {
            analytics?: { trackingConsent?: { enabled?: boolean } };
            adapters?: { einstein?: { enabled?: boolean; eventToggles?: { view_page?: boolean } } };
        };
    };
};

/** Browser/network observations around the real banner, action, and loader; no test route or provider substitute. */
class TrackingConsentPage {
    locators = {
        banner: locate('[role="dialog"][aria-labelledby="tracking-consent-banner-title"]').as(
            'Tracking Consent Dialog'
        ),
        accept: locate('[aria-labelledby="tracking-consent-banner-title"] button')
            .withText('Accept')
            .as('Accept Tracking'),
        decline: locate('[aria-labelledby="tracking-consent-banner-title"] button')
            .withText('Decline')
            .as('Decline Tracking'),
        home: locate('[data-testid="header-logo"]:visible').as('Storefront Home Link'),
    };

    private events = new EventEmitter();
    private beacons: string[] = [];
    private saves = 0;
    private rejectSave = false;
    private holdRevalidation = false;
    private releaseSave: (() => void) | undefined;
    private releaseLoader: (() => void) | undefined;
    private dataMatcher = (url: URL) => url.pathname.endsWith('.data');
    private beaconMatcher = (url: URL) => url.pathname.includes('/activities/');

    async prepare(): Promise<void> {
        this.events.removeAllListeners();
        this.beacons = [];
        this.saves = 0;
        this.rejectSave = false;
        this.holdRevalidation = false;
        const saveGate = new Promise<void>((resolve) => {
            this.releaseSave = resolve;
        });
        const loaderGate = new Promise<void>((resolve) => {
            this.releaseLoader = resolve;
        });
        await I.usePlaywrightTo(
            'prepare isolated consent context and deterministic save gates',
            async ({ page }: { page: Page }) => {
                await page.context().clearCookies();
                await page.route(this.beaconMatcher, async (route) => {
                    this.beacons.push(route.request().url());
                    this.events.emit('beacon');
                    // Observe actual adapter output without sending test traffic to the vendor.
                    await route.fulfill({ status: 204, body: '' });
                });
                await page.route(this.dataMatcher, async (route) => {
                    const request = route.request();
                    const url = new URL(request.url());
                    if (request.method() === 'POST' && url.pathname === '/action/update-tracking-consent.data') {
                        this.saves++;
                        this.events.emit('save');
                        await saveGate;
                        if (this.rejectSave) {
                            // Exercise the real action's unsuccessful response and native router encoding.
                            const form = new URLSearchParams(request.postData() ?? '');
                            form.set('trackingConsent', 'invalid-e2e-value');
                            await route.continue({ postData: form.toString() });
                        } else await route.continue();
                    } else if (request.method() === 'GET' && this.holdRevalidation) {
                        this.events.emit('revalidation');
                        await loaderGate;
                        await route.continue();
                    } else await route.continue();
                });
            }
        );
    }

    visitCampaign(): void {
        I.amOnPage(buildSitePath('/?utm_campaign=consent-e2e&gclid=consent-click'));
        I.waitForVisible(this.locators.banner, 30);
        I.waitForFunction(() => document.cookie.includes('dw_attribution='), 30);
    }

    navigateHome(): void {
        I.click(this.locators.home);
        I.waitForFunction(() => window.location.search === '', 15);
    }

    async choose(choice: 'accept' | 'decline'): Promise<void> {
        await I.usePlaywrightTo(
            `choose ${choice} while holding the actual consent request`,
            async ({ page }: { page: Page }) => {
                const banner = page.locator('[role="dialog"][aria-labelledby="tracking-consent-banner-title"]');
                await Promise.all([
                    once(this.events, 'save', { signal: AbortSignal.timeout(15000) }),
                    banner
                        .getByRole('button', { name: choice === 'accept' ? 'Accept' : 'Decline', exact: true })
                        .click(),
                ]);
            }
        );
    }

    async releaseAction(options: { reject?: boolean; holdRevalidation?: boolean } = {}): Promise<number> {
        this.rejectSave = options.reject ?? false;
        this.holdRevalidation = options.holdRevalidation ?? false;
        let status = 0;
        await I.usePlaywrightTo(
            'release consent action and observe its real HTTP result',
            async ({ page }: { page: Page }) => {
                const [response] = await Promise.all([
                    page.waitForResponse(
                        (res) =>
                            new URL(res.url()).pathname === '/action/update-tracking-consent.data' &&
                            res.request().method() === 'POST'
                    ),
                    this.holdRevalidation
                        ? once(this.events, 'revalidation', { signal: AbortSignal.timeout(15000) })
                        : undefined,
                    Promise.resolve().then(() => this.releaseSave?.()),
                ]);
                status = response.status();
            }
        );
        return status;
    }

    async releaseRevalidation(expectTracking: boolean): Promise<void> {
        await I.usePlaywrightTo(
            'release session revalidation after inspecting pending consent',
            async ({ page }: { page: Page }) => {
                await Promise.all([
                    page.waitForResponse(
                        (res) => new URL(res.url()).pathname.endsWith('.data') && res.request().method() === 'GET'
                    ),
                    expectTracking ? once(this.events, 'beacon', { signal: AbortSignal.timeout(15000) }) : undefined,
                    Promise.resolve().then(() => this.releaseLoader?.()),
                ]);
                this.holdRevalidation = false;
            }
        );
    }

    waitForRetryBanner(): void {
        I.waitForVisible(this.locators.banner, 15);
    }

    async restoreStaleAcceptedCookie(): Promise<void> {
        await I.usePlaywrightTo(
            'restore an older persisted Accepted preference without reloading',
            async ({ page }: { page: Page }) => {
                await page.context().addCookies([{ name: 'dw_dnt', value: '0', url: new URL(page.url()).origin }]);
            }
        );
    }

    async reload(expectTracking: boolean): Promise<void> {
        this.beacons = [];
        await I.usePlaywrightTo('reload using the persisted server consent', async ({ page }: { page: Page }) => {
            // Wait for the client bundle and hydration before exercising a router link.
            await Promise.all([
                expectTracking ? once(this.events, 'beacon', { signal: AbortSignal.timeout(15000) }) : undefined,
                page.reload({ waitUntil: 'networkidle' }),
            ]);
        });
    }

    /** A bounded negative-observation window after a real navigation, not a save-completion timer. */
    async observeNoTracking(): Promise<void> {
        await I.usePlaywrightTo('observe analytics after navigation has settled', async ({ page }: { page: Page }) => {
            await page.waitForTimeout(750);
        });
    }

    async snapshot(): Promise<ConsentSnapshot> {
        let snapshot!: ConsentSnapshot;
        await I.usePlaywrightTo(
            'read consent, campaign, document identity, and adapter output',
            async ({ page }: { page: Page }) => {
                const cookies = await page.context().cookies(page.url());
                const browser = await page.evaluate(() => {
                    const engagement = (window as ConfigWindow).__APP_CONFIG__?.engagement;
                    return {
                        document: performance.timeOrigin,
                        url: location.href,
                        analyticsEnabled: Boolean(
                            engagement?.analytics?.trackingConsent?.enabled &&
                                engagement.adapters?.einstein?.enabled &&
                                engagement.adapters.einstein.eventToggles?.view_page
                        ),
                    };
                });
                snapshot = {
                    ...browser,
                    attribution: cookies.find((cookie) => cookie.name === 'dw_attribution')?.value ?? null,
                    dnt: cookies.find((cookie) => cookie.name === 'dw_dnt')?.value ?? null,
                    beacons: this.beacons.length,
                    saves: this.saves,
                };
            }
        );
        return snapshot;
    }

    async cleanup(): Promise<void> {
        this.releaseSave?.();
        this.releaseLoader?.();
        this.holdRevalidation = false;
        await I.usePlaywrightTo('remove consent-specific route interceptions', async ({ page }: { page: Page }) => {
            await page.unroute(this.dataMatcher);
            await page.unroute(this.beaconMatcher);
        });
    }
}

export = new TrackingConsentPage();
