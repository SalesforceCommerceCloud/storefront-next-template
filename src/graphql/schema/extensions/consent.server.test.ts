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
/** Consent extension: marketing consent subscriptions and their updates, over HTTP with SCAPI stubbed. */
import { asApiClients, createRouterContext } from '@/graphql/__fixtures__/harness';
import { describe, expect, test, vi } from 'vitest';
import { ApiError } from '@/scapi';
import { createGraphqlServer } from '@/graphql/graphql.server';

const SUBSCRIPTION = {
    subscriptionId: 'news',
    channels: ['email', 'sms'],
    consentStatus: [{ channel: 'email', contactPointValue: 'a@example.com', status: 'opt_in' }],
    title: 'Newsletter',
    consentType: 'marketing',
    consentRequired: false,
    defaultStatus: 'opt_out',
};
const SAME_ORIGIN = { origin: 'http://localhost' };

function setup() {
    const clients = {
        shopperConsents: {
            getSubscriptions: vi.fn((_: unknown) => Promise.resolve({ data: { data: [SUBSCRIPTION] } as unknown })),
            updateSubscriptions: vi.fn((_: unknown) =>
                Promise.resolve({
                    data: {
                        results: [
                            {
                                subscriptionId: 'news',
                                channel: 'email',
                                contactPointValue: 'a@example.com',
                                status: 'opt_in',
                                success: true,
                            },
                        ] as unknown[],
                    } as unknown,
                })
            ),
        },
    };
    const yoga = createGraphqlServer({
        createClients: () => asApiClients(clients),
    });
    return { clients, yoga };
}

type Setup = ReturnType<typeof setup>;
type Body = { data?: Record<string, unknown> | null; errors?: { message: string; extensions?: { code?: string } }[] };

async function send({ yoga }: Setup, source: string, headers: Record<string, string> = SAME_ORIGIN) {
    const response = await yoga.fetch(
        'http://localhost/en-US/api/graphql',
        {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ query: source }),
        },
        { routerContext: createRouterContext() }
    );
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as Body };
}

const rejection = (message: string) => vi.fn(() => Promise.reject(new Error(message)));
const code = (body: Body) => body.errors?.[0]?.extensions?.code;

describe('Query.consentSubscriptions', () => {
    test('returns subscriptions with enum-cased channels and statuses', async () => {
        const s = setup();

        const { body } = await send(
            s,
            '{ consentSubscriptions { subscriptionId channels title consentType consentRequired defaultStatus consentStatus { channel contactPointValue status } } }'
        );

        expect(body.errors).toBeUndefined();
        expect(body.data?.consentSubscriptions).toEqual([
            {
                subscriptionId: 'news',
                channels: ['EMAIL', 'SMS'],
                title: 'Newsletter',
                consentType: 'marketing',
                consentRequired: false,
                defaultStatus: 'OPT_OUT',
                consentStatus: [{ channel: 'EMAIL', contactPointValue: 'a@example.com', status: 'OPT_IN' }],
            },
        ]);
        expect(s.clients.shopperConsents.getSubscriptions).toHaveBeenCalledWith({
            params: { query: { expand: ['consentStatus'] } },
        });
    });

    test('is an empty list when SCAPI returns no data and a missing status list is null', async () => {
        const s = setup();
        s.clients.shopperConsents.getSubscriptions.mockResolvedValueOnce({ data: undefined });
        expect((await send(s, '{ consentSubscriptions { subscriptionId } }')).body.data).toEqual({
            consentSubscriptions: [],
        });

        s.clients.shopperConsents.getSubscriptions.mockResolvedValueOnce({
            data: { data: [{ ...SUBSCRIPTION, consentStatus: undefined }] },
        });
        expect(
            (await send(s, '{ consentSubscriptions { consentStatus { status } } }')).body.data?.consentSubscriptions
        ).toEqual([{ consentStatus: null }]);
    });

    test('is null with a masked error when consent fails unexpectedly', async () => {
        const s = setup();
        s.clients.shopperConsents.getSubscriptions = rejection('upstream secret');

        const { body, text } = await send(s, '{ consentSubscriptions { subscriptionId } }');

        expect(body.data).toEqual({ consentSubscriptions: null });
        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain('upstream secret');
    });

    test('is null with a coded error when SCAPI refuses the session', async () => {
        const s = setup();
        s.clients.shopperConsents.getSubscriptions = vi.fn(() =>
            Promise.reject(
                new ApiError({
                    status: 403,
                    statusText: 'Forbidden',
                    headers: new Headers(),
                    body: { detail: 'Missing scope' } as never,
                    rawBody: '',
                    url: 'https://scapi.example/consents',
                    method: 'GET',
                })
            )
        );

        const { body } = await send(s, '{ consentSubscriptions { subscriptionId } }');

        expect(body.data).toEqual({ consentSubscriptions: null });
        expect(code(body)).toBe('FORBIDDEN');
    });
});

describe('Mutation.updateMarketingConsent', () => {
    const subscribe = (updates: string) =>
        `mutation { updateMarketingConsent(input: { subscriptions: [${updates}] }) { subscriptionId channel contactPointValue status success error { code message } } }`;
    const update = (extra = '') =>
        `{ subscriptionId: " news ", channel: EMAIL, contactPointValue: " a@example.com ", status: OPT_IN${extra} }`;

    test('forwards trimmed updates with SCAPI-cased enums and returns one result per update', async () => {
        const s = setup();

        const { body } = await send(s, subscribe(update()));

        expect(body.errors).toBeUndefined();
        expect(body.data?.updateMarketingConsent).toEqual([
            {
                subscriptionId: 'news',
                channel: 'EMAIL',
                contactPointValue: 'a@example.com',
                status: 'OPT_IN',
                success: true,
                error: null,
            },
        ]);
        expect(s.clients.shopperConsents.updateSubscriptions).toHaveBeenCalledWith({
            params: {},
            body: {
                subscriptions: [
                    { subscriptionId: 'news', contactPointValue: 'a@example.com', channel: 'email', status: 'opt_in' },
                ],
            },
        });
    });

    test('reports a partial failure through the result, not a GraphQL error', async () => {
        const s = setup();
        s.clients.shopperConsents.updateSubscriptions.mockResolvedValueOnce({
            data: {
                results: [
                    {
                        subscriptionId: 'sms',
                        channel: 'sms',
                        contactPointValue: '555',
                        status: 'opt_out',
                        success: false,
                        error: { code: 'INVALID', message: 'bad number' },
                    },
                ],
            },
        });

        const { body } = await send(s, subscribe(update()));

        expect(body.errors).toBeUndefined();
        expect(body.data?.updateMarketingConsent).toMatchObject([
            { channel: 'SMS', status: 'OPT_OUT', success: false, error: { code: 'INVALID', message: 'bad number' } },
        ]);
    });

    test('is an empty list when SCAPI returns no results', async () => {
        const s = setup();
        s.clients.shopperConsents.updateSubscriptions.mockResolvedValueOnce({ data: undefined });

        expect((await send(s, subscribe(update()))).body.data).toEqual({ updateMarketingConsent: [] });
    });

    test.each([
        ['no updates', ''],
        ['more than 50 updates', Array.from({ length: 51 }, () => update()).join(',')],
        ['a blank subscription id', update().replace('" news "', '" "')],
        ['a blank contact point', update().replace('" a@example.com "', '""')],
    ])('rejects %s without calling SCAPI', async (_name, updates) => {
        const s = setup();

        expect(code((await send(s, subscribe(updates))).body)).toBe('BAD_USER_INPUT');
        expect(s.clients.shopperConsents.updateSubscriptions).not.toHaveBeenCalled();
    });

    test('masks an unexpected failure', async () => {
        const s = setup();
        s.clients.shopperConsents.updateSubscriptions = rejection('upstream bulk format');

        const { body, text } = await send(s, subscribe(update()));

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain('bulk format');
    });

    test.each([
        ['without an Origin header', {}],
        ['from a foreign origin', { origin: 'https://evil.example' }],
    ])('is rejected %s', async (_name, headers) => {
        const s = setup();

        expect((await send(s, subscribe(update()), headers)).status).toBe(403);
        expect(s.clients.shopperConsents.updateSubscriptions).not.toHaveBeenCalled();
    });
});
