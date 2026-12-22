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
 * Selection of SCAPI custom attributes (`c_`-prefixed properties) for the `customAttributes(keys)` field of the
 * product types. Only own, enumerable `c_` keys are returned, so no other SCAPI property is exposed through that field.
 */

/**
 * Returns the requested (or, without `keys`, all) own enumerable `c_` properties of `source` in first-seen key order,
 * or `null` when none match.
 */
export function selectCustomAttributes(
    source: Record<string, unknown>,
    keys?: readonly string[] | null
): Record<string, unknown> | null {
    const entries = new Map<string, unknown>();
    for (const key of keys ?? Object.keys(source)) {
        if (key.startsWith('c_') && !entries.has(key) && Object.prototype.propertyIsEnumerable.call(source, key)) {
            entries.set(key, source[key]);
        }
    }
    return entries.size > 0 ? Object.fromEntries(entries) : null;
}
