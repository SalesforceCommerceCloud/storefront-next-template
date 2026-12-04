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
 * Test fixture extension: an item with a tag, a failing field and a list, a query that stays pending until its context
 * signal aborts, and a query that reads a service from the context.
 */
import type { GraphqlContext } from '@/graphql/context/types';

/** Records the reason each `alphaSlow` call was aborted with. */
export const aborted: unknown[] = [];

export const name = 'alpha-fixture';

export default {
    Query: {
        alphaItem: () => ({ id: 'a1' }),
        alphaItems: () => [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
        alphaSlow: (_root: unknown, _args: unknown, { signal }: GraphqlContext) =>
            new Promise<string>((_resolve, reject) => {
                signal.addEventListener('abort', () => {
                    aborted.push(signal.reason);
                    reject(signal.reason);
                });
            }),
        alphaMarker: (_root: unknown, _args: unknown, { scapi }: GraphqlContext) =>
            (scapi as unknown as { marker: string }).marker,
    },
    AlphaItem: {
        tag: (item: { id: string }) => `alpha:${item.id}`,
        boom: () => {
            throw new Error('internal secret-boom');
        },
    },
};
