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

import type { Client } from 'openapi-fetch';
import type { Logger } from '../../logger';
import type { ShopperLogin } from '../types';
import type { ProxyClient } from '../proxy-types';
import type { operations as shopperLoginOps } from '../generated/auth-v1.operations';

/** WebAuthn credential as returned by the browser's navigator.credentials API. */
export type PublicKeyCredentialJson = ShopperLogin.schemas['PublicKeyCredentialJson'];

/**
 * Re-export TokenResponse from the generated SLAS types for convenience.
 * This is the base response structure from SLAS token endpoints.
 */
export type TokenResponse = ShopperLogin.schemas['TokenResponse'];

/** Unique shopper identifier returned by SLAS. */
export type Usid = TokenResponse['usid'];

/**
 * Authentication response returned by all auth methods.
 *
 * Extends TokenResponse with the dwsid (DemandWare Session ID) which is
 * automatically extracted from the Set-Cookie response header. The dwsid
 * is used by hybrid storefronts for session management.
 */
export type AuthResponse = TokenResponse & {
    /** DemandWare Session ID extracted from Set-Cookie header (for hybrid storefronts) */
    dwsid?: string;
};

/**
 * Raw token result from SLAS API before processing.
 * Contains the parsed token data and the raw HTTP Response for header extraction.
 * @internal
 */
export interface RawTokenResult {
    /** Parsed token response data */
    data: TokenResponse;
    /** Raw fetch Response for accessing headers (e.g., Set-Cookie) */
    response: Response;
}

/**
 * The ShopperLogin client type used internally by auth helpers.
 */
export type ShopperLoginClient = ProxyClient<Client<ShopperLogin.endpoints>, typeof shopperLoginOps>;

/** Dedicated public-client configuration; never inherits ordinary shopper credentials. */
export type TrustedAgentConfig = Pick<
    AuthConfig,
    'shopperLoginClient' | 'clientId' | 'organizationId' | 'siteId' | 'redirectUri'
>;

export interface TrustedAgentAuthorizeOptions {
    /** Exact registered shopper login; not a customer number. */
    loginId: string;
    /** Optional server-prepared verifier, already persisted in a protected authorization transaction. */
    codeVerifier?: string;
}

export interface TrustedAgentAuthorization {
    authorizationUrl: string;
    /** Server-only transaction secret. Persist in protected HttpOnly state. */
    codeVerifier: string;
}

export interface TrustedAgentExchangeOptions extends TrustedAgentAuthorizeOptions {
    code: string;
    codeVerifier: string;
    /** Provider callback state, when supplied; not an application-generated authorize parameter. */
    state?: string;
    /** Protected current USID for renewal only. Omit when switching shoppers. */
    usid?: string;
    /** Protected current actor for renewal. Never accept from browser input. */
    agentId?: string;
}

/** Parsed identity, not proof of JWT signature verification. Times are milliseconds. */
export interface TrustedAgentIdentity {
    loginId: string;
    customerId: string;
    agentId: string;
    usid: string;
    tokenExpiresAt: number;
}

/** TAOB deliberately has no refresh credential and is not an ordinary AuthResponse. */
export interface TrustedAgentResponse {
    accessToken: string;
    identity: TrustedAgentIdentity;
    dwsid?: string;
}

export interface TrustedAgentHelpers {
    authorizeRegistered(options: TrustedAgentAuthorizeOptions): Promise<TrustedAgentAuthorization>;
    exchangeCode(options: TrustedAgentExchangeOptions): Promise<TrustedAgentResponse>;
}

/**
 * Configuration required to create auth helpers.
 *
 * These parameters are provided at client creation time and are used
 * by all auth methods automatically.
 */
export interface AuthConfig {
    /** Host logger controls level filtering and request correlation. */
    logger?: Logger;
    /** The configured ShopperLogin client instance */
    shopperLoginClient: ShopperLoginClient;
    /** SLAS client ID */
    clientId: string;
    /** SLAS client secret (required for private client operations) */
    clientSecret?: string;
    /** OAuth redirect URI - must be registered in SLAS */
    redirectUri: string;
    /** Commerce Cloud organization ID */
    organizationId: string;
    /** Commerce Cloud site ID (channel ID) */
    siteId: string;
    /** Base URL for Commerce API (e.g., 'https://{shortCode}.api.commercecloud.salesforce.com') */
    baseUrl: string;
    /** Direct SCAPI proxy URL for workspace environments. When set, guest login uses client_credentials grant directly. */
    proxyHost?: string;
}

/** Internal CCT cache state for one server-derived cache key. */
export interface ClientContextTokenCacheEntry {
    clientContextToken: string;
    expiresAt: number;
    refreshAt: number;
    /** Number of consecutive failed proactive refresh attempts for this CCT. */
    refreshFailureCount?: number;
    /** Earliest time a proactive refresh may retry while this CCT remains valid. */
    nextRefreshAttemptAt?: number;
    /** Prevents a late rejected request from deleting a newer cached CCT. */
    cacheVersion: string;
}

/** Request-time view of the CCT selected from the cache. */
export interface ClientContextTokenSnapshot {
    clientContextToken: string;
    /** Identifies the cached CCT used by this request for conditional invalidation. */
    cacheVersion: string;
}

/**
 * Internal asynchronous storage contract for CCT state.
 *
 * The default provider is module-local memory for a warm Lambda. This contract
 * permits a future shared provider without changing the CCT manager.
 */
export interface ClientContextTokenCacheProvider {
    get(key: string): Promise<ClientContextTokenCacheEntry | undefined>;
    set(key: string, entry: ClientContextTokenCacheEntry): Promise<void>;
    /** Replaces an entry only when its CCT version still matches. */
    update(key: string, expectedCacheVersion: string, entry: ClientContextTokenCacheEntry): Promise<boolean>;
    delete(key: string, expectedCacheVersion: string): Promise<boolean>;
}

/** Result of acquiring or joining the current CCT acquisition for a cache key. */
export interface ClientContextTokenAcquisition {
    promise: Promise<ClientContextTokenSnapshot>;
    started: boolean;
}

/** CCT response fields derived from the generated SLAS token response. */
export type ClientContextTokenResponse = Pick<TokenResponse, 'access_token' | 'expires_in' | 'token_type'>;

/**
 * CCT token request body derived from the generated SLAS token request.
 *
 * The checked-in SLAS schema does not yet declare the required CCT `hint`, so
 * this adds only that platform field rather than duplicating the request type.
 */
export type ClientContextTokenRequest = ShopperLogin.schemas['TokenRequest'] & {
    hint: 'client_context';
};

/** Dependencies for the server-only CCT manager. */
export interface ClientContextTokenManagerConfig
    extends Pick<AuthConfig, 'shopperLoginClient' | 'baseUrl' | 'organizationId' | 'clientId' | 'siteId' | 'logger'> {
    /** Required because CCT acquisition uses a confidential SLAS client. */
    clientSecret: string;
    cacheProvider?: ClientContextTokenCacheProvider;
    now?: () => number;
    /** Supplies jitter for proactive refresh retry backoff. */
    random?: () => number;
    createVersion?: () => string;
}

/** Server-only CCT lifecycle methods. */
export interface ClientContextTokenManager {
    getToken(): Promise<ClientContextTokenSnapshot>;
    recoverToken(rejectedCacheVersion: string): Promise<ClientContextTokenSnapshot>;
}

/**
 * Options for guest login.
 */
export interface LoginAsGuestOptions {
    /** Unique Shopper Identifier to link to a previous session */
    usid?: string;
    /** Enable Do Not Track for the user */
    dnt?: boolean;
}

/**
 * Options for registered user login with credentials.
 */
export interface LoginWithCredentialsOptions {
    /** User's email/username */
    username: string;
    /** User's password */
    password: string;
    /** Unique Shopper Identifier to link to a previous session */
    usid?: string;
    /** Enable Do Not Track for the user */
    dnt?: boolean;
}

/**
 * Options for {@link AuthNamespace.loginForCode}.
 */
export interface LoginForCodeOptions {
    /** User's email/username */
    username: string;
    /** User's password */
    password: string;
    /** Unique Shopper Identifier to link to a previous session */
    usid?: string;
    /** S256 PKCE challenge the returned code is bound to */
    codeChallenge: string;
}

/** Unredeemed SLAS authorization code. */
export interface LoginForCodeResult {
    code: string;
    usid?: string;
    /** The SLAS redirect URI the code was issued for; required again when redeeming it. */
    redirectUri: string;
}

/**
 * Options for {@link AuthNamespace.exchangeAuthorizationCode}.
 */
export interface ExchangeAuthorizationCodeOptions {
    code: string;
    /** PKCE verifier matching the challenge the code was issued for */
    codeVerifier: string;
    /** Defaults to the configured SLAS redirect URI */
    redirectUri?: string;
    usid?: string;
    dnt?: boolean;
}

/**
 * Options for refreshing an access token.
 */
export interface RefreshTokenOptions {
    /** The refresh token to exchange for a new access token */
    refreshToken: string;
    /** Enable Do Not Track for the user */
    dnt?: boolean;
}

/**
 * Options for logging out a user.
 */
export interface LogoutOptions {
    /** The current access token */
    accessToken: string;
    /** The current refresh token */
    refreshToken: string;
}

/**
 * Delivery modes for passwordless login and password reset.
 * - 'callback': SLAS calls your callback URL with the token (requires Marketing Cloud for email)
 * - 'sms': SLAS sends an SMS with the code directly
 * - 'email': SLAS sends an email with the OTP code directly (no Marketing Cloud needed)
 */
export type PasswordActionMode = 'callback' | 'sms' | 'email';

/**
 * Options for initiating passwordless login.
 */
export interface PasswordlessAuthorizeOptions {
    /** User identifier (email or phone) */
    userId: string;
    /** Callback URI for the magic link (required for 'callback' mode) */
    callbackUri?: string;
    /** Unique Shopper Identifier to link to a previous session */
    usid?: string;
    /** Method to receive OTP */
    mode: PasswordActionMode;
    /** Locale of the template */
    locale?: string;
    /** When true, creates a new customer profile if one doesn't exist */
    registerCustomer?: boolean;
    /** User's last name (required when registerCustomer is true) */
    lastName?: string;
    /** User's email address (required when registerCustomer is true and userId is not an email) */
    email?: string;
    /** User's first name (optional when registerCustomer is true) */
    firstName?: string;
    /** User's phone number (optional when registerCustomer is true) */
    phoneNumber?: string;
    /** Customer number to assign (optional when registerCustomer is true) */
    customerNo?: string;
    /**
     * When true, sends `strict_verify=true` as a query parameter to SLAS.
     * SLAS will return HTTP 400 for shoppers whose email is registered but unverified.
     * The default behavior (without this flag) is HTTP 200 with an OTP sent to the
     * unverified email — useful for the verify-and-sign-in flow on the login page,
     * but undesirable on checkout where we route unverified shoppers to standard
     * password login up front.
     */
    strictVerify?: boolean;
}

/**
 * Options for exchanging a passwordless login token for access tokens.
 */
export interface PasswordlessExchangeTokenOptions {
    /** The passwordless login token from the magic link */
    pwdlessLoginToken: string;
    /**
     * The same user ID (email or phone) that was passed as `userId` to `passwordless.authorize()`
     * for this login. SLAS validates that this exactly matches the ID used during passwordless
     * login (no case or whitespace normalization) and rejects the exchange on mismatch.
     */
    loginId: string;
    /** Enable Do Not Track for the user */
    dnt?: boolean;
}

/**
 * Options for requesting a password reset.
 */
export interface PasswordRequestResetOptions {
    /** User's email address */
    userId: string;
    /** Callback URI for the password reset link */
    callbackUri?: string;
    /** Locale of the template */
    locale?: string;
    /** Method to receive OTP */
    mode: PasswordActionMode;
    /** PKCE code challenge (required when hint is not cross_device) */
    codeChallenge?: string;
    /** Hint for password action. If not provided, 'cross_device' is sent by default. */
    hint?: string;
}
/**
 * Options for resetting a password with a token.
 */
export interface PasswordResetOptions {
    /** User's email address */
    userId: string;
    /** Password reset token from the magic link */
    token: string;
    /** New password to set */
    newPassword: string;
    /** PKCE code verifier (required when hint is not cross_device) */
    codeVerifier?: string;
    /** Hint for password action. If not provided, 'cross_device' is sent by default. */
    hint?: string;
}

/**
 * Options for requesting an OTP code.
 */
export interface OtpRequestOptions {
    /** User login ID (email or phone) */
    userId: string;
    /** Recipient email address (required when mode is 'email') */
    email?: string;
    /** Method to receive OTP */
    mode: PasswordActionMode;
    /** Locale of the template (e.g., 'en-us') */
    locale?: string;
    /** Callback URI (required when mode is 'callback') */
    callbackUri?: string;
}

/**
 * Options for verifying an OTP code.
 */
export interface OtpVerifyOptions {
    /** The OTP code received by the user (6-8 digit numeric) */
    pwdActionToken: string;
    /** User login ID (email or phone) */
    userId: string;
}

/**
 * Options for getting a social login authorization URL.
 */
export interface SocialGetAuthorizationUrlOptions {
    /**
     * The identity provider hint (e.g., 'google', 'facebook', 'apple').
     * This determines which social login provider to redirect to.
     */
    hint: string;
    /** Override the default redirect URI for this request */
    redirectUri?: string;
    /** Unique Shopper Identifier to link to a previous session */
    usid?: string;
    /**
     * Caller-supplied PKCE challenge. When set, no verifier is generated (the returned `codeVerifier`
     * is empty) and the caller redeems the resulting code with its own verifier.
     */
    codeChallenge?: string;
}

/**
 * Result from getAuthorizationUrl containing the redirect URL and code verifier.
 */
export interface SocialAuthorizationUrlResult {
    /**
     * The URL to redirect the user to for social login. For a public client this is the SLAS
     * authorize URL; for a private client it's the identity provider URL that SLAS redirected to,
     * because authorize is called server-side so the client credentials can be sent.
     */
    url: string;
    /**
     * The PKCE code verifier that must be stored and passed to exchangeCode().
     * Store this securely (e.g., in an httpOnly cookie) until the user returns.
     */
    codeVerifier: string;
}

/**
 * Options for exchanging a social login authorization code for tokens.
 */
export interface SocialExchangeCodeOptions {
    /** The authorization code from the social provider callback */
    code: string;
    /** The PKCE code verifier from getAuthorizationUrl() */
    codeVerifier: string;
    /** The redirect URI that was used for authorization (must match) */
    redirectUri: string;
    /** Unique Shopper Identifier to link to a previous session */
    usid?: string;
    /** Enable Do Not Track for the user */
    dnt?: boolean;
}

/**
 * Options for authorizing WebAuthn registration.
 * Sends a TOTP to the user via the specified channel to verify identity before passkey creation.
 */
export interface WebAuthnAuthorizeRegistrationOptions {
    /** Shopper's email address — used as the SLAS login identifier (e.g. `'shopper@example.com'`). Obtain from the shopper's profile via Shopper Customers API. */
    userId: string;
    /** Delivery mode for the verification code */
    mode: PasswordActionMode;
    /** Callback URI (required when mode is 'callback') */
    callbackUri?: string;
    /** Locale for the verification message */
    locale?: string;
}

/**
 * Options for starting WebAuthn registration.
 */
export interface WebAuthnRegistrationStartOptions {
    /** The OTP/TOTP received by the user */
    pwdActionToken: string;
    /** Shopper's email address — used as the SLAS login identifier (e.g. `'shopper@example.com'`). Must match the `userId` passed to `authorizeRegistration`. */
    userId: string;
    /** Display name for the passkey (e.g. user's full name) */
    displayName?: string;
    /** Nickname for the passkey device (e.g. "My iPhone") */
    nickName?: string;
}

/**
 * Options for finishing WebAuthn registration.
 * The credential is the JSON response from the browser's WebAuthn API.
 */
export interface WebAuthnRegistrationFinishOptions {
    /** Shopper's email address — used as the SLAS login identifier (e.g. `'shopper@example.com'`). Must match the `userId` passed to `authorizeRegistration` and `startRegistration`. */
    userId: string;
    /** The OTP token used in startRegistration */
    pwdActionToken: string;
    /** Serialized PublicKeyCredential from navigator.credentials.create() */
    credential: PublicKeyCredentialJson;
}

/**
 * Options for starting WebAuthn authentication.
 */
export interface WebAuthnAuthenticationStartOptions {
    /** Shopper's email address (SLAS login identifier). When omitted, a discoverable-credential (usernameless) flow is used and the authenticator selects the credential. */
    userId?: string;
}

/**
 * Options for finishing WebAuthn authentication.
 * The credential is the JSON response from the browser's WebAuthn API.
 */
export interface WebAuthnAuthenticationFinishOptions {
    /** Serialized PublicKeyCredential from navigator.credentials.get() */
    credential: PublicKeyCredentialJson;
    /** Optional USID to carry over from the current guest session */
    usid?: string;
}

/**
 * Options for retrieving or deleting passkey user data.
 */
export interface WebAuthnPasskeyUserOptions {
    /** Shopper access token */
    accessToken: string;
    /** Shopper's email address — used as the SLAS login identifier (e.g. `'shopper@example.com'`). Obtain from the shopper's profile via Shopper Customers API. */
    loginId: string;
}

/**
 * Options for deleting a specific passkey credential.
 */
export interface WebAuthnDeletePasskeyCredentialOptions {
    /** Shopper access token */
    accessToken: string;
    /** Shopper's email address — used as the SLAS login identifier (e.g. `'shopper@example.com'`). Obtain from the shopper's profile via Shopper Customers API. */
    loginId: string;
    /** The credential ID to delete */
    credentialId: string;
}

/**
 * WebAuthn / passkey namespace.
 * Works with either a public or private SLAS client — a private client (clientSecret present)
 * sends the Basic auth header, a public client identifies via client_id in the request body.
 * Requires the `sfcc.pwdless_login` scope on the SLAS client.
 */
export interface WebAuthnNamespace {
    /**
     * Step 1 of passkey registration: authorize the user by sending them a TOTP.
     *
     * @param options - User ID and delivery mode
     */
    authorizeRegistration(
        options: WebAuthnAuthorizeRegistrationOptions
    ): ReturnType<ShopperLoginClient['authorizeWebauthnRegistration']>;

    /**
     * Step 2 of passkey registration: start registration and get credential creation options.
     * Pass the returned options to `navigator.credentials.create()`.
     *
     * @param options - TOTP and user details
     */
    startRegistration(
        options: WebAuthnRegistrationStartOptions
    ): ReturnType<ShopperLoginClient['startWebauthnUserRegistration']>;

    /**
     * Step 3 of passkey registration: finish registration by submitting the authenticator response.
     *
     * @param options - Credential from `navigator.credentials.create()`
     */
    finishRegistration(
        options: WebAuthnRegistrationFinishOptions
    ): ReturnType<ShopperLoginClient['finishWebauthnUserRegistration']>;

    /**
     * Step 1 of passkey authentication: get credential request options.
     * Pass the returned options to `navigator.credentials.get()`.
     *
     * @param options - Optional user ID (omit for discoverable-credential flow)
     */
    startAuthentication(
        options?: WebAuthnAuthenticationStartOptions
    ): ReturnType<ShopperLoginClient['startWebauthnAuthentication']>;

    /**
     * Step 2 of passkey authentication: verify the assertion and get tokens.
     *
     * @param options - Credential from `navigator.credentials.get()`
     * @returns Promise resolving to AuthResponse with access tokens and dwsid
     */
    finishAuthentication(options: WebAuthnAuthenticationFinishOptions): Promise<AuthResponse>;

    /**
     * Retrieve passkey user information and all registered credentials.
     * Requires a valid shopper access token.
     *
     * @param options - Access token and login ID
     */
    getPasskeyUser(options: WebAuthnPasskeyUserOptions): ReturnType<ShopperLoginClient['getPasskeyUserByLoginId']>;

    /**
     * Delete a passkey user and all associated credentials.
     * Requires a valid shopper access token.
     *
     * @param options - Access token and login ID
     */
    deletePasskeyUser(options: WebAuthnPasskeyUserOptions): ReturnType<ShopperLoginClient['deletePasskeyUser']>;

    /**
     * Delete a specific passkey credential for a user.
     * Requires a valid shopper access token.
     *
     * @param options - Access token, login ID, and credential ID
     */
    deletePasskeyCredential(
        options: WebAuthnDeletePasskeyCredentialOptions
    ): ReturnType<ShopperLoginClient['deletePasskeyCredential']>;
}

/**
 * Social/IDP login namespace.
 * Provides methods for social login via identity providers (Google, Facebook, Apple, etc.).
 */
export interface SocialNamespace {
    /**
     * Get the authorization URL for social login.
     *
     * Generates a PKCE code verifier and returns the URL to redirect the user to.
     * The code verifier must be stored securely and passed to exchangeCode() after
     * the user returns from the social provider.
     *
     * @param options - The IDP hint and optional parameters
     * @returns Promise resolving to the authorization URL and code verifier
     *
     * @example
     * ```typescript
     * const { url, codeVerifier } = await clients.auth.social.getAuthorizationUrl({
     *   hint: 'google',
     * });
     * // Store codeVerifier in httpOnly cookie
     * // Redirect user to url
     * ```
     */
    getAuthorizationUrl(options: SocialGetAuthorizationUrlOptions): Promise<SocialAuthorizationUrlResult>;

    /**
     * Exchange an authorization code from a social provider for access tokens.
     *
     * Called after the user returns from the social provider with an authorization code.
     * Requires the code verifier that was returned from getAuthorizationUrl().
     *
     * @param options - The authorization code, code verifier, and redirect URI
     * @returns Promise resolving to AuthResponse with access tokens and dwsid
     *
     * @example
     * ```typescript
     * const tokens = await clients.auth.social.exchangeCode({
     *   code: callbackParams.code,
     *   codeVerifier: storedCodeVerifier,
     *   redirectUri: 'https://example.com/social-callback',
     * });
     * console.log(tokens.access_token, tokens.dwsid);
     * ```
     */
    exchangeCode(options: SocialExchangeCodeOptions): Promise<AuthResponse>;
}

/**
 * Passwordless login namespace.
 * Only available when clientSecret is configured (private SLAS client).
 */
export interface PasswordlessNamespace {
    /**
     * Initiate passwordless login by sending a magic link to the user.
     *
     * @param options - User identifier and callback configuration
     * @returns Promise resolving to the API response (inferred from ShopperLogin client)
     */
    authorize(options: PasswordlessAuthorizeOptions): ReturnType<ShopperLoginClient['authorizePasswordlessCustomer']>;

    /**
     * Exchange a passwordless login token for access tokens.
     *
     * @param options - The passwordless token and optional parameters
     * @returns Promise resolving to AuthResponse with access tokens and dwsid
     */
    exchangeToken(options: PasswordlessExchangeTokenOptions): Promise<AuthResponse>;
}

/**
 * Password management namespace.
 */
export interface PasswordNamespace {
    /**
     * Request a password reset token to be sent to the user's email.
     *
     * @param options - User email and callback URI
     * @returns Promise resolving to the API response (inferred from ShopperLogin client)
     */
    requestReset(options: PasswordRequestResetOptions): ReturnType<ShopperLoginClient['getPasswordResetToken']>;

    /**
     * Reset a user's password using a reset token.
     *
     * @param options - Email, reset token, and new password
     * @returns Promise resolving to the API response (inferred from ShopperLogin client)
     */
    reset(options: PasswordResetOptions): ReturnType<ShopperLoginClient['resetPassword']>;
}

/**
 * OTP (One-Time Password) namespace.
 * Only available when clientSecret is configured (private SLAS client).
 */
export interface OtpNamespace {
    /**
     * Request an OTP code to be sent to the user.
     *
     * @param options - User identifier, mode, and delivery settings
     * @returns Promise resolving to void (202 Accepted, no body)
     */
    request(options: OtpRequestOptions): ReturnType<ShopperLoginClient['requestOtp']>;

    /**
     * Verify an OTP code.
     *
     * @param options - User identifier and OTP code
     * @returns Promise resolving to void (204 No Content, no body)
     */
    verify(options: OtpVerifyOptions): ReturnType<ShopperLoginClient['verifyOtp']>;
}

/** Resolved shopper identity and the opaque value the storefront persists. */
export interface UsidSession {
    /** Raw shopper identifier sent to SCAPI as the `sfdc_usid` header. */
    usid: Usid;
    /** Absolute expiry time, in milliseconds since the Unix epoch, used to expire the persisted session. */
    expiresAt: number;
    /** Opaque signed value persisted in the `usid` cookie. This value must not be sent as `sfdc_usid`. */
    sessionValue: string;
}

export type UsidVerification =
    | { valid: true; usid: Usid; expiresAt: number }
    | { valid: false; reason: 'malformed' | 'invalid' | 'expired' };

export type UsidResolution =
    | { status: 'valid'; usid: Usid; expiresAt: number }
    | ({ status: 'created' | 'renewed' | 'replaced' } & UsidSession);

/** Server-only CCT state produced from a verified signed USID. */
export interface ClientContextTokenSession {
    authMode: 'client-context-token';
    userType: 'guest';
    usid: Usid;
    /** Expiry of the verified signed USID, in milliseconds. */
    usidExpiresAt?: number;
}

/** Cookie data the storefront persists using its existing HttpOnly `usid` cookie plumbing. */
export interface ClientContextTokenCookieAction {
    value: string;
    expiresAt: number;
}

/** Result of resolving CCT state for one request. */
export interface ClientContextTokenResolution {
    session: ClientContextTokenSession;
    cookieAction?: ClientContextTokenCookieAction;
}

/** Input for exchanging a legacy guest refresh token for a signed identity. */
export interface MigrateLegacyGuestOptions {
    refreshToken: string;
    lifetimeSeconds: number;
}

/** Migrated guest state and the DNT value returned by SLAS, when available. */
export interface MigrateLegacyGuestResult extends ClientContextTokenResolution {
    trackingConsent?: '0' | '1';
}

/** Inputs needed to resolve whether a request enters CCT mode and establish its signed USID. */
export interface ResolveClientContextTokenOptions {
    enabled: boolean;
    hasShopperAccessToken: boolean;
    hasShopperRefreshToken: boolean;
    usidCookieValue?: string | null;
    lifetimeSeconds: number;
}

/** Server configuration needed to resolve signed-USID state without constructing SCAPI clients. */
export type ClientContextTokenResolverConfig = Pick<AuthConfig, 'clientSecret' | 'siteId' | 'logger'>;

/** Server-only resolver for CCT request state and optional USID cookie persistence. */
export interface ClientContextTokenResolver {
    resolve(options: ResolveClientContextTokenOptions): Promise<ClientContextTokenResolution | undefined>;
}

/** Minimal session data used by the runtime to select SCAPI authorization. */
export interface SCAPIRequestAuthSession {
    authMode?: 'client-context-token' | 'shopper' | 'trusted-agent';
    accessToken?: string;
    userType?: 'guest' | 'registered';
    usid?: Usid;
}

/** Runtime-selected authorization passed to generated SCAPI operations. */
export type SCAPIRequestAuth =
    | { type: 'legacy-guest'; accessToken: string }
    | { type: 'registered'; accessToken: string }
    | { type: 'client-context-token'; usid: Usid; dnt?: '0' | '1' };

export interface ResolveSCAPIRequestAuthOptions {
    session?: SCAPIRequestAuthSession;
    trackingConsent?: '0' | '1';
}

/**
 * Server-only USID lifecycle.
 *
 * Returned session values are opaque. Storefront cookie handling remains responsible for persistence,
 * site-ID namespacing, and environment-specific attributes.
 */
export interface UsidNamespace {
    /** Create a new random shopper identity and its opaque session value. */
    create(options: { lifetimeSeconds: number }): Promise<UsidSession>;
    /** Verify the session value, site binding, payload shape, and expiry. Operational crypto failures reject. */
    verify(value: string): Promise<UsidVerification>;
    /** Reuse, renew, create, or replace an identity. Operational crypto failures reject rather than replacing it. */
    resolve(options: { value?: string | null; lifetimeSeconds: number }): Promise<UsidResolution>;
    /** Replace the current identity with a newly generated identity. */
    rotate(options: { lifetimeSeconds: number }): Promise<UsidSession>;
}

/**
 * Core authentication namespace.
 *
 * Provides methods for authentication operations:
 * - Guest login (public or private client)
 * - Registered user login with credentials
 * - Token refresh
 * - Logout
 * - Passwordless login (via `passwordless` sub-namespace)
 * - Password reset (via `password` sub-namespace)
 *
 * All methods that complete login return an AuthResponse containing access_token, refresh_token,
 * and dwsid (automatically extracted from the Set-Cookie response header for hybrid storefronts).
 */
export interface AuthNamespace {
    /** Upgrade a legacy guest using the identity returned directly by SLAS. */
    migrateLegacyGuest(options: MigrateLegacyGuestOptions): Promise<MigrateLegacyGuestResult | undefined>;
    /** Normalize a verified USID using ECOM's customer identity format. */
    normalizeUUID(usid: string): string;
    /** @internal Derive a server-only, opaque key for browser session state. */
    createSessionKey(identity: string): Promise<string>;
    /** Server-only USID lifecycle helpers. */
    usid: UsidNamespace;
    /** Resolve CCT state and an optional signed-USID cookie action for the current request. */
    resolveClientContextToken(
        options: ResolveClientContextTokenOptions
    ): Promise<ClientContextTokenResolution | undefined>;
    /** Select CCT, legacy, or registered authorization for a generated SCAPI operation. */
    resolveSCAPIRequestAuth(options: ResolveSCAPIRequestAuthOptions): SCAPIRequestAuth | undefined;

    /**
     * Login as a guest user.
     *
     * For public SLAS clients, uses PKCE (Proof Key for Code Exchange) flow.
     * For private SLAS clients (with clientSecret), uses client_credentials grant.
     *
     * @param options - Optional parameters for guest login
     * @returns Promise resolving to AuthResponse with access tokens and dwsid
     *
     * @example
     * ```typescript
     * // Simple guest login
     * const tokens = await clients.auth.loginAsGuest();
     * console.log(tokens.access_token, tokens.dwsid);
     *
     * // With session linking
     * const tokens = await clients.auth.loginAsGuest({ usid: 'previous-session-id' });
     * ```
     */
    loginAsGuest(options?: LoginAsGuestOptions): Promise<AuthResponse>;

    /**
     * Login with username and password credentials.
     *
     * Uses the B2C registered user login flow with PKCE.
     * For private SLAS clients, the client secret is used for enhanced security.
     *
     * @param credentials - User credentials and optional parameters
     * @returns Promise resolving to AuthResponse with access tokens and dwsid
     *
     * @example
     * ```typescript
     * const tokens = await clients.auth.loginWithCredentials({
     *   username: 'user@example.com',
     *   password: 'password123'
     * });
     * console.log(tokens.access_token, tokens.dwsid);
     * ```
     */
    loginWithCredentials(credentials: LoginWithCredentialsOptions): Promise<AuthResponse>;

    /**
     * Log in a registered shopper and return the SLAS authorization code without redeeming it.
     * The code is bound to the supplied `codeChallenge`.
     */
    loginForCode(options: LoginForCodeOptions): Promise<LoginForCodeResult>;

    /** Redeem a SLAS authorization code with its PKCE verifier. */
    exchangeAuthorizationCode(options: ExchangeAuthorizationCodeOptions): Promise<AuthResponse>;

    /**
     * Refresh an access token using a refresh token.
     *
     * Use this to obtain a new access token when the current one expires.
     * The refresh token has a longer lifetime (typically 30 days).
     *
     * @param options - The refresh token and optional parameters
     * @returns Promise resolving to AuthResponse with new tokens and dwsid
     *
     * @example
     * ```typescript
     * const newTokens = await clients.auth.refreshToken({
     *   refreshToken: storedRefreshToken
     * });
     * console.log(newTokens.access_token, newTokens.dwsid);
     * ```
     */
    refreshToken(options: RefreshTokenOptions): Promise<AuthResponse>;

    /**
     * Logout a shopper and revoke tokens.
     *
     * Revokes both the access token and refresh token.
     * After logout, the tokens can no longer be used.
     *
     * @param options - The access and refresh tokens to revoke
     * @returns Promise resolving to TokenResponse
     *
     * @example
     * ```typescript
     * await clients.auth.logout({
     *   accessToken: currentAccessToken,
     *   refreshToken: currentRefreshToken
     * });
     * ```
     */
    logout(options: LogoutOptions): Promise<TokenResponse>;

    /**
     * Social/IDP login namespace.
     * Provides methods for social login via Google, Facebook, Apple, etc.
     *
     * @example
     * ```typescript
     * // Step 1: Get authorization URL and redirect user
     * const { url, codeVerifier } = await clients.auth.social.getAuthorizationUrl({
     *   hint: 'google',
     * });
     * // Store codeVerifier securely, then redirect user to url
     *
     * // Step 2: After user returns, exchange code for tokens
     * const tokens = await clients.auth.social.exchangeCode({
     *   code: callbackParams.code,
     *   codeVerifier: storedCodeVerifier,
     *   redirectUri: 'https://example.com/social-callback',
     * });
     * console.log(tokens.access_token, tokens.dwsid);
     * ```
     */
    social: SocialNamespace;

    /**
     * Passwordless login namespace.
     * Only available when clientSecret is configured (private SLAS client).
     *
     * @example
     * ```typescript
     * // Send magic link
     * await clients.auth.passwordless.authorize({
     *   userId: 'user@example.com',
     *   callbackUri: 'https://example.com/passwordless-callback',
     *   mode: 'callback'
     * });
     *
     * // Exchange token from magic link - loginId must match the userId used above
     * const tokens = await clients.auth.passwordless.exchangeToken({
     *   pwdlessLoginToken: tokenFromUrl,
     *   loginId: 'user@example.com'
     * });
     * console.log(tokens.access_token, tokens.dwsid);
     * ```
     */
    passwordless: PasswordlessNamespace;

    /**
     * Password management namespace.
     *
     * @example
     * ```typescript
     * // Request password reset
     * await clients.auth.password.requestReset({
     *   userId: 'user@example.com',
     *   callbackUri: 'https://example.com/reset-password'
     * });
     *
     * // Reset password with token
     * await clients.auth.password.reset({
     *   userId: 'user@example.com',
     *   token: tokenFromUrl,
     *   newPassword: 'newSecurePassword123'
     * });
     * ```
     */
    password: PasswordNamespace;

    /**
     * OTP (One-Time Password) namespace.
     * Only available when clientSecret is configured (private SLAS client).
     *
     * @example
     * ```typescript
     * // Request OTP code
     * await clients.auth.otp.request({
     *   userId: 'user@example.com',
     *   email: 'user@example.com',
     *   usid: 'session-id',
     *   mode: 'email'
     * });
     *
     * // Verify OTP code
     * await clients.auth.otp.verify({
     *   userId: 'user@example.com',
     *   pwdActionToken: '12345678'
     * });
     * ```
     */
    otp: OtpNamespace;

    /**
     * WebAuthn / passkey namespace.
     * Registration and authentication (start/finish) both work with either a public or
     * private SLAS client — only a private client (clientSecret present) sends the Basic
     * auth header, while a public client identifies via client_id in the request body;
     * management (get/delete passkey) authenticates with the shopper's access token.
     * Requires the `sfcc.pwdless_login` scope on the SLAS client.
     *
     * @example
     * ```typescript
     * // Registration flow
     * await clients.auth.webAuthn.authorizeRegistration({
     *   userId: 'user@example.com',
     *   mode: 'email',
     * });
     * const options = await clients.auth.webAuthn.startRegistration({
     *   pwdActionToken: '12345678',
     *   userId: 'user@example.com',
     * });
     * const credential = await navigator.credentials.create({ publicKey: options.data });
     * await clients.auth.webAuthn.finishRegistration({ userId: 'user@example.com', credential });
     *
     * // Authentication flow
     * const challengeOptions = await clients.auth.webAuthn.startAuthentication({
     *   userId: 'user@example.com',
     * });
     * const assertion = await navigator.credentials.get({ publicKey: challengeOptions.data });
     * const tokens = await clients.auth.webAuthn.finishAuthentication({ credential: assertion });
     * ```
     */
    webAuthn: WebAuthnNamespace;
}
