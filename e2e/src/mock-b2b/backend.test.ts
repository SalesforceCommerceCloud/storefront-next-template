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
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMockBackend } from './backend';
import { fixture } from './fixtures';

const backend = createMockBackend();
beforeEach(() => {
    backend.reset('saves');
    backend.server.listen({ onUnhandledRequest: 'error' });
});
afterEach(() => backend.server.close());

function request(path: string, visitor = 'visitor-one', body?: unknown) {
    return fetch(
        `${fixture.origin}/services/data/v63.0/commerce/webstores/${fixture.store}${path}?asGuest=true&currencyIsoCode=USD`,
        {
            method: body ? 'PATCH' : 'GET',
            headers: {
                Authorization: 'Bearer mock-access',
                Cookie: `guest_uuid_essential_${fixture.site}=${visitor}`,
                'Content-Type': 'application/json',
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        }
    );
}

it('fails unknown requests without reaching a real upstream', async () => {
    const response = await fetch('https://unmatched.mock.test/no-fixture');
    expect(response.status).toBe(500);
    expect(backend.report().failures).toHaveLength(1);
});

it('serves storefront navigation without requiring a purchasing session', async () => {
    const response = await fetch(
        `${fixture.origin}/services/data/v63.0/commerce/webstores/${fixture.store}/category-menu-items`,
        { headers: { Authorization: 'Bearer mock-access' } }
    );
    expect(await response.json()).toEqual({ menuItems: [] });
    expect(backend.report().failures).toEqual([]);
    expect(backend.report().observations).toEqual([]);
});

it('serves org address metadata without cart cookies or webstore query defaults', async () => {
    const response = await fetch(`${fixture.origin}/services/data/v63.0/connect/i18n/statecountry?locale=en_GB`, {
        headers: { Authorization: 'Bearer mock-access' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
        addressCountries: [
            { isoCode: 'US', states: [{ isoCode: 'CA' }, { isoCode: 'NY' }] },
            { isoCode: 'GB', states: [] },
        ],
    });
    expect(backend.report().failures).toEqual([]);
    expect(backend.report().observations).toEqual([]);
});

it('rejects wrong native mutation payloads before updating state', async () => {
    const response = await request(`/checkouts/${fixture.checkout}`, 'visitor-one', {
        contactInfo: { ...fixture.contact, email: 'wrong@example.com' },
    });
    expect(response.status).toBe(500);
    expect(backend.report().observations.filter((entry) => entry.operation === 'contact')).toEqual([]);
    expect((await (await request('/checkouts/active')).json()).contactInfo).toEqual(fixture.contact);
});

it('retains accepted state when acknowledgement is lost and isolates visitors', async () => {
    backend.reset('lost-ack');
    await expect(
        request(`/checkouts/${fixture.checkout}`, 'visitor-one', {
            contactInfo: { ...fixture.contact, firstName: 'Grace' },
        })
    ).rejects.toThrow();
    expect((await (await request('/checkouts/active')).json()).contactInfo.firstName).toBe('Grace');
    expect((await (await request('/checkouts/active', 'visitor-two')).json()).contactInfo.firstName).toBe('Guest');
    expect(backend.report().observations.filter((entry) => entry.operation === 'contact')).toHaveLength(1);
    backend.reset('saves');
    expect((await (await request('/checkouts/active')).json()).contactInfo.firstName).toBe('Guest');
});

it('repeated and concurrent status reads do not finish calculation', async () => {
    backend.reset('async');
    expect(
        (
            await request(`/checkouts/${fixture.checkout}`, 'visitor-one', {
                contactInfo: { ...fixture.contact, firstName: 'Grace' },
            })
        ).status
    ).toBe(202);
    const reads = await Promise.all(Array.from({ length: 12 }, () => request('/checkouts/active')));
    expect(reads.map((response) => response.status)).toEqual(Array(12).fill(202));
    backend.release();
    expect((await request('/checkouts/active')).status).toBe(200);
});

it('requires native guest authority and cannot confirm an unissued intent', async () => {
    const response = await fetch(
        `${fixture.origin}/services/data/v63.0/commerce/webstores/${fixture.store}/checkouts/active`,
        { headers: { Authorization: 'Bearer mock-access' } }
    );
    expect(response.status).toBe(500);
    expect(() => backend.confirm('pi_unissued', 'success')).toThrow();
    expect(backend.report().observations).toEqual([]);
});

it('authorizes order verification without requiring an editable guest cart session', async () => {
    const response = await fetch(
        `${fixture.origin}/services/data/v63.0/commerce/webstores/${fixture.store}/order-summaries/actions/authorize`,
        {
            method: 'POST',
            headers: { Authorization: 'Bearer mock-access', 'Content-Type': 'application/json' },
            body: JSON.stringify({
                orderSummaryRefNumber: fixture.reference,
                email: fixture.contact.email,
                phoneNumber: fixture.contact.phoneNumber,
            }),
        }
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual([{ errorCode: 'GUEST_INSUFFICIENT_ACCESS' }]);
    expect(backend.report().failures).toEqual([]);
    expect(backend.report().visitors).toBe(0);
});
