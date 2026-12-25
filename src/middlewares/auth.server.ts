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
import { fingerprintCredential } from '@/lib/auth/credential-fingerprint';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import {
    isAuthRecoveryRequest,
    isPreferredStoreMutationRequest,
    authRecoveryReturnContext,
    validateAuthRecoveryDestination,
} from '@/lib/auth/auth-recovery.server';
import { createRecoveryErrorResponse } from '@/lib/auth/recovery-error.server';
import type { AppConfig } from '@/types/config';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import {
    createCookie as createRouterCookie,
    createCookie as createPlainCookie,
    type MiddlewareFunction,
    type RouterContextProvider,
    type ActionFunctionArgs,
} from 'react-router';
import {
    ApiError,
    type AuthResponse,
    AuthTokenInvalidError,
    createClientContextTokenResolver,
    type ShopperLogin,
    type TrustedAgentResponse,
} from '@/scapi';
import type { SessionData as AuthData } from '@/lib/api/types';
import { invalidateAuthenticatedCommerce } from '@/lib/auth/commerce-context.server';
import { clearStorage, type StorageErrorData, unpackStorage } from '@/lib/storage-map';
import {
    authCacheContext,
    authContext,
    authRequestPolicyContext,
    authStorageContext,
    type AuthStorageData,
    createAuthPromise,
    updateAuthStorageData,
    updateStorageAndCache as publishCredentialsToStorage,
    getSLASAccessTokenClaims,
    decodeSLASAccessToken,
    getLoginEmailFromToken,
    getCustomerIdFromClaims,
    deriveUserTypeFromClaims,
    isTrackingConsentEnabled,
    MAX_GUEST_SESSION_EXPIRY,
    AUTH_TOKEN_INVALID_ERROR,
    registeredLoginCompletedContext,
    completedLoginRecoveryContext,
    supersededCredentialsContext,
    COOKIE_REFRESH_TOKEN_GUEST,
    COOKIE_REFRESH_TOKEN_REGISTERED,
    COOKIE_ACCESS_TOKEN,
    COOKIE_USID,
    COOKIE_CUSTOMER_ID,
    COOKIE_ENC_USER_ID,
    COOKIE_IDP_ACCESS_TOKEN,
    COOKIE_ID_TOKEN,
    COOKIE_IDP_REFRESH_TOKEN,
    COOKIE_CODE_VERIFIER,
    COOKIE_TRACKING_CONSENT,
    COOKIE_DWSID,
    COOKIE_AUTH_RECOVERY_GUARD,
    getAuthRecoveryStage,
    authTokenInvalidApiContext,
    type AuthRecoveryStage,
} from '@/middlewares/auth.utils';
import { isAbsoluteURL, getBasePath, getSafeReturnUrl } from '@/lib/utils';
import { routes } from '@/route-paths';
import { getAppOrigin } from '@/lib/origin';
import { buildUrlFromContext, stripMrtBasePathFromUrl } from '@/lib/url.server';
import { getLogger } from '@/lib/logger.server';
import { createApiClients, getSlasClientSecret } from '@/lib/api-clients.server';
import { performanceTimerContext, PERFORMANCE_MARKS } from '@/middlewares/performance-metrics';
import { shopperSpecificErrorContext } from '@/middlewares/error-cache-control.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createCookie, getCookieConfig, getCookieNameWithSiteId, parseAllCookies } from '@/lib/cookie-utils.server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { TrackingConsent, trackingConsentToBoolean } from '@/types/tracking-consent';
import { SHOPPER_CONTEXT_COOKIE_NAME_BASE, SOURCE_CODE_COOKIE_NAME_BASE } from '@/lib/shopper-context/constants';
import { BASKET_COOKIE_NAME, isMissingBasketStatus, parseBasketCookie } from '@/lib/basket/cookie';
import { ATTRIBUTION_COOKIE_NAME } from '@/lib/attribution';
import { USERTYPE_COOKIE_NAME } from '@/lib/auth/user-type-hint';
import {
    authGenerationContext,
    canUseOrdinaryCredentials,
    prepareGuestGeneration,
    advanceAuthGeneration,
    canAdvanceAuthGeneration,
    persistAuthGeneration,
    assertAuthResponseFresh,
    authMutationFailure,
} from '@/lib/auth/auth-generation.server';
import {
    restoreTrustedAgentState,
    trustedAgentContext,
    getTrustedAgentSessionData,
    establishTrustedAgentState,
    requireTrustedAgentReauthorization,
    endTrustedAgentState,
    persistTrustedAgentState,
    TAOB_REAUTH_REQUIRED,
} from '@/lib/auth/trusted-agent/session.server';
import { AUTH_CONTEXT_CHANGED, AUTH_CONTEXT_QUERY } from '@/lib/auth/context-binding';

/**
 * Sentinel value stored in auth storage when a registered shopper's refresh token fails.
 * The post-handler section reads this and emits a redirect to the login page instead of
 * falling through to guest login.
 */
const SESSION_EXPIRED_REDIRECT = '__session_expired_redirect__';

function isBasketRefreshRequest(request: Request): boolean {
    return new URL(request.url).pathname
        .replace(/\.data$/, '')
        .replace(/\/+$/, '')
        .endsWith('/resource/basket-refresh');
}

/** Background basket reads recover to their same-origin document, never to a data endpoint. */
function getBasketRefreshReturn(request: Request): string {
    const basePath = getBasePath();
    const fallback = `${basePath}/`;
    const { sameOriginReferer } = getRecoveryRequestTarget(request);
    if (
        !sameOriginReferer ||
        (basePath && sameOriginReferer.pathname !== basePath && !sameOriginReferer.pathname.startsWith(`${basePath}/`))
    )
        return fallback;
    try {
        const decoded = decodeURIComponent(sameOriginReferer.pathname);
        if (
            decoded.startsWith('//') ||
            decoded.includes('\\') ||
            [...decoded].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ||
            /\/(action|resource)(\/|$)/i.test(decoded) ||
            /\.data$/i.test(decoded)
        )
            return fallback;
        return sameOriginReferer.pathname + sameOriginReferer.search;
    } catch {
        return fallback;
    }
}

/**
 * Where to send a registered shopper whose session expired, and with which redirect status.
 * GET/HEAD return to the requested page; background basket reads use the same-origin document Referer.
 * Site/locale prefixes are kept and the MRT base path is removed because
 * `buildUrlFromContext` applies it. Any other method came from an action or resource endpoint that
 * is not a page, so go to the root and use 303 so the browser follows with GET instead of replaying
 * the request body against the login route.
 */
function getSessionExpiredReturn(request: Request): { path: string; status: 303 | 307 } {
    if (request.method === 'GET' || request.method === 'HEAD') {
        if (isBasketRefreshRequest(request))
            return { path: stripMrtBasePathFromUrl(getBasketRefreshReturn(request)), status: 307 };
        return { path: stripMrtBasePathFromUrl(new URL(request.url).pathname), status: 307 };
    }
    return { path: '/', status: 303 };
}

/**
 * Resolve the commerce locale to the language-country format required by SLAS templates.
 * SCAPI also accepts regionless values such as `default`, so fall back to the selected
 * site's default locale when the active commerce locale has no country.
 */
export function getSlasLocale(context: Readonly<RouterContextProvider>): string | undefined {
    const siteCtx = context.get(siteContext);
    for (const localeId of [siteCtx?.locale.id, siteCtx?.site.defaultLocale]) {
        if (!localeId) continue;
        try {
            const locale = new Intl.Locale(localeId);
            if (locale.region) return `${locale.language.toLowerCase()}-${locale.region.toUpperCase()}`;
        } catch {
            // Try the site default before leaving locale selection to SLAS.
        }
    }
    return undefined;
}

/**
 * Refresh this long before the access token expires. Streamed (non-awaited) reads settle after the
 * response head is sent and cannot recover from a 401, so a token that expires mid-request would
 * otherwise surface as a late auth failure.
 */
const ACCESS_TOKEN_REFRESH_SKEW_MS = 90_000;

/**
 * Waits before retrying a guest login that SLAS rejected with 409 for the shopper's own usid after their
 * guest refresh failed. Concurrent requests that share one refresh token race to refresh it: one wins and
 * rotates it, and SLAS briefly rejects guest login for that usid from the others. Retrying with the same
 * usid keeps the shopper and their basket. Measured: still 409 at 300 ms, accepted at 1000 ms.
 */
const GUEST_LOGIN_CONFLICT_RETRY_DELAYS_MS = [500, 1000] as const;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Refresh access token using refresh token.
 * Returns AuthResponse which includes dwsid (automatically extracted from Set-Cookie header by SDK).
 */
export async function refreshAccessToken(
    context: Readonly<RouterContextProvider>,
    refreshToken: string,
    options?: { trackingConsent?: TrackingConsent }
): Promise<AuthResponse> {
    if (context.get(trustedAgentContext) && getAuth(context).authMode === 'trusted-agent') {
        requireTrustedAgentReauthorization(context);
        throw new AuthTokenInvalidError();
    }
    const logger = getLogger(context);
    const clients = createApiClients(context);
    const performanceTimer = context.get(performanceTimerContext);
    performanceTimer?.mark(PERFORMANCE_MARKS.authRefreshAccessToken, 'start');

    // Get tracking consent from options if provided, otherwise read from auth context (populated from cookies by middleware)
    // Only process tracking consent if the feature is enabled in config
    let trackingConsent: TrackingConsent | undefined = options?.trackingConsent;
    if (trackingConsent === undefined && isTrackingConsentEnabled(context)) {
        try {
            const authData = getAuth(context);
            trackingConsent = authData.trackingConsent;
        } catch {
            // If getAuth fails (e.g., middleware not initialized), trackingConsent remains undefined
        }
    }

    logger.debug('Auth: refreshAccessToken starting', {
        hasTrackingConsent: trackingConsent !== undefined,
    });

    try {
        const result = await clients.auth.refreshToken({
            refreshToken,
            // Convert TrackingConsent enum to boolean for SLAS API
            ...(trackingConsent !== undefined && { dnt: trackingConsentToBoolean(trackingConsent) }),
        });
        assertAuthResponseFresh(context);
        logger.debug('Auth: refreshAccessToken succeeded');
        return result;
    } catch (error) {
        logger.error('Auth: refreshAccessToken failed', {
            category: 'token-refresh',
            status: error instanceof ApiError ? error.status : undefined,
            name: error instanceof ApiError ? 'ApiError' : error instanceof Error ? 'Error' : undefined,
        });
        throw error;
    } finally {
        performanceTimer?.mark(PERFORMANCE_MARKS.authRefreshAccessToken, 'end');
    }
}

/**
 * Login as guest user.
 * Returns AuthResponse which includes dwsid (automatically extracted from Set-Cookie header by SDK).
 * The SDK handles auth flow selection internally when proxyHost is configured.
 */
export async function loginGuestUser(
    context: Readonly<RouterContextProvider>,
    options?: { usid?: string }
): Promise<AuthResponse> {
    if (context.get(trustedAgentContext) && getAuth(context).authMode === 'trusted-agent') {
        requireTrustedAgentReauthorization(context);
        throw new AuthTokenInvalidError();
    }
    const logger = getLogger(context);
    const clients = createApiClients(context);
    const performanceTimer = context.get(performanceTimerContext);
    const performanceName = PERFORMANCE_MARKS.authLoginGuestUser;
    performanceTimer?.mark(performanceName, 'start');

    logger.debug('Auth: loginGuestUser starting', {
        hasUsid: !!options?.usid,
    });

    try {
        // SDK handles auth flow selection internally when proxyHost is configured
        const result = await clients.auth.loginAsGuest({ usid: options?.usid });
        assertAuthResponseFresh(context);
        logger.debug('Auth: loginGuestUser succeeded');
        return result;
    } catch (error) {
        logger.error('Auth: loginGuestUser failed', { error });
        throw error;
    } finally {
        performanceTimer?.mark(performanceName, 'end');
    }
}

/**
 * Login as registered user with email and password.
 * Returns AuthResponse which includes dwsid (automatically extracted from Set-Cookie header by SDK).
 */
export async function loginRegisteredUser(
    context: Readonly<RouterContextProvider>,
    email: string,
    password: string,
    options?: {
        customParameters?: Record<string, unknown>;
        skipUsid?: boolean;
        signal?: AbortSignal;
    }
): Promise<AuthResponse> {
    if (getAuth(context).authMode === 'trusted-agent') throw new Error('End agent mode before changing authentication');
    const logger = getLogger(context);
    const clients = createApiClients(context, { signal: options?.signal });
    const performanceTimer = context.get(performanceTimerContext);
    // Skip the session USID when requested (e.g. after an email update where the current
    // USID is tied to the old loginId identity). Omitting it lets SLAS create a fresh session.
    const { usid } = options?.skipUsid ? { usid: undefined } : getAuth(context);

    // Get tracking consent from auth context (populated from cookies by middleware)
    // This ensures existing tracking consent preference from guest session propagates to registered user session
    // Only process tracking consent if the feature is enabled in config
    let trackingConsent: TrackingConsent | undefined;
    if (isTrackingConsentEnabled(context)) {
        try {
            const authData = getAuth(context);
            trackingConsent = authData.trackingConsent;
        } catch {
            // If getAuth fails (e.g., middleware not initialized), trackingConsent remains undefined
        }
    }

    performanceTimer?.mark(PERFORMANCE_MARKS.authLoginRegisteredUser, 'start');

    logger.debug('Auth: loginRegisteredUser starting', {
        hasUsid: !!usid,
        hasTrackingConsent: trackingConsent !== undefined,
    });

    try {
        const result = await clients.auth.loginWithCredentials({
            username: email,
            password,
            usid: usid ? String(usid) : undefined,
            // Convert TrackingConsent enum to boolean for SLAS API
            ...(trackingConsent !== undefined && { dnt: trackingConsentToBoolean(trackingConsent) }),
        });
        logger.debug('Auth: loginRegisteredUser succeeded');
        return result;
    } catch (error) {
        logger.error('Auth: loginRegisteredUser failed', { error });
        throw error;
    } finally {
        performanceTimer?.mark(PERFORMANCE_MARKS.authLoginRegisteredUser, 'end');
    }
}

/**
 * Authorize passwordless login - sends magic link via email
 */
export async function authorizePasswordless(
    context: ActionFunctionArgs['context'],
    parameters: {
        userid: string;
        callbackUri?: string;
        redirectPath?: string;
        registerCustomer?: boolean;
        firstName?: string;
        lastName?: string;
        /**
         * When true, asks SLAS to fail the authorize call (HTTP 400) for shoppers whose
         * email is registered but unverified, instead of the default 200 / no-OTP behavior.
         * The storefront uses this to route unverified shoppers to standard password
         * login up front rather than opening an OTP modal that will never receive a code.
         */
        strictVerify?: boolean;
    }
) {
    const performanceTimer = context.get(performanceTimerContext);
    performanceTimer?.mark(PERFORMANCE_MARKS.authAuthorizePasswordless, 'start');

    const clients = createApiClients(context);
    const session = getAuth(context);
    const userId = parameters.userid;

    const appConfig = getConfig(context);
    const passwordlessCallback = appConfig.features.passwordlessLogin.callbackUri;
    const mode = appConfig.features.passwordlessLogin.mode;

    let baseCallbackUri: string | undefined;

    if (parameters.callbackUri) {
        baseCallbackUri = parameters.callbackUri;
    } else if (passwordlessCallback) {
        baseCallbackUri = isAbsoluteURL(passwordlessCallback)
            ? passwordlessCallback
            : `${getAppOrigin(context)}${passwordlessCallback}`;
    }

    let finalCallbackUri = baseCallbackUri;
    if (baseCallbackUri) {
        const cbUrl = new URL(baseCallbackUri);
        if (parameters.redirectPath) cbUrl.searchParams.set('redirectUrl', parameters.redirectPath);
        if (parameters.registerCustomer) cbUrl.searchParams.set('register', 'true');
        finalCallbackUri = cbUrl.toString();
    }

    const usid = session.usid;

    const locale = getSlasLocale(context);

    const logger = getLogger(context);
    logger.debug('Auth: authorizePasswordless starting', { mode });

    try {
        const result = await clients.auth.passwordless.authorize({
            userId,
            callbackUri: finalCallbackUri,
            usid: usid ? String(usid) : undefined,
            mode,
            ...(locale && { locale }),
            ...(parameters.strictVerify && { strictVerify: true }),
            ...(parameters.registerCustomer && {
                registerCustomer: parameters.registerCustomer,
                firstName: parameters.firstName,
                lastName: parameters.lastName,
                email: userId,
            }),
        });
        logger.debug('Auth: authorizePasswordless succeeded');
        return result;
    } catch (error) {
        logger.error('Auth: authorizePasswordless failed', { error });
        throw error;
    } finally {
        performanceTimer?.mark(PERFORMANCE_MARKS.authAuthorizePasswordless, 'end');
    }
}

/**
 * Request password reset token - sends magic link via email
 */
export async function getPasswordResetToken(
    context: ActionFunctionArgs['context'],
    parameters: {
        email: string;
    }
) {
    const performanceTimer = context.get(performanceTimerContext);
    performanceTimer?.mark(PERFORMANCE_MARKS.authGetPasswordResetToken, 'start');

    const clients = createApiClients(context);
    const appConfig = getConfig(context);
    const resetPasswordCallbackUri = appConfig.features.resetPassword.callbackUri;
    let callbackUri: string | undefined;
    if (resetPasswordCallbackUri) {
        callbackUri = isAbsoluteURL(resetPasswordCallbackUri)
            ? resetPasswordCallbackUri
            : `${getAppOrigin(context)}${resetPasswordCallbackUri}`;
    }

    const mode = appConfig.features.resetPassword.mode;

    const locale = getSlasLocale(context);

    const logger = getLogger(context);
    logger.debug('Auth: getPasswordResetToken starting', { mode });

    try {
        const result = await clients.auth.password.requestReset({
            userId: parameters.email,
            callbackUri,
            mode,
            ...(locale && { locale }),
        });
        logger.debug('Auth: getPasswordResetToken succeeded');
        return result;
    } catch (error) {
        logger.error('Auth: getPasswordResetToken failed', { error });
        throw error;
    } finally {
        performanceTimer?.mark(PERFORMANCE_MARKS.authGetPasswordResetToken, 'end');
    }
}

/**
 * Reset password using token from magic link
 */
export async function resetPasswordWithToken(
    context: ActionFunctionArgs['context'],
    parameters: {
        email: string;
        token: string;
        newPassword: string;
    }
) {
    const performanceTimer = context.get(performanceTimerContext);
    performanceTimer?.mark(PERFORMANCE_MARKS.authResetPasswordWithToken, 'start');

    const logger = getLogger(context);
    const clients = createApiClients(context);

    logger.debug('Auth: resetPasswordWithToken starting');

    try {
        const result = await clients.auth.password.reset({
            userId: parameters.email,
            token: parameters.token,
            newPassword: parameters.newPassword,
        });
        logger.debug('Auth: resetPasswordWithToken succeeded');
        return result;
    } catch (error) {
        logger.error('Auth: resetPasswordWithToken failed', { error });
        throw error;
    } finally {
        performanceTimer?.mark(PERFORMANCE_MARKS.authResetPasswordWithToken, 'end');
    }
}

/**
 * Get passwordless access token using the token from magic link.
 * Returns AuthResponse which includes dwsid (automatically extracted from Set-Cookie header by SDK).
 *
 * `loginId` must be the exact same user ID (email) that was passed to `authorizePasswordless` for
 * this login — SLAS rejects the exchange if it doesn't match (no case or whitespace normalization).
 */
export async function getPasswordLessAccessToken(
    context: Readonly<RouterContextProvider>,
    pwdlessLoginToken: string,
    loginId: string
): Promise<AuthResponse> {
    if (getAuth(context).authMode === 'trusted-agent') throw new Error('End agent mode before changing authentication');
    const clients = createApiClients(context);
    const performanceTimer = context.get(performanceTimerContext);
    const session = getAuth(context);
    const usid = session.usid;
    performanceTimer?.mark(PERFORMANCE_MARKS.authGetPasswordLessAccessToken, 'start');

    // Get tracking consent from auth context (populated from cookies by middleware)
    // This ensures existing tracking consent preference from guest session propagates to registered user session
    // Only process tracking consent if the feature is enabled in config
    let dnt: boolean | undefined;
    if (isTrackingConsentEnabled(context)) {
        try {
            const authData = getAuth(context);
            if (authData.trackingConsent) {
                dnt = trackingConsentToBoolean(authData.trackingConsent);
            }
        } catch {
            // If getAuth fails (e.g., middleware not initialized), dnt remains undefined
        }
    }

    const logger = getLogger(context);
    logger.debug('Auth: getPasswordLessAccessToken starting', {
        hasUsid: !!usid,
    });

    try {
        const result = await clients.auth.passwordless.exchangeToken({
            pwdlessLoginToken,
            loginId,
            ...(dnt !== undefined && { dnt }),
        });
        logger.debug('Auth: getPasswordLessAccessToken succeeded');
        return result;
    } catch (error) {
        logger.error('Auth: getPasswordLessAccessToken failed', { error });
        throw error;
    } finally {
        performanceTimer?.mark(PERFORMANCE_MARKS.authGetPasswordLessAccessToken, 'end');
    }
}

/**
 * Request OTP code for email verification.
 * Uses the dedicated OTP endpoints (not passwordless login) to verify
 * email ownership without creating a new authentication session.
 */
export async function requestOtp(
    context: ActionFunctionArgs['context'],
    parameters: {
        email: string;
    }
) {
    const performanceTimer = context.get(performanceTimerContext);
    performanceTimer?.mark(PERFORMANCE_MARKS.authRequestOtp, 'start');

    const clients = createApiClients(context);
    const appConfig = getConfig(context);
    const callbackUri = appConfig.features.otpRequest.callbackUri;

    const mode = appConfig.features.otpRequest.mode;

    const locale = getSlasLocale(context);

    const logger = getLogger(context);
    logger.debug('Auth: requestOtp starting', { mode });

    try {
        await clients.auth.otp.request({
            userId: parameters.email,
            email: parameters.email,
            mode,
            ...(callbackUri && { callbackUri }),
            ...(locale && { locale }),
        });
        logger.debug('Auth: requestOtp succeeded');
    } catch (error) {
        logger.error('Auth: requestOtp failed', { error });
        throw error;
    } finally {
        performanceTimer?.mark(PERFORMANCE_MARKS.authRequestOtp, 'end');
    }
}

/**
 * Verify an OTP code for email verification.
 * This validates the code without creating a new authentication session.
 */
export async function verifyOtp(
    context: ActionFunctionArgs['context'],
    parameters: {
        pwdActionToken: string;
        email: string;
    }
) {
    const performanceTimer = context.get(performanceTimerContext);
    performanceTimer?.mark(PERFORMANCE_MARKS.authVerifyOtp, 'start');

    const clients = createApiClients(context);

    const logger = getLogger(context);
    logger.debug('Auth: verifyOtp starting');

    try {
        await clients.auth.otp.verify({
            pwdActionToken: parameters.pwdActionToken,
            userId: parameters.email,
        });
        logger.debug('Auth: verifyOtp succeeded');
    } catch (error) {
        logger.error('Auth: verifyOtp failed', { error });
        throw error;
    } finally {
        performanceTimer?.mark(PERFORMANCE_MARKS.authVerifyOtp, 'end');
    }
}

/**
 * Authorize a user for WebAuthn passkey registration.
 * Sends an OTP to the user's email (or, in callback mode, to the configured
 * callback endpoint) to verify identity before the registration flow.
 */
export async function authorizePasskeyRegistration(context: ActionFunctionArgs['context']) {
    const clients = createApiClients(context);
    const logger = getLogger(context);

    const appConfig = getConfig(context);
    const passkeyCallback = appConfig.features.passkey.callbackUri;
    const mode = appConfig.features.passkey.mode;

    let callbackUri: string | undefined;
    if (passkeyCallback) {
        callbackUri = isAbsoluteURL(passkeyCallback) ? passkeyCallback : `${getAppOrigin(context)}${passkeyCallback}`;
    }

    logger.debug('Auth: authorizePasskeyRegistration starting', { mode });

    // The client only has encUserId (an opaque token), not the email SLAS requires.
    // Extract the login email from the access token's isb claim instead.
    const authForAuthorize = getAuth(context);
    const loginEmailForAuthorize = getLoginEmailFromToken(authForAuthorize.accessToken);
    if (!loginEmailForAuthorize) {
        throw new Error('Could not resolve login email from access token for passkey authorization');
    }

    try {
        await clients.auth.webAuthn.authorizeRegistration({
            userId: loginEmailForAuthorize,
            mode,
            callbackUri,
            locale: getSlasLocale(context),
        });
        logger.debug('Auth: authorizePasskeyRegistration succeeded');
    } catch (error) {
        logger.error('Auth: authorizePasskeyRegistration failed', { error });
        throw error;
    }
}

/**
 * Start WebAuthn passkey registration.
 * Returns the publicKey options to pass to navigator.credentials.create() on the client.
 */
export async function startPasskeyRegistration(
    context: ActionFunctionArgs['context'],
    parameters: {
        pwdActionToken: string;
        nickName?: string;
    }
): Promise<{ publicKey: Record<string, unknown> }> {
    const clients = createApiClients(context);
    const logger = getLogger(context);
    logger.debug('Auth: startPasskeyRegistration starting');

    const loginEmailForStart = getLoginEmailFromToken(getAuth(context).accessToken);
    if (!loginEmailForStart) {
        throw new Error('Could not resolve login email from access token for passkey start registration');
    }

    try {
        const result = await clients.auth.webAuthn.startRegistration({
            userId: loginEmailForStart,
            pwdActionToken: parameters.pwdActionToken,
            nickName: parameters.nickName,
        });
        logger.debug('Auth: startPasskeyRegistration succeeded');
        // SLAS returns the registration options directly; the client expects `{ publicKey }`
        // to pass to navigator.credentials.create().
        return { publicKey: result.data as Record<string, unknown> };
    } catch (error) {
        logger.error('Auth: startPasskeyRegistration failed', { error });
        throw error;
    }
}

/**
 * Finish WebAuthn passkey registration.
 * Sends the credential from navigator.credentials.create() to SLAS.
 */
export async function finishPasskeyRegistration(
    context: ActionFunctionArgs['context'],
    parameters: {
        credential: Record<string, unknown>;
        pwdActionToken: string;
    }
) {
    const clients = createApiClients(context);
    const logger = getLogger(context);
    logger.debug('Auth: finishPasskeyRegistration starting');

    const loginEmailForFinish = getLoginEmailFromToken(getAuth(context).accessToken);
    if (!loginEmailForFinish) {
        throw new Error('Could not resolve login email from access token for passkey finish registration');
    }

    try {
        await clients.auth.webAuthn.finishRegistration({
            credential: parameters.credential as unknown as ShopperLogin.schemas['PublicKeyCredentialJson'],
            pwdActionToken: parameters.pwdActionToken,
            userId: loginEmailForFinish,
        });
        logger.debug('Auth: finishPasskeyRegistration succeeded');
    } catch (error) {
        logger.error('Auth: finishPasskeyRegistration failed', { error });
        throw error;
    }
}

/**
 * Start WebAuthn passkey authentication (login).
 * Unlike registration, the caller is anonymous/guest — there's no access token to resolve
 * an identity from. Omitting `userId` requests a discoverable-credential challenge (the
 * browser/autofill lets the shopper pick which passkey to use); passing `userId` requests
 * a non-discoverable challenge scoped to that login.
 * Returns the publicKey options to pass to navigator.credentials.get() on the client.
 */
export async function startPasskeyAuthentication(
    context: ActionFunctionArgs['context'],
    parameters?: { userId?: string }
): Promise<{ publicKey: Record<string, unknown> }> {
    const clients = createApiClients(context);
    const logger = getLogger(context);
    logger.debug('Auth: startPasskeyAuthentication starting');

    try {
        const result = await clients.auth.webAuthn.startAuthentication({ userId: parameters?.userId });
        logger.debug('Auth: startPasskeyAuthentication succeeded');
        // SLAS's response body is already shaped `{ publicKey: {...} }` — don't re-wrap it.
        return result.data as { publicKey: Record<string, unknown> };
    } catch (error) {
        logger.error('Auth: startPasskeyAuthentication failed', { error });
        throw error;
    }
}

/**
 * Finish WebAuthn passkey authentication (login).
 * Sends the assertion from navigator.credentials.get() to SLAS and returns the resulting
 * token response. Passes the current guest `usid` so SLAS can link the guest session
 * (and its basket) to the newly authenticated user — callers are responsible for calling
 * `updateAuth` with the result, matching the pattern used by passwordless OTP verification.
 */
export async function finishPasskeyAuthentication(
    context: ActionFunctionArgs['context'],
    parameters: { credential: Record<string, unknown> }
): Promise<AuthResponse> {
    if (getAuth(context).authMode === 'trusted-agent') throw new Error('End agent mode before changing authentication');
    const clients = createApiClients(context);
    const logger = getLogger(context);
    logger.debug('Auth: finishPasskeyAuthentication starting');

    const { usid } = getAuth(context);

    try {
        const result = await clients.auth.webAuthn.finishAuthentication({
            credential: parameters.credential as unknown as ShopperLogin.schemas['PublicKeyCredentialJson'],
            usid: usid ? String(usid) : undefined,
        });
        logger.debug('Auth: finishPasskeyAuthentication succeeded');
        return result;
    } catch (error) {
        logger.error('Auth: finishPasskeyAuthentication failed', { error });
        throw error;
    }
}

/**
 * Resolve the current registered shopper's access token + login email, both required
 * by the webAuthn passkey management endpoints (Bearer-authenticated, unlike the
 * Basic-authenticated registration endpoints above).
 */
function getPasskeyManagementAuth(context: ActionFunctionArgs['context']): { accessToken: string; loginId: string } {
    const { accessToken } = getAuth(context);
    const loginId = getLoginEmailFromToken(accessToken);
    if (!accessToken || !loginId) {
        throw new Error('Could not resolve access token/login email for passkey management');
    }
    return { accessToken, loginId };
}

/**
 * List the registered shopper's WebAuthn passkey credentials.
 */
export async function getPasskeyList(
    context: ActionFunctionArgs['context']
): Promise<ShopperLogin.schemas['PasskeyCredential'][]> {
    const clients = createApiClients(context);
    const logger = getLogger(context);
    logger.debug('Auth: getPasskeyList starting');

    const { accessToken, loginId } = getPasskeyManagementAuth(context);

    try {
        const result = await clients.auth.webAuthn.getPasskeyUser({ accessToken, loginId });
        logger.debug('Auth: getPasskeyList succeeded');
        return result.data?.credentials ?? [];
    } catch (error) {
        // SCAPI returns 404 when the shopper has never registered a passkey - treat as empty, not an error.
        if (error instanceof ApiError && error.status === 404) {
            logger.debug('Auth: getPasskeyList found no passkey user, returning empty list');
            return [];
        }
        logger.error('Auth: getPasskeyList failed', { error });
        throw error;
    }
}

/**
 * Delete a single WebAuthn passkey credential for the registered shopper.
 */
export async function deletePasskeyCredential(
    context: ActionFunctionArgs['context'],
    credentialId: string
): Promise<void> {
    const clients = createApiClients(context);
    const logger = getLogger(context);
    logger.debug('Auth: deletePasskeyCredential starting');

    const { accessToken, loginId } = getPasskeyManagementAuth(context);

    try {
        await clients.auth.webAuthn.deletePasskeyCredential({ accessToken, loginId, credentialId });
        logger.debug('Auth: deletePasskeyCredential succeeded');
    } catch (error) {
        // SCAPI returns 404 when the credential is already gone (stale list, or a second tab
        // deleted it first). The shopper's desired end state — that credential removed — already
        // holds, so treat it as a no-op success instead of surfacing a misleading error toast.
        if (error instanceof ApiError && error.status === 404) {
            logger.debug('Auth: deletePasskeyCredential credential already absent, treating as success');
            return;
        }
        logger.error('Auth: deletePasskeyCredential failed', { error });
        throw error;
    }
}

/**
 * Server-side utility to retrieve/verify the validity of stored Commerce API auth information.
 * Validates access token expiry using the expiry injected from JWT during middleware initialization.
 */
type AuthAction = 'tokenValid' | 'tokenRefreshed' | 'guestLogin' | 'clientContextToken';

const retrieveAuthStorageData = async (
    context: Readonly<RouterContextProvider>,
    storage: Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>,
    cache: { ref: AuthData | undefined }
): Promise<AuthAction> => {
    const { t } = getTranslation(context);
    const logger = getLogger(context);

    const accessToken = storage.get('accessToken');
    const accessTokenExpiry = storage.get('accessTokenExpiry');
    const refreshToken = storage.get('refreshToken');
    const performanceTimer = context.get(performanceTimerContext);

    // Check if access token exists and is not expired (or about to expire, see ACCESS_TOKEN_REFRESH_SKEW_MS)
    // We use the expiry injected from JWT during middleware initialization for fast comparison
    const hasAccessToken = Boolean(accessToken && typeof accessToken === 'string' && accessToken.length);
    const tokenStillValid = hasAccessToken && typeof accessTokenExpiry === 'number' && accessTokenExpiry > Date.now();
    if (tokenStillValid && accessTokenExpiry - ACCESS_TOKEN_REFRESH_SKEW_MS > Date.now()) {
        logger.debug('Auth: access token valid', {
            expiresIn: Math.round((accessTokenExpiry - Date.now()) / 1000),
        });
        return 'tokenValid';
    }
    // Token missing or expired - proceed to refresh flow below

    // A guest refresh token was presented and rejected, possibly because a concurrent request rotated it.
    let guestRefreshFailed = false;

    // If access token missing but refresh token exists, use it to get new access token.
    // The eventual userType is derived from the JWT inside updateAuthStorageDataByTokenResponse;
    // we don't need to know it ahead of time.
    if (typeof refreshToken === 'string' && refreshToken.length) {
        const storedUserType = storage.get('userType');
        logger.debug('Auth: access token expired or missing, refreshing', { storedUserType });
        try {
            // Use refresh token operation and update storage/cache
            performanceTimer?.mark(PERFORMANCE_MARKS.authRefreshToken, 'start');
            const tokenResponse = await refreshAccessToken(context, refreshToken);
            performanceTimer?.mark(PERFORMANCE_MARKS.authRefreshToken, 'end');
            await updateStorageAndCache(context, storage, cache, tokenResponse);
            logger.info('Auth: token refreshed', { userType: storage.get('userType') });
            return 'tokenRefreshed';
        } catch (error) {
            logger.warn('Auth: refresh token failed', { error, storedUserType });
            // An early (skew-window) refresh must not sign out a shopper whose current token still works.
            if (tokenStillValid) return 'tokenValid';
            // Registered shopper whose refresh failed: set a sentinel so the post-handler
            // can redirect to login instead of silently creating a guest session. The guest
            // login below still runs so next() has a valid token and does not crash; the
            // post-handler replaces the response with the redirect before it is returned.
            if (storedUserType === 'registered') {
                storage.set('error', SESSION_EXPIRED_REDIRECT);
                // Fall through so guest login runs and next() has a usable token.
            } else {
                // Guest refresh failure: fall through to guest login (no sentinel needed).
                guestRefreshFailed = true;
            }
        }
    }

    // Inside the skew window with nothing to refresh with: keep serving the unexpired token (it may be a
    // registered session) instead of replacing it with a guest login.
    if (tokenStillValid) return 'tokenValid';

    // Otherwise, get a new guest token (fallback for users not logged in)
    // Note: Registered users should log in through `/login` action, not here
    if (await prepareGuestGeneration(context)) {
        const consent = storage.get('trackingConsent');
        clearStorage(storage, false);
        if (consent !== undefined) storage.set('trackingConsent', consent);
        cache.ref = {};
        context.get(authContext).ref = Promise.resolve(cache.ref);
    }
    const storedUsid = storage.get('usid');
    const hasUsid = typeof storedUsid === 'string' && storedUsid.length > 0;
    logger.debug('Auth: no valid tokens, performing guest login', { hasUsid });
    try {
        const usid = typeof storedUsid === 'string' ? storedUsid : undefined;

        // Use guest login operation and update storage/cache
        performanceTimer?.mark(PERFORMANCE_MARKS.authGuestLogin, 'start');
        let tokenResponse: AuthResponse;
        try {
            tokenResponse = await loginGuestUser(context, { usid: usid?.length ? usid : undefined });
        } catch (error) {
            // SLAS answers 409 when it will not issue a guest token for the stored usid: briefly while a
            // concurrent request refreshes the same guest, or for good (for example, a usid that belongs to a
            // registered shopper). If the conflict outlasts the retries, start a new guest session instead of
            // failing the request.
            if (!(usid && error instanceof ApiError && error.status === 409)) throw error;
            let sameShopper: AuthResponse | undefined;
            // After a failed guest refresh the 409 is usually a concurrent request's refresh still settling:
            // a new guest here would replace the shopper (and their basket) the other request just kept.
            if (guestRefreshFailed) {
                for (const delayMs of GUEST_LOGIN_CONFLICT_RETRY_DELAYS_MS) {
                    await wait(delayMs);
                    try {
                        sameShopper = await loginGuestUser(context, { usid });
                        logger.info('Auth: guest login for the stored usid succeeded on retry', { delayMs });
                        break;
                    } catch (retryError) {
                        if (!(retryError instanceof ApiError && retryError.status === 409)) throw retryError;
                    }
                }
            }
            if (sameShopper) {
                tokenResponse = sameShopper;
            } else {
                logger.warn('Auth: guest login rejected the stored usid, starting a new guest session');
                tokenResponse = await loginGuestUser(context);
            }
        }
        performanceTimer?.mark(PERFORMANCE_MARKS.authGuestLogin, 'end');
        await updateStorageAndCache(context, storage, cache, tokenResponse);
        logger.info('Auth: guest session created');
        return 'guestLogin';
    } catch (error) {
        // Final fallback failed. If SLAS issued a structurally invalid token, mark with
        // the recovery sentinel so the post-handler check routes to handleAuthTokenInvalidation.
        logger.error('Auth: guest login failed', { error });
        if (storage.get('error') === SESSION_EXPIRED_REDIRECT) {
            // A registered shopper whose refresh failed must still reach the session_expired login, not a 500:
            // keep the sentinel. With no usable token left, destroy the session so the redirect clears every
            // auth cookie (including the old usid) and the login page starts a clean guest session.
            storage.set('isDestroyed', true);
            return 'guestLogin';
        }
        storage.set(
            'error',
            isAuthTokenInvalidError(error) ? AUTH_TOKEN_INVALID_ERROR : t('errors:guestAccessTokenFailed')
        );
        return 'guestLogin';
    }
};

// Cookie names for split auth storage are imported from auth.utils
// IMPORTANT: Only ONE refresh token cookie should exist at a time
// - cc-nx-g: Guest users (cookie name encodes user type)
// - cc-nx: Registered users (cookie name encodes user type)

/**
 * Type guard for auth-token invalidation errors thrown by the SCAPI client.
 */
const isAuthTokenInvalidError = (error: unknown): error is Error =>
    error instanceof Error && error.name === 'AuthTokenInvalidError';

/**
 * Reset any stale error state and remove access-token related data to force recovery.
 */
const resetRecoveryStorageState = (authStorage: Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>) => {
    authStorage.delete('error');
    authStorage.delete('accessToken');
    authStorage.delete('accessTokenExpiry');
    authStorage.delete('idpAccessToken');
    authStorage.delete('idpAccessTokenExpiry');
};

/** Classify a recovery request. An action request's recovery redirect returns to its same-origin Referer page. */
const getRecoveryRequestTarget = (request: Request) => {
    const requestUrl = new URL(request.url);
    const isActionRoute = requestUrl.pathname.includes('/action/');
    // The Referer header is caller-supplied: only trust it when it is same-origin with this request.
    const referer = request.headers.get('referer');
    const refererUrl = referer ? URL.parse(referer) : null;
    const sameOriginReferer = refererUrl !== null && refererUrl.origin === requestUrl.origin ? refererUrl : null;
    return { isActionRoute, sameOriginReferer };
};

/**
 * Redirect a registered shopper who ended up signed out to login with a session_expired message.
 * @param loginReturn - The `returnUrl` path and redirect status; see `getSessionExpiredReturn`.
 */
const buildSessionExpiredRedirect = (
    context: Readonly<RouterContextProvider>,
    loginReturn: { path: string; status: 303 | 307 }
): Response =>
    new Response(null, {
        status: loginReturn.status,
        headers: {
            Location: getSafeReturnUrl(
                `${buildUrlFromContext('/login', context)}?returnUrl=${encodeURIComponent(loginReturn.path)}&error=session_expired`
            ),
            'Cache-Control': 'no-store',
        },
    });

/**
 * Recover from a 401 in two stages, then give up. Stages match the guard cookie value (see
 * `getAuthRecoveryStage`):
 * - Stage 0 (no guard): refresh (or guest login) and redirect to the same URL; sets guard 1.
 * - Stage 1: the refresh did not help, so destroy the session (the same cookies as logout, including
 *   consent and shopper-context cookies) and redirect to the same URL; sets guard 2. A guest loses their
 *   basket. A registered shopper is signed out and redirected to login with `error=session_expired`.
 * - Stage 2: surface the error (no further redirect, so no loop).
 * Returns the redirect response and a flag used to set the next recovery guard cookie value.
 */
const handleAuthTokenInvalidation = async ({
    request,
    context,
    authStorage,
    authCache,
    authRecoveryStage,
    error,
}: {
    request: Request;
    context: Readonly<RouterContextProvider>;
    authStorage: Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>;
    authCache: { ref: AuthData | undefined };
    authRecoveryStage: AuthRecoveryStage;
    error: unknown;
}): Promise<{ response: Response; authRecoveryTriggered: boolean }> => {
    const logger = getLogger(context);

    // Guard against loops: if we already retried and destroyed the session, surface the error.
    if (authRecoveryStage === 2) {
        logger.error('Auth: token invalidation recovery blocked by guard', { error });
        // This error comes from this shopper's cookies, so keep it out of the shared error-page cache.
        context.set(shopperSpecificErrorContext, true);
        throw error;
    }
    // A previous refresh-and-redirect did not fix the session: start over from a destroyed session.
    const destroySession = authRecoveryStage === 1;

    // For action-only routes (no component), redirecting back to request.url leaves the browser on a blank
    // page: return to the same-origin Referer (the page that submitted the action) instead.
    const { isActionRoute, sameOriginReferer } = getRecoveryRequestTarget(request);
    const referer = isBasketRefreshRequest(request)
        ? new URL(getBasketRefreshReturn(request), request.url).href
        : isActionRoute && sameOriginReferer
          ? sameOriginReferer.href
          : null;
    const redirectingToReferer = referer !== null;

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    // Reject an invalid explicit destination before consuming/rotating a refresh token.
    const explicitRecoveryReturn = context.get(authRecoveryReturnContext);
    const recoveryDestination =
        explicitRecoveryReturn === null ? null : validateAuthRecoveryDestination(explicitRecoveryReturn, request.url);
    // A preference PATCH may have reached the backend before its response failed.
    // Recover auth and read the document; never retry the set/clear POST automatically.
    // Resolve the destination before consuming/rotating a refresh token.
    const isPreferenceWrite = isPreferredStoreMutationRequest(request);
    let preferenceDestination: string | null = null;
    if (isPreferenceWrite) {
        try {
            preferenceDestination = validateAuthRecoveryDestination(redirectingToReferer ? referer : '/', request.url);
        } catch (destinationError) {
            // An action/resource Referer is not a document destination; fall back to the root.
            if (!(destinationError instanceof Response)) throw destinationError;
            try {
                preferenceDestination = validateAuthRecoveryDestination('/', request.url);
            } catch (rootError) {
                if (!(rootError instanceof Response)) throw rootError;
                preferenceDestination = '/';
            }
        }
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    // A registered shopper who ends up signed out (dead refresh token at stage 0, or the stage-1 session
    // destroy) goes to login with a session_expired message instead of a silent sign-out or a 500.
    // See getSessionExpiredReturn for the default returnUrl and status rules.
    const loginReturn = getSessionExpiredReturn(request);
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    // An explicit recovery destination or a preference write (an action endpoint with no page) returns to
    // its validated document.
    const documentDestination = recoveryDestination ?? preferenceDestination;
    if (documentDestination !== null) {
        loginReturn.path = stripMrtBasePathFromUrl(documentDestination);
        loginReturn.status = 303;
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    if (destroySession) {
        // Guard stage 1: the refresh retry did not help. Drop every auth cookie via the middleware's destroy
        // path; the redirected request starts with a fresh guest login.
        const wasRegistered = authStorage.get('userType') === 'registered';
        const api = context.get(authTokenInvalidApiContext);
        // Whether the SLAS refresh token was revoked server-side; a guest has nothing to revoke.
        let logout: 'revoked' | 'failed' | 'skipped' = 'skipped';
        if (wasRegistered) {
            // Best-effort SLAS logout so the refresh token is revoked server-side, as on explicit logout.
            const accessToken = authStorage.get('accessToken');
            const refreshToken = authStorage.get('refreshToken');
            if (typeof accessToken === 'string' && accessToken && typeof refreshToken === 'string' && refreshToken) {
                try {
                    await createApiClients(context).auth.logout({ accessToken, refreshToken });
                    logout = 'revoked';
                } catch (logoutError) {
                    logout = 'failed';
                    // Status only: the logout URL (and so the error message) carries the refresh token.
                    logger.warn('Auth: SLAS logout failed during recovery, continuing with session cleanup', {
                        category: 'token-recovery',
                        status: logoutError instanceof ApiError ? logoutError.status : undefined,
                    });
                }
            }
        }
        destroyAuth(context);
        // Written after the destroy so `outcome` is true. No shopper identifiers: the logger already attaches
        // the request's correlation ID, which links this entry to the rest of the request's logs.
        logger.warn('Auth audit', {
            category: 'auth-audit',
            actor: wasRegistered ? 'registered-shopper' : 'guest',
            action: 'token-recovery-session-destroy',
            target: 'authenticated-session',
            timestamp: new Date().toISOString(),
            outcome: 'session-destroyed',
            reason: 'token-rejected-after-refresh',
            logout,
            ...(api ? { api } : {}),
        });
        if (wasRegistered) {
            const response = buildSessionExpiredRedirect(context, loginReturn);
            response.headers.set('x-sfnext-auth-recovery', 'session-cleared');
            return { authRecoveryTriggered: true, response };
        }
    } else {
        // Loaders that are still in flight with the rejected token will 401 while the refresh below runs.
        // Mark that token as superseded so their 401s do not set the error again and fail a successful refresh.
        const rejectedAccessToken = authStorage.get('accessToken');
        if (typeof rejectedAccessToken === 'string' && rejectedAccessToken) {
            context.set(supersededCredentialsContext, [
                ...context.get(supersededCredentialsContext),
                await fingerprintCredential(`Bearer ${rejectedAccessToken}`),
            ]);
        }

        // Clear stale error/access-token state so refresh/guest flow can run cleanly.
        resetRecoveryStorageState(authStorage);

        // Refresh before redirect so the next request arrives with fresh cookies,
        // and to fail fast if recovery is not possible (avoid a pointless redirect).
        await retrieveAuthStorageData(context, authStorage, authCache).catch(() => {
            // Intentionally empty
        });

        // A registered shopper whose refresh token is also dead is signed out: guest login ran, so send
        // them to login (same redirect as the post-handler branch) instead of surfacing a 500.
        if (authStorage.get('error') === SESSION_EXPIRED_REDIRECT) {
            authStorage.delete('error');
            logger.info('Auth: token invalidation recovery found no valid refresh token, redirecting to login');
            const response = buildSessionExpiredRedirect(context, loginReturn);
            response.headers.set('x-sfnext-auth-recovery', '1');
            return { authRecoveryTriggered: true, response };
        }

        // If recovery failed, rethrow so ErrorBoundary can handle it.
        if (authStorage.has('error')) {
            logger.error('Auth: token invalidation recovery failed', { error });
            context.set(shopperSpecificErrorContext, true);
            throw error;
        }
    }

    // A request policy can replace the redirect with a response its client can act on.
    const recovered = context.get(authRequestPolicyContext).recovered;
    if (recovered) {
        return { authRecoveryTriggered: true, response: recovered() };
    }

    logger.info(
        destroySession
            ? 'Auth: session destroyed by token invalidation recovery, redirecting'
            : 'Auth: token invalidation recovery succeeded, redirecting'
    );

    const recoveryRedirect = {
        location: redirectingToReferer ? referer : request.url,
        status: redirectingToReferer ? 303 : 307,
    };
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    recoveryRedirect.location =
        recoveryDestination ?? preferenceDestination ?? (redirectingToReferer ? referer : request.url);

    // A referer-redirect lands on a page route, which typically has no `action` export.
    // 307 preserves the original method, so a POST would be replayed there and rejected
    // with 405. 303 forces the browser to follow up with GET, matching the page's loader.
    // Other baseline action routes retain their existing 307 fallback. The preferred-store
    // write above always goes to a document because its persistence outcome can be unknown.
    recoveryRedirect.status = recoveryDestination || preferenceDestination || redirectingToReferer ? 303 : 307;
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    // Restart the request lifecycle with fresh auth cookies.
    return {
        authRecoveryTriggered: true,
        response: new Response(null, {
            status: recoveryRedirect.status,
            headers: {
                Location: recoveryRedirect.location,
                // Always uncached: the redirect sets or clears this shopper's auth cookies, and a CDN must not replay it.
                'Cache-Control': 'no-store',
                // Observability only: marks recovery redirect in logs/debugging.
                'x-sfnext-auth-recovery': destroySession ? 'session-cleared' : '1',
            },
        }),
    };
};

/** Publish all auth views together; never leave bearer injection waiting on an in-flight exchange. */
export function publishTrustedAgentSession(context: Readonly<RouterContextProvider>): void {
    const storage = context.get(authStorageContext);
    const cache = context.get(authCacheContext);
    const promiseCache = context.get(authContext);
    const data = getTrustedAgentSessionData(context);
    storage.clear();
    for (const [key, value] of Object.entries(data) as [keyof AuthData, AuthData[keyof AuthData]][])
        storage.set(key, value);
    cache.ref = data;
    promiseCache.ref = Promise.resolve(data);
}

/** Dedicated ingestion: TAOB is never sent through the ordinary refresh-token writer. */
export async function updateTrustedAgentSession(
    context: Readonly<RouterContextProvider>,
    result: TrustedAgentResponse,
    contextVersion?: string
): Promise<void> {
    await establishTrustedAgentState(context, result, contextVersion);
    publishTrustedAgentSession(context);
}

function trustedAgentRecoveryResponse(
    request: Request,
    context: Readonly<RouterContextProvider>,
    original?: Response
): Response {
    const requestUrl = new URL(request.url);
    // A data request carries its page in the path; the router's own params and the auth binding are not part of it.
    const page = new URL(requestUrl);
    page.pathname = page.pathname.replace(/\.data$/, '').replace(/\/_root$/, '') || '/';
    for (const key of ['_routes', 'index', AUTH_CONTEXT_QUERY]) page.searchParams.delete(key);
    const returnPath = `${stripMrtBasePathFromUrl(page.pathname) || '/'}${page.search}`;
    // An ended session has nothing to renew, so it reloads the same page as a guest.
    const ended = context.get(trustedAgentContext)?.lifecycle.mode === 'ended';
    const destination = getSafeReturnUrl(
        ended
            ? `${page.pathname}${page.search}`
            : `${buildUrlFromContext('/login/agent', context)}?returnUrl=${encodeURIComponent(returnPath)}`,
        getSafeReturnUrl(buildUrlFromContext(routes.home, context))
    );
    const code = ended ? AUTH_CONTEXT_CHANGED : TAOB_REAUTH_REQUIRED;
    const isDocument =
        request.method === 'GET' &&
        !requestUrl.pathname.endsWith('.data') &&
        !original?.headers.has('X-Remix-Response') &&
        (request.headers.get('sec-fetch-dest') === 'document' || request.headers.get('accept')?.includes('text/html'));
    const headers = new Headers(original?.headers);
    headers.set('Cache-Control', 'private, no-store');
    headers.set('x-sfnext-auth-error', code);
    headers.set('x-sfnext-auth-recovery-url', destination);
    if (isDocument) {
        headers.delete('Content-Length');
        headers.set('Location', destination);
        return new Response(null, { status: 303, headers });
    }
    // Retain a failed action's original body/status for reconciliation, especially createOrder.
    if (original)
        return new Response(original.body, { status: original.status >= 400 ? original.status : 401, headers });
    headers.set('Content-Type', 'application/json');
    return new Response(JSON.stringify({ error: code }), { status: 401, headers });
}

/** Lifecycle requests skip ordinary auth; commerce requires usable assisted state. */
async function handleTrustedAgentRequest(
    request: Request,
    context: Readonly<RouterContextProvider>,
    next: () => Promise<Response>
): Promise<Response> {
    const state = context.get(trustedAgentContext);
    if (!state) throw new Error('Trusted agent state is not initialized');
    const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();
    context.set(authStorageContext, storage);
    context.set(authCacheContext, { ref: undefined });
    context.set(authContext, { ref: Promise.resolve(undefined) });
    state.publish = () => publishTrustedAgentSession(context);
    publishTrustedAgentSession(context);
    const navigation = new URL(request.url);
    if (
        !state.lifecycleRoute &&
        state.lifecycle.mode === 'active' &&
        request.method === 'GET' &&
        !/\/(action|resource)(\/|$)/.test(navigation.pathname) &&
        (navigation.searchParams.has('action') || navigation.searchParams.has('actionParams'))
    ) {
        navigation.searchParams.delete('action');
        navigation.searchParams.delete('actionParams');
        return new Response(null, {
            status: 303,
            headers: {
                Location: getSafeReturnUrl(
                    `${navigation.pathname}${navigation.search}`,
                    getSafeReturnUrl(buildUrlFromContext(routes.home, context))
                ),
                'Cache-Control': 'private, no-store',
                'Referrer-Policy': 'no-referrer',
            },
        });
    }
    let response: Response;
    if (!state.lifecycleRoute && state.lifecycle.mode !== 'active') {
        // A rollback that turns the feature off leaves agents with residual cookies and no entry page to renew on.
        // Damaged fence cookies cannot be ended and stay blocked; reloading the page would only repeat this response.
        if (!getConfig(context).features?.trustedAgent?.enabled && canAdvanceAuthGeneration(context)) {
            endTrustedAgentState(context);
            publishTrustedAgentSession(context);
        }
        response = trustedAgentRecoveryResponse(request, context);
    } else {
        const stale = authMutationFailure(request, context, state.lifecycleRoute);
        if (stale) return stale;
        try {
            response = await next();
        } catch (error) {
            if (
                !isAuthTokenInvalidError(error) &&
                !state.invalidated &&
                storage.get('error') !== AUTH_TOKEN_INVALID_ERROR
            )
                throw error;
            requireTrustedAgentReauthorization(context);
            publishTrustedAgentSession(context);
            response = trustedAgentRecoveryResponse(request, context, error instanceof Response ? error : undefined);
        }
        if (state.invalidated || storage.get('error') === AUTH_TOKEN_INVALID_ERROR) {
            requireTrustedAgentReauthorization(context);
            publishTrustedAgentSession(context);
            response = trustedAgentRecoveryResponse(request, context, response);
        }
    }
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    await persistTrustedAgentState(context, response);
    if (state.clearOrdinary) {
        const deletion = getCookieConfig({ httpOnly: true, maxAge: undefined, expires: new Date(0) }, context);
        const ordinaryCookieNames = [
            COOKIE_REFRESH_TOKEN_GUEST,
            COOKIE_REFRESH_TOKEN_REGISTERED,
            COOKIE_ACCESS_TOKEN,
            COOKIE_USID,
            COOKIE_CUSTOMER_ID,
            COOKIE_ENC_USER_ID,
            COOKIE_IDP_ACCESS_TOKEN,
            COOKIE_ID_TOKEN,
            COOKIE_IDP_REFRESH_TOKEN,
            COOKIE_CODE_VERIFIER,
            COOKIE_TRACKING_CONSENT,
            COOKIE_DWSID,
            COOKIE_AUTH_RECOVERY_GUARD,
            SHOPPER_CONTEXT_COOKIE_NAME_BASE,
            SOURCE_CODE_COOKIE_NAME_BASE,
            USERTYPE_COOKIE_NAME,
        ];
        const deletions = await Promise.all(
            ordinaryCookieNames.map((name) => createCookie<string>(name, deletion, context).serialize('', deletion))
        );
        for (const serialized of deletions) response.headers.append('Set-Cookie', serialized);
        // Basket middleware uses its own unnamespaced React Router cookie.
        for (const name of [BASKET_COOKIE_NAME, ATTRIBUTION_COOKIE_NAME]) {
            response.headers.append('Set-Cookie', await createPlainCookie(name, deletion).serialize('', deletion));
        }
    }
    return response;
}

/**
 * Publish a token response to auth storage and cache. Every credential-publication path goes through here so
 * identity-bound commerce snapshots and helpers are cleared before any consumer reads under the new credential.
 */
async function updateStorageAndCache(
    context: Readonly<RouterContextProvider>,
    ...args: Parameters<typeof publishCredentialsToStorage> extends [unknown, ...infer Rest] ? Rest : never
): Promise<void> {
    invalidateAuthenticatedCommerce(context);
    await publishCredentialsToStorage(context, ...args);
}

/** Refresh a completed login once without replaying its consumed proof or mutations. */
export async function recoverCompletedLogin(context: Readonly<RouterContextProvider>): Promise<void> {
    const recovery = context.get(completedLoginRecoveryContext);
    const logger = getLogger(context);
    if (!recovery || recovery.guard) {
        if (recovery) recovery.failed = true;
        logger.warn('Auth audit', {
            category: 'auth-audit',
            actor: recovery ? 'registered-shopper' : 'unknown',
            action: 'completed-login-recovery',
            target: 'authenticated-session',
            timestamp: new Date().toISOString(),
            outcome: 'denied',
            reason: recovery ? 'recovery-guard' : 'completion-context-missing',
        });
        throw new AuthTokenInvalidError();
    }
    const storage = context.get(authStorageContext);
    const cache = context.get(authCacheContext);
    if (recovery.refresh) {
        await recovery.refresh;
        if (storage.get('error') === AUTH_TOKEN_INVALID_ERROR) throw new AuthTokenInvalidError();
        return;
    }
    recovery.refresh = (async () => {
        const refreshToken = storage.get('refreshToken');
        let reason = 'refresh-token-missing';
        try {
            if (typeof refreshToken !== 'string' || !refreshToken) throw new AuthTokenInvalidError();
            reason = 'credential-invalid';
            const accessToken = storage.get('accessToken');
            if (typeof accessToken === 'string')
                recovery.supersededCredential = await fingerprintCredential(`Bearer ${accessToken}`);
            resetRecoveryStorageState(storage);
            reason = 'refresh-failed';
            const token = await refreshAccessToken(context, refreshToken);
            reason = 'credential-invalid';
            const claims = getSLASAccessTokenClaims(token.access_token);
            const identitySubject = decodeSLASAccessToken(token.access_token).isb;
            const tokenSite =
                typeof identitySubject === 'string'
                    ? identitySubject
                          .split('::')
                          .find((part) => part.startsWith('chid:'))
                          ?.slice(5)
                    : undefined;
            reason = 'identity-mismatch';
            if (
                deriveUserTypeFromClaims(claims) !== 'registered' ||
                getCustomerIdFromClaims(claims) !== recovery.customerId ||
                claims.usid !== recovery.usid ||
                tokenSite !== recovery.siteId ||
                context.get(siteContext)?.site.id !== recovery.siteId
            ) {
                throw new AuthTokenInvalidError();
            }
            recovery.recoveredCredential = await fingerprintCredential(`Bearer ${token.access_token}`);
            reason = 'credential-publication-failed';
            await updateStorageAndCache(context, storage, cache, token);
        } catch (error) {
            recovery.failed = true;
            storage.set('error', AUTH_TOKEN_INVALID_ERROR);
            // Diagnose the failed stage without serializing credentials or upstream errors.
            // Warn also keeps these audit outcomes visible with production's default level.
            logger.warn('Auth audit', {
                category: 'auth-audit',
                actor: 'registered-shopper',
                action: 'completed-login-recovery',
                target: 'authenticated-session',
                timestamp: new Date().toISOString(),
                outcome: 'failure',
                reason,
                ...(error instanceof ApiError || error instanceof Response ? { status: error.status } : {}),
            });
            throw new AuthTokenInvalidError();
        }
        logger.warn('Auth audit', {
            category: 'auth-audit',
            actor: 'registered-shopper',
            action: 'completed-login-recovery',
            target: 'authenticated-session',
            timestamp: new Date().toISOString(),
            outcome: 'success',
        });
    })();
    return recovery.refresh;
}

/**
 * Middleware to retrieve or refresh the Commerce API token and provide it as part of the router `context`.
 *
 * This middleware is tailored for server-side use only! It uses separate cookies to store different parts of the
 * authentication information:
 * - `cc-nx-g`: Guest user refresh token (expires after configured period, browser auto-deletes)
 * - `cc-nx`: Registered user refresh token (expires after configured period, browser auto-deletes)
 * - `cc-at`: Access token (expires after 30 min, browser auto-deletes)
 * - `usid`: User session ID (expires with refresh token). Mirrors the value derived from the access token JWT
 *   `sub` claim. sf-next reads `usid` from the JWT, not from this cookie; the cookie is kept so hybrid
 *   storefronts can forward it to ECOM, which does not parse the access token for `usid`.
 * - `idp_access_token`: IDP access token (for social login, expires with SLAS access token)
 * - `cc-cv`: OAuth2 PKCE code verifier (server-only httpOnly cookie, short-lived, 5 min expiry)
 *
 * `customerId` is NOT persisted as a cookie — it is derived per-request from the SLAS access token JWT
 * `isb` claim (via `gcid`/`rcid`).
 *
 * User type is derived from the access-token JWT (`rcid` present in the `isb` claim → registered,
 * otherwise guest — see `deriveUserTypeFromClaims`), NOT from which refresh token cookie exists.
 * The refresh-cookie name is only consulted as a cold-start fallback when no access token has been
 * issued yet, and as the response-side decision for which refresh cookie to write/delete. Only one
 * refresh token cookie exists at a time - a user cannot be both guest and registered.
 *
 * All cookies use httpOnly: true to prevent client-side JavaScript access (XSS protection).
 * ECOM hybrid storefronts can still read cookies from the incoming request headers server-side.
 *
 * Cookie configuration can be overridden via getCookieConfig using environment variables.
 *
 * Token validation flow:
 * - If access token exists and not expired (checked via JWT decode) → use it
 * - If access token missing/expired but refresh token exists → refresh to get new access token
 * - If both missing → guest login
 * - If the JWT decodes but is missing required claims (`isb` gcid/rcid, or `sub` usid) →
 *   throw `AuthTokenInvalidError` to route through `handleAuthTokenInvalidation`, which
 *   clears auth cookies and emits a 307 redirect with fresh state. SLAS guarantees these
 *   claims; reaching this path indicates a critical token-integrity failure (e.g. a bug
 *   in token issuance) rather than a normal auth lifecycle event.
 *
 * The router context is available in other middlewares, loader and action functions. Use it as root middleware,
 * to ensure the Commerce API context portion becomes available throughout the whole application.
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename, e.g. `/site-a`; used to identify the recovery endpoint before auth setup.
 */
const authMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
    const logger = getLogger(context);
    const appConfig = getConfig(context);
    const clientContextTokenEnabled = appConfig.auth.clientContextTokenEnabled ?? false;
    logger.debug('Auth middleware: start');
    const assisted = await restoreTrustedAgentState(request, context);
    if (assisted.lifecycleRoute || assisted.lifecycle.mode !== 'none')
        return handleTrustedAgentRequest(request, context, next);
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    // The recovery loader runs after initial auth setup. Validate its input here too,
    // so an expired incoming token cannot be rotated before a rejected destination.
    const recoveryUrl = new URL(request.url);
    if (isAuthRecoveryRequest(request)) {
        try {
            context.set(
                authRecoveryReturnContext,
                validateAuthRecoveryDestination(recoveryUrl.searchParams.get('returnTo') ?? '/', request.url)
            );
        } catch (error) {
            if (!(error instanceof Response) || error.status !== 400) throw error;
            // oxlint-disable-next-line @typescript-eslint/only-throw-error
            throw createRecoveryErrorResponse(request, getConfig<AppConfig>(context));
        }
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    // A request policy can mark the request as already authenticated (or as needing no auth): nothing to read or refresh.
    const policy = context.get(authRequestPolicyContext);
    if (policy.authenticated) {
        return next();
    }

    // Before calling the handler: Load current Commerce API data from incoming cookies, if applicable
    const cookieConfig = getCookieConfig({ httpOnly: true }, context);
    const cookieHeader = request.headers.get('Cookie');

    // Parse cookie header once (not 5 times) for optimal performance
    const allCookies = parseAllCookies(cookieHeader);
    const ordinaryCredentialsUsable = await canUseOrdinaryCredentials(request, context);

    // Extract auth cookies from parsed map (no decoding/JSON parsing)
    const getAuthCookie = (name: string): string | null => {
        if (
            !ordinaryCredentialsUsable &&
            ![COOKIE_TRACKING_CONSENT, COOKIE_CODE_VERIFIER, COOKIE_AUTH_RECOVERY_GUARD].includes(name)
        )
            return null;
        const namespacedName = getCookieNameWithSiteId(name, context);
        return allCookies[namespacedName] || null;
    };

    const refreshTokenGuest = getAuthCookie(COOKIE_REFRESH_TOKEN_GUEST);
    const refreshTokenRegistered = getAuthCookie(COOKIE_REFRESH_TOKEN_REGISTERED);
    const accessToken = getAuthCookie(COOKIE_ACCESS_TOKEN);

    // A request policy can refuse a request without session cookies instead of bootstrapping a guest session.
    if (policy.missingSession && !accessToken && !refreshTokenGuest && !refreshTokenRegistered) {
        return policy.missingSession();
    }

    const encUserId = getAuthCookie(COOKIE_ENC_USER_ID);
    const idpAccessToken = getAuthCookie(COOKIE_IDP_ACCESS_TOKEN);
    const idToken = getAuthCookie(COOKIE_ID_TOKEN);
    const idpRefreshToken = getAuthCookie(COOKIE_IDP_REFRESH_TOKEN);
    const codeVerifier = getAuthCookie(COOKIE_CODE_VERIFIER);
    const dwsid = getAuthCookie(COOKIE_DWSID);
    const authRecoveryGuard = getAuthCookie(COOKIE_AUTH_RECOVERY_GUARD);
    const authRecoveryStage = getAuthRecoveryStage(authRecoveryGuard);
    const hasAuthRecoveryGuard = authRecoveryStage > 0;
    context.set(completedLoginRecoveryContext, {
        siteId: context.get(siteContext)?.site?.id ?? '',
        guard: hasAuthRecoveryGuard,
    });
    // Read tracking consent cookie directly as TrackingConsent enum (values match)
    const trackingConsentCookieValue = getAuthCookie(COOKIE_TRACKING_CONSENT);
    let trackingConsent: TrackingConsent | undefined =
        trackingConsentCookieValue === TrackingConsent.Accepted ||
        trackingConsentCookieValue === TrackingConsent.Declined
            ? trackingConsentCookieValue
            : undefined;

    // Read the existing `usid` cookie. The cookie itself is intentionally kept (sf-next no
    // longer reads it for its own auth flow — `usid` is derived from the access token JWT
    // sub claim — but the value must remain available as a cookie so hybrid storefronts can
    // forward it to ECOM, which does not parse the JWT for `usid`).
    // The cookie value is also used as a fallback on the cold-start guest-login path when no
    // access token is present, so SLAS can preserve session continuity.
    const usidCookieValue = getAuthCookie(COOKIE_USID);

    // Track if we need to delete the tracking consent cookie due to mismatch
    let hasTrackingConsentMismatch = false;

    // Create cookie instances for serialization (Set-Cookie headers)
    const refreshTokenGuestCookie = createCookie<string>(COOKIE_REFRESH_TOKEN_GUEST, cookieConfig, context);
    const refreshTokenRegisteredCookie = createCookie<string>(COOKIE_REFRESH_TOKEN_REGISTERED, cookieConfig, context);
    const accessTokenCookie = createCookie<string>(COOKIE_ACCESS_TOKEN, cookieConfig, context);
    // `usid` cookie is written from the JWT-derived value so hybrid storefronts can forward it to ECOM.
    const usidCookie = createCookie<string>(COOKIE_USID, cookieConfig, context);
    // Deletion-only instance: sf-next no longer writes `customerId`, but the destroy path
    // clears any lingering legacy cookie so logged-out browsers don't keep transmitting the
    // real customer ID for up to 30/90 days. Not used in the hot path.
    const customerIdDeletionCookie = createCookie<string>(COOKIE_CUSTOMER_ID, cookieConfig, context);
    const encUserIdCookie = createCookie<string>(COOKIE_ENC_USER_ID, cookieConfig, context);
    const idpAccessTokenCookie = createCookie<string>(COOKIE_IDP_ACCESS_TOKEN, cookieConfig, context);
    const idTokenCookie = createCookie<string>(COOKIE_ID_TOKEN, cookieConfig, context);
    const idpRefreshTokenCookie = createCookie<string>(COOKIE_IDP_REFRESH_TOKEN, cookieConfig, context);
    const dwsidCookie = createCookie<string>(COOKIE_DWSID, cookieConfig, context);
    const authRecoveryCookie = createCookie<string>(COOKIE_AUTH_RECOVERY_GUARD, cookieConfig, context);
    // Code verifier cookie is httpOnly for security (OAuth2 PKCE flow, server-only)
    const codeVerifierCookie = createCookie<string>(
        COOKIE_CODE_VERIFIER,
        getCookieConfig({ httpOnly: true }, context),
        context
    );
    // `dw_dnt` is intentionally NOT httpOnly: the consent banner reads it client-side
    // (app-shell caching requires a client-only decision). Safe because the JWT `dnt`
    // claim is the source of truth — a mismatched cookie is discarded below (see the
    // JWT/cookie cross-check).
    const trackingConsentCookie = createCookie<string>(
        COOKIE_TRACKING_CONSENT,
        getCookieConfig({ httpOnly: false }, context),
        context
    );
    const shopperContextCookie = createCookie<string>(SHOPPER_CONTEXT_COOKIE_NAME_BASE, cookieConfig, context);
    const sourceCodeCookie = createCookie<string>(SOURCE_CODE_COOKIE_NAME_BASE, cookieConfig, context);

    // Decode access token claims once for expiry, tracking consent, customer ID, usid, and userType
    const claims = accessToken ? getSLASAccessTokenClaims(accessToken) : null;
    const claimsAreDecodable = claims !== null && claims.expiry !== null;

    // Determine userType and refresh token.
    //
    // IMPORTANT: the access-token JWT is the single source of truth for `userType`. Cookie names
    // (`cc-nx` / `cc-nx-g`) are only consulted as a cold-start fallback when no access token has
    // been issued yet, and as the response-side decision for which refresh-cookie to write or
    // delete (still keyed off the JWT-derived value).
    //
    // The matching refresh token is selected by the JWT-derived userType; the "other"
    // refresh-cookie, if present, is ignored on read and will be deleted on write below.
    let userType: 'guest' | 'registered';
    if (claimsAreDecodable) {
        userType = deriveUserTypeFromClaims(claims);
    } else if (refreshTokenRegistered) {
        // Cold-start with a registered refresh-cookie but no access token
        userType = 'registered';
    } else {
        // No refresh-cookie or guest cookie — will fallback to guest login
        userType = 'guest';
    }
    const refreshToken: string | null = userType === 'registered' ? refreshTokenRegistered : refreshTokenGuest;

    logger.debug('Auth middleware: cookies parsed', {
        userType,
        userTypeSource: claimsAreDecodable ? 'jwt' : 'cookie',
        hasRefreshToken: !!refreshToken,
        hasAccessToken: !!accessToken,
    });

    // Reconstruct authData from individual cookies
    // Note: expiry times are NOT persisted in cookies - they're derived from JWT tokens at runtime
    // This decodes once during middleware initialization for fast numeric comparison later
    const authData: Partial<AuthStorageData> = {};
    if (refreshToken) authData.refreshToken = refreshToken;

    if (accessToken) {
        authData.accessToken = accessToken;
        if (claims?.expiry) authData.accessTokenExpiry = claims.expiry;

        // Validate tracking consent value from token matches cookie - if they differ, mark cookie for deletion
        // Only validate if tracking consent feature is enabled
        if (
            !(clientContextTokenEnabled && userType === 'guest') &&
            isTrackingConsentEnabled(context) &&
            claims?.trackingConsent !== null &&
            trackingConsent !== undefined
        ) {
            if (claims?.trackingConsent !== trackingConsent) {
                logger.info('Auth middleware: tracking consent mismatch detected', {
                    tokenConsent: claims?.trackingConsent,
                    cookieConsent: trackingConsentCookieValue,
                });
                trackingConsent = undefined;
                hasTrackingConsentMismatch = true;
            }
        }
    }
    // Soft-populate usid/customerId from JWT claims. JWT-integrity validation (which throws
    // AuthTokenInvalidError when claims are missing) runs later inside the try/catch around
    // `next()` so it can be routed through handleAuthTokenInvalidation for graceful recovery.
    // Cold-start: when there is no access token at all, fall back to the existing usid
    // cookie value so guest-login can pass it to SLAS for session continuity.
    if (claims?.usid) {
        authData.usid = claims.usid;
    } else if (usidCookieValue) {
        authData.usid = usidCookieValue;
    }
    if (claims) {
        const tokenCustomerId = getCustomerIdFromClaims(claims);
        if (tokenCustomerId) {
            authData.customerId = tokenCustomerId;
        }
    }
    if (encUserId) authData.encUserId = encUserId;
    // Add IDP access token for social login (if present)
    if (idpAccessToken) authData.idpAccessToken = idpAccessToken;
    // Add OIDC id_token (if present)
    if (idToken) authData.idToken = idToken;
    // Add IDP refresh token (if present)
    if (idpRefreshToken) authData.idpRefreshToken = idpRefreshToken;
    // Add code verifier for OAuth2 PKCE flow (if present)
    if (codeVerifier) authData.codeVerifier = codeVerifier;
    // Add dwsid for hybrid storefronts (if present)
    if (dwsid) authData.dwsid = dwsid;
    // Add tracking consent value from cookie (if present and valid)
    // Note: trackingConsent may be undefined if it doesn't match token, which will cause cookie deletion
    if (trackingConsent !== undefined) authData.trackingConsent = trackingConsent;
    // Add userType to in-memory storage (NOT written to cookies)
    authData.userType = userType;

    const authStorage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>(
        Object.entries(authData) as [keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]][]
    );

    // Mark storage as updated if tracking consent mismatch was detected
    // This ensures the response section runs and writes corrected cookies
    if (hasTrackingConsentMismatch) {
        authStorage.set('isUpdated', true);
    }
    // Mark storage as updated whenever the `usid` cookie is missing or stale relative to
    // the JWT, so the response section can write a fresh cookie. The cookie value is what
    // hybrid storefronts forward to ECOM, so it must not drift from the JWT source of truth.
    if (authData.usid && (!usidCookieValue || usidCookieValue !== authData.usid)) {
        authStorage.set('isUpdated', true);
    }

    // Create auth cache instance per request. On the server it's crucial to not create a singleton cache instance!
    const authCache: { ref: AuthData | undefined } = { ref: authData as AuthData };
    const authPromiseCache: { ref: Promise<AuthData | undefined> } = { ref: Promise.resolve(authData as AuthData) };

    // Write Commerce API data to request `context` to make it available to other middleware, loaders, or actions
    context.set(authContext, authPromiseCache);
    context.set(authStorageContext, authStorage);
    context.set(authCacheContext, authCache);

    let signedUsidCookieAction: { value: string; expiresAt: number } | undefined;
    let clientContextTokenAuthEstablished = false;
    let clearLegacyGuestCookies = false;
    let bootstrapLegacyGuest = false;
    let migratedLegacyGuest = false;
    let clearStaleBasketCookie = false;
    let migrationClients: ReturnType<typeof createApiClients> | undefined;
    const hasShopperAccessToken = claims?.expiry !== null && claims?.expiry !== undefined && claims.expiry > Date.now();
    const hasShopperRefreshToken = typeof refreshToken === 'string' && refreshToken.length > 0;
    if (clientContextTokenEnabled) {
        const guestLifetime = Math.min(
            appConfig.commerce.api.guestSessionExpirySeconds ?? MAX_GUEST_SESSION_EXPIRY,
            MAX_GUEST_SESSION_EXPIRY
        );
        const siteId = context.get(siteContext)?.site?.id;
        if (!siteId) {
            throw new Error('Site context must be initialized before client-context authorization.');
        }
        const resolver = createClientContextTokenResolver({
            logger,
            clientSecret: getSlasClientSecret(),
            siteId,
        });
        let clientContextToken;
        if (userType === 'guest' && (refreshTokenGuest || accessToken)) {
            migrationClients = createApiClients(context);
            const existingSignedUsid =
                !refreshTokenGuest && usidCookieValue
                    ? await migrationClients.auth.usid.verify(usidCookieValue)
                    : undefined;
            if (refreshTokenGuest) {
                const migrated = await migrationClients.auth.migrateLegacyGuest({
                    refreshToken: refreshTokenGuest,
                    lifetimeSeconds: guestLifetime,
                });
                clientContextToken = migrated;
                migratedLegacyGuest = !!clientContextToken;
                if (
                    trackingConsent === undefined &&
                    isTrackingConsentEnabled(context) &&
                    (migrated?.trackingConsent === TrackingConsent.Accepted ||
                        migrated?.trackingConsent === TrackingConsent.Declined)
                ) {
                    authStorage.set('trackingConsent', migrated.trackingConsent);
                }
            }
            if (!refreshTokenGuest && existingSignedUsid?.valid) {
                clientContextToken = await resolver.resolve({
                    enabled: true,
                    hasShopperAccessToken: false,
                    hasShopperRefreshToken: false,
                    usidCookieValue,
                    lifetimeSeconds: guestLifetime,
                });
            }
            clientContextToken ??= await resolver.resolve({
                enabled: true,
                hasShopperAccessToken: false,
                hasShopperRefreshToken: false,
                lifetimeSeconds: guestLifetime,
            });
            if (
                !migratedLegacyGuest &&
                (refreshTokenGuest || !existingSignedUsid?.valid) &&
                cookieHeader &&
                parseBasketCookie(cookieHeader)
            ) {
                clearStaleBasketCookie = true;
            }
            clearLegacyGuestCookies = true;
            bootstrapLegacyGuest = !!clientContextToken?.cookieAction;
            authStorage.delete('accessToken');
            authStorage.delete('accessTokenExpiry');
            authStorage.delete('refreshToken');
            authStorage.delete('refreshTokenExpiry');
            authStorage.delete('customerId');
            authStorage.set('isUpdated', true);
        } else {
            clientContextToken = await resolver.resolve({
                enabled: clientContextTokenEnabled,
                hasShopperAccessToken,
                hasShopperRefreshToken,
                usidCookieValue,
                lifetimeSeconds: guestLifetime,
            });
        }
        if (clientContextToken) {
            authStorage.set('authMode', clientContextToken.session.authMode);
            authStorage.set('userType', clientContextToken.session.userType);
            authStorage.set('usid', clientContextToken.session.usid);
            if (clientContextToken.session.usidExpiresAt !== undefined) {
                authStorage.set('usidExpiresAt', clientContextToken.session.usidExpiresAt);
            }
            clientContextTokenAuthEstablished = true;
        }
        if (clientContextToken?.cookieAction) {
            signedUsidCookieAction = clientContextToken.cookieAction;
            authStorage.set('isUpdated', true);
        }
        if (clientContextToken) {
            authCache.ref = unpackStorage<AuthData>(authStorage);
            authPromiseCache.ref = createAuthPromise(context, authCache.ref);
        }
        if (migratedLegacyGuest && cookieHeader && migrationClients) {
            const basket = parseBasketCookie(cookieHeader);
            if (basket) {
                try {
                    const result = await migrationClients.shopperBasketsV2.getBasket({
                        params: { path: { basketId: basket.basketId } },
                    });
                    if (result.data?.basketId !== basket.basketId) {
                        throw new Error('Unable to verify the guest basket during migration');
                    }
                } catch (error) {
                    if (!(error instanceof ApiError) || !isMissingBasketStatus(error.status)) throw error;
                    clearStaleBasketCookie = true;
                }
            }
        }
    }

    // Before calling the handler: Verify existing Commerce API auth data or retrieve new information
    let authAction: AuthAction | undefined;
    if (clientContextTokenAuthEstablished) {
        authAction = 'clientContextToken';
    } else {
        await retrieveAuthStorageData(context, authStorage, authCache)
            .then((action) => {
                authAction = action;
            })
            .catch((error) => {
                logger.warn('Auth middleware: retrieveAuthStorageData failed', { error });
            });
    }

    assertAuthResponseFresh(context);
    const generationId = context.get(authGenerationContext)?.current?.id;
    if (generationId) {
        authStorage.set('authGeneration', generationId);
        authCache.ref = unpackStorage<AuthData>(authStorage);
        authPromiseCache.ref = Promise.resolve(authCache.ref);
    }

    let response: Response;
    let authRecoveryTriggered = false;

    // Execute handler (loader/action/render)
    const stale = authMutationFailure(request, context);
    if (stale) return stale;
    try {
        // JWT-integrity validation: SLAS guarantees usid in `sub` and gcid/rcid in `isb`.
        // A decoded-but-missing-claim token is a critical token-integrity failure — throw
        // AuthTokenInvalidError so the existing recovery path below clears cookies and
        // emits a 307 redirect with fresh auth state instead of trapping the user in a
        // 500 loop on the malformed cookie.
        //
        // Only validate when the original cookie token survived (`tokenValid`). After a
        // refresh or guest login, the local `claims` is stale — it reflects the OLD cookie
        // — and the just-issued token has already been validated inside
        // `updateAuthStorageDataByTokenResponse`. Re-validating with stale claims would
        // trigger a redundant recovery cycle.
        //
        // When `authAction` is undefined (retrieveAuthStorageData rejected outright, rare),
        // the integrity check is skipped; any downstream SCAPI 401 routes through the
        // existing post-handler recovery via the storage error sentinel.
        if (authAction === 'tokenValid' && claims) {
            if (!claims.usid) {
                logger.error('Auth: SLAS access token sub claim is missing the usid segment');
                throw new AuthTokenInvalidError('SLAS access token sub claim is missing the usid segment');
            }
            if (!getCustomerIdFromClaims(claims)) {
                logger.error('Auth: SLAS access token isb claim is missing the customer ID (gcid/rcid)');
                throw new AuthTokenInvalidError('SLAS access token isb claim is missing the customer ID (gcid/rcid)');
            }
        }
        const fetchDestination = request.headers.get('Sec-Fetch-Dest');
        const isDocumentRequest =
            fetchDestination === 'document' ||
            (!fetchDestination && request.method === 'GET' && !!request.headers.get('Accept')?.includes('text/html'));
        if (
            authStorage.get('error') === SESSION_EXPIRED_REDIRECT &&
            authStorage.has('isDestroyed') &&
            !hasAuthRecoveryGuard
        ) {
            response = new Response(null);
        } else if (bootstrapLegacyGuest && clientContextTokenAuthEstablished && isDocumentRequest) {
            // Commit the signed identity before replaying session-bound requests.
            const url = new URL(request.url);
            const pathname = `/${url.pathname.replace(/^\/+/, '')}`;
            response = new Response(null, {
                status: 307,
                headers: { Location: `${pathname}${url.search}`, 'Cache-Control': 'no-store' },
            });
        } else {
            response = await next();
        }
    } catch (error) {
        // Only handle auth-token invalidation; everything else should bubble.
        if (!isAuthTokenInvalidError(error)) {
            throw error;
        }
        if (context.get(registeredLoginCompletedContext)) throw error;

        logger.warn('Auth middleware: token invalidation detected, attempting recovery', {
            hasRecoveryGuard: hasAuthRecoveryGuard,
        });

        // Run the recovery flow and build the redirect response.
        const recovery = await handleAuthTokenInvalidation({
            request,
            context,
            authStorage,
            authCache,
            authRecoveryStage,
            error,
        });

        // Persist recovery state for response cookie handling below.
        authRecoveryTriggered = recovery.authRecoveryTriggered;
        response = recovery.response;
        logger.debug('Auth middleware: recovery redirect issued');
    }

    const storedAuthError = authStorage.get('error');
    if (storedAuthError === AUTH_TOKEN_INVALID_ERROR) {
        logger.warn('Auth middleware: deferred token invalidation error, attempting recovery', {
            hasRecoveryGuard: hasAuthRecoveryGuard,
        });
        if (context.get(registeredLoginCompletedContext)) {
            // A callback code/assertion may already be consumed. Recover the registered
            // session, but never redirect back to replay this completed request.
            await recoverCompletedLogin(context);
            response.headers.set('x-sfnext-auth-recovery', '1');
        } else {
            const recovery = await handleAuthTokenInvalidation({
                request,
                context,
                authStorage,
                authCache,
                authRecoveryStage,
                error: new AuthTokenInvalidError(),
            });
            authRecoveryTriggered = recovery.authRecoveryTriggered;
            response = recovery.response;
        }
    }

    if (storedAuthError === SESSION_EXPIRED_REDIRECT) {
        // Delete the sentinel before the isDestroyed/error block below so it does not
        // trigger a full cookie clear on what is otherwise a valid guest token.
        authStorage.delete('error');

        if (hasAuthRecoveryGuard) {
            // Guard is already set: a previous session-expired redirect already fired but
            // the session is still broken. Fall through to guest login (already done above)
            // to avoid an infinite redirect loop.
            logger.warn('Auth middleware: registered refresh failure blocked by guard, falling back to guest');
        } else {
            // Redirect the registered shopper to the login page. See getSessionExpiredReturn for the
            // returnUrl and status rules.
            const loginReturn = getSessionExpiredReturn(request);
            logger.info('Auth middleware: registered refresh failed, redirecting to login', {
                returnPath: loginReturn.path,
            });
            authRecoveryTriggered = true;
            response = buildSessionExpiredRedirect(context, loginReturn);
        }
    }

    const credentialsUpdated = authStorage.has('isUpdated');
    if (context.get(authGenerationContext)?.clearOrdinary) {
        const deletion = getCookieConfig({ httpOnly: true, maxAge: undefined, expires: new Date(0) }, context);
        for (const name of [
            COOKIE_REFRESH_TOKEN_GUEST,
            COOKIE_REFRESH_TOKEN_REGISTERED,
            COOKIE_ACCESS_TOKEN,
            COOKIE_USID,
            COOKIE_CUSTOMER_ID,
            COOKIE_ENC_USER_ID,
            COOKIE_IDP_ACCESS_TOKEN,
            COOKIE_ID_TOKEN,
            COOKIE_IDP_REFRESH_TOKEN,
            COOKIE_CODE_VERIFIER,
            COOKIE_DWSID,
        ]) {
            response.headers.append(
                'Set-Cookie',
                await createCookie<string>(name, deletion, context).serialize('', deletion)
            );
        }
    }
    // After calling the handler: Write back storage data and cookies, if required
    if (authStorage.has('isDestroyed') || authStorage.has('error')) {
        logger.warn('Auth middleware: session destroyed or errored, clearing all auth cookies', {
            isDestroyed: authStorage.has('isDestroyed'),
            hasError: authStorage.has('error'),
        });
        // Clean up the storage container. That way the information is immediately updated for eventually
        // running middlewares after this one as well.
        clearStorage(authStorage, false);
        authCache.ref = undefined;
        authPromiseCache.ref = createAuthPromise(context, authCache.ref);

        // Destroy all auth cookies (both refresh token cookies to ensure clean state)
        const deleteCookieConfig = getCookieConfig(
            {
                maxAge: undefined,
                expires: new Date(0),
            },
            context
        );
        const deleteHttpOnlyCookieConfig = getCookieConfig(
            {
                httpOnly: true,
                maxAge: undefined,
                expires: new Date(0),
            },
            context
        );

        response.headers.append('Set-Cookie', await refreshTokenGuestCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await refreshTokenRegisteredCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await accessTokenCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await usidCookie.serialize('', deleteCookieConfig));
        // Clear any lingering legacy customerId cookie on logout/error so the browser stops
        // transmitting the real customer ID once the session is destroyed.
        response.headers.append('Set-Cookie', await customerIdDeletionCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await encUserIdCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await idpAccessTokenCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await idTokenCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await idpRefreshTokenCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await dwsidCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await codeVerifierCookie.serialize('', deleteHttpOnlyCookieConfig));
        response.headers.append('Set-Cookie', await trackingConsentCookie.serialize('', deleteCookieConfig));
        response.headers.append('Set-Cookie', await shopperContextCookie.serialize('', deleteHttpOnlyCookieConfig));
        response.headers.append('Set-Cookie', await sourceCodeCookie.serialize('', deleteHttpOnlyCookieConfig));
    } else if (authStorage.has('isUpdated')) {
        logger.debug('Auth middleware: auth storage updated, writing cookies');
        // Clean up storage container metadata
        authStorage.delete('isUpdated');

        // Update the stored data in separate cookies
        const entry = Object.fromEntries(authStorage);
        authCache.ref = entry;
        authPromiseCache.ref = createAuthPromise(context, entry);

        // Basket middleware may have already replaced or cleared the stale snapshot.
        if (
            clearStaleBasketCookie &&
            authStorage.get('authMode') === 'client-context-token' &&
            !response.headers.getSetCookie().some((cookie) => cookie.startsWith(`${BASKET_COOKIE_NAME}=`))
        ) {
            const basketCookie = createRouterCookie(
                BASKET_COOKIE_NAME,
                getCookieConfig(
                    { httpOnly: false, encode: (value: string) => value, decode: (value: string) => value },
                    context
                )
            );
            response.headers.append(
                'Set-Cookie',
                await basketCookie.serialize(
                    { basketId: '', totalItemCount: 0, uniqueProductCount: 0, lastModified: '' },
                    { expires: new Date(0) }
                )
            );
        }

        if (clearLegacyGuestCookies && authStorage.get('authMode') === 'client-context-token') {
            const deleteCookieConfig = getCookieConfig({ maxAge: undefined, expires: new Date(0) }, context);
            response.headers.append('Set-Cookie', await refreshTokenGuestCookie.serialize('', deleteCookieConfig));
            response.headers.append('Set-Cookie', await accessTokenCookie.serialize('', deleteCookieConfig));
            logger.info('Auth middleware: legacy guest transition', {
                outcome: migratedLegacyGuest ? 'migrated' : bootstrapLegacyGuest ? 'replaced' : 'already_migrated',
            });
        }

        // Get expiry times (calculated from token response) and user type
        const accessTokenExpiryValue = authStorage.get('accessTokenExpiry') as number | undefined;
        const refreshTokenExpiryValue = authStorage.get('refreshTokenExpiry') as number | undefined;
        const userTypeValue = authStorage.get('userType') as 'guest' | 'registered' | undefined;

        // Set refresh token cookie with refresh token expiry
        // Use correct cookie name based on user type (cc-nx-g for guest, cc-nx for registered)
        //
        // NOTE: userType itself is NOT written to cookies - only the refresh token is written
        // to the appropriate cookie name (cc-nx-g or cc-nx). On the next request userType is
        // derived from the access-token JWT (see deriveUserTypeFromClaims); the cookie name is
        // only a cold-start fallback when no access token is present.
        const refreshTokenValue = authStorage.get('refreshToken');
        if (refreshTokenValue && typeof refreshTokenValue === 'string' && refreshTokenExpiryValue && userTypeValue) {
            const refreshTokenCookie =
                userTypeValue === 'guest' ? refreshTokenGuestCookie : refreshTokenRegisteredCookie;

            // Delete the other refresh token cookie to ensure only one exists
            const otherRefreshTokenCookie =
                userTypeValue === 'guest' ? refreshTokenRegisteredCookie : refreshTokenGuestCookie;

            const deleteCookieConfig = getCookieConfig(
                {
                    maxAge: undefined,
                    expires: new Date(0),
                },
                context
            );

            response.headers.append('Set-Cookie', await otherRefreshTokenCookie.serialize('', deleteCookieConfig));

            // Set the correct refresh token cookie
            response.headers.append(
                'Set-Cookie',
                await refreshTokenCookie.serialize(
                    refreshTokenValue,
                    getCookieConfig(
                        {
                            expires: new Date(refreshTokenExpiryValue),
                        },
                        context
                    )
                )
            );
        }

        // Set access token cookie with access token expiry
        const accessTokenValue = authStorage.get('accessToken');
        if (accessTokenValue && typeof accessTokenValue === 'string' && accessTokenExpiryValue) {
            response.headers.append(
                'Set-Cookie',
                await accessTokenCookie.serialize(
                    accessTokenValue,
                    getCookieConfig(
                        {
                            expires: new Date(accessTokenExpiryValue),
                        },
                        context
                    )
                )
            );
        }

        // Set the runtime-issued signed USID for CCT. The opaque value stays in the
        // HttpOnly, site-namespaced `usid` cookie; only its verified raw value reaches SCAPI.
        const activeSignedUsidCookieAction =
            authStorage.get('authMode') === 'client-context-token' ? signedUsidCookieAction : undefined;
        if (activeSignedUsidCookieAction) {
            response.headers.append(
                'Set-Cookie',
                await usidCookie.serialize(
                    activeSignedUsidCookieAction.value,
                    getCookieConfig(
                        {
                            expires: new Date(activeSignedUsidCookieAction.expiresAt),
                        },
                        context
                    )
                )
            );
        }

        // Set usid cookie. The cookie value mirrors the JWT-derived usid so hybrid storefronts
        // can forward it to ECOM, which does not parse the access token for usid. sf-next
        // reads usid from the JWT, not from this cookie (except as a cold-start continuity
        // fallback). Expiry tracks the refresh token when available; falls back to the
        // access-token expiry on the drift-recovery path where no token refresh occurred.
        const usidValue = authStorage.get('usid');
        const usidCookieExpiry = refreshTokenExpiryValue ?? accessTokenExpiryValue;
        if (
            authStorage.get('authMode') !== 'client-context-token' &&
            usidValue &&
            typeof usidValue === 'string' &&
            usidCookieExpiry
        ) {
            response.headers.append(
                'Set-Cookie',
                await usidCookie.serialize(
                    usidValue,
                    getCookieConfig(
                        {
                            expires: new Date(usidCookieExpiry),
                        },
                        context
                    )
                )
            );
        }

        // Set encUserId cookie with refresh token expiry (same as refresh token)
        const encUserIdValue = authStorage.get('encUserId');
        if (encUserIdValue && typeof encUserIdValue === 'string' && refreshTokenExpiryValue) {
            response.headers.append(
                'Set-Cookie',
                await encUserIdCookie.serialize(
                    encUserIdValue,
                    getCookieConfig(
                        {
                            expires: new Date(refreshTokenExpiryValue),
                        },
                        context
                    )
                )
            );
        }

        // Set IDP access token cookie with access token expiry (for social login)
        const idpAccessTokenValue = authStorage.get('idpAccessToken');
        const idpAccessTokenExpiryValue = authStorage.get('idpAccessTokenExpiry') as number | undefined;
        if (idpAccessTokenValue && typeof idpAccessTokenValue === 'string' && idpAccessTokenExpiryValue) {
            response.headers.append(
                'Set-Cookie',
                await idpAccessTokenCookie.serialize(
                    idpAccessTokenValue,
                    getCookieConfig(
                        {
                            expires: new Date(idpAccessTokenExpiryValue),
                        },
                        context
                    )
                )
            );
        }

        // Set id_token cookie with access-token expiry (OIDC id_token tracks the access-token
        // JWT exp — same rule PWA Kit uses, see process-token-response.js).
        const idTokenValue = authStorage.get('idToken');
        if (idTokenValue && typeof idTokenValue === 'string' && accessTokenExpiryValue) {
            response.headers.append(
                'Set-Cookie',
                await idTokenCookie.serialize(
                    idTokenValue,
                    getCookieConfig(
                        {
                            expires: new Date(accessTokenExpiryValue),
                        },
                        context
                    )
                )
            );
        }

        // Set idp_refresh_token cookie with refresh-token expiry (IDP refresh token shares the
        // SLAS refresh-token TTL — same rule PWA Kit uses).
        const idpRefreshTokenValue = authStorage.get('idpRefreshToken');
        if (idpRefreshTokenValue && typeof idpRefreshTokenValue === 'string' && refreshTokenExpiryValue) {
            response.headers.append(
                'Set-Cookie',
                await idpRefreshTokenCookie.serialize(
                    idpRefreshTokenValue,
                    getCookieConfig(
                        {
                            expires: new Date(refreshTokenExpiryValue),
                        },
                        context
                    )
                )
            );
        }

        // Set dwsid cookie as session cookie (for hybrid storefronts)
        // No explicit expiry - cookie is deleted when browser closes
        const dwsidValue = authStorage.get('dwsid');
        if (dwsidValue && typeof dwsidValue === 'string') {
            response.headers.append(
                'Set-Cookie',
                await dwsidCookie.serialize(dwsidValue, getCookieConfig({}, context))
            );
        }

        // Set code verifier cookie with short expiry (OAuth2 PKCE flow, ephemeral)
        // This cookie is httpOnly for security and has a 5-minute expiry
        const codeVerifierValue = authStorage.get('codeVerifier');
        if (codeVerifierValue && typeof codeVerifierValue === 'string') {
            const codeVerifierExpiry = Date.now() + 5 * 60 * 1_000; // 5 minutes from now
            response.headers.append(
                'Set-Cookie',
                await codeVerifierCookie.serialize(
                    codeVerifierValue,
                    getCookieConfig(
                        {
                            httpOnly: true,
                            expires: new Date(codeVerifierExpiry),
                        },
                        context
                    )
                )
            );
        } else {
            // If codeVerifier was removed from storage (e.g., after successful social login),
            // explicitly delete the cookie immediately rather than waiting for expiry
            response.headers.append(
                'Set-Cookie',
                await codeVerifierCookie.serialize(
                    '',
                    getCookieConfig(
                        {
                            httpOnly: true,
                            maxAge: undefined,
                            expires: new Date(0),
                        },
                        context
                    )
                )
            );
        }

        // Set or delete tracking consent cookie (only if tracking consent feature is enabled)
        // TrackingConsent enum values match cookie format directly ('0' or '1')
        if (isTrackingConsentEnabled(context)) {
            const trackingConsentValue = authStorage.get('trackingConsent');
            if (
                trackingConsentValue === TrackingConsent.Accepted ||
                trackingConsentValue === TrackingConsent.Declined
            ) {
                // Set tracking consent cookie as session cookie (no expiry)
                // Enum value is already in correct format ('0' or '1')
                response.headers.append(
                    'Set-Cookie',
                    await trackingConsentCookie.serialize(
                        trackingConsentValue,
                        getCookieConfig({ httpOnly: false }, context)
                    )
                );
            } else {
                // Delete tracking consent cookie if it was invalidated (e.g., didn't match token)
                // Check if cookie exists in request to avoid unnecessary deletion
                const requestTrackingConsent = getAuthCookie(COOKIE_TRACKING_CONSENT);
                if (requestTrackingConsent) {
                    response.headers.append(
                        'Set-Cookie',
                        await trackingConsentCookie.serialize(
                            '',
                            getCookieConfig(
                                {
                                    maxAge: undefined,
                                    expires: new Date(0),
                                },
                                context
                            )
                        )
                    );
                }
            }
        }
    }

    if (authRecoveryTriggered) {
        // Escalate the guard: '1' after the first redirect, '2' after the session-destroying one.
        response.headers.append(
            'Set-Cookie',
            await authRecoveryCookie.serialize(
                authRecoveryStage === 0 ? '1' : '2',
                getCookieConfig(
                    {
                        maxAge: 30,
                    },
                    context
                )
            )
        );
        if (authRecoveryStage === 1) {
            // Stage 1 destroyed the session. This redirect replaces the response the basket middleware would have
            // expired its snapshot on, and BasketProvider prefers that cookie, so expire it here with the same
            // attributes the basket middleware writes it with. Otherwise the new guest keeps the old cart count.
            response.headers.append(
                'Set-Cookie',
                await createPlainCookie(
                    BASKET_COOKIE_NAME,
                    getCookieConfig(
                        { httpOnly: false, encode: (value: string) => value, decode: (value: string) => value },
                        context
                    )
                ).serialize('', { expires: new Date(0) })
            );
        }
    }

    if (hasAuthRecoveryGuard) {
        // Clear the guard once a request completes without recovery. While escalating, keep the cookie
        // just written above so the next stage can see it.
        if (!authRecoveryTriggered) {
            response.headers.append(
                'Set-Cookie',
                await authRecoveryCookie.serialize(
                    '',
                    getCookieConfig(
                        {
                            maxAge: undefined,
                            expires: new Date(0),
                        },
                        context
                    )
                )
            );
        }
        response.headers.set('x-sfnext-auth-recovery-guard', String(authRecoveryStage));
    }

    await persistTrustedAgentState(context, response);
    await persistAuthGeneration(context, response, authCache.ref, credentialsUpdated);
    logger.debug('Auth middleware: complete', {
        userType: (authStorage.get('userType') as string) ?? 'unknown',
        authAction,
        authRecoveryTriggered,
        hasError: authStorage.has('error'),
        isDestroyed: authStorage.has('isDestroyed'),
    });

    return response;
};

export const getAuth = (context: Readonly<RouterContextProvider>): AuthData & StorageErrorData => {
    const storage = context.get(authStorageContext);
    const cache = context.get(authCacheContext);
    if (!storage || !cache) {
        throw new Error('getAuth must be used within the Commerce API middleware');
    }
    return cache.ref ?? unpackStorage<AuthData>(storage);
};

export const updateAuth = (
    context: Readonly<RouterContextProvider>,
    updater: AuthResponse | ((data: AuthData & StorageErrorData) => AuthData & StorageErrorData),
    { isRefresh = false }: { isRefresh?: boolean } = {}
) => {
    if (context.get(trustedAgentContext) && getAuth(context).authMode === 'trusted-agent') {
        // Ordinary login/consent writers cannot silently discard the actor or re-enable tracking.
        throw new Error('Use the trusted agent session lifecycle to update assisted authentication');
    }
    const storage = context.get(authStorageContext);
    const cache = context.get(authCacheContext);
    const promiseCache = context.get(authContext);
    const appConfig = getConfig(context);
    if (!storage || !cache || !promiseCache) {
        throw new Error('updateAuth must be used within the Commerce API middleware');
    }

    // A refresh re-issues credentials for the generation it captured; only a new login starts a new one.
    if (typeof updater !== 'function' && !isRefresh) {
        assertAuthResponseFresh(context);
        advanceAuthGeneration(context, 'shopper');
    }
    // Update storage data
    updateAuthStorageData(storage, updater, appConfig);
    const generationId = context.get(authGenerationContext)?.current?.id;
    if (generationId) storage.set('authGeneration', generationId);
    invalidateAuthenticatedCommerce(context);
    cache.ref = storage.has('error') ? undefined : unpackStorage<AuthData>(storage);
    promiseCache.ref = storage.has('error')
        ? createAuthPromise(context, undefined)
        : createAuthPromise(context, cache.ref);
};

export const destroyAuth = (context: Readonly<RouterContextProvider>): void => {
    if (
        context.get(trustedAgentContext)?.lifecycleRoute ||
        (context.get(trustedAgentContext) && getAuth(context).authMode === 'trusted-agent')
    ) {
        endTrustedAgentState(context);
        publishTrustedAgentSession(context);
        return;
    }
    const storage = context.get(authStorageContext);
    const cache = context.get(authCacheContext);
    const promiseCache = context.get(authContext);
    if (!storage || !cache || !promiseCache) {
        throw new Error('destroyAuth must be used within the Commerce API middleware');
    }
    advanceAuthGeneration(context, 'ended');

    // Unset storage data
    clearStorage(storage);
    invalidateAuthenticatedCommerce(context);
    cache.ref = undefined;
    promiseCache.ref = createAuthPromise(context, cache.ref);

    // Mark storage as destroyed
    storage.set('isDestroyed', true);
};

export const flashAuth = (context: Readonly<RouterContextProvider>, message?: string): void => {
    if (context.get(trustedAgentContext) && getAuth(context).authMode === 'trusted-agent') {
        requireTrustedAgentReauthorization(context);
        publishTrustedAgentSession(context);
        return;
    }
    const storage = context.get(authStorageContext);
    const cache = context.get(authCacheContext);
    const promiseCache = context.get(authContext);
    if (!storage || !cache || !promiseCache) {
        throw new Error('flashAuth must be used within the Commerce API middleware');
    }

    // Unset storage data
    clearStorage(storage);
    invalidateAuthenticatedCommerce(context);
    cache.ref = undefined;
    promiseCache.ref = createAuthPromise(context, cache.ref);

    // Set the error message
    storage.set('error', message ?? '');
};

/**
 * Clear invalid session and restore a fresh guest session.
 * This is useful when a customer is deleted or session is corrupted.
 * Cookies are deleted via the 'isDestroyed' flag, which triggers
 * the middleware's response section to send Set-Cookie deletion headers.
 */
export const clearInvalidSessionAndRestoreGuest = async (context: Readonly<RouterContextProvider>): Promise<void> => {
    if (context.get(trustedAgentContext) && getAuth(context).authMode === 'trusted-agent') {
        requireTrustedAgentReauthorization(context);
        publishTrustedAgentSession(context);
        return;
    }
    const logger = getLogger(context);
    const { t } = getTranslation();
    const storage = context.get(authStorageContext);
    const cache = context.get(authCacheContext);
    const promiseCache = context.get(authContext);

    if (!storage || !cache || !promiseCache) {
        throw new Error('clearInvalidSessionAndRestoreGuest must be used within auth middleware');
    }

    logger.info('Auth: clearing invalid session and restoring guest');

    // Clear in-memory storage and cache
    clearStorage(storage);
    invalidateAuthenticatedCommerce(context);
    cache.ref = undefined;

    try {
        // Get new guest session (no usid - start completely fresh)
        const tokenResponse = await loginGuestUser(context, { usid: undefined });
        await updateStorageAndCache(context, storage, cache, tokenResponse);
        promiseCache.ref = createAuthPromise(context, cache.ref);

        // Mark for destruction - triggers cookie deletion in response section
        storage.set('isDestroyed', true);
        logger.info('Auth: guest session restored successfully');
    } catch (error) {
        // If guest login fails, still mark for destruction and set error
        storage.set('isDestroyed', true);
        storage.set('error', t('errors:guestAccessTokenFailed'));
        logger.error('Auth: guest session restore failed', { error });
        throw error;
    }
};

export default authMiddleware;
