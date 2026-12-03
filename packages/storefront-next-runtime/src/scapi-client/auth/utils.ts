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
import type { UsidNamespace, UsidResolution, UsidSession } from './types';
import type { Logger } from '../../logger';
import { MAX_COOKIE_VALUE_LENGTH, SIGNATURE_CONTEXT, TOKEN_VERSION, USID_RENEWAL_WINDOW_MS } from './constants';

/** Reuses non-extractable HMAC keys for signed-USID verification in a warm server runtime. */
const USID_SIGNING_KEYS = new Map<string, Promise<CryptoKey>>();

/** Reuse server-only HMAC keys for shopper identity operations. */
export function getIdentitySigningKey(clientSecret: string): Promise<CryptoKey> {
    if (typeof process === 'undefined' || !process.versions?.node) {
        throw new Error('Shopper identity signing is server-only');
    }
    let key = USID_SIGNING_KEYS.get(clientSecret);
    if (!key) {
        key = crypto.subtle.importKey(
            'raw',
            new TextEncoder().encode(clientSecret),
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['sign', 'verify']
        );
        USID_SIGNING_KEYS.set(clientSecret, key);
    }
    return key;
}

/**
 * PKCE and authentication utilities using native Web Crypto APIs.
 *
 * This module provides cryptographic utilities for OAuth 2.0 PKCE flow
 * without any external dependencies, using only native browser/Node.js APIs.
 */

/**
 * Base64 URL-safe encoding of an ArrayBuffer.
 * Converts standard base64 to URL-safe format by replacing +/= characters.
 *
 * @param buffer - The ArrayBuffer to encode
 * @returns URL-safe base64 encoded string
 */
export function base64UrlEncode(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    const base64 = btoa(binary);
    // Convert to URL-safe base64
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

/**
 * Creates a cryptographically secure random code verifier for PKCE.
 *
 * Uses native Web Crypto API (crypto.getRandomValues) which provides
 * cryptographically secure random values. The output is 128 characters
 * using URL-safe alphabet (A-Za-z0-9-_).
 *
 * @returns A 128-character URL-safe random string suitable for PKCE code_verifier
 */
export function createCodeVerifier(): string {
    const URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const randomBytes = new Uint8Array(128);
    crypto.getRandomValues(randomBytes);

    let result = '';
    for (let i = 0; i < randomBytes.length; i++) {
        result += URL_ALPHABET[randomBytes[i] % URL_ALPHABET.length];
    }
    return result;
}

/**
 * Generates a code challenge from a code verifier using SHA-256.
 *
 * Uses native Web Crypto API (crypto.subtle.digest) to hash the verifier.
 * The result is base64url encoded without padding.
 *
 * @param codeVerifier - The code verifier to hash
 * @returns Promise resolving to the base64url-encoded SHA-256 hash
 * @throws Error if code challenge generation fails
 */
export async function generateCodeChallenge(codeVerifier: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(codeVerifier);
    const digest = await crypto.subtle.digest('SHA-256', data);
    const challenge = base64UrlEncode(digest);

    if (challenge.length === 0) {
        throw new Error('Problem generating code challenge');
    }

    return challenge;
}

/**
 * Parse out the code and usid from a redirect URL.
 *
 * @param urlString - A URL that contains `code` and `usid` query parameters,
 *                    typically returned when calling a Shopper Login endpoint
 * @returns An object containing the code and usid
 */
export function getCodeAndUsidFromUrl(urlString: string): { code: string; usid: string } {
    const url = new URL(urlString);
    const urlParams = new URLSearchParams(url.search);
    const usid = urlParams.get('usid') ?? '';
    const code = urlParams.get('code') ?? '';

    return { code, usid };
}

/**
 * Creates a Basic Authentication header value from client credentials.
 *
 * @param clientId - The client ID
 * @param clientSecret - The client secret
 * @returns The Basic auth header value (e.g., "Basic base64encoded...")
 */
export function createBasicAuthHeader(clientId: string, clientSecret: string): string {
    const credentials = `${clientId}:${clientSecret}`;
    const encoded = btoa(credentials);
    return `Basic ${encoded}`;
}

/**
 * Returns the HTTP(S) origin of a configured SCAPI base URL.
 *
 * @param baseUrl - SCAPI base URL, optionally including a path, query, or fragment
 * @throws Error when the value is not an HTTP(S) URL
 */
export function getOrigin(baseUrl: string): string {
    try {
        const url = new URL(baseUrl);
        if (url.protocol === 'http:' || url.protocol === 'https:') {
            return url.origin;
        }
    } catch (error) {
        throw new Error('baseUrl must be an HTTP(S) URL', { cause: error });
    }
    throw new Error('baseUrl must be an HTTP(S) URL');
}

/**
 * Creates the SLAS strict client auth header value (`x-slas-client-auth`) from client credentials.
 *
 * Unlike {@link createBasicAuthHeader}, the value is the raw Base64 encoding with no `Basic ` prefix.
 * SLAS validates it on `/oauth2/login`, where `Authorization` already carries the shopper credentials.
 *
 * @param clientId - The client ID
 * @param clientSecret - The client secret
 * @returns The raw Base64 encoding of `clientId:clientSecret`
 */
export function createSlasClientAuthHeader(clientId: string, clientSecret: string): string {
    return btoa(`${clientId}:${clientSecret}`);
}

/**
 * Extract a cookie value from the Set-Cookie response header.
 *
 * @param response - The fetch Response object
 * @param cookieName - The name of the cookie to extract
 * @returns The cookie value if found, undefined otherwise
 *
 * @example
 * ```typescript
 * const dwsid = extractCookieFromResponse(response, 'dwsid');
 * ```
 */
export function extractCookieFromResponse(response: Response, cookieName: string): string | undefined {
    // Headers.get() is case-insensitive per the Fetch API spec
    // (handles Set-Cookie, set-cookie, SET-COOKIE, etc.)
    const setCookieHeader = response.headers.get('set-cookie');
    if (!setCookieHeader) return undefined;

    // Parse Set-Cookie header for the specified cookie (format: "name=value; Path=/; ...")
    const regex = new RegExp(`${cookieName}=([^;]+)`);
    const match = setCookieHeader.match(regex);
    return match?.[1];
}

interface UsidConfig {
    logger?: Logger;
    clientSecret?: string;
    siteId: string;
}

/** Extract guest identity and consent only from an access token received directly from SLAS. */
export function getGuestIdentityFromFreshToken(
    token: string
): { usid: string; trackingConsent?: '0' | '1' } | undefined {
    try {
        const parts = token.split('.');
        if (parts.length !== 3 || !parts[1]) return undefined;
        const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as {
            sub?: unknown;
            isb?: unknown;
            exp?: unknown;
            dnt?: unknown;
        };
        if (
            typeof payload?.sub !== 'string' ||
            typeof payload.isb !== 'string' ||
            typeof payload.exp !== 'number' ||
            !Number.isFinite(payload.exp) ||
            payload.exp * 1000 <= Date.now()
        )
            return undefined;
        const identity = payload.isb.split('::');
        if (
            !identity.some((part) => part.startsWith('gcid:') && part.length > 5) ||
            identity.some((part) => part.startsWith('rcid:'))
        )
            return undefined;
        const matches = payload.sub.split('::').filter((part) => part.startsWith('usid:'));
        if (matches.length !== 1) return undefined;
        const usid = matches[0].slice(5);
        if (!isSafeUsid(usid)) return undefined;
        const trackingConsent =
            payload.dnt === true || payload.dnt === 'true' || payload.dnt === '1'
                ? '1'
                : payload.dnt === false || payload.dnt === 'false' || payload.dnt === '0'
                  ? '0'
                  : undefined;
        return { usid, trackingConsent };
    } catch {
        return undefined;
    }
}

/** Retain identity and expiry for debugging without logging a usable cookie signature. */
function maskUsidSignature(value: string): string {
    return `${value.slice(0, value.lastIndexOf('.'))}.[redacted]`;
}

function encodePayload(usid: string, expiresAt: number): string {
    const payload = JSON.stringify({ usid, exp: Math.floor(expiresAt / 1_000) });
    return base64UrlEncode(new TextEncoder().encode(payload).buffer);
}

function getSignatureInput(siteId: string, payload: string): ArrayBuffer {
    return new TextEncoder().encode(`${SIGNATURE_CONTEXT}\0${TOKEN_VERSION}\0${siteId}\0${payload}`).buffer;
}

function isSafeUsid(value: string): boolean {
    if (!value || value.length > 256) {
        return false;
    }
    return Array.from(value).every((character) => {
        const codePoint = character.codePointAt(0) ?? 0;
        return codePoint >= 0x21 && codePoint <= 0x7e;
    });
}

function validateLifetime(lifetimeSeconds: number): void {
    if (!Number.isFinite(lifetimeSeconds) || lifetimeSeconds <= 0) {
        throw new Error('USID lifetime must be a positive finite number of seconds');
    }
}

function base64UrlDecode(value: string): ArrayBuffer {
    if (!value || !/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
        throw new Error('Invalid base64url value');
    }
    const padded = value
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .padEnd(Math.ceil(value.length / 4) * 4, '=');
    const decoded = atob(padded);
    return Uint8Array.from(decoded, (character) => character.charCodeAt(0)).buffer;
}

function parsePayload(value: ArrayBuffer): { usid: string; exp: number } | undefined {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(value));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return undefined;
    }

    const keys = Object.keys(parsed).sort();
    if (keys.length !== 2 || keys[0] !== 'exp' || keys[1] !== 'usid') {
        return undefined;
    }

    const { usid, exp } = parsed as Record<string, unknown>;
    if (!isSafeUsid(typeof usid === 'string' ? usid : '') || !Number.isSafeInteger(exp) || Number(exp) <= 0) {
        return undefined;
    }

    return { usid: usid as string, exp: exp as number };
}

export function createUsidHelpers(config: UsidConfig): UsidNamespace & {
    /** Sign an identity obtained directly from a trusted server response. */
    signTrustedUsid(usid: string, lifetimeSeconds: number): Promise<UsidSession>;
} {
    function getClientSecret(): string {
        if (!config.clientSecret) {
            throw new Error('USID lifecycle requires a private SLAS client secret');
        }
        return config.clientSecret;
    }

    function getKey(): Promise<CryptoKey> {
        return getIdentitySigningKey(getClientSecret());
    }

    async function createSignature(payload: string): Promise<string> {
        const signature = await crypto.subtle.sign('HMAC', await getKey(), getSignatureInput(config.siteId, payload));
        return base64UrlEncode(signature);
    }

    async function hasValidSignature(payload: string, signature: string): Promise<boolean> {
        return crypto.subtle.verify(
            'HMAC',
            await getKey(),
            base64UrlDecode(signature),
            getSignatureInput(config.siteId, payload)
        );
    }

    async function issue(usid: string, lifetimeSeconds: number): Promise<UsidSession> {
        getClientSecret();
        validateLifetime(lifetimeSeconds);

        const expiresAt = Date.now() + lifetimeSeconds * 1_000;
        const payload = encodePayload(usid, expiresAt);
        let signature: string;
        try {
            signature = await createSignature(payload);
        } catch (error) {
            config.logger?.error('[CCT] USID signing failed', { reason: 'operational_error' });
            throw error;
        }
        const sessionValue = `${TOKEN_VERSION}.${payload}.${signature}`;

        return {
            usid,
            expiresAt,
            sessionValue,
        };
    }

    async function verify(value: string) {
        getClientSecret();
        const failed = (reason: 'malformed' | 'invalid' | 'expired', usid?: string) => {
            if (reason === 'expired')
                config.logger?.debug('[CCT] USID verification failed', {
                    reason,
                    usid,
                    signedUsid: maskUsidSignature(value),
                });
            else if (reason === 'invalid') config.logger?.warn('[CCT] USID verification failed', { reason });
            else config.logger?.debug('[CCT] USID verification failed', { reason });
            return { valid: false, reason } as const;
        };
        if (value.length > MAX_COOKIE_VALUE_LENGTH) return failed('malformed');
        const parts = value.split('.');
        if (parts.length !== 3) return failed('malformed');
        const [version, payload, signature] = parts;
        if (version !== TOKEN_VERSION || !payload || !signature) return failed('malformed');

        // Decode before cryptographic verification so invalid input and operational failures differ.
        try {
            base64UrlDecode(signature);
        } catch {
            return failed('malformed');
        }
        let isValid: boolean;
        try {
            isValid = await hasValidSignature(payload, signature);
        } catch (error) {
            config.logger?.error('[CCT] USID verification failed', { reason: 'operational_error' });
            throw error;
        }
        if (!isValid) return failed('invalid');
        try {
            const parsed = parsePayload(base64UrlDecode(payload));
            if (!parsed) return failed('malformed');
            const expiresAt = parsed.exp * 1_000;
            if (!Number.isSafeInteger(expiresAt)) return failed('malformed');
            if (expiresAt <= Date.now()) return failed('expired', parsed.usid);
            const result = { valid: true, usid: parsed.usid, expiresAt } as const;
            try {
                config.logger?.debug('[CCT] USID verified', {
                    signedUsid: maskUsidSignature(value),
                    usid: parsed.usid,
                });
            } catch {
                // Logging must not turn a verified identity into a new session.
            }
            return result;
        } catch {
            return failed('malformed');
        }
    }

    return {
        /** Sign a USID obtained from a trusted server response. */
        async signTrustedUsid(usid, lifetimeSeconds): Promise<UsidSession> {
            if (!isSafeUsid(usid)) throw new Error('Invalid trusted USID');
            const session = await issue(usid, lifetimeSeconds);
            config.logger?.debug('[CCT] USID signed from trusted identity', {
                signedUsid: maskUsidSignature(session.sessionValue),
                usid: session.usid,
            });
            return session;
        },
        async create({ lifetimeSeconds }): Promise<UsidSession> {
            const session = await issue(crypto.randomUUID(), lifetimeSeconds);
            config.logger?.debug('[CCT] USID created', {
                signedUsid: maskUsidSignature(session.sessionValue),
                usid: session.usid,
            });
            return session;
        },

        verify,

        async resolve({ value, lifetimeSeconds }): Promise<UsidResolution> {
            validateLifetime(lifetimeSeconds);
            if (!value) {
                const session = await issue(crypto.randomUUID(), lifetimeSeconds);
                config.logger?.debug('[CCT] USID created', {
                    signedUsid: maskUsidSignature(session.sessionValue),
                    usid: session.usid,
                });
                return { status: 'created', ...session };
            }

            const verified = await verify(value);
            if (!verified.valid) {
                const session = await issue(crypto.randomUUID(), lifetimeSeconds);
                config.logger?.debug('[CCT] USID replaced', {
                    signedUsid: maskUsidSignature(session.sessionValue),
                    usid: session.usid,
                });
                return { status: 'replaced', ...session };
            }

            const remainingLifetime = verified.expiresAt - Date.now();
            if (remainingLifetime <= USID_RENEWAL_WINDOW_MS) {
                const session = await issue(verified.usid, lifetimeSeconds);
                config.logger?.debug('[CCT] USID renewed', {
                    signedUsid: maskUsidSignature(session.sessionValue),
                    usid: session.usid,
                });
                return { status: 'renewed', ...session };
            }

            return {
                status: 'valid',
                usid: verified.usid,
                expiresAt: verified.expiresAt,
            };
        },

        async rotate({ lifetimeSeconds }): Promise<UsidSession> {
            const session = await issue(crypto.randomUUID(), lifetimeSeconds);
            config.logger?.debug('[CCT] USID rotated', {
                signedUsid: maskUsidSignature(session.sessionValue),
                usid: session.usid,
            });
            return session;
        },
    };
}
