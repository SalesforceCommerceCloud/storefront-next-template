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
import { describe, expect, it } from 'vitest';
import routes from './routes';

describe('routes', () => {
    it('maps each endpoint to its path', () => {
        expect(routes).toEqual({
            graphql: '/api/graphql',
            graphiql: '/api/graphiql',
            sessions: '/api/v1/sessions',
        });
    });

    it.each(Object.entries(routes))('%s is an absolute path without trailing slash, query or wildcard', (_, path) => {
        expect(path).toMatch(/^\/[\w/-]*[\w-]$/);
    });

    it('gives every endpoint its own path', () => {
        const paths = Object.values(routes);
        expect(new Set(paths).size).toBe(paths.length);
    });
});
