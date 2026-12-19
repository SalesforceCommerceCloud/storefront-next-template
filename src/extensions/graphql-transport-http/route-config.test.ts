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
import { afterEach, describe, expect, it, vi } from 'vitest';

const load = async () => {
    vi.resetModules();
    return (await import('./route-config')).default;
};

const setEnv = (nodeEnv: string | undefined, graphiql: string | undefined) => {
    vi.stubEnv('NODE_ENV', nodeEnv as never);
    vi.stubEnv('SFNEXT_GRAPHIQL', graphiql as never);
};

describe('route-config', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it.each([
        undefined,
        'false',
        'true',
    ])('registers the GraphiQL route in the dev server whatever SFNEXT_GRAPHIQL is (%j)', async (value) => {
        setEnv('development', value);

        expect((await load()).ignoredRouteFiles).toEqual([]);
    });

    it.each([
        'production',
        'staging',
        'test',
        'develpment',
        '',
        undefined,
    ])('leaves the GraphiQL route out when NODE_ENV is %j and SFNEXT_GRAPHIQL is unset', async (nodeEnv) => {
        setEnv(nodeEnv, undefined);

        expect((await load()).ignoredRouteFiles).toEqual(['**/api.graphiql.ts']);
    });

    it.each([
        undefined,
        'false',
        'TRUE',
        '1',
        '',
    ])('leaves the GraphiQL route out of a build when SFNEXT_GRAPHIQL is %j', async (value) => {
        setEnv('production', value);

        expect((await load()).ignoredRouteFiles).toEqual(['**/api.graphiql.ts']);
    });

    it.each([
        'production',
        'staging',
        undefined,
    ])('keeps the GraphiQL route in a build with NODE_ENV %j when SFNEXT_GRAPHIQL is true', async (nodeEnv) => {
        setEnv(nodeEnv, 'true');

        expect((await load()).ignoredRouteFiles).toEqual([]);
    });
});
