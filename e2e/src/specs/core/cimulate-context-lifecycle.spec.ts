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
import { CIMULATE_E2E_CONFIG, installCimulateStubHooks } from '../../utils/cimulate-stub';
import { isRealCiEnv } from '../../utils/env';

Feature('Cimulate Shopper Agent - Storefront Context Lifecycle').tag('@cimulate');
const { storefrontPage, cimulatePage } = inject();
const baseUrl = process.env.BASE_URL || 'http://localhost:5173';
const CimulateScenario =
    !isRealCiEnv(process.env.CI) && new URL(baseUrl).hostname === 'localhost' ? Scenario : Scenario.skip;

installCimulateStubHooks();

Before(async () => {
    await storefrontPage.clearCookies();
    storefrontPage.navigate();
    await cimulatePage.getContextSession();
    await cimulatePage.clearConversationState();
    cimulatePage.reload();
    await storefrontPage.handleTrackingConsent();
});

CimulateScenario('A closed lazy widget does not create or link a conversation', async () => {
    const state = await cimulatePage.getSettledFakeState(0);
    expect(state.injectCalls).to.equal(1);
    expect(state.currentConversationId).to.equal(undefined);
    expect(state.creationRoutingAttributes).to.deep.equal([]);
    expect(state.authLinkKeyCalls).to.equal(0);
    expect(state.completedTokenBridgeCalls).to.equal(0);
});

CimulateScenario(
    'Opening uses provider values and an in-place currency change creates a new conversation',
    async () => {
        const initial = await cimulatePage.getContextOptions();
        await cimulatePage.openWidget();
        const first = await cimulatePage.getSettledConversation();
        expect(first.creationRoutingAttributes[0]).to.include({
            SiteId: initial.context.siteId,
            Locale: initial.context.localeId,
            Currency: initial.context.currency,
            Language: initial.context.localeId.replace(/-/g, '_'),
            DomainUrl: new URL(baseUrl).origin,
            OrganizationId: CIMULATE_E2E_CONFIG.salesforceOrgId,
            isCartMgmtSupported: 'false',
        });
        await cimulatePage.sendFakeMessage('before currency change');
        const currency = initial.currencies.find((candidate) => candidate !== initial.context.currency);
        expect(currency, 'site supports another selectable currency').to.be.a('string');
        cimulatePage.selectCurrency(String(currency));
        const next = await cimulatePage.getSettledConversation(first.currentConversationId, first.authLinkKeyCalls + 1);
        const current = await cimulatePage.getContextSession();
        await cimulatePage.sendFakeMessage('after currency change');
        const final = await cimulatePage.getFakeState();

        expect(current.context.currency).to.equal(currency);
        expect(next.injectCalls, 'currency changes reuse the injected SDK').to.equal(1);
        expect(next.resetConversationCalls).to.be.greaterThan(0);
        expect(next.currentConversationId).not.to.equal(first.currentConversationId);
        expect(next.createdConversations[next.createdConversations.length - 1].routingAttributes).to.include({
            SiteId: current.context.siteId,
            Locale: current.context.localeId,
            Currency: currency,
            Language: current.context.localeId.replace(/-/g, '_'),
            DomainUrl: new URL(baseUrl).origin,
            OrganizationId: CIMULATE_E2E_CONFIG.salesforceOrgId,
            isCartMgmtSupported: 'false',
        });
        expect(final.sentMessages).to.deep.equal([
            { conversationId: first.currentConversationId, message: 'before currency change' },
            { conversationId: next.currentConversationId, message: 'after currency change' },
        ]);
    }
);

CimulateScenario('A locale hard navigation starts a conversation with the new canonical locale', async () => {
    const options = await cimulatePage.getContextOptions();
    await cimulatePage.openWidget();
    const first = await cimulatePage.getSettledConversation();
    const locale = options.locales.find((candidate) => candidate !== options.selectedLocale);
    expect(locale, 'site supports another selectable locale').to.be.a('string');

    await cimulatePage.selectLocale(String(locale));
    await cimulatePage.openWidget();
    const next = await cimulatePage.getSettledConversation(first.currentConversationId);
    const current = await cimulatePage.getContextSession();

    expect(current.context.localeId).to.equal(locale);
    expect(next.currentConversationId).not.to.equal(first.currentConversationId);
    const created = await cimulatePage.getCreatedConversation(next.currentConversationId);
    expect(created, 'prechat was captured when this conversation was created').not.to.equal(undefined);
    expect(created?.routingAttributes).to.include({
        SiteId: current.context.siteId,
        Locale: current.context.localeId,
        Currency: current.context.currency,
        Language: current.context.localeId.replace(/-/g, '_'),
        DomainUrl: new URL(baseUrl).origin,
        OrganizationId: CIMULATE_E2E_CONFIG.salesforceOrgId,
        isCartMgmtSupported: 'false',
    });
});

CimulateScenario('A configured site hard navigation starts a conversation for the new canonical site', async () => {
    const options = await cimulatePage.getContextOptions();
    await cimulatePage.openWidget();
    const first = await cimulatePage.getSettledConversation();
    const siteId = options.siteIds.find((candidate) => candidate !== options.context.siteId);
    expect(siteId, 'runtime config exposes another supported site').to.be.a('string');

    await cimulatePage.navigateToSite(String(siteId));
    await cimulatePage.openWidget();
    const next = await cimulatePage.getSettledConversation(first.currentConversationId);
    const current = await cimulatePage.getContextSession();

    expect(current.context.siteId).to.equal(siteId);
    expect(next.currentConversationId).not.to.equal(first.currentConversationId);
    expect(next.creationRoutingAttributes[0]).to.include({
        SiteId: current.context.siteId,
        Locale: current.context.localeId,
        Currency: current.context.currency,
        Language: current.context.localeId.replace(/-/g, '_'),
        DomainUrl: new URL(baseUrl).origin,
        OrganizationId: CIMULATE_E2E_CONFIG.salesforceOrgId,
        isCartMgmtSupported: 'false',
    });
});

CimulateScenario(
    'Refreshing the same context resumes only after engagement with the matching conversation ID',
    async () => {
        await cimulatePage.openWidget();
        const first = await cimulatePage.getSettledFakeState(1);
        const before = await cimulatePage.getContextSession();
        expect(before.conversation?.id).to.equal(first.currentConversationId);

        cimulatePage.reload();
        const closed = await cimulatePage.getSettledFakeState(0);
        expect(closed.currentConversationId).to.equal(undefined);
        await cimulatePage.openWidget();
        const resumed = await cimulatePage.getSettledFakeState(1);
        const after = await cimulatePage.getContextSession();

        expect(after.context).to.deep.equal(before.context);
        expect(after.revision).to.equal(before.revision);
        expect(resumed.currentConversationId).to.equal(first.currentConversationId);
        expect(resumed.creationRoutingAttributes, 'resume skips prechat and creation').to.deep.equal([]);
    }
);

export {};
