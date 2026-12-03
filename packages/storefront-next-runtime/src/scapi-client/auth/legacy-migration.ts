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
import type { AuthResponse } from './types';
import { base64UrlEncode } from './utils';

/** Share concurrent refreshes in one runtime without retaining refresh tokens as map keys. */
const refreshes = new Map<string, Promise<AuthResponse>>();

/** Share an in-flight guest refresh among callers in the same server runtime. */
export async function refreshLegacyGuestOnce(
    identity: string[],
    refresh: () => Promise<AuthResponse>
): Promise<AuthResponse> {
    const input = new TextEncoder().encode(JSON.stringify(identity));
    const key = base64UrlEncode(await crypto.subtle.digest('SHA-256', input));
    const existing = refreshes.get(key);
    if (existing) return existing;

    const pending = refresh().finally(() => {
        if (refreshes.get(key) === pending) refreshes.delete(key);
    });
    refreshes.set(key, pending);
    return pending;
}
