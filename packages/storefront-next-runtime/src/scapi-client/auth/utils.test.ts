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
import { createAuthHelpers } from './index';
import type { AuthConfig } from './types';
import {
    base64UrlEncode,
    createUsidHelpers,
    createCodeVerifier,
    generateCodeChallenge,
    getCodeAndUsidFromUrl,
    createBasicAuthHeader,
    createSlasClientAuthHeader,
    extractCookieFromResponse,
    getOrigin,
} from './utils';

describe('auth/utils', () => {
    it('logs the USID payload without the signature', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const helpers = createUsidHelpers({ clientSecret: 'secret', siteId: 'site', logger });
        const created = await helpers.resolve({ lifetimeSeconds: 3600 });
        if (created.status === 'valid') throw new Error('expected new session');
        await helpers.resolve({ value: created.sessionValue, lifetimeSeconds: 3600 });
        await helpers.resolve({ value: 'not-a-cookie', lifetimeSeconds: 3600 });
        const [version, payload, signature] = created.sessionValue.split('.');
        const maskedUsid = `${version}.${payload}.[redacted]`;
        expect(logger.debug).toHaveBeenCalledWith('[CCT] USID created', { signedUsid: maskedUsid, usid: created.usid });
        expect(logger.debug).toHaveBeenCalledWith('[CCT] USID verified', {
            signedUsid: maskedUsid,
            usid: created.usid,
        });
        expect(JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).usid).toBe(created.usid);
        expect(await helpers.verify(maskedUsid)).toMatchObject({ valid: false });
        expect(logger.debug).toHaveBeenCalledWith('[CCT] USID verification failed', { reason: 'malformed' });
        const output = JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls));
        expect(output).toContain(created.usid);
        expect(output).not.toContain(created.sessionValue);
        expect(output).not.toContain(signature);
        expect(output).not.toContain('secret');
    });

    it('distinguishes expired and invalid signed USIDs in logs', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const helpers = createUsidHelpers({ clientSecret: 'secret', siteId: 'site', logger });
        vi.useFakeTimers();
        try {
            const session = await helpers.create({ lifetimeSeconds: 60 });
            const parts = session.sessionValue.split('.');
            parts[2] = `${parts[2][0] === 'A' ? 'B' : 'A'}${parts[2].slice(1)}`;
            await helpers.verify(parts.join('.'));
            expect(logger.warn).toHaveBeenCalledWith('[CCT] USID verification failed', { reason: 'invalid' });
            vi.advanceTimersByTime(61_000);
            await helpers.verify(session.sessionValue);
            expect(logger.debug).toHaveBeenCalledWith('[CCT] USID verification failed', {
                reason: 'expired',
                usid: session.usid,
                signedUsid: `${session.sessionValue.split('.').slice(0, 2).join('.')}.[redacted]`,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('reports cryptographic verification failures without logging the error', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const helpers = createUsidHelpers({ clientSecret: 'secret', siteId: 'site', logger });
        const session = await helpers.create({ lifetimeSeconds: 3600 });
        const verify = vi.spyOn(crypto.subtle, 'verify').mockRejectedValueOnce(new Error('sensitive error'));
        try {
            await expect(helpers.verify(session.sessionValue)).rejects.toThrow('sensitive error');
            expect(logger.error).toHaveBeenCalledWith('[CCT] USID verification failed', {
                reason: 'operational_error',
            });
            expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/sensitive error|secret/);
        } finally {
            verify.mockRestore();
        }
    });

    it('logs renewal with a non-replayable cookie and the same USID', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const helpers = createUsidHelpers({ clientSecret: 'secret', siteId: 'site', logger });
        vi.useFakeTimers();
        try {
            const original = await helpers.create({ lifetimeSeconds: 120 });
            vi.advanceTimersByTime(61_000);
            const renewed = await helpers.resolve({ value: original.sessionValue, lifetimeSeconds: 120 });
            expect(renewed.status).toBe('renewed');
            if (renewed.status !== 'renewed') throw new Error('expected renewal');
            expect(renewed.usid).toBe(original.usid);
            expect(logger.debug).toHaveBeenCalledWith('[CCT] USID renewed', {
                signedUsid: `${renewed.sessionValue.split('.').slice(0, 2).join('.')}.[redacted]`,
                usid: original.usid,
            });
            expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(renewed.sessionValue);
        } finally {
            vi.useRealTimers();
        }
    });

    it('logs signing failures without the underlying error or secret', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const helpers = createUsidHelpers({ clientSecret: 'private-signing-key', siteId: 'site', logger });
        const sign = vi.spyOn(crypto.subtle, 'sign').mockRejectedValueOnce(new Error('sensitive-crypto-error'));
        try {
            await expect(helpers.create({ lifetimeSeconds: 3600 })).rejects.toThrow('sensitive-crypto-error');
            expect(logger.error).toHaveBeenCalledWith('[CCT] USID signing failed', { reason: 'operational_error' });
            expect(JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls))).not.toMatch(
                /private-signing-key|sensitive-crypto-error/
            );
        } finally {
            sign.mockRestore();
        }
    });

    it('does not replace a valid USID if the logger throws', async () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const helpers = createUsidHelpers({ clientSecret: 'secret', siteId: 'site', logger });
        const original = await helpers.create({ lifetimeSeconds: 3600 });
        logger.debug.mockImplementation(() => {
            throw new Error('logger unavailable');
        });
        const verified = await helpers.verify(original.sessionValue);
        expect(verified).toMatchObject({ valid: true, usid: original.usid });
    });

    it('does not sign a USID in the browser', async () => {
        vi.stubGlobal('process', undefined);
        try {
            const helpers = createUsidHelpers({ clientSecret: 'secret', siteId: 'site' });
            await expect(helpers.create({ lifetimeSeconds: 3600 })).rejects.toThrow('server-only');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    describe('getOrigin', () => {
        it('returns the HTTP(S) origin without a path, query, or fragment', () => {
            expect(getOrigin('https://zzzz.api.commercecloud.salesforce.com/base?locale=en#products')).toBe(
                'https://zzzz.api.commercecloud.salesforce.com'
            );
        });

        it.each(['not-a-url', 'ftp://example.com'])('rejects a non-HTTP(S) URL: %s', (value) => {
            expect(() => getOrigin(value)).toThrow('baseUrl must be an HTTP(S) URL');
        });
    });

    describe('base64UrlEncode', () => {
        it('should encode an ArrayBuffer to URL-safe base64', () => {
            const data = new TextEncoder().encode('hello world');
            const result = base64UrlEncode(data.buffer);

            // Should not contain +, /, or =
            expect(result).not.toContain('+');
            expect(result).not.toContain('/');
            expect(result).not.toContain('=');

            // Should be non-empty
            expect(result.length).toBeGreaterThan(0);
        });

        it('should produce consistent output for same input', () => {
            const data = new TextEncoder().encode('test');
            const result1 = base64UrlEncode(data.buffer);
            const result2 = base64UrlEncode(new TextEncoder().encode('test').buffer);

            expect(result1).toBe(result2);
        });

        it('should handle empty buffer', () => {
            const result = base64UrlEncode(new ArrayBuffer(0));
            expect(result).toBe('');
        });
    });

    describe('createCodeVerifier', () => {
        it('should create a 128 character string', () => {
            const verifier = createCodeVerifier();
            expect(verifier.length).toBe(128);
        });

        it('should only contain URL-safe characters', () => {
            const verifier = createCodeVerifier();
            // URL-safe alphabet: A-Za-z0-9-_
            expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/);
        });

        it('should generate unique values', () => {
            const verifier1 = createCodeVerifier();
            const verifier2 = createCodeVerifier();

            expect(verifier1).not.toBe(verifier2);
        });

        it('should be cryptographically random', () => {
            // Generate multiple verifiers and check they have good distribution
            const verifiers = Array.from({ length: 100 }, () => createCodeVerifier());
            const uniqueVerifiers = new Set(verifiers);

            expect(uniqueVerifiers.size).toBe(100);
        });
    });

    describe('generateCodeChallenge', () => {
        it('should generate a code challenge from verifier', async () => {
            const verifier = createCodeVerifier();
            const challenge = await generateCodeChallenge(verifier);

            expect(challenge.length).toBeGreaterThan(0);
            // Should be URL-safe base64 (no +, /, =)
            expect(challenge).toMatch(/^[A-Za-z0-9_-]+$/);
        });

        it('should produce consistent output for same input', async () => {
            const verifier = 'test-verifier-string';
            const challenge1 = await generateCodeChallenge(verifier);
            const challenge2 = await generateCodeChallenge(verifier);

            expect(challenge1).toBe(challenge2);
        });

        it('should produce different output for different input', async () => {
            const challenge1 = await generateCodeChallenge('verifier1');
            const challenge2 = await generateCodeChallenge('verifier2');

            expect(challenge1).not.toBe(challenge2);
        });

        it('should produce SHA-256 hash length (43 characters for URL-safe base64)', async () => {
            const verifier = createCodeVerifier();
            const challenge = await generateCodeChallenge(verifier);

            // SHA-256 produces 32 bytes, base64 encoded = 43 characters (without padding)
            expect(challenge.length).toBe(43);
        });
    });

    describe('getCodeAndUsidFromUrl', () => {
        it('should extract code and usid from URL', () => {
            const url = 'https://example.com/callback?code=abc123&usid=user-456';
            const result = getCodeAndUsidFromUrl(url);

            expect(result.code).toBe('abc123');
            expect(result.usid).toBe('user-456');
        });

        it('should return empty strings when params are missing', () => {
            const url = 'https://example.com/callback';
            const result = getCodeAndUsidFromUrl(url);

            expect(result.code).toBe('');
            expect(result.usid).toBe('');
        });

        it('should handle URL with only code', () => {
            const url = 'https://example.com/callback?code=abc123';
            const result = getCodeAndUsidFromUrl(url);

            expect(result.code).toBe('abc123');
            expect(result.usid).toBe('');
        });

        it('should handle URL with only usid', () => {
            const url = 'https://example.com/callback?usid=user-456';
            const result = getCodeAndUsidFromUrl(url);

            expect(result.code).toBe('');
            expect(result.usid).toBe('user-456');
        });

        it('should handle URL with additional parameters', () => {
            const url = 'https://example.com/callback?code=abc123&usid=user-456&state=xyz&extra=param';
            const result = getCodeAndUsidFromUrl(url);

            expect(result.code).toBe('abc123');
            expect(result.usid).toBe('user-456');
        });

        it('should handle URL-encoded values', () => {
            const url = 'https://example.com/callback?code=abc%2B123&usid=user%3D456';
            const result = getCodeAndUsidFromUrl(url);

            expect(result.code).toBe('abc+123');
            expect(result.usid).toBe('user=456');
        });
    });

    describe('createBasicAuthHeader', () => {
        it('should create a Basic auth header', () => {
            const header = createBasicAuthHeader('client-id', 'client-secret');

            expect(header).toMatch(/^Basic /);
        });

        it('should base64 encode clientId:clientSecret', () => {
            const header = createBasicAuthHeader('myClient', 'mySecret');
            const encoded = header.replace('Basic ', '');
            const decoded = atob(encoded);

            expect(decoded).toBe('myClient:mySecret');
        });

        it('should handle special characters', () => {
            const header = createBasicAuthHeader('client:with:colons', 'secret+with+plus');
            const encoded = header.replace('Basic ', '');
            const decoded = atob(encoded);

            expect(decoded).toBe('client:with:colons:secret+with+plus');
        });
    });

    describe('createSlasClientAuthHeader', () => {
        it('should return raw base64 of clientId:clientSecret without a Basic prefix', () => {
            const header = createSlasClientAuthHeader('myClient', 'mySecret');

            expect(header).not.toMatch(/^Basic /);
            expect(atob(header)).toBe('myClient:mySecret');
        });

        it('should match the encoded portion of the Basic auth header', () => {
            expect(createSlasClientAuthHeader('client-id', 'client-secret')).toBe(
                createBasicAuthHeader('client-id', 'client-secret').replace('Basic ', '')
            );
        });

        it('should handle special characters', () => {
            const header = createSlasClientAuthHeader('client:with:colons', 'secret+with+plus');

            expect(atob(header)).toBe('client:with:colons:secret+with+plus');
        });
    });

    describe('extractCookieFromResponse', () => {
        const createMockResponse = (setCookieHeader?: string | null) => {
            const headers = {
                get: (name: string) => (name.toLowerCase() === 'set-cookie' ? (setCookieHeader ?? null) : null),
            } as unknown as Headers;

            return {
                headers,
            } as unknown as Response;
        };

        it('should return undefined when Set-Cookie header is missing', () => {
            const response = createMockResponse(undefined);

            const result = extractCookieFromResponse(response, 'dwsid');

            expect(result).toBeUndefined();
        });

        it('should return undefined when cookie is not present in header', () => {
            const response = createMockResponse('other=value; Path=/; HttpOnly');

            const result = extractCookieFromResponse(response, 'dwsid');

            expect(result).toBeUndefined();
        });

        it('should return cookie value when present in header', () => {
            const response = createMockResponse('dwsid=my-cookie-value; Path=/; HttpOnly');

            const result = extractCookieFromResponse(response, 'dwsid');

            expect(result).toBe('my-cookie-value');
        });
    });
});

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);
const GENERATED_USID = '4e90feaa-8a83-4f98-9984-7742ecb85a36';

function encodeBase64Url(value: Uint8Array): string {
    return btoa(String.fromCharCode(...value))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

async function signPayload(payload: object, clientSecret = 'test-client-secret', siteId = 'RefArch'): Promise<string> {
    const encodedPayload = encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
    const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(clientSecret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const signatureInput = new TextEncoder().encode(`sfnext:usid\0v1\0${siteId}\0${encodedPayload}`);
    const signature = await crypto.subtle.sign('HMAC', key, signatureInput);
    return `v1.${encodedPayload}.${encodeBase64Url(new Uint8Array(signature))}`;
}

function createAuth(overrides: Partial<Pick<AuthConfig, 'clientSecret' | 'siteId'>> = {}) {
    return createAuthHelpers({
        shopperLoginClient: {} as AuthConfig['shopperLoginClient'],
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        redirectUri: 'https://example.com/callback',
        organizationId: 'f_ecom_test',
        siteId: 'RefArch',
        baseUrl: 'https://example.api.commercecloud.salesforce.com',
        ...overrides,
    });
}

describe('CCT USID lifecycle', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(GENERATED_USID);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('creates a signed identity without exposing cookie transport details', async () => {
        const auth = createAuth();
        const created = await auth.usid.create({ lifetimeSeconds: 3_600 });

        expect(created).toMatchObject({
            usid: GENERATED_USID,
            expiresAt: NOW + 3_600_000,
            sessionValue: expect.any(String),
        });
        expect(created).not.toHaveProperty('cookieAction');
        expect(created.sessionValue.split('.')).toHaveLength(3);

        const [, encodedPayload] = created.sessionValue.split('.');
        const payload = JSON.parse(
            new TextDecoder().decode(Uint8Array.from(atob(encodedPayload), (c) => c.charCodeAt(0)))
        );
        expect(payload).toEqual({ usid: GENERATED_USID, exp: Math.floor((NOW + 3_600_000) / 1_000) });
    });

    it('verifies a signed identity and returns only the trusted raw USID and expiry', async () => {
        const auth = createAuth();
        const created = await auth.usid.create({ lifetimeSeconds: 3_600 });

        const verified = await auth.usid.verify(created.sessionValue);

        expect(verified).toEqual({
            valid: true,
            usid: GENERATED_USID,
            expiresAt: NOW + 3_600_000,
        });
    });

    it('rejects a correctly signed identity after its embedded expiry', async () => {
        const auth = createAuth();
        const created = await auth.usid.create({ lifetimeSeconds: 60 });
        vi.setSystemTime(NOW + 60_001);

        const verified = await auth.usid.verify(created.sessionValue);

        expect(verified).toEqual({ valid: false, reason: 'expired' });
    });

    it('rejects malformed cookie values without throwing', async () => {
        const auth = createAuth();

        await expect(auth.usid.verify('v1.%%%.$$$')).resolves.toEqual({
            valid: false,
            reason: 'malformed',
        });
    });

    it.each([
        0,
        -1,
        Number.NaN,
        Number.POSITIVE_INFINITY,
    ])('rejects an invalid guest lifetime of %s seconds', async (lifetimeSeconds) => {
        const auth = createAuth();

        await expect(auth.usid.create({ lifetimeSeconds })).rejects.toThrow(
            'USID lifetime must be a positive finite number of seconds'
        );
    });

    it('reuses a valid identity without writing the cookie before the renewal window', async () => {
        const auth = createAuth();
        const created = await auth.usid.create({ lifetimeSeconds: 400 });
        vi.setSystemTime(NOW + 339_999);

        const resolved = await auth.usid.resolve({
            value: created.sessionValue,
            lifetimeSeconds: 400,
        });

        expect(resolved).toEqual({
            status: 'valid',
            usid: GENERATED_USID,
            expiresAt: NOW + 400_000,
        });
    });

    it('renews the same identity within the final minute of its configured lifetime', async () => {
        const auth = createAuth();
        const created = await auth.usid.create({ lifetimeSeconds: 400 });
        vi.setSystemTime(NOW + 340_000);

        const resolved = await auth.usid.resolve({
            value: created.sessionValue,
            lifetimeSeconds: 400,
        });

        expect(resolved).toMatchObject({
            status: 'renewed',
            usid: GENERATED_USID,
            expiresAt: NOW + 740_000,
            sessionValue: expect.any(String),
        });
    });

    it.each([
        ['missing', undefined],
        ['malformed', 'not-a-session-value'],
    ])('creates a new identity when the cookie is %s', async (_description, value) => {
        const auth = createAuth();

        const resolved = await auth.usid.resolve({ value, lifetimeSeconds: 3_600 });

        expect(resolved).toMatchObject({
            status: value ? 'replaced' : 'created',
            usid: GENERATED_USID,
            sessionValue: expect.any(String),
        });
    });

    it('replaces an expired identity instead of renewing it', async () => {
        const auth = createAuth();
        const created = await auth.usid.create({ lifetimeSeconds: 60 });
        vi.setSystemTime(NOW + 60_001);
        vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('590bbb05-f4c1-4b64-9da8-a97e93a8907d');

        const resolved = await auth.usid.resolve({
            value: created.sessionValue,
            lifetimeSeconds: 3_600,
        });

        expect(resolved).toMatchObject({
            status: 'replaced',
            usid: '590bbb05-f4c1-4b64-9da8-a97e93a8907d',
            sessionValue: expect.any(String),
        });
    });

    it('rotates to a newly generated identity', async () => {
        const auth = createAuth();

        const rotated = await auth.usid.rotate({ lifetimeSeconds: 3_600 });

        expect(rotated).toMatchObject({
            usid: GENERATED_USID,
            sessionValue: expect.any(String),
        });
    });

    it('binds signatures to the configured site ID', async () => {
        const signed = await createAuth({ siteId: 'RefArch' }).usid.create({ lifetimeSeconds: 3_600 });

        await expect(createAuth({ siteId: 'SiteGenesis' }).usid.verify(signed.sessionValue)).resolves.toEqual({
            valid: false,
            reason: 'invalid',
        });
    });

    it('invalidates signed identities when the signing secret changes', async () => {
        const signed = await createAuth({ clientSecret: 'old-secret' }).usid.create({ lifetimeSeconds: 3_600 });

        await expect(createAuth({ clientSecret: 'new-secret' }).usid.verify(signed.sessionValue)).resolves.toEqual({
            valid: false,
            reason: 'invalid',
        });
    });

    it('rejects a token whose signed payload was modified', async () => {
        const auth = createAuth();
        const signed = await auth.usid.create({ lifetimeSeconds: 3_600 });
        const [version, payload, signature] = signed.sessionValue.split('.');
        const tamperedPayload = `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}`;

        await expect(auth.usid.verify(`${version}.${tamperedPayload}.${signature}`)).resolves.toEqual({
            valid: false,
            reason: 'invalid',
        });
    });

    it('reuses the signing key across auth helpers in one warm runtime', async () => {
        const importKey = vi.spyOn(globalThis.crypto.subtle, 'importKey');
        const auth = createAuth({ clientSecret: 'warm-runtime-secret' });
        const secondAuth = createAuth({ clientSecret: 'warm-runtime-secret' });
        const first = await auth.usid.create({ lifetimeSeconds: 3_600 });

        await auth.usid.verify(first.sessionValue);
        await secondAuth.usid.rotate({ lifetimeSeconds: 3_600 });

        expect(importKey).toHaveBeenCalledTimes(1);
    });

    it('requires a private SLAS client secret only when USID lifecycle helpers are used', async () => {
        const auth = createAuth({ clientSecret: undefined });

        await expect(auth.usid.create({ lifetimeSeconds: 3_600 })).rejects.toThrow(
            'USID lifecycle requires a private SLAS client secret'
        );
    });

    it.each([
        [{ usid: GENERATED_USID, exp: `${Math.floor(NOW / 1_000) + 3_600}` }],
        [{ usid: GENERATED_USID, exp: Math.floor(NOW / 1_000) + 3_600, siteId: 'RefArch' }],
        [{ usid: 'contains whitespace', exp: Math.floor(NOW / 1_000) + 3_600 }],
    ])('rejects a signed payload outside the versioned USID contract', async (payload) => {
        const auth = createAuth();
        const value = await signPayload(payload);

        await expect(auth.usid.verify(value)).resolves.toEqual({ valid: false, reason: 'malformed' });
    });

    it('rejects an oversized cookie before attempting signature verification', async () => {
        const auth = createAuth();

        await expect(auth.usid.verify(`v1.${'a'.repeat(1_025)}.signature`)).resolves.toEqual({
            valid: false,
            reason: 'malformed',
        });
    });

    it('does not impose local constraints on the ECOM-validated site ID', async () => {
        const auth = createAuth({ siteId: '' });

        await expect(auth.usid.create({ lifetimeSeconds: 3_600 })).resolves.toMatchObject({
            usid: GENERATED_USID,
            sessionValue: expect.any(String),
        });
    });
});
