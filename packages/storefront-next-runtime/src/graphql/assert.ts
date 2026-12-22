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
 * Schema assertions shared by the engine, schema composition and the build tooling
 * (`@salesforce/storefront-next-runtime/graphql/assert`).
 *
 * `composeSchema`'s `subscriptions` option decides whether a schema may declare subscriptions, and the schema carries
 * that decision in its `extensions`. The engine and the build tooling read `extensions[SUBSCRIPTIONS_EXTENSION]` of
 * whatever schema they are given instead of taking a setting of their own, so they cannot disagree with it. A schema
 * that does not declare subscriptions allowed is rejected if it has a subscription root type, wherever it was built.
 *
 * The default is not allowed: the BFF answers over request/response HTTP on Managed Runtime, whose functions end a
 * request after at most 20 seconds, so a long-lived subscription stream cannot be served. Yoga would serve one past the
 * engine's middleware and limits.
 */

/** The key of `GraphQLSchema.extensions` that declares subscriptions allowed. */
export const SUBSCRIPTIONS_EXTENSION = 'sfnext.subscriptions';

/**
 * The part of a `GraphQLSchema` the checks read. Taking this instead of the class keeps the module free of `graphql`
 * at runtime and lets it check a schema from any copy of `graphql`, the build tooling's project copy included.
 */
export interface SchemaWithRoots {
    extensions?: Readonly<Record<string, unknown>> | null;
    getSubscriptionType(): { name: string; getFields(): Record<string, unknown> } | null | undefined;
}

/**
 * @throws {Error} When the schema has a subscription root type and does not declare subscriptions allowed; the message
 * lists the type's fields.
 */
export function assertNoSubscriptions(schema: SchemaWithRoots): void {
    const root = schema.getSubscriptionType();
    if (!root || schema.extensions?.[SUBSCRIPTIONS_EXTENSION] === true) return;
    const fields = Object.keys(root.getFields())
        .map((field) => `${root.name}.${field}`)
        .join(', ');
    throw new Error(
        `The schema declares subscriptions (${fields}). GraphQL subscriptions are not supported: remove the ${root.name} type and its resolvers.`
    );
}
