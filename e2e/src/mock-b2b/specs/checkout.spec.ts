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
import type flow from '../checkout.flow';
import { fixture } from '../fixtures';
const { b2bMockFlow } = inject() as unknown as { b2bMockFlow: typeof flow };
Feature('Mock B2B native checkout').tag('@mock-b2b');

After(async () => {
    const report = await b2bMockFlow.report();
    await b2bMockFlow.finish();
    expect(report.failures, 'upstream contract failures').to.deep.equal([]);
    expect(report.errors, 'unexpected browser errors or CSP violations').to.deep.equal([]);
});

Scenario('Contact address and delivery saves use authoritative readback', async () => {
    await b2bMockFlow.begin('saves');
    await b2bMockFlow.completeSaves();
    expect(await b2bMockFlow.readback()).to.deep.equal({
        name: 'Grace',
        street: '2 Market St',
        express: true,
        ready: true,
    });
    const report = await b2bMockFlow.report();
    expect(
        report.observations
            .filter((entry) => ['contact', 'address', 'delivery'].includes(entry.operation))
            .map((entry) => entry.operation)
    ).to.deep.equal(['contact', 'address', 'delivery']);
    expect(await b2bMockFlow.nativeSession(), 'real application issues HttpOnly native purchasing cookies').to.be.true;
}).tag('@saves');

Scenario('Asynchronous contact save stays section local and blocks payment', async () => {
    await b2bMockFlow.begin('async');
    await b2bMockFlow.saveContact();
    expect(await b2bMockFlow.pendingState()).to.deep.equal({
        busy: true,
        draft: 'Grace',
        paymentBlocked: true,
        addressBusy: false,
        deliveryBusy: false,
    });
    expect((await b2bMockFlow.report()).pending).to.be.true;
    await b2bMockFlow.release();
    await b2bMockFlow.waitSaved();
    expect((await b2bMockFlow.readback()).ready).to.be.true;
}).tag('@saves');

Scenario('Accepted save with lost upstream acknowledgement recovers without replay', async () => {
    await b2bMockFlow.begin('lost-ack');
    await b2bMockFlow.saveContact();
    await b2bMockFlow.waitSaved();
    expect((await b2bMockFlow.readback()).name).to.equal('Grace');
    const report = await b2bMockFlow.report();
    expect(report.observations.filter((entry) => entry.operation === 'contact')).to.have.length(1);
    expect(report.observations.filter((entry) => entry.operation === 'checkout-read').length).to.be.greaterThan(2);
}).tag('@saves');

Scenario('Definitive validation rejection retains an editable draft', async () => {
    await b2bMockFlow.begin('rejection');
    await b2bMockFlow.saveContact();
    const result = await b2bMockFlow.feedback('rejection');
    expect(result.draft).to.equal('Grace');
    expect(result.editable).to.be.true;
    expect(result.message).to.include('Enter a valid phone');
    expect(
        (await b2bMockFlow.report()).observations
            .filter((entry) => entry.operation === 'contact')
            .map((entry) => entry.accepted)
    ).to.deep.equal([false]);
    await b2bMockFlow.reload();
    expect((await b2bMockFlow.readback()).name).to.equal('Guest');
}).tag('@saves');

Scenario('Persisted contact mismatch preserves draft and blocks payment', async () => {
    await b2bMockFlow.begin('mismatch');
    await b2bMockFlow.saveContact();
    const result = await b2bMockFlow.feedback('mismatch');
    expect(result.draft).to.equal('Grace');
    expect(result.paymentBlocked).to.be.true;
    await b2bMockFlow.reload();
    expect((await b2bMockFlow.readback()).name).to.equal('Guest');
}).tag('@saves');

Scenario('Reload preserves native guest contact address and delivery selection', async () => {
    await b2bMockFlow.begin('reload');
    await b2bMockFlow.completeSaves();
    await b2bMockFlow.reload();
    expect(await b2bMockFlow.readback()).to.deep.equal({
        name: 'Grace',
        street: '2 Market St',
        express: true,
        ready: true,
    });
}).tag('@saves');

for (const scenario of ['purchase', 'duplicate', 'decline', 'request-loss', 'response-loss', 'visitor'] as const) {
    Scenario(`Native purchasing recovery: ${scenario}`, async () => {
        await b2bMockFlow.begin(scenario);
        if (scenario === 'decline') {
            await b2bMockFlow.pay({ decline: true });
            await b2bMockFlow.reload();
        }
        await b2bMockFlow.pay({
            double: scenario === 'duplicate',
            ...(scenario === 'request-loss'
                ? { loss: 'request' as const }
                : scenario === 'response-loss'
                  ? { loss: 'response' as const }
                  : {}),
        });
        if (scenario === 'request-loss' || scenario === 'response-loss') {
            const before = await b2bMockFlow.report();
            const count = scenario === 'request-loss' ? 0 : 1;
            expect(before.observations.filter((entry) => entry.operation === 'association')).to.have.length(count);
            expect(before.observations.filter((entry) => entry.operation === 'order')).to.have.length(count);
        }
        if (scenario === 'request-loss') expect(await b2bMockFlow.recoverRequestLoss()).to.be.true;
        if (scenario === 'response-loss') await b2bMockFlow.reload();
        const order = await b2bMockFlow.confirmation();
        expect(order.reference).to.equal(fixture.reference);
        expect(order.total).to.include('$275.00');
        expect(order.confirmed).to.be.true;
        const beforeReload = (await b2bMockFlow.report()).observations.filter(
            (entry) => entry.operation === 'lookup'
        ).length;
        expect(await b2bMockFlow.confirmation(true)).to.deep.equal(order);
        expect(
            (await b2bMockFlow.report()).observations.filter((entry) => entry.operation === 'lookup').length
        ).to.be.greaterThan(beforeReload);
        if (scenario === 'visitor') expect(await b2bMockFlow.visitorDenied()).to.be.true;
        const report = await b2bMockFlow.report();
        for (const operation of ['intent', 'association', 'order'])
            expect(
                report.observations.filter((entry) => entry.operation === operation),
                operation
            ).to.have.length(1);
        const confirmations = report.observations.filter((entry) => entry.operation === 'confirm');
        expect(confirmations).to.have.length(scenario === 'decline' ? 2 : 1);
        expect(new Set(confirmations.map((entry) => entry.identity)).size).to.equal(1);
        expect(report.observations.find((entry) => entry.operation === 'association')?.identity).to.equal(
            confirmations[0].identity
        );
        expect(report.posts.filter((intent) => intent === 'payment-finalize')).to.have.length(1);
        if (scenario.includes('loss')) expect(report.lossInjected).to.be.true;
        if (scenario === 'request-loss')
            expect(report.posts.filter((intent) => intent === 'payment-status')).to.have.length(1);
    }).tag('@purchasing');
}
for (const scenario of ['next-cart', 'next-cart-stale'] as const) {
    Scenario(`After an order, the same guest starts a new cart: ${scenario}`, async () => {
        await b2bMockFlow.begin(scenario);
        // A request in flight during placement can return the purchased cart's session after the handoff.
        if (scenario === 'next-cart-stale') expect(await b2bMockFlow.keepGuestCookie()).to.be.true;
        await b2bMockFlow.pay();
        expect((await b2bMockFlow.confirmation()).confirmed).to.be.true;
        if (scenario === 'next-cart-stale') await b2bMockFlow.restoreGuestCookie();
        expect(await b2bMockFlow.nextCart()).to.deep.equal({
            empty: true,
            emptyStatus: 200,
            addStatus: 200,
            addMessage: 'Your cart has been updated.',
            cartStatus: 200,
            item: true,
            confirmation: true,
        });
        const report = await b2bMockFlow.report();
        const cart = report.observations.filter((entry) => entry.operation.startsWith('cart-'));
        // Only the replayed session is rejected, once; the retry and later requests omit it.
        expect(cart.filter((entry) => !entry.accepted)).to.have.length(scenario === 'next-cart-stale' ? 1 : 0);
        expect(cart.filter((entry) => entry.operation === 'cart-add' && entry.accepted)).to.have.length(1);
        expect(report.observations.filter((entry) => entry.operation === 'order')).to.have.length(1);
    }).tag('@purchasing');
}
export {};
