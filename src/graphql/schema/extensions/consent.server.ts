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
 * Consent extension: the shopper's marketing consent subscriptions and their per-channel opt-in status. Works for guest
 * and registered sessions; SCAPI scopes the subscriptions to the session.
 */
import { badInput } from '@/graphql/scapi/errors.server';
import type { Resolvers } from '@/graphql/generated/resolver-types';
import type { GraphqlContext } from '@/graphql/context/types';
import type { SchemaExtension } from '@/graphql/schema/types';

/** The most subscription updates one mutation may carry. */
const MAX_CONSENT_UPDATES = 50;

const resolvers: Resolvers<GraphqlContext> = {
    ConsentChannel: { EMAIL: 'email', SMS: 'sms', WHATSAPP: 'whatsapp' },
    ConsentStatus: { OPT_IN: 'opt_in', OPT_OUT: 'opt_out' },
    Query: {
        consentSubscriptions: async (_root, _args, { scapi }) => {
            const { data } = await scapi.shopperConsents.getSubscriptions({
                params: { query: { expand: ['consentStatus'] } },
            });
            return data?.data ?? [];
        },
    },
    Mutation: {
        updateMarketingConsent: async (_root, { input }, { scapi }) => {
            if (input.subscriptions.length < 1 || input.subscriptions.length > MAX_CONSENT_UPDATES) {
                badInput(`subscriptions must contain between 1 and ${MAX_CONSENT_UPDATES} updates`);
            }
            const subscriptions = input.subscriptions.map((update) => {
                const subscriptionId = update.subscriptionId.trim();
                const contactPointValue = update.contactPointValue.trim();
                if (!subscriptionId || !contactPointValue) {
                    badInput('subscriptionId and contactPointValue must not be blank');
                }
                return { subscriptionId, contactPointValue, channel: update.channel, status: update.status };
            });
            const { data } = await scapi.shopperConsents.updateSubscriptions({ params: {}, body: { subscriptions } });
            return data?.results ?? [];
        },
    },
};

export const consentExtension: SchemaExtension = {
    name: 'consent',
    typeDefs: /* GraphQL */ `
        extend type Query {
            """
            The shopper's consent subscriptions with per-channel status. Works for guest and registered sessions. Null,
            with an error entry, when consent preferences are unavailable to the session.
            """
            consentSubscriptions: [ConsentSubscription!]
        }

        extend type Mutation {
            """
            Opts the shopper in or out of consent subscriptions. Returns one result per update; a partial failure is
            reported through each result's success and error rather than as a GraphQL error.
            """
            updateMarketingConsent(input: UpdateMarketingConsentInput!): [ConsentSubscriptionResult!]!
        }

        enum ConsentChannel {
            EMAIL
            SMS
            WHATSAPP
        }

        enum ConsentStatus {
            OPT_IN
            OPT_OUT
        }

        type ConsentSubscription {
            subscriptionId: ID!
            channels: [ConsentChannel!]!
            consentStatus: [ConsentChannelStatus!]
            title: String
            subtitle: String
            consentType: String
            consentRequired: Boolean
            defaultStatus: ConsentStatus
        }

        type ConsentChannelStatus {
            channel: ConsentChannel!
            contactPointValue: String!
            status: ConsentStatus!
        }

        type ConsentSubscriptionError {
            code: String!
            message: String!
        }

        type ConsentSubscriptionResult {
            subscriptionId: ID!
            channel: ConsentChannel!
            contactPointValue: String!
            status: ConsentStatus!
            success: Boolean!
            error: ConsentSubscriptionError
        }

        input ConsentSubscriptionUpdateInput {
            subscriptionId: ID!
            channel: ConsentChannel!
            "The email address or phone number the subscription applies to."
            contactPointValue: String!
            status: ConsentStatus!
        }

        input UpdateMarketingConsentInput {
            "Between 1 and 50 updates."
            subscriptions: [ConsentSubscriptionUpdateInput!]!
        }
    `,
    resolvers,
};
