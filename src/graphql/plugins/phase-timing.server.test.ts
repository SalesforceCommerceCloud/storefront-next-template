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
/** Phase timings: how long parsing, validation and building the context took before an operation ran. */
import { createSchema, createYoga } from 'graphql-yoga';
import { describe, expect, test } from 'vitest';
import { createPhaseTimingPlugin, phasesOf, PHASE_NAMES, recordPhase, timeContext } from './phase-timing.server';

function setup() {
    const contexts: { signal: AbortSignal }[] = [];
    const yoga = createYoga<{ marker?: string }>({
        schema: createSchema({ typeDefs: 'type Query { hello: String }', resolvers: { Query: { hello: () => 'hi' } } }),
        plugins: [createPhaseTimingPlugin()],
        context: ({ request }) => {
            const context = { signal: new AbortController().signal };
            contexts.push(timeContext(request, () => context));
            return context;
        },
        logging: false,
    });
    const send = async (query = '{ hello }') => {
        const response = await yoga.fetch('http://localhost/graphql', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query }),
        });
        return response.json();
    };
    return { contexts, send };
}

describe('createPhaseTimingPlugin', () => {
    test('records parse, validate and context for the context of the request', async () => {
        const { contexts, send } = setup();

        await send();

        const [context] = contexts;
        const phases = context && phasesOf(context);
        expect(Object.keys(phases ?? {}).sort()).toEqual([...PHASE_NAMES].sort());
        for (const name of PHASE_NAMES) expect(phases?.[name]).toBeGreaterThanOrEqual(0);
    });

    test('keeps the timings of two requests apart', async () => {
        const { contexts, send } = setup();

        await Promise.all([send(), send()]);

        const [first, second] = contexts.map((context) => phasesOf(context));
        expect(first).toBeDefined();
        expect(first).not.toBe(second);
    });
});

describe('timeContext', () => {
    test('returns the context it built and records how long that took', () => {
        const request = new Request('http://localhost/');
        const context = { signal: new AbortController().signal };

        const built = timeContext(request, () => context);

        expect(built).toBe(context);
        expect(phasesOf(context)?.context).toBeGreaterThanOrEqual(0);
    });

    test('hands the timings recorded for the request to the context', () => {
        const request = new Request('http://localhost/');
        recordPhase(request, 'parse', 3.4);

        const context = timeContext(request, () => ({ signal: new AbortController().signal }));

        expect(phasesOf(context)).toMatchObject({ parse: 3.4 });
    });
});

describe('phasesOf', () => {
    test('is undefined for a context that was not timed', () => {
        expect(phasesOf({ signal: new AbortController().signal })).toBeUndefined();
    });
});
