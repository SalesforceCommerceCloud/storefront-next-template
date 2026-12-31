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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchCimdClient, isNonPublicAddress, resetCimdCache } from './cimd.server';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup }));

const ID = 'https://claude.ai/oauth/client.json';
const HOSTS = ['chatgpt.com', 'claude.ai'];
const document = (overrides: Record<string, unknown> = {}) => ({
    client_id: ID,
    client_name: 'Claude',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
    token_endpoint_auth_method: 'none',
    ...overrides,
});
const jsonResponse = (body: unknown, init: ResponseInit = {}) =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        ...init,
    });

describe('fetchCimdClient', () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
        resetCimdCache();
        fetchMock.mockReset();
        lookup.mockReset().mockResolvedValue([{ address: '160.79.104.10', family: 4 }]);
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('returns the client a valid document describes', async () => {
        fetchMock.mockResolvedValue(jsonResponse(document()));
        expect(await fetchCimdClient(ID, HOSTS)).toEqual({
            clientId: ID,
            name: 'Claude',
            redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
        });
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    });

    it.each([
        ['a host that is not allowed', 'https://evil.example/client.json'],
        ['a lookalike host', 'https://claude.ai.evil.example/client.json'],
        ['plain http', 'http://claude.ai/client.json'],
        ['an IP literal', 'https://127.0.0.1/client.json'],
        ['credentials', 'https://user:pw@claude.ai/client.json'],
        ['a query', 'https://claude.ai/client.json?x=1'],
        ['a custom port', 'https://claude.ai:8443/client.json'],
        ['no path', 'https://claude.ai/'],
        ['a non-URL', 'app'],
    ])('never contacts %s', async (_name, clientId) => {
        expect(await fetchCimdClient(clientId, HOSTS)).toBeUndefined();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('accepts a subdomain of an allowed host', async () => {
        const id = 'https://app.claude.ai/client.json';
        fetchMock.mockResolvedValue(jsonResponse(document({ client_id: id })));
        expect(await fetchCimdClient(id, HOSTS)).toMatchObject({ clientId: id });
    });

    it('refuses a host that resolves to a private address', async () => {
        lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
        expect(await fetchCimdClient(ID, HOSTS)).toBeUndefined();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ['a redirect', new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/' } })],
        ['an error status', new Response('no', { status: 500 })],
        ['a non-JSON type', new Response('{}', { status: 200, headers: { 'Content-Type': 'text/html' } })],
        ['an oversize body', jsonResponse(JSON.stringify(document({ client_name: 'x'.repeat(20000) })))],
        ['malformed JSON', jsonResponse('{nope')],
        ['a client_id that is not its URL', jsonResponse(document({ client_id: 'https://claude.ai/other.json' }))],
        ['no redirect URIs', jsonResponse(document({ redirect_uris: [] }))],
        ['non-string redirect URIs', jsonResponse(document({ redirect_uris: [1] }))],
        ['a client secret method', jsonResponse(document({ token_endpoint_auth_method: 'client_secret_basic' }))],
    ])('refuses %s', async (_name, response) => {
        fetchMock.mockResolvedValue(response);
        expect(await fetchCimdClient(ID, HOSTS)).toBeUndefined();
    });

    it('refuses a host that hangs or fails', async () => {
        fetchMock.mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
        expect(await fetchCimdClient(ID, HOSTS)).toBeUndefined();
    });

    it('caches the answer, refusals included', async () => {
        fetchMock.mockResolvedValue(jsonResponse(document()));
        await fetchCimdClient(ID, HOSTS);
        await fetchCimdClient(ID, HOSTS);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('isNonPublicAddress', () => {
    it.each([
        '127.0.0.1',
        '10.1.2.3',
        '172.16.0.1',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '::1',
        'fd00::1',
        'fe80::1',
        '::ffff:10.0.0.1',
    ])('flags %s', (address) => expect(isNonPublicAddress(address)).toBe(true));
    it.each(['8.8.8.8', '160.79.104.10', '2606:4700::1'])('allows %s', (address) =>
        expect(isNonPublicAddress(address)).toBe(false));
});
