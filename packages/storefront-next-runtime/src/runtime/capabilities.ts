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
 * Platform capabilities.
 *
 * Storefront code asks "can this runtime do X?" instead of "is this the edge?". The answers
 * are read from the registered runtime descriptor here, so template code carries no knowledge of which
 * runtime it is executing on and does not change when a runtime gains or loses a capability.
 */
import { getRuntime } from './runtime';

/**
 * Whether the MRT Data Store (an AWS-backed service) is reachable from the current runtime.
 * `false` on the Cloudflare runtime, which has no AWS access.
 */
export function supportsDataStore(): boolean {
    return getRuntime().capabilities.dataStore;
}

/**
 * Whether an in-flight outbound `fetch` can be cancelled through an `AbortSignal`.
 * `false` on the Cloudflare runtime, where the `fetchScapi` RPC has no cancellation surface, so a
 * timer would log a timeout without aborting the call.
 */
export function supportsFetchCancellation(): boolean {
    return getRuntime().capabilities.fetchCancellation;
}
