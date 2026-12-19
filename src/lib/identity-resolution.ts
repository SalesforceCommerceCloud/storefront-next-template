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

const IDENTITY_RESOLUTION_TIMEOUT_MS = 10_000;

/** Bound identity resolution so a stalled request cannot block the consent queue indefinitely. */
export async function resolveIdentityWithTimeout<T>(resolve: () => Promise<T>): Promise<T | undefined> {
    let timer: number | undefined;
    try {
        return await Promise.race([
            resolve(),
            new Promise<undefined>((done) => {
                timer = window.setTimeout(done, IDENTITY_RESOLUTION_TIMEOUT_MS);
            }),
        ]);
    } finally {
        if (timer !== undefined) window.clearTimeout(timer);
    }
}
