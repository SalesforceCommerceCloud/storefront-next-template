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
 * Customer extension: registration, the signed-in customer's profile, addresses and password.
 *
 * The customer is the registered customer the session belongs to, never an id from the client; guest sessions have no
 * customer. Passwords go straight to SCAPI or SLAS; they are never logged or echoed. Mutations that change the session
 * (`registerCustomer`, `updateCustomerPassword`) must be the only root field of their operation (the
 * `exclusive` rule in `graphql.server.ts`), so no sibling field runs against a session that is being replaced. Root mutation fields of one operation run serially.
 * `registerCustomer` reports a taken login as `CUSTOMER_ALREADY_EXISTS`, which registration needs to be usable.
 */
import { GraphQLError } from 'graphql';
import { ApiError, type ShopperCustomers } from '@/scapi';
import { isPasswordValid } from '@/lib/utils';
import { badInput } from '@/graphql/scapi/errors.server';
import type { CustomerAddressInput, Resolvers } from '@/graphql/generated/resolver-types';
import type { GraphqlContext, GraphqlSession, SessionTokens } from '@/graphql/context/types';
import type { SchemaExtension } from '@/graphql/schema/types';

type CustomerBody = ShopperCustomers.schemas['Customer'];
type AddressBody = ShopperCustomers.schemas['CustomerAddress'];

/** The registered customer of the session; rejects a guest session. */
async function requireRegistered(session: GraphqlSession) {
    const registered = await session.customer();
    if (!registered) {
        throw new GraphQLError('This operation requires a registered customer session', {
            extensions: { code: 'REGISTERED_SESSION_REQUIRED' },
        });
    }
    return registered;
}

function isValidBirthday(value: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** SCAPI reports a duplicate registration login as a 400 problem whose `type` names the condition. */
function isLoginAlreadyInUse(error: unknown): boolean {
    if (!(error instanceof ApiError) || error.status !== 400) return false;
    const type = error.body?.type;
    return typeof type === 'string' && type.endsWith('/login-already-in-use');
}

/** The address id, trimmed; blank ids are rejected. */
function addressId(value: string): string {
    const id = value.trim();
    if (!id) badInput('addressId must not be blank');
    return id;
}

/** Trims the address fields, rejects blank required ones and drops optional fields that are null or blank. */
function addressBody(input: CustomerAddressInput): Omit<AddressBody, 'addressId'> {
    const firstName = input.firstName?.trim();
    const lastName = input.lastName?.trim();
    const countryCode = input.countryCode?.trim();
    if (!firstName || !lastName || !countryCode) badInput('firstName, lastName, and countryCode must not be blank');
    const optional = Object.fromEntries(
        (['address1', 'address2', 'city', 'stateCode', 'postalCode', 'phone', 'companyName'] as const).flatMap(
            (name) => {
                const value = input[name]?.trim();
                return value ? [[name, value]] : [];
            }
        )
    );
    return {
        ...optional,
        firstName,
        lastName,
        countryCode,
        ...(typeof input.preferred === 'boolean' && { preferred: input.preferred }),
    };
}

const resolvers: Resolvers<GraphqlContext> = {
    Customer: {
        addresses: (customer) => customer.addresses ?? [],
    },
    Query: {
        customer: async (_root, _args, { scapi, session }) => {
            const registered = await session.customer();
            if (!registered) return null;
            const { data } = await scapi.shopperCustomers.getCustomer({
                params: { path: { customerId: registered.customerId } },
            });
            return data ?? null;
        },
    },
    Mutation: {
        registerCustomer: async (_root, { input }, { scapi, session }) => {
            const email = input.email.trim();
            const firstName = input.firstName.trim();
            const lastName = input.lastName.trim();
            if (!email || !firstName || !lastName) badInput('email, firstName, and lastName must not be blank');
            if (!isPasswordValid(input.password)) badInput('Password does not meet the password policy');
            if (await session.isRegistered()) {
                throw new GraphQLError('The session already belongs to a registered customer', {
                    extensions: { code: 'ALREADY_REGISTERED' },
                });
            }
            try {
                const { data } = await scapi.shopperCustomers.registerCustomer({
                    params: {},
                    body: { customer: { login: email, email, firstName, lastName }, password: input.password },
                });
                return { customer: data };
            } catch (error) {
                if (isLoginAlreadyInUse(error)) {
                    throw new GraphQLError('An account with this email already exists', {
                        extensions: { code: 'CUSTOMER_ALREADY_EXISTS' },
                    });
                }
                throw error;
            }
        },
        updateCustomerProfile: async (_root, { input }, { scapi, session }) => {
            const registered = await requireRegistered(session);
            const firstName = input.firstName.trim();
            const lastName = input.lastName.trim();
            if (!firstName || !lastName) badInput('firstName and lastName must not be blank');
            const body: CustomerBody = { firstName, lastName };
            if (input.gender !== undefined) {
                if (input.gender !== null && input.gender !== 1 && input.gender !== 2) {
                    badInput('gender must be 1, 2, or null');
                }
                // SCAPI clears an optional field sent as null; the generated type does not model that.
                body.gender = input.gender as number;
            }
            const phone = input.phone?.trim();
            if (phone) {
                body.phoneHome = phone;
                body.phoneMobile = phone;
            }
            const birthday = input.birthday?.trim();
            if (birthday) {
                if (!isValidBirthday(birthday)) badInput('birthday must be a valid YYYY-MM-DD date');
                body.birthday = birthday;
            }
            const { data } = await scapi.shopperCustomers.updateCustomer({
                params: { path: { customerId: registered.customerId } },
                body,
            });
            return data;
        },
        updateCustomerPassword: async (_root, { input }, { scapi, session }) => {
            const registered = await requireRegistered(session);
            if (!input.currentPassword) badInput('currentPassword must not be empty');
            if (!isPasswordValid(input.password)) badInput('Password does not meet the password policy');
            // Resolve the sign-in login before the change so a token without one cannot strand the shopper with a
            // changed password and no session.
            if (!registered.login) throw new Error('Could not resolve the customer login from the access token');
            await scapi.shopperCustomers.updateCustomerPassword({
                params: { path: { customerId: registered.customerId } },
                body: { currentPassword: input.currentPassword, password: input.password },
            });
            let tokens: SessionTokens | null;
            try {
                tokens = await session.signIn(registered.login, input.password);
            } catch {
                // The password is already changed upstream; the client must sign in with the new password.
                throw new GraphQLError('The password was changed, but signing in again failed', {
                    extensions: { code: 'PASSWORD_UPDATED_LOGIN_FAILED' },
                });
            }
            // Bearer clients receive the new SLAS tokens in `session` so they stay signed in after the change.
            // Do not log this result: the tokens are in the response body.
            return { updated: true, session: tokens };
        },
        createCustomerAddress: async (_root, { addressId: rawId, input }, { scapi, session }) => {
            const registered = await requireRegistered(session);
            const body = { addressId: addressId(rawId), ...addressBody(input) };
            const { data } = await scapi.shopperCustomers.createCustomerAddress({
                params: { path: { customerId: registered.customerId } },
                body,
            });
            return data;
        },
        updateCustomerAddress: async (_root, { addressId: rawId, input }, { scapi, session }) => {
            const registered = await requireRegistered(session);
            const addressName = addressId(rawId);
            const { data } = await scapi.shopperCustomers.updateCustomerAddress({
                params: { path: { customerId: registered.customerId, addressName } },
                body: addressBody(input) as AddressBody,
            });
            return data;
        },
        removeCustomerAddress: async (_root, { addressId: rawId }, { scapi, session }) => {
            const registered = await requireRegistered(session);
            await scapi.shopperCustomers.removeCustomerAddress({
                params: { path: { customerId: registered.customerId, addressName: addressId(rawId) } },
            });
            return true;
        },
    },
};

export const customerExtension: SchemaExtension = {
    name: 'customer',
    typeDefs: /* GraphQL */ `
        extend type Query {
            "The signed-in registered customer, or null for a guest session."
            customer: Customer
        }

        extend type Mutation {
            """
            Registers a customer. It does not sign them in. Must be the only root field in its operation.
            """
            registerCustomer(input: RegisterCustomerInput!): RegisterCustomerPayload!
            "Updates the signed-in customer's profile and returns the updated customer."
            updateCustomerProfile(input: UpdateCustomerProfileInput!): Customer!
            """
            Changes the signed-in customer's password and signs them in again with it. The new session arrives as cookies,
            or, for bearer clients, in \`session\`. Must be the only root field in its operation.
            """
            updateCustomerPassword(input: UpdateCustomerPasswordInput!): UpdateCustomerPasswordPayload!
            "Adds an address to the signed-in customer's address book."
            createCustomerAddress(addressId: ID!, input: CustomerAddressInput!): CustomerAddress!
            "Updates the given fields of one of the signed-in customer's addresses."
            updateCustomerAddress(addressId: ID!, input: CustomerAddressInput!): CustomerAddress!
            "Removes one of the signed-in customer's addresses."
            removeCustomerAddress(addressId: ID!): Boolean!
        }

        type Customer {
            customerId: ID
            customerNo: String
            login: String
            email: String
            firstName: String
            lastName: String
            phoneHome: String
            phoneMobile: String
            gender: Int
            birthday: String
            addresses: [CustomerAddress!]!
        }

        type CustomerAddress {
            addressId: ID!
            firstName: String
            lastName: String
            companyName: String
            address1: String
            address2: String
            city: String
            stateCode: String
            postalCode: String
            countryCode: String
            phone: String
            preferred: Boolean
        }

        input CustomerAddressInput {
            firstName: String!
            lastName: String!
            countryCode: String!
            companyName: String
            address1: String
            address2: String
            city: String
            stateCode: String
            postalCode: String
            phone: String
            preferred: Boolean
        }

        input RegisterCustomerInput {
            "Login and contact email for the new account."
            email: String!
            "Must satisfy the storefront password policy."
            password: String!
            firstName: String!
            lastName: String!
        }

        type RegisterCustomerPayload {
            customer: Customer!
        }

        input UpdateCustomerProfileInput {
            firstName: String!
            lastName: String!
            "Stored as both phoneHome and phoneMobile. Omitted, null, or blank leaves the stored phone unchanged."
            phone: String
            "1 (male) or 2 (female). Omit to leave unchanged; null clears it."
            gender: Int
            "YYYY-MM-DD. Omitted, null, or blank leaves the stored birthday unchanged."
            birthday: String
        }

        input UpdateCustomerPasswordInput {
            currentPassword: String!
            "Must satisfy the storefront password policy."
            password: String!
        }

        type UpdateCustomerPasswordPayload {
            updated: Boolean!
            "The new tokens for a bearer client; null for cookie sessions, which receive cookies."
            session: SessionTokens
        }
    `,
    resolvers,
};
