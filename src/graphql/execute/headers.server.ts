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
 * Headers of the wire contract between a storefront's remote `execute` and the executor endpoint of a BFF
 * deployment (`POST /api/graphql-remote`).
 */

/**
 * Header that carries a client-context-token guest's signed USID (the value of the storefront's `usid` cookie) in
 * place of a bearer token. The BFF verifies the signature for the selected site.
 */
export const EXECUTOR_GUEST_SESSION_HEADER = 'x-sfnext-graphql-guest-session';
