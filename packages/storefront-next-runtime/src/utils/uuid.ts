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
import { encodeBase62 } from './base62-codec';

/** Match ECOM's USID normalization for guest customer identifiers. */
export function normalizeUUID(usid: string): string {
    if (usid.length < 18) throw new Error('USID must contain at least 18 characters');
    return encodeBase62(new TextEncoder().encode(usid.slice(0, 18)));
}
