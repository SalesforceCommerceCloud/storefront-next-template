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
import type { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createProtectedStateCodec } from '@/scapi';
import { getSlasClientSecret } from '@/lib/api-clients.server';
import { getAppOrigin } from '@/lib/origin';
import { getOAuthSettings } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import type { OAuthAuthorizationRequest } from '@/extensions/graphql-transport-http/lib/oauth/request.server';

type Context = Readonly<RouterContextProvider>;

const PURPOSE = 'oauth-code';
const KEY_ID = 'oauth-code-v1';
const HKDF_INFO = 'sfnext-oauth-code-v1';

/** What a fallback code carries: the shopper's SLAS refresh token and everything the token endpoint re-checks. */
export interface FallbackCodePayload {
    refreshToken: string;
    guestBasket?: 'unavailable';
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    /** Expiry, epoch seconds. */
    exp: number;
}

/**
 * HKDF-SHA256 of the SLAS client secret into a 256-bit key. A leaked code key does not reveal the secret, and the
 * `info` label keeps the key apart from any other use of the secret.
 */
async function deriveKey(secret: string, info = HKDF_INFO): Promise<Uint8Array> {
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, [
        'deriveBits',
    ]);
    const bits = await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(info) },
        material,
        256
    );
    return new Uint8Array(bits);
}

/**
 * The codec for fallback codes, or `null` when the SLAS client is public (no secret): token-only sign-in mechanisms
 * (passwordless OTP, magic link, passkey) cannot complete an OAuth request then.
 *
 * @env SFNEXT_OAUTH_CODE_SECRET - required for public SLAS clients. Use at least 32 bytes of random entropy; protects SLAS authorization codes. Example: a securely generated secret stored in a secret manager.
 * @env COMMERCE_API_SLAS_SECRET - optional. SLAS private-client secret; the sealing key is derived from it when the OAuth secret is unset. Example: `'s3cr3t-value'`.
 */
async function getCodec(context: Context, purpose = PURPOSE) {
    const secret =
        purpose === 'oauth-slas-code' || purpose === 'oauth-guest-context'
            ? process.env.SFNEXT_OAUTH_CODE_SECRET || getSlasClientSecret()
            : getSlasClientSecret();
    const siteId = context.get(siteContext)?.site.id;
    if (
        (purpose === 'oauth-slas-code' || purpose === 'oauth-guest-context') &&
        process.env.SFNEXT_OAUTH_CODE_SECRET &&
        !isSlasCodeSealingAvailable()
    )
        return null;
    if (!secret || !siteId) return null;
    const codec = createProtectedStateCodec([
        { id: KEY_ID, key: await deriveKey(secret, purpose === PURPOSE ? HKDF_INFO : `sfnext-${purpose}-v1`) },
    ]);
    return { codec, binding: { purpose, siteId, origin: getAppOrigin(context) } };
}

/** Verified guest identity bound to the exact authorization attempt, never the guest access token. */
export interface GuestOAuthContext {
    usid: string;
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    state: string;
    exp: number;
}

/** Seal a verified guest identity for this deployment, site and OAuth attempt. */
export async function sealGuestOAuthContext(
    context: Context,
    payload: Omit<GuestOAuthContext, 'exp'>,
    guestTokenExpiryMs?: number
): Promise<string> {
    const sealer = await getCodec(context, 'oauth-guest-context');
    if (!sealer) throw new Error('OAuth guest context requires an OAuth code secret');
    const attemptExpiry = Math.floor(Date.now() / 1000) + (getOAuthSettings(context).guestAttemptTtlSeconds ?? 600);
    const exp =
        guestTokenExpiryMs === undefined
            ? attemptExpiry
            : Math.min(attemptExpiry, Math.floor(guestTokenExpiryMs / 1000));
    return sealer.codec.seal({ ...payload, exp }, sealer.binding);
}

/** Open a protected guest identity, rejecting invalid, expired or cross-deployment values. */
export async function openGuestOAuthContext(context: Context, value: string): Promise<GuestOAuthContext | null> {
    const sealer = await getCodec(context, 'oauth-guest-context');
    if (!sealer) return null;
    try {
        const payload = (await sealer.codec.open(value, sealer.binding)) as Partial<GuestOAuthContext> | null;
        if (
            !payload ||
            !payload.usid ||
            !payload.clientId ||
            !payload.redirectUri ||
            !payload.codeChallenge ||
            !payload.state ||
            typeof payload.exp !== 'number' ||
            payload.exp * 1000 <= Date.now() ||
            [payload.usid, payload.clientId, payload.redirectUri, payload.codeChallenge, payload.state].some(
                (field) => typeof field !== 'string'
            )
        )
            return null;
        return payload as GuestOAuthContext;
    } catch {
        return null;
    }
}

/** Whether password authorization codes can be sealed for this deployment. */
export const isSlasCodeSealingAvailable = (): boolean => {
    const secret = process.env.SFNEXT_OAUTH_CODE_SECRET;
    return secret ? new TextEncoder().encode(secret).length >= 32 : Boolean(getSlasClientSecret());
};

/** Whether fallback codes can be issued here: needs a SLAS client secret. */
export const isFallbackCodeAvailable = (): boolean => Boolean(getSlasClientSecret());

/** A SLAS code is an opaque token; a fallback code is a compact JWE (five dot-separated parts). */
export const isFallbackCode = (code: string): boolean => code.split('.').length === 5;

/**
 * Seals the shopper's refresh token as the authorization code for a token-only sign-in. The code is short-lived,
 * bound to the client, redirect URI and PKCE challenge, and readable only by this deployment's secret.
 *
 * @throws when the SLAS client is public
 */
export async function sealFallbackCode(
    context: Context,
    request: OAuthAuthorizationRequest,
    refreshToken: string
): Promise<string> {
    const sealer = await getCodec(context);
    if (!sealer) throw new Error('Fallback codes need a private SLAS client');
    const payload: FallbackCodePayload = {
        refreshToken,
        ...(request.guest ? { guestBasket: 'unavailable' as const } : {}),
        clientId: request.client.clientId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
        exp: Math.floor(Date.now() / 1000) + getOAuthSettings(context).fallbackCodeTtlSeconds,
    };
    return sealer.codec.seal(payload, sealer.binding);
}

/** Opens a fallback code; `null` when it is not one of ours (tampered, other site, other purpose, wrong secret) or expired. */
export async function openFallbackCode(context: Context, code: string): Promise<FallbackCodePayload | null> {
    const sealer = await getCodec(context);
    if (!sealer) return null;
    try {
        const value = (await sealer.codec.open(code, sealer.binding)) as Partial<FallbackCodePayload> | null;
        if (
            !value ||
            typeof value.refreshToken !== 'string' ||
            typeof value.clientId !== 'string' ||
            typeof value.redirectUri !== 'string' ||
            typeof value.codeChallenge !== 'string' ||
            (value.guestBasket !== undefined && value.guestBasket !== 'unavailable') ||
            typeof value.exp !== 'number' ||
            value.exp * 1000 <= Date.now()
        ) {
            return null;
        }
        return value as FallbackCodePayload;
    } catch {
        return null;
    }
}

/** Opaque authorization code wrapping a SLAS code and the original request's client and redirect. */
export interface BoundSlasCode {
    code: string;
    usid?: string;
    guestBasket?: 'pending' | 'unavailable';
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    exp: number;
}

const BOUND_PREFIX = 'sfcc1.';

/** Bind an upstream one-time code to the exact OAuth request before returning it to an app. */
export async function sealSlasCode(
    context: Context,
    request: OAuthAuthorizationRequest,
    code: string,
    usid?: string,
    guestBasket?: BoundSlasCode['guestBasket']
): Promise<string> {
    const sealer = await getCodec(context, 'oauth-slas-code');
    if (!sealer) throw new Error('OAuth authorization codes need SFNEXT_OAUTH_CODE_SECRET or a private SLAS client');
    const payload: BoundSlasCode = {
        code,
        ...(usid ? { usid } : {}),
        ...(guestBasket ? { guestBasket } : {}),
        clientId: request.client.clientId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
        exp: Math.floor(Date.now() / 1000) + getOAuthSettings(context).fallbackCodeTtlSeconds,
    };
    return BOUND_PREFIX + (await sealer.codec.seal(payload, sealer.binding));
}

/** Open a code bound to this deployment and reject malformed or expired payloads. */
export async function openSlasCode(context: Context, code: string): Promise<BoundSlasCode | null> {
    if (!code.startsWith(BOUND_PREFIX)) return null;
    const sealer = await getCodec(context, 'oauth-slas-code');
    if (!sealer) return null;
    try {
        const value = (await sealer.codec.open(
            code.slice(BOUND_PREFIX.length),
            sealer.binding
        )) as Partial<BoundSlasCode> | null;
        if (
            !value ||
            typeof value.code !== 'string' ||
            !value.code ||
            typeof value.clientId !== 'string' ||
            typeof value.redirectUri !== 'string' ||
            typeof value.codeChallenge !== 'string' ||
            typeof value.exp !== 'number' ||
            value.exp * 1000 <= Date.now() ||
            (value.usid !== undefined && typeof value.usid !== 'string') ||
            (value.guestBasket !== undefined && value.guestBasket !== 'pending' && value.guestBasket !== 'unavailable')
        )
            return null;
        return value as BoundSlasCode;
    } catch {
        return null;
    }
}

const used = new Map<string, number>();

/**
 * Best-effort single use: remembers a code in this instance's memory until it expires. Another instance does not see
 * it, so this does not enforce single use across instances. Private-client SLAS refresh tokens can be reused; refresh
 * token rotation does not close that gap. The code remains bound to the app's PKCE verifier. Returns `false` when the
 * code was already used here.
 */
export function markFallbackCodeUsed(code: string, expiresAtSeconds: number): boolean {
    const now = Date.now();
    for (const [key, expiry] of used) if (expiry < now) used.delete(key);
    const key = code.slice(-43);
    if (used.has(key)) return false;
    used.set(key, expiresAtSeconds * 1000);
    return true;
}

/** Test hook: forgets every used code. */
export const resetUsedFallbackCodes = (): void => used.clear();
