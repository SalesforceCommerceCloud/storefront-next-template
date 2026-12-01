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
 * Vitest stub for `cloudflare:workers`. Aliased in `vitest.config.ts`
 * because the real specifier is an Cloudflare-runtime virtual module Vite can't
 * resolve in plain Node. Tests inject behavior through `vi.mock(...)` —
 * this stub just gives the module a real file path to anchor.
 */
export class DurableObject {}
