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
import { RouterContextProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import {
    getOAuthSettings,
    isAcceptableRedirectUri,
    isRegisteredRedirectUri,
    reverseHost,
} from './client-registry.server';

const logger = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

const settingsFor = (oauth: unknown) => {
    const context = new RouterContextProvider();
    const config = structuredClone(mockConfig);
    config.security = { ...config.security, oauth: oauth as never };
    context.set(appConfigContext, config);
    return getOAuthSettings(context);
};

describe('isAcceptableRedirectUri', () => {
    const options = { schemePrefixes: ['com.acme'], allowLoopback: true };

    it.each([
        'https://acme.example/cb',
        'com.acme://callback',
        'com.acme.app://callback',
        'http://127.0.0.1/cb',
        'http://localhost:8080/cb',
        'http://[::1]/cb',
    ])('accepts %s', (uri) => expect(isAcceptableRedirectUri(uri, options)).toBe(true));

    it.each([
        'http://acme.example/cb',
        'acme://callback',
        'com.other.app://callback',
        'com.acmeevil://callback',
        'com.anonymous.app://callback',
        'javascript.alert://x',
        'https://acme.example/cb#frag',
        'https://user:pw@acme.example/cb',
        'not a url',
        '',
    ])('refuses %s', (uri) => expect(isAcceptableRedirectUri(uri, options)).toBe(false));

    it('rejects uppercase custom schemes that would be normalized by the browser', () => {
        expect(isAcceptableRedirectUri('Com.Acme.App://callback', options)).toBe(false);
    });

    it('refuses loopback unless allowed, and any custom scheme without a prefix', () => {
        expect(isAcceptableRedirectUri('http://127.0.0.1/cb')).toBe(false);
        expect(isAcceptableRedirectUri('http://127.0.0.1/cb', { allowLoopback: false })).toBe(false);
        expect(isAcceptableRedirectUri('com.acme.app://cb')).toBe(false);
        expect(isAcceptableRedirectUri('https://acme.example/cb')).toBe(true);
    });

    it('ignores a prefix that is not reverse-DNS', () => {
        expect(isAcceptableRedirectUri('app://cb', { schemePrefixes: ['app'] })).toBe(false);
    });
});

describe('reverseHost', () => {
    it('reverses a domain and refuses hosts without one', () => {
        expect(reverseHost('https://shop.Example.com')).toBe('com.example.shop');
        expect(reverseHost('http://localhost:5173')).toBeUndefined();
        expect(reverseHost('http://127.0.0.1:5173')).toBeUndefined();
        expect(reverseHost('nonsense')).toBeUndefined();
    });
});

describe('getOAuthSettings', () => {
    it('is disabled when unset', () => {
        expect(settingsFor(undefined).enabled).toBe(false);
    });

    it('is disabled without a registered client', () => {
        expect(settingsFor({ enabled: true, clients: [] }).enabled).toBe(false);
    });

    it('warns when a configured client has an invalid callback', () => {
        logger.warn.mockClear();
        settingsFor({
            enabled: true,
            schemePrefixes: ['com.acme'],
            clients: [{ clientId: 'app', redirectUris: ['sfcc://oauth/callback'] }],
        });
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('redirect'),
            expect.objectContaining({ clientId: 'app' })
        );
    });

    it('drops redirect URIs the registry cannot accept, and clients left with none', () => {
        const settings = settingsFor({
            enabled: true,
            clients: [
                { clientId: 'a', name: 'A', redirectUris: ['com.a.app://cb', 'http://evil.example/cb'] },
                { clientId: 'b', name: 'B', redirectUris: ['http://evil.example/cb'] },
            ],
            schemePrefixes: ['com.a'],
        });
        expect(settings.clients).toEqual([
            { clientId: 'a', name: 'A', redirectUris: ['com.a.app://cb'], kind: 'app', allowLoopback: false },
        ]);
    });

    it('drops custom schemes outside the prefixes and loopback unless the client opts in', () => {
        const settings = settingsFor({
            enabled: true,
            schemePrefixes: ['com.acme'],
            clients: [
                {
                    clientId: 'a',
                    name: 'A',
                    redirectUris: ['com.other.app://cb', 'http://127.0.0.1/cb', 'com.acme.app://cb'],
                },
                { clientId: 'b', name: 'B', allowLoopback: true, redirectUris: ['http://127.0.0.1/cb'] },
                { clientId: 'c', name: 'C', kind: 'agent', redirectUris: ['http://localhost/cb'] },
            ],
        });
        expect(settings.clients.map((c) => [c.clientId, c.redirectUris])).toEqual([
            ['a', ['com.acme.app://cb']],
            ['b', ['http://127.0.0.1/cb']],
            ['c', ['http://localhost/cb']],
        ]);
    });

    it('bounds the guest authorization attempt lifetime independently', () => {
        const client = { clientId: 'a', name: 'A', redirectUris: ['https://a.example/cb'] };
        expect(settingsFor({ enabled: true, clients: [client] }).guestAttemptTtlSeconds).toBe(600);
        expect(
            settingsFor({ enabled: true, clients: [client], guestAttemptTtlSeconds: 9999 }).guestAttemptTtlSeconds
        ).toBe(900);
        expect(
            settingsFor({ enabled: true, clients: [client], guestAttemptTtlSeconds: -1 }).guestAttemptTtlSeconds
        ).toBe(600);
    });

    it('bounds the fallback code lifetime', () => {
        const client = { clientId: 'a', name: 'A', redirectUris: ['https://a.example/cb'] };
        expect(settingsFor({ enabled: true, clients: [client] }).fallbackCodeTtlSeconds).toBe(60);
        expect(
            settingsFor({ enabled: true, fallbackCodeTtlSeconds: 9999, clients: [client] }).fallbackCodeTtlSeconds
        ).toBe(300);
        expect(
            settingsFor({ enabled: true, fallbackCodeTtlSeconds: -5, clients: [client] }).fallbackCodeTtlSeconds
        ).toBe(60);
    });
});

describe('isRegisteredRedirectUri', () => {
    const app = {
        clientId: 'a',
        name: 'A',
        kind: 'app' as const,
        redirectUris: ['http://127.0.0.1/cb', 'com.a.app://cb'],
    };
    const agent = {
        clientId: 'g',
        name: 'G',
        kind: 'agent' as const,
        redirectUris: ['https://chatgpt.com/connector/oauth/{callback_id}'],
    };

    it('lets an app use any port on a registered loopback URI, and only there', () => {
        expect(isRegisteredRedirectUri(app, 'http://127.0.0.1:53421/cb')).toBe(true);
        expect(isRegisteredRedirectUri(app, 'http://127.0.0.1:53421/other')).toBe(false);
        expect(isRegisteredRedirectUri(app, 'http://127.0.0.1:53421/cb?x=1')).toBe(false);
        expect(isRegisteredRedirectUri(app, 'http://localhost:53421/cb')).toBe(false);
        expect(isRegisteredRedirectUri(app, 'https://127.0.0.1:53421/cb')).toBe(false);
        expect(isRegisteredRedirectUri(app, 'com.a.app://cb:1')).toBe(false);
    });

    it('lets an agent use one path segment for the callback id, nothing broader', () => {
        expect(isRegisteredRedirectUri(agent, 'https://chatgpt.com/connector/oauth/abc_123-X')).toBe(true);
        expect(isRegisteredRedirectUri(agent, 'https://chatgpt.com/connector/oauth/a/b')).toBe(false);
        expect(isRegisteredRedirectUri(agent, 'https://chatgpt.com/connector/oauth/')).toBe(false);
        expect(isRegisteredRedirectUri(agent, 'https://chatgpt.com/connector/oauth/a?x=1')).toBe(false);
        expect(isRegisteredRedirectUri(agent, 'https://chatgpt.com.evil.example/connector/oauth/a')).toBe(false);
        expect(isRegisteredRedirectUri(agent, 'http://chatgpt.com/connector/oauth/a')).toBe(false);
        expect(isRegisteredRedirectUri(agent, 'https://chatgpt.com/connector/oauth/a#f')).toBe(false);
    });

    it('does not give an app the placeholder or an agent the loopback port rule', () => {
        expect(
            isRegisteredRedirectUri(
                { ...app, redirectUris: ['https://x.example/{callback_id}'] },
                'https://x.example/a'
            )
        ).toBe(false);
        expect(
            isRegisteredRedirectUri({ ...agent, redirectUris: ['http://127.0.0.1/cb'] }, 'http://127.0.0.1:1/cb')
        ).toBe(false);
    });
});
