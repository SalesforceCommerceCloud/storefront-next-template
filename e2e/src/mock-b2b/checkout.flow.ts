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
import type { Page, Locator, Route, ConsoleMessage, Response, BrowserContext, Browser } from '@playwright/test';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { fixture, type MockReport, type MockScenario } from './fixtures';
import { buildSitePath } from '../utils/url-utils';

// Dedicated profile has only Playwright; keep its callback types independent of retail steps.d.ts.
const { I } = inject() as unknown as {
    I: {
        usePlaywrightTo: (
            description: string,
            callback: (context: { page: Page; browserContext: BrowserContext; browser: Browser }) => Promise<unknown>
        ) => Promise<void>;
    };
};

/** @env SFNEXT_MOCK_CONTROL_PORT Required test-owned loopback fixture port, e.g. `5189`. */
async function control<T = unknown>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(
        `http://127.0.0.1:${process.env.SFNEXT_MOCK_CONTROL_PORT}${path}`,
        body === undefined
            ? {}
            : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    );
    if (!response.ok) throw new Error('Fixture control failed');
    return response.json() as Promise<T>;
}
async function ready(button: Locator) {
    await button.waitFor();
    await button
        .page()
        .waitForFunction(
            (element) => element && Object.keys(element).some((key) => key.startsWith('__reactProps$')),
            await button.elementHandle()
        );
    await button
        .page()
        .waitForFunction(
            (element) => element instanceof HTMLButtonElement && !element.disabled,
            await button.elementHandle()
        );
}
async function saved(page: Page, text: string) {
    await page.getByText(text, { exact: true }).waitFor({ timeout: 20000 });
}

class B2BMockFlow {
    private errors: string[] = [];
    private loss: 'request' | 'response' | undefined;
    private lossInjected = false;
    private posts: string[] = [];
    private guestCookie: Awaited<ReturnType<BrowserContext['cookies']>>[number] | undefined;

    private async observe(page: Page, context: BrowserContext) {
        page.setDefaultTimeout(20000);
        page.setDefaultNavigationTimeout(30000);
        page.on('pageerror', (error: Error) => this.errors.push(error.message));
        page.on('console', (message: ConsoleMessage) => {
            if (message.type() !== 'error') return;
            const text = message.text();
            if (
                this.lossInjected &&
                /^Failed to load resource: net::ERR_FAILED$/.test(text) &&
                message.location().url === `${process.env.BASE_URL}/action/b2b-payment`
            )
                return;
            this.errors.push(text.slice(0, 800));
        });
        await context.exposeBinding('__mockPolicyViolation', (_source: unknown, directive: string) =>
            this.errors.push(`CSP: ${directive}`)
        );
        await context.addInitScript(() => {
            document.addEventListener('securitypolicyviolation', (event) => {
                void (
                    window as unknown as { __mockPolicyViolation: (directive: string) => Promise<void> }
                ).__mockPolicyViolation(event.effectiveDirective);
            });
        });
    }

    async begin(scenario: MockScenario) {
        this.errors = [];
        this.posts = [];
        this.loss = undefined;
        this.lossInjected = false;
        await control('/reset', { scenario });
        await I.usePlaywrightTo(
            'enter native checkout with an isolated fixture guest cart',
            async ({ page, browserContext }) => {
                const context = browserContext ?? page.context();
                await this.observe(page, context);
                await context.exposeBinding('__mockProviderConfirm', (_source: unknown, id: string, outcome: string) =>
                    control('/confirm', { id, outcome })
                );
                await context.route('**/*', async (route: Route) => {
                    const request = route.request();
                    const url = new URL(request.url());
                    if (url.origin !== new URL(process.env.BASE_URL ?? '').origin) {
                        this.errors.push(`Unexpected browser request: ${url.origin}${url.pathname}`);
                        return route.abort();
                    }
                    if (url.pathname === '/action/b2b-payment' && request.method() === 'POST') {
                        const intent = (request.postDataJSON() as { intent: string }).intent;
                        this.posts.push(intent);
                        if (intent === 'payment-finalize' && this.loss && !this.lossInjected) {
                            this.lossInjected = true;
                            if (this.loss === 'response') {
                                const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
                                await response.dispose();
                            }
                            return route.abort('failed');
                        }
                    }
                    return route.continue();
                });
                await page.goto(new URL(buildSitePath('/checkout'), process.env.BASE_URL).href, {
                    waitUntil: 'domcontentloaded',
                });
                const consent = page.getByRole('button', { name: 'Decline', exact: true });
                await consent.waitFor();
                await ready(consent);
                await Promise.all([
                    page.waitForResponse(
                        (response: Response) =>
                            new URL(response.url()).pathname.startsWith('/action/update-tracking-consent') &&
                            response.request().method() === 'POST'
                    ),
                    consent.click(),
                ]);
                await page.getByRole('dialog', { name: 'Tracking Consent' }).waitFor({ state: 'hidden' });
                await page.getByLabel('First name', { exact: true }).waitFor();
                await ready(page.getByRole('button', { name: 'Save contact information', exact: true }));
                // The first read issues the signed checkout binding; payment reviews use it on the next request.
                await page.reload({ waitUntil: 'domcontentloaded' });
                await ready(page.getByRole('button', { name: 'Pay and place order', exact: true }));
            }
        );
    }

    async saveContact() {
        await I.usePlaywrightTo('save native guest contact', async ({ page }) => {
            await page.getByLabel('First name', { exact: true }).fill('Grace');
            await ready(page.getByRole('button', { name: 'Save contact information', exact: true }));
            await page.getByRole('button', { name: 'Save contact information', exact: true }).click();
        });
    }
    async completeSaves() {
        await this.saveContact();
        await this.waitSaved();
        await I.usePlaywrightTo('save native address and delivery then reload readback', async ({ page }) => {
            await page.getByLabel('Street address', { exact: true }).fill('2 Market St');
            await ready(page.getByRole('button', { name: 'Save delivery address', exact: true }));
            await page.getByRole('button', { name: 'Save delivery address', exact: true }).click();
            await saved(page, 'Delivery address saved.');
            await page.getByRole('radio', { name: /Express delivery/ }).check();
            await ready(page.getByRole('button', { name: 'Save delivery method', exact: true }));
            await page.getByRole('button', { name: 'Save delivery method', exact: true }).click();
            await saved(page, 'Delivery method saved.');
            await page.reload({ waitUntil: 'domcontentloaded' });
            await ready(page.getByRole('button', { name: 'Pay and place order', exact: true }));
        });
    }
    async waitSaved() {
        await I.usePlaywrightTo('wait for authoritative contact confirmation', async ({ page }) =>
            saved(page, 'Contact information saved.')
        );
    }
    async pendingState() {
        let result = { busy: false, draft: '', paymentBlocked: false, addressBusy: true, deliveryBusy: true };
        await I.usePlaywrightTo('observe section-local asynchronous confirmation', async ({ page }) => {
            await page.getByText('Your update was accepted. Finishing your checkout…', { exact: true }).waitFor();
            result = {
                busy: await page.getByRole('button', { name: 'Confirming…', exact: true }).isDisabled(),
                addressBusy:
                    (await page.locator('form[data-checkout-form^="address-"]').getAttribute('aria-busy')) === 'true',
                deliveryBusy:
                    (await page.locator('form[data-checkout-form^="delivery-"]').getAttribute('aria-busy')) === 'true',
                draft: await page.getByLabel('First name', { exact: true }).inputValue(),
                paymentBlocked: await page
                    .getByRole('button', { name: 'Pay and place order', exact: true })
                    .isDisabled(),
            };
        });
        return result;
    }
    async release() {
        await control('/release', {});
    }
    async feedback(kind: 'rejection' | 'mismatch') {
        let result = { message: '', draft: '', paymentBlocked: false, editable: false };
        await I.usePlaywrightTo('read rejected or mismatched persisted-field feedback', async ({ page }) => {
            const alert = page
                .getByRole(kind === 'rejection' ? 'alert' : 'status')
                .filter({ hasText: kind === 'rejection' ? /Enter a valid phone/ : /saved details don’t match/ })
                .first();
            await alert.waitFor();
            result = {
                message: await alert.innerText(),
                draft: await page.getByLabel('First name', { exact: true }).inputValue(),
                paymentBlocked: await page
                    .getByRole('button', { name: 'Pay and place order', exact: true })
                    .isDisabled(),
                editable: await page.getByLabel('First name', { exact: true }).isEnabled(),
            };
        });
        return result;
    }
    async readback() {
        let result = { name: '', street: '', express: false, ready: false };
        await I.usePlaywrightTo('read persisted checkout fields and payment readiness', async ({ page }) => {
            result = {
                name: await page.getByLabel('First name', { exact: true }).inputValue(),
                street: await page.getByLabel('Street address', { exact: true }).inputValue(),
                express: await page.getByRole('radio', { name: /Express delivery/ }).isChecked(),
                ready: await page.getByRole('button', { name: 'Pay and place order', exact: true }).isEnabled(),
            };
        });
        return result;
    }
    async reload() {
        await I.usePlaywrightTo('reload the real checkout document', async ({ page }) => {
            await page.reload({ waitUntil: 'domcontentloaded' });
            if (new URL(page.url()).pathname.includes('/order-confirmation/')) {
                await page.getByRole('heading', { name: 'Thank you for your purchase!' }).waitFor();
                return;
            }
            const button = page.getByRole('button', { name: 'Pay and place order', exact: true });
            if (await button.count()) await ready(button);
            else await ready(page.getByRole('button', { name: 'Check payment status', exact: true }));
        });
    }
    async nativeSession() {
        let valid = false;
        await I.usePlaywrightTo('verify application-issued native guest and checkout cookies', async ({ page }) => {
            const cookies = await page.context().cookies();
            valid = ['b2b-at', 'b2b-guest-commerce', 'b2b-commerce'].every((name) =>
                cookies.some(
                    (cookie: { name: string; httpOnly: boolean }) =>
                        cookie.name.replace(/^__Host-/, '') === name && cookie.httpOnly
                )
            );
        });
        return valid;
    }
    async pay(options: { double?: boolean; decline?: boolean; loss?: 'request' | 'response' } = {}) {
        this.loss = options.loss;
        await I.usePlaywrightTo('confirm through the test payment SDK and real intent callback', async ({ page }) => {
            await page.getByLabel('Mock card outcome').fill(options.decline ? 'decline' : 'success');
            const button = page.getByRole('button', { name: 'Pay and place order', exact: true });
            await ready(button);
            if (options.double)
                await button.evaluate((element: HTMLButtonElement) => {
                    element.click();
                    element.click();
                });
            else await button.click();
            if (options.decline)
                await page.getByRole('alert').filter({ hasText: 'Payment was not completed.' }).waitFor();
            if (options.loss) await page.getByRole('button', { name: 'Check payment status', exact: true }).waitFor();
        });
    }
    async recoverRequestLoss() {
        let blocked = false;
        await I.usePlaywrightTo(
            'reload accepted provider payment then explicitly recover native order',
            async ({ page }) => {
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.getByText(/Check payment status to continue this native checkout/).waitFor();
                blocked = await page.getByRole('button', { name: 'Pay and place order', exact: true }).isDisabled();
                const button = page.getByRole('button', { name: 'Check payment status', exact: true });
                await ready(button);
                await button.click();
            }
        );
        return blocked;
    }
    async confirmation(reload = false) {
        let result = { reference: '', total: '', confirmed: false };
        await I.usePlaywrightTo('verify authoritative native order confirmation', async ({ page }) => {
            if (reload) await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForURL('**/order-confirmation/**');
            await page.getByRole('heading', { name: 'Thank you for your purchase!' }).waitFor();
            const section = page.locator('[data-section="order-confirmation"]');
            result = {
                reference: new URL(page.url()).pathname.split('/').at(-1) ?? '',
                total: await section
                    .locator('dt')
                    .filter({ hasText: /^Total$/ })
                    .locator('..')
                    .innerText(),
                confirmed: await section
                    .getByText(/Solar Panel/)
                    .first()
                    .isVisible(),
            };
        });
        return result;
    }
    async visitorDenied() {
        let denied = false;
        await I.usePlaywrightTo('open completed order as an independent visitor', async ({ page, browser }) => {
            const mobile = process.env.PLAYWRIGHT_MOBILE === 'true';
            const context = await browser.newContext({
                viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
                isMobile: mobile,
                hasTouch: mobile,
            });
            try {
                const other = await context.newPage();
                await this.observe(other, context);
                await context.route('**/*', async (route: Route) => {
                    if (new URL(route.request().url()).origin !== new URL(process.env.BASE_URL ?? '').origin) {
                        this.errors.push('Independent visitor made an external browser request');
                        return route.abort();
                    }
                    return route.continue();
                });
                await other.goto(page.url(), { waitUntil: 'domcontentloaded' });
                await other.getByText("Oops! This page isn't available.", { exact: true }).waitFor();
                const text = await other.locator('main').innerText();
                denied =
                    !text.includes('Solar Panel') && !text.includes(fixture.contact.email) && !text.includes('275.00');
            } finally {
                await context.close();
            }
        });
        return denied;
    }
    /** Keep the guest commerce cookie as it is now, to replay it later like a request that was in flight. */
    async keepGuestCookie() {
        await I.usePlaywrightTo('keep the guest commerce cookie that holds the cart session', async ({ page }) => {
            this.guestCookie = (await page.context().cookies()).find((cookie) =>
                cookie.name.endsWith('b2b-guest-commerce')
            );
        });
        return !!this.guestCookie;
    }
    async restoreGuestCookie() {
        await I.usePlaywrightTo('restore the guest commerce cookie from before the order', async ({ page }) => {
            if (this.guestCookie) await page.context().addCookies([{ ...this.guestCookie, expires: -1 }]);
        });
    }
    async nextCart() {
        const result = {
            empty: false,
            emptyStatus: 0,
            addStatus: 0,
            addMessage: '',
            cartStatus: 0,
            item: false,
            confirmation: false,
        };
        await I.usePlaywrightTo('start another cart in the same guest session after the order', async ({ page }) => {
            const confirmation = page.url();
            const cartUrl = new URL(buildSitePath('/cart'), process.env.BASE_URL).href;
            const empty = await page.goto(cartUrl, { waitUntil: 'domcontentloaded' });
            await page.getByRole('heading', { name: 'Your cart' }).waitFor();
            await page.getByText('Your cart is empty.').waitFor();
            result.emptyStatus = empty?.status() ?? 0;
            result.empty = true;
            // The mock catalog has no product page, so submit the cart action its Add to cart posts.
            const added = await page.evaluate(async (url: string) => {
                const form = new FormData();
                form.set('intent', 'add');
                form.set('productId', 'mock-product');
                form.set('quantity', '1');
                const response = await fetch(url, { method: 'POST', body: form });
                return { status: response.status, body: await response.text() };
            }, `${cartUrl}.data`);
            result.addStatus = added.status;
            result.addMessage = added.body.includes('Your cart has been updated.') ? 'Your cart has been updated.' : '';
            const cart = await page.goto(cartUrl, { waitUntil: 'domcontentloaded' });
            result.cartStatus = cart?.status() ?? 0;
            result.item = await page
                .locator('[data-section="cart"]')
                .getByText(/Solar Panel/)
                .first()
                .isVisible();
            await page.goto(confirmation, { waitUntil: 'domcontentloaded' });
            await page.getByRole('heading', { name: 'Thank you for your purchase!' }).waitFor();
            result.confirmation = new URL(page.url()).pathname.includes(`/order-confirmation/${fixture.reference}`);
        });
        return result;
    }
    async report() {
        const report = await control<MockReport>('/report');
        return { ...report, errors: [...this.errors], posts: [...this.posts], lossInjected: this.lossInjected };
    }
    async finish() {
        const report = await this.report();
        const prefix = `${Date.now()}-${report.scenario}-${process.env.PLAYWRIGHT_MOBILE === 'true' ? 'mobile' : 'desktop'}`;
        await writeFile(
            resolve(process.env.SFNEXT_MOCK_OUTPUT ?? 'output', `${prefix}.json`),
            JSON.stringify(report, null, 2)
        );
        await I.usePlaywrightTo('save a masked synthetic-checkout screenshot', async ({ page }) => {
            await page.screenshot({
                path: resolve(process.env.SFNEXT_MOCK_OUTPUT ?? 'output', `${prefix}.png`),
                fullPage: true,
                mask: [page.locator('[aria-label="Secure card payment"]')],
            });
        });
    }
}
export = new B2BMockFlow();
