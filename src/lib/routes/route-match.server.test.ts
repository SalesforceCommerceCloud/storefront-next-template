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
import { describe, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { matchesPath, prefixDepthRange, readPrefixDepthOf, requestPath } from './route-match.server';

vi.mock('@salesforce/storefront-next-runtime/config', () => ({ getConfig: vi.fn() }));

describe('prefixDepthRange', () => {
    it('counts required and optional prefix segments', () => {
        expect(prefixDepthRange('/:siteId/:localeId?')).toEqual({ min: 1, max: 2 });
        expect(prefixDepthRange('/:siteId')).toEqual({ min: 1, max: 1 });
    });
});

describe('matchesPath', () => {
    it('matches the route and its subpaths, case-insensitive, under the allowed prefix depth', () => {
        expect(matchesPath('/API/GraphQL-Remote', '/api/graphql-remote', { min: 0, max: 0 })).toBe(true);
        expect(matchesPath('/us/en/api/graphql-remote/x', '/api/graphql-remote', { min: 1, max: 2 })).toBe(true);
        expect(matchesPath('/us/api/graphql-remote', '/api/graphql-remote', { min: 0, max: 0 })).toBe(false);
        expect(matchesPath('/api/graphql-remotes', '/api/graphql-remote', 'any')).toBe(false);
    });

    it('with exact, matches only the path itself', () => {
        expect(matchesPath('/api/graphiql/', '/api/graphiql', { min: 0, max: 0 }, true)).toBe(true);
        expect(matchesPath('/api/graphiql/x', '/api/graphiql', { min: 0, max: 0 }, true)).toBe(false);
    });
});

describe('requestPath', () => {
    it('decodes the path and keeps undecodable input', () => {
        expect(requestPath(new Request('http://localhost/api/%67raphql'))).toBe('/api/graphql');
        expect(requestPath(new Request('http://localhost/api/%E0%A4%A'))).toBe('/api/%E0%A4%A');
    });
});

describe('readPrefixDepthOf', () => {
    const context = new RouterContextProvider();

    it('applies the url prefix unless the route is excluded from it', () => {
        vi.mocked(getConfig).mockReturnValue({ url: { prefix: '/:siteId', excludeRoutes: ['/api/graphql-remote'] } });

        const depthOf = readPrefixDepthOf(context);

        expect(depthOf('/api/other')).toEqual({ min: 1, max: 1 });
        expect(depthOf('/api/graphql-remote')).toEqual({ min: 0, max: 0 });
    });

    it('allows any depth when the config cannot be read', () => {
        vi.mocked(getConfig).mockImplementation(() => {
            throw new Error('no config');
        });

        expect(readPrefixDepthOf(context)('/api/graphql-remote')).toBe('any');
    });
});
