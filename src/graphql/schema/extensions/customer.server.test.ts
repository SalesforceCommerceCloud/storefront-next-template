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
/**
 * Customer extension: sign in, registration, profile, addresses and password over HTTP and in-process, with SCAPI
 * stubbed. Passwords must never appear in a response body.
 */
import { asApiClients, bearerRouterContext, createRouterContext } from '@/graphql/__fixtures__/harness';
import { describe, expect, test, vi } from 'vitest';
import { parse } from 'graphql';
import { ApiError } from '@/scapi';
import { createExecutor } from '@/graphql/execute.server';
import type { InProcessDocument } from '@/graphql/types';
import { fakeSession, type FakeSessionOptions } from '@/graphql/__fixtures__/session';
import { createGraphqlServer } from '@/graphql/graphql.server';

const PASSWORD = 'Sup3r$ecret-pw';
const NEW_PASSWORD = 'N3w$ecret-pw-x';
const CUSTOMER = {
    customerId: 'c1',
    customerNo: '0001',
    login: 'a@example.com',
    email: 'a@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
    phoneHome: '555',
    gender: 2,
    birthday: '1990-01-02',
    currentPassword: 'must-not-leak',
    addresses: [{ addressId: 'home', address1: '1 Main', city: 'Town', countryCode: 'US', preferred: true }],
};
const ADDRESS = { addressId: 'home', firstName: 'Ada', lastName: 'L', address1: '1 Main', countryCode: 'US' };
const SAME_ORIGIN = { origin: 'http://localhost' };
const REGISTERED = { customerId: 'c1', login: 'a@example.com' };

function apiError(status: number, body: Record<string, unknown> = {}) {
    return new ApiError({
        status,
        statusText: 'Status',
        headers: new Headers(),
        body: body as never,
        rawBody: '',
        url: 'https://scapi.example/x',
        method: 'POST',
    });
}

function setup(sessionOptions: FakeSessionOptions = { customer: REGISTERED }) {
    const clients = {
        shopperCustomers: {
            getCustomer: vi.fn((_: unknown) => Promise.resolve({ data: CUSTOMER as unknown })),
            registerCustomer: vi.fn((_: unknown) => Promise.resolve({ data: CUSTOMER as unknown })),
            updateCustomer: vi.fn((_: unknown) => Promise.resolve({ data: CUSTOMER as unknown })),
            updateCustomerPassword: vi.fn((_: unknown) => Promise.resolve({ data: undefined })),
            createCustomerAddress: vi.fn((_: unknown) => Promise.resolve({ data: ADDRESS as unknown })),
            updateCustomerAddress: vi.fn((_: unknown) => Promise.resolve({ data: ADDRESS as unknown })),
            removeCustomerAddress: vi.fn((_: unknown) => Promise.resolve({ data: undefined })),
        },
    };
    const session = fakeSession(sessionOptions);
    const yoga = createGraphqlServer({
        createClients: () => asApiClients(clients),
        createSession: () => session,
    });
    return { clients, session, yoga };
}

type Setup = ReturnType<typeof setup>;
type Body = { data?: Record<string, unknown> | null; errors?: { message: string; extensions?: { code?: string } }[] };

async function send(
    { yoga }: Setup,
    source: string,
    headers: Record<string, string> = SAME_ORIGIN,
    variables?: Record<string, unknown>,
    routerContext = createRouterContext()
) {
    const response = await yoga.fetch(
        'http://localhost/api/graphql',
        {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ query: source, variables }),
        },
        { routerContext }
    );
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as Body };
}

const rejection = (message: string) => vi.fn(() => Promise.reject(new Error(message)));
const code = (body: Body) => body.errors?.[0]?.extensions?.code;

describe('Query.customer', () => {
    test('returns the session customer and never exposes the stored password field', async () => {
        const s = setup();

        const { body, text } = await send(
            s,
            '{ customer { customerId login email firstName lastName phoneHome gender birthday addresses { addressId address1 city countryCode preferred } } }'
        );

        expect(body.errors).toBeUndefined();
        expect(body.data?.customer).toMatchObject({
            customerId: 'c1',
            email: 'a@example.com',
            gender: 2,
            addresses: [{ addressId: 'home', address1: '1 Main', city: 'Town', countryCode: 'US', preferred: true }],
        });
        expect(s.clients.shopperCustomers.getCustomer).toHaveBeenCalledWith({
            params: { path: { customerId: 'c1' } },
        });
        expect(text).not.toContain('must-not-leak');
        expect((await send(s, '{ customer { currentPassword } }')).body.errors).toBeDefined();
    });

    test('takes the customer from the session, not from client input', async () => {
        const s = setup();

        expect((await send(s, '{ customer(customerId: "someone-else") { customerId } }')).body.errors).toBeDefined();
        expect(s.clients.shopperCustomers.getCustomer).not.toHaveBeenCalled();
    });

    test('is null without calling SCAPI for a guest session', async () => {
        const s = setup({ customer: null });

        expect((await send(s, '{ customer { customerId } }')).body).toEqual({ data: { customer: null } });
        expect(s.clients.shopperCustomers.getCustomer).not.toHaveBeenCalled();
    });

    test('is null when SCAPI returns no customer and lists no addresses when there are none', async () => {
        const s = setup();
        s.clients.shopperCustomers.getCustomer.mockResolvedValueOnce({ data: undefined });
        expect((await send(s, '{ customer { customerId } }')).body).toEqual({ data: { customer: null } });

        s.clients.shopperCustomers.getCustomer.mockResolvedValueOnce({ data: { ...CUSTOMER, addresses: undefined } });
        expect((await send(s, '{ customer { addresses { addressId } } }')).body.data).toEqual({
            customer: { addresses: [] },
        });
    });

    test('masks an unexpected failure', async () => {
        const s = setup();
        s.clients.shopperCustomers.getCustomer = rejection('upstream secret detail');

        const { body, text } = await send(s, '{ customer { customerId } }');

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain('upstream secret detail');
    });

    test('surfaces a SCAPI 4xx as a coded error', async () => {
        const s = setup();
        s.clients.shopperCustomers.getCustomer = vi.fn(() => Promise.reject(apiError(404, { detail: 'No customer' })));

        const { body } = await send(s, '{ customer { customerId } }');

        expect(body.errors?.[0]?.message).toBe('Not found.');
        expect(code(body)).toBe('NOT_FOUND');
    });
});

describe('Mutation.registerCustomer', () => {
    const register = (
        input = `{ email: " a@example.com ", password: "${PASSWORD}", firstName: " Ada ", lastName: "Lovelace" }`
    ) => `mutation { registerCustomer(input: ${input}) { customer { customerId email firstName } } }`;

    test('registers with the trimmed contact fields and returns the customer', async () => {
        const s = setup({ customer: null });

        const { body, text } = await send(s, register());

        expect(body.errors).toBeUndefined();
        expect(body.data).toEqual({
            registerCustomer: { customer: { customerId: 'c1', email: 'a@example.com', firstName: 'Ada' } },
        });
        expect(s.clients.shopperCustomers.registerCustomer).toHaveBeenCalledWith({
            params: {},
            body: {
                customer: { login: 'a@example.com', email: 'a@example.com', firstName: 'Ada', lastName: 'Lovelace' },
                password: PASSWORD,
            },
        });
        expect(text).not.toContain(PASSWORD);
    });

    test('rejects a session that already belongs to a registered customer', async () => {
        const s = setup();

        const { body, text } = await send(s, register());

        expect(code(body)).toBe('ALREADY_REGISTERED');
        expect(s.clients.shopperCustomers.registerCustomer).not.toHaveBeenCalled();
        expect(text).not.toContain(PASSWORD);
    });

    test('does not sign the new customer in', async () => {
        const s = setup({ customer: null });

        await send(s, register());

        expect(s.session.signIn).not.toHaveBeenCalled();
    });

    test.each([
        ['a blank email', `{ email: " ", password: "${PASSWORD}", firstName: "A", lastName: "B" }`],
        ['a blank first name', `{ email: "a@b.co", password: "${PASSWORD}", firstName: " ", lastName: "B" }`],
        ['a blank last name', `{ email: "a@b.co", password: "${PASSWORD}", firstName: "A", lastName: "" }`],
        ['a weak password', '{ email: "a@b.co", password: "weakpw", firstName: "A", lastName: "B" }'],
    ])('rejects %s without calling SCAPI', async (_name, input) => {
        const s = setup({ customer: null });

        const { body, text } = await send(s, register(input));

        expect(code(body)).toBe('BAD_USER_INPUT');
        expect(s.clients.shopperCustomers.registerCustomer).not.toHaveBeenCalled();
        expect(text).not.toContain(PASSWORD);
        expect(text).not.toContain('weakpw');
    });

    test('maps a duplicate login to CUSTOMER_ALREADY_EXISTS without echoing the password', async () => {
        const s = setup({ customer: null });
        s.clients.shopperCustomers.registerCustomer = vi.fn(() =>
            Promise.reject(
                apiError(400, {
                    type: 'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/login-already-in-use',
                    detail: `login taken, password ${PASSWORD}`,
                })
            )
        );

        const { body, text } = await send(s, register());

        expect(code(body)).toBe('CUSTOMER_ALREADY_EXISTS');
        expect(body.errors?.[0]?.message).toBe('An account with this email already exists');
        expect(text).not.toContain(PASSWORD);
    });

    test('lets other SCAPI 4xx errors through as coded errors', async () => {
        const s = setup({ customer: null });
        s.clients.shopperCustomers.registerCustomer = vi.fn(() =>
            Promise.reject(apiError(400, { type: 'https://example/other', detail: 'Invalid email' }))
        );

        const { body } = await send(s, register());

        expect(code(body)).toBe('BAD_REQUEST');
        expect(body.errors?.[0]?.message).toBe('Bad request.');
    });

    test('masks an unexpected failure without echoing the password', async () => {
        const s = setup({ customer: null });
        s.clients.shopperCustomers.registerCustomer = rejection(`boom, password ${PASSWORD}`);

        const { body, text } = await send(s, register());

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain(PASSWORD);
    });
});

describe('Mutation.updateCustomerProfile', () => {
    const update = (fields: string) =>
        `mutation { updateCustomerProfile(input: { ${fields} }) { customerId firstName } }`;

    test('forwards names, phone to both phone fields, gender and birthday', async () => {
        const s = setup();

        const { body } = await send(
            s,
            update('firstName: " Ada ", lastName: "L", phone: " 555-1 ", gender: 1, birthday: "1991-02-03"')
        );

        expect(body.errors).toBeUndefined();
        expect(body.data?.updateCustomerProfile).toEqual({ customerId: 'c1', firstName: 'Ada' });
        expect(s.clients.shopperCustomers.updateCustomer).toHaveBeenCalledWith({
            params: { path: { customerId: 'c1' } },
            body: {
                firstName: 'Ada',
                lastName: 'L',
                gender: 1,
                phoneHome: '555-1',
                phoneMobile: '555-1',
                birthday: '1991-02-03',
            },
        });
    });

    test('leaves omitted and blank optional fields out and clears gender on null', async () => {
        const s = setup();

        await send(s, update('firstName: "A", lastName: "B", phone: " ", birthday: ""'));
        await send(s, update('firstName: "A", lastName: "B", gender: null'));

        const [first, second] = s.clients.shopperCustomers.updateCustomer.mock.calls as unknown as [
            [{ body: object }],
            [{ body: object }],
        ];
        expect(first[0].body).toEqual({ firstName: 'A', lastName: 'B' });
        expect(second[0].body).toEqual({ firstName: 'A', lastName: 'B', gender: null });
    });

    test.each([
        ['a blank first name', 'firstName: " ", lastName: "B"'],
        ['a blank last name', 'firstName: "A", lastName: ""'],
        ['an unknown gender', 'firstName: "A", lastName: "B", gender: 3'],
        ['an impossible birthday', 'firstName: "A", lastName: "B", birthday: "2023-02-30"'],
        ['a malformed birthday', 'firstName: "A", lastName: "B", birthday: "02/03/1990"'],
    ])('rejects %s without calling SCAPI', async (_name, fields) => {
        const s = setup();

        expect(code((await send(s, update(fields))).body)).toBe('BAD_USER_INPUT');
        expect(s.clients.shopperCustomers.updateCustomer).not.toHaveBeenCalled();
    });

    test('updates the session customer, not a client-supplied id', async () => {
        const s = setup();

        const { body } = await send(
            s,
            'mutation { updateCustomerProfile(input: { customerId: "other", firstName: "A", lastName: "B" }) { customerId } }'
        );

        expect(body.errors).toBeDefined();
        expect(s.clients.shopperCustomers.updateCustomer).not.toHaveBeenCalled();
    });

    test('rejects a guest session without calling SCAPI', async () => {
        const s = setup({ customer: null });

        const { body } = await send(s, update('firstName: "A", lastName: "B"'));

        expect(code(body)).toBe('REGISTERED_SESSION_REQUIRED');
        expect(s.clients.shopperCustomers.updateCustomer).not.toHaveBeenCalled();
    });

    test('masks an unexpected failure and surfaces a SCAPI 4xx as a coded error', async () => {
        const s = setup();
        s.clients.shopperCustomers.updateCustomer = rejection('boom internals');
        const masked = await send(s, update('firstName: "A", lastName: "B"'));
        expect(masked.body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(masked.text).not.toContain('internals');

        s.clients.shopperCustomers.updateCustomer = vi.fn(() => Promise.reject(apiError(403, { detail: 'Not yours' })));
        expect(code((await send(s, update('firstName: "A", lastName: "B"'))).body)).toBe('FORBIDDEN');
    });
});

describe('Mutation.updateCustomerPassword', () => {
    const change = (current = PASSWORD, next = NEW_PASSWORD) =>
        `mutation { updateCustomerPassword(input: { currentPassword: "${current}", password: "${next}" }) { updated } }`;

    test('changes the password of the session customer and signs in again with the new one', async () => {
        const s = setup();

        const { body, text } = await send(s, change());

        expect(body).toEqual({ data: { updateCustomerPassword: { updated: true } } });
        expect(s.clients.shopperCustomers.updateCustomerPassword).toHaveBeenCalledWith({
            params: { path: { customerId: 'c1' } },
            body: { currentPassword: PASSWORD, password: NEW_PASSWORD },
        });
        expect(s.session.signIn).toHaveBeenCalledExactlyOnceWith('a@example.com', NEW_PASSWORD);
        expect(text).not.toContain(PASSWORD);
        expect(text).not.toContain(NEW_PASSWORD);
    });

    test.each([
        ['an empty current password', change('', NEW_PASSWORD)],
        ['a weak new password', change(PASSWORD, 'weakpw')],
    ])('rejects %s without calling SCAPI or echoing passwords', async (_name, source) => {
        const s = setup();

        const { body, text } = await send(s, source);

        expect(code(body)).toBe('BAD_USER_INPUT');
        expect(s.clients.shopperCustomers.updateCustomerPassword).not.toHaveBeenCalled();
        for (const secret of [PASSWORD, 'weakpw']) expect(text).not.toContain(secret);
    });

    test('rejects a guest session without calling SCAPI', async () => {
        const s = setup({ customer: null });

        const { body } = await send(s, change());

        expect(code(body)).toBe('REGISTERED_SESSION_REQUIRED');
        expect(s.clients.shopperCustomers.updateCustomerPassword).not.toHaveBeenCalled();
        expect(s.session.signIn).not.toHaveBeenCalled();
    });

    test('changes nothing when the session login cannot be resolved', async () => {
        const s = setup({ customer: { customerId: 'c1', login: null } });

        const { body } = await send(s, change());

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(s.clients.shopperCustomers.updateCustomerPassword).not.toHaveBeenCalled();
        expect(s.session.signIn).not.toHaveBeenCalled();
    });

    test('reports PASSWORD_UPDATED_LOGIN_FAILED when the change succeeds but signing in fails', async () => {
        const s = setup();
        s.session.signIn.mockRejectedValueOnce(new Error('SLAS unavailable'));

        const { body, text } = await send(s, change());

        expect(code(body)).toBe('PASSWORD_UPDATED_LOGIN_FAILED');
        expect(s.clients.shopperCustomers.updateCustomerPassword).toHaveBeenCalledTimes(1);
        expect(text).not.toContain('SLAS unavailable');
        expect(text).not.toContain(NEW_PASSWORD);
    });

    test('does not sign in again when SCAPI rejects the change', async () => {
        const s = setup();
        s.clients.shopperCustomers.updateCustomerPassword = vi.fn(() =>
            Promise.reject(apiError(401, { detail: 'Current password is wrong' }))
        );

        const { body, text } = await send(s, change());

        expect(code(body)).toBe('UNAUTHORIZED');
        expect(s.session.signIn).not.toHaveBeenCalled();
        expect(text).not.toContain(PASSWORD);
        expect(text).not.toContain(NEW_PASSWORD);
    });
});

describe('customer address mutations', () => {
    test('createCustomerAddress adds a trimmed address to the session customer', async () => {
        const s = setup();

        const { body } = await send(
            s,
            'mutation { createCustomerAddress(addressId: " home ", input: { firstName: " Ada ", lastName: "L", countryCode: "US", address1: " 1 Main ", address2: " ", preferred: true }) { addressId address1 } }'
        );

        expect(body.errors).toBeUndefined();
        expect(body.data).toEqual({ createCustomerAddress: { addressId: 'home', address1: '1 Main' } });
        expect(s.clients.shopperCustomers.createCustomerAddress).toHaveBeenCalledWith({
            params: { path: { customerId: 'c1' } },
            body: {
                addressId: 'home',
                firstName: 'Ada',
                lastName: 'L',
                countryCode: 'US',
                address1: '1 Main',
                preferred: true,
            },
        });
    });

    test('updateCustomerAddress patches the named address of the session customer', async () => {
        const s = setup();

        const { body } = await send(
            s,
            'mutation { updateCustomerAddress(addressId: "home", input: { firstName: "Ada", lastName: "L", countryCode: "US", city: "Town", phone: "555" }) { addressId } }'
        );

        expect(body.data).toEqual({ updateCustomerAddress: { addressId: 'home' } });
        expect(s.clients.shopperCustomers.updateCustomerAddress).toHaveBeenCalledWith({
            params: { path: { customerId: 'c1', addressName: 'home' } },
            body: { firstName: 'Ada', lastName: 'L', countryCode: 'US', city: 'Town', phone: '555' },
        });
    });

    test('removeCustomerAddress removes the named address of the session customer', async () => {
        const s = setup();

        const { body } = await send(s, 'mutation { removeCustomerAddress(addressId: " home ") }');

        expect(body.data).toEqual({ removeCustomerAddress: true });
        expect(s.clients.shopperCustomers.removeCustomerAddress).toHaveBeenCalledWith({
            params: { path: { customerId: 'c1', addressName: 'home' } },
        });
    });

    const mutations = {
        createCustomerAddress:
            'mutation { createCustomerAddress(addressId: "a", input: { firstName: "A", lastName: "B", countryCode: "US" }) { addressId } }',
        updateCustomerAddress:
            'mutation { updateCustomerAddress(addressId: "a", input: { firstName: "A", lastName: "B", countryCode: "US" }) { addressId } }',
        removeCustomerAddress: 'mutation { removeCustomerAddress(addressId: "a") }',
    };
    const calls = (s: Setup) => [
        s.clients.shopperCustomers.createCustomerAddress,
        s.clients.shopperCustomers.updateCustomerAddress,
        s.clients.shopperCustomers.removeCustomerAddress,
    ];

    test.each(Object.entries(mutations))('%s rejects a guest session without calling SCAPI', async (_name, source) => {
        const s = setup({ customer: null });

        expect(code((await send(s, source)).body)).toBe('REGISTERED_SESSION_REQUIRED');
        for (const call of calls(s)) expect(call).not.toHaveBeenCalled();
    });

    test.each([
        ['a blank address id', 'mutation { removeCustomerAddress(addressId: " ") }'],
        [
            'a blank required field',
            'mutation { createCustomerAddress(addressId: "a", input: { firstName: " ", lastName: "B", countryCode: "US" }) { addressId } }',
        ],
        [
            'a blank country code on update',
            'mutation { updateCustomerAddress(addressId: "a", input: { firstName: "A", lastName: "B", countryCode: "" }) { addressId } }',
        ],
        [
            'a blank address id on update',
            'mutation { updateCustomerAddress(addressId: "", input: { firstName: "A", lastName: "B", countryCode: "US" }) { addressId } }',
        ],
    ])('rejects %s without calling SCAPI', async (_name, source) => {
        const s = setup();

        expect(code((await send(s, source)).body)).toBe('BAD_USER_INPUT');
        for (const call of calls(s)) expect(call).not.toHaveBeenCalled();
    });

    test('surfaces a SCAPI 404 as a coded error', async () => {
        const s = setup();
        s.clients.shopperCustomers.removeCustomerAddress = vi.fn(() => Promise.reject(apiError(404)));

        expect(code((await send(s, mutations.removeCustomerAddress)).body)).toBe('NOT_FOUND');
    });
});

describe('mutation request checks', () => {
    const mutations = {
        registerCustomer: `mutation { registerCustomer(input: { email: "a@b.co", password: "${PASSWORD}", firstName: "A", lastName: "B" }) { customer { customerId } } }`,
        updateCustomerProfile:
            'mutation { updateCustomerProfile(input: { firstName: "A", lastName: "B" }) { customerId } }',
        updateCustomerPassword: `mutation { updateCustomerPassword(input: { currentPassword: "${PASSWORD}", password: "${NEW_PASSWORD}" }) { updated } }`,
        removeCustomerAddress: 'mutation { removeCustomerAddress(addressId: "a") }',
    };
    const calls = (s: Setup) => [
        s.clients.shopperCustomers.registerCustomer,
        s.clients.shopperCustomers.updateCustomer,
        s.clients.shopperCustomers.updateCustomerPassword,
        s.clients.shopperCustomers.removeCustomerAddress,
    ];

    test.each(Object.entries(mutations))('%s is rejected without an Origin header', async (_name, source) => {
        const s = setup();

        const { status, text } = await send(s, source, {});

        expect(status).toBe(403);
        expect(text).not.toContain(PASSWORD);
        for (const call of calls(s)) expect(call).not.toHaveBeenCalled();
    });

    test.each(Object.entries(mutations))('%s is rejected from a foreign origin', async (_name, source) => {
        const s = setup();

        const { status, text } = await send(s, source, { origin: 'https://evil.example' });

        expect(status).toBe(403);
        expect(text).not.toContain(PASSWORD);
        for (const call of calls(s)) expect(call).not.toHaveBeenCalled();
    });
});

describe('in-process execution', () => {
    const mutation = parse(
        'mutation { updateCustomerProfile(input: { firstName: "A", lastName: "B" }) { customerId } }'
    ) as unknown as InProcessDocument<{ updateCustomerProfile: { customerId: string } }, Record<string, never>>;
    const args = (method: string) => ({
        request: new Request('http://localhost/account', { method }),
        context: createRouterContext(),
    });

    test('runs a mutation from a POST action and rejects it from a GET loader', async () => {
        const s = setup();
        const execute = createExecutor(s.yoga);

        expect((await execute(args('POST'), { query: mutation })).data).toEqual({
            updateCustomerProfile: { customerId: 'c1' },
        });
        await expect(execute(args('GET'), { query: mutation })).rejects.toThrow(/not allowed in GET/);
        expect(s.clients.shopperCustomers.updateCustomer).toHaveBeenCalledTimes(1);
    });
});

describe('bearer sessions', () => {
    const TOKENS = {
        accessToken: 'new-at',
        refreshToken: 'new-rt',
        idToken: 'new-id',
        expiresIn: 1800,
        refreshTokenExpiresIn: 2592000,
        usid: 'usid-1',
        customerId: 'c1',
    };
    const change = `mutation { updateCustomerPassword(input: { currentPassword: "${PASSWORD}", password: "${NEW_PASSWORD}" }) { updated session { accessToken refreshToken idToken expiresIn refreshTokenExpiresIn usid customerId } } }`;

    test('updateCustomerPassword returns the new tokens', async () => {
        const s = setup({ mode: 'bearer', customer: REGISTERED, tokens: TOKENS });

        const { body } = await send(s, change, {}, undefined, bearerRouterContext('token'));

        expect(body).toEqual({ data: { updateCustomerPassword: { updated: true, session: TOKENS } } });
        expect(s.session.signIn).toHaveBeenCalledExactlyOnceWith('a@example.com', NEW_PASSWORD);
    });

    test('updateCustomerPassword in a cookie session returns a null session', async () => {
        const s = setup();

        const { body } = await send(s, change);

        expect(body).toEqual({ data: { updateCustomerPassword: { updated: true, session: null } } });
    });
});
