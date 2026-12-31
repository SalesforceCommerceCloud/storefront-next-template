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
import { type ReactElement, useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { useNavigate } from '@/hooks/use-navigate';
import { data, redirect, redirectDocument, useActionData } from 'react-router';
import { Form } from '@/components/form';
import { usePasskeyLogin } from '@/hooks/use-passkey-login';
import { useAuth } from '@/providers/auth';
import { bindAuthContext } from '@/lib/auth/context-binding';
import type { Route } from './+types/_empty.login';
import { Link } from '@/components/link';
import { Card } from '@/components/ui/card';
import { completeRegisteredLogin } from '@/lib/api/auth/complete-registered-login.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { commerceContextRecoveryResponse } from '@/lib/auth/commerce-context-recovery.server';
import { routes } from '@/route-paths';
import { SeoMeta } from '@/components/seo-meta';
import { buildCanonicalUrl } from '@/utils/canonical-url';
import { useTranslation } from 'react-i18next';
import StandardLoginForm from '@/components/login/standard-login-form';
import PasswordlessLoginForm from '@/components/login/passwordless-login-form';
import OtpModal from '@/components/login/otp-modal';
import { LoginGuestWishlistBanner } from '@/components/login/login-guest-wishlist-banner';
import { SocialLoginButtons } from '@/components/buttons/social-login-buttons';
import { isAbsoluteURL, getSafeReturnUrl } from '@/lib/utils';
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import {
    finishOAuthPasswordLogin,
    canFinishWithTokens,
    finishOAuthWithTokens,
    oauthBannerData,
    readPendingOAuthRequest,
    rejectionResponse,
} from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
import { guestContextCookie } from '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server';
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { getAppOrigin } from '@/lib/origin';
import { getConfig, useConfig } from '@salesforce/storefront-next-runtime/config';
import { getLoginPreferences } from '@/lib/login-preferences.server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { updateBasketResource } from '@/middlewares/basket.server';
import { buildUrlFromContext } from '@/lib/url.server';
import { TurnstileWidget } from '@/components/security/turnstile-widget';
import { Input } from '@/components/ui/input';
import { FormSubmitButton } from '@/components/buttons/form-submit-button';
import { getTurnstileSiteKey, getTurnstileMode, isTurnstileEnabled } from '@/lib/turnstile/utils';

// services
import { getAuth, authorizePasswordless, getPasswordLessAccessToken } from '@/middlewares/auth.server';
import { loginRegisteredUser } from '@/lib/api/auth/standard-login.server';
import { authorizeIDP } from '@/lib/api/auth/social-login.server';
import { mergeBasket } from '@/lib/api/basket.server';
import { getCustomer } from '@/lib/api/customer.server';
import { createApiClients } from '@/lib/api-clients.server';
import {
    appendWishlistMergeFlag,
    captureGuestWishlistSnapshot,
    mergeWishlist,
    type WishlistMergeResult,
} from '@/lib/api/wishlist.server';
import { getPasswordlessErrorMessageKey, extractErrorMessage, isLoginIdMismatchError } from '@/lib/auth/error-handler';
import { getLogger } from '@/lib/logger.server';
import { enforceTurnstile } from '@/lib/turnstile/enforce.server';
import { COOKIE_TURNSTILE_VERIFIED, TURNSTILE_VERIFIED_MAX_AGE } from '@/lib/turnstile/constants';
import { createCookie, getCookieConfig, getCookieNameWithSiteId } from '@/lib/cookie-utils.server';
import {
    clearPasswordlessEmailCookie,
    readPasswordlessEmailCookie,
    serializePasswordlessEmailCookie,
} from '@/lib/auth/remembered-email-cookie.server';
import { ApiError } from '@/scapi';

type LoginActionResponse = {
    success: boolean;
    error?: string;
    /**
     * Machine-readable error code for client-side handling. `NOT_AUTHORIZED` indicates
     * a Turnstile gate rejection so the form can reset the widget and show a generic
     * verification message without leaking detection signals. See README-TURNSTILE.md.
     */
    errorCode?: string;
    showOTPForm?: boolean;
    email?: string;
};

type LoginLoaderData = {
    error?: string;
    passwordlessSent?: boolean;
    email?: string;
    mode: string;
    isPasswordlessLoginEnabled: boolean;
    isSocialLoginEnabled: boolean;
    returnUrl?: string | null;
    action?: string | null;
    actionParams?: string | null;
    showOTPForm?: boolean;
    otpLength?: number;
    pageUrl: string;
    /** Set when the sign-in is for an OAuth app: its name and the link that cancels back to it. */
    // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    oauth?: { appName: string; cancelUrl: string; tokenLogin: boolean; agentHost: string | null } | null;
    /** Number of items in the guest wishlist (0 if guest has none, no list, or SCAPI failed). */
    guestWishlistCount: number;
    /**
     * Magic-link token waiting for the shopper to confirm their email. Set when the link was
     * opened in a browser that didn't request it, so the email isn't remembered.
     */
    confirmEmailToken?: string;
};

/**
 * Exchanges a passwordless token for a registered session, merges the guest basket and
 * wishlist, and redirects to `returnUrl` (or home). Clears the remembered-email cookie.
 * Throws when SLAS rejects the token. Take `guestWishlistSnapshot` BEFORE calling; the
 * registered token can't authorize a read against the guest customerId.
 */
async function completePasswordlessLogin(
    context: Route.LoaderArgs['context'],
    token: string,
    loginId: string,
    returnUrl: string | null,
    guestWishlistSnapshot: Awaited<ReturnType<typeof captureGuestWishlistSnapshot>>
): Promise<Response> {
    const logger = getLogger(context);

    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    // An OAuth app request: hand the app a sealed code and leave the web session, basket and wishlist alone.
    const oauth = await readPendingOAuthRequest(context, returnUrl);
    if (oauth) {
        if ('rejection' in oauth) return rejectionResponse(context, oauth.rejection);
        if (!canFinishWithTokens()) throw new Error('This sign-in method is not available for apps');
        const tokens = await createApiClients(context).auth.passwordless.exchangeToken({
            pwdlessLoginToken: token,
            loginId: loginId.trim(),
        });
        return redirectDocument(await finishOAuthWithTokens(context, oauth.request, tokens));
    }
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    await completeRegisteredLogin(context, () => getPasswordLessAccessToken(context, token, loginId));

    // Merge guest basket with registered user basket
    try {
        await mergeBasket(context);
    } catch (basketError) {
        if (basketError instanceof CommerceContextError) throw basketError;
        logger.error('Login: basket merge failed during passwordless login', { error: basketError });
    }

    let wishlistMergeResult: WishlistMergeResult | null = null;
    if (guestWishlistSnapshot) {
        try {
            wishlistMergeResult = await mergeWishlist(context, guestWishlistSnapshot);
        } catch (wishlistError) {
            logger.error('Login: wishlist merge failed during passwordless login', { error: wishlistError });
        }
    }

    logger.info('Login: passwordless verification succeeded');
    const headers = new Headers();
    headers.append('Set-Cookie', await clearPasswordlessEmailCookie(context));
    let target = buildUrlFromContext(returnUrl || routes.home, context);
    if (wishlistMergeResult) {
        const { url: redirectUrl, setCookie } = appendWishlistMergeFlag(context, target, wishlistMergeResult);
        target = redirectUrl;
        headers.append('Set-Cookie', setCookie);
    }
    return redirect(getSafeReturnUrl(target), { headers });
}

export async function loader({ request, context }: Route.LoaderArgs) {
    const logger = getLogger(context);
    const session = getAuth(context);
    const url = new URL(request.url);
    const pageUrl = buildCanonicalUrl(url.origin, url.pathname, url.search);
    const returnUrl = getSafeReturnUrl(url.searchParams.get('returnUrl'));

    // If user is already logged in as registered user, redirect to returnUrl or home
    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    // An OAuth request still needs the shopper's credentials: the app gets its own session, not this one.
    const pendingOAuth = await readPendingOAuthRequest(context, returnUrl);
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    const { accessToken, accessTokenExpiry, userType, customerId } = session;
    if (
        // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        !pendingOAuth &&
        accessToken &&
        typeof accessTokenExpiry === 'number' &&
        accessTokenExpiry >= Date.now() &&
        userType === 'registered' &&
        customerId
    ) {
        logger.debug('Login: already authenticated, redirecting');
        return redirect(getSafeReturnUrl(buildUrlFromContext(returnUrl || routes.home, context)));
    }

    const passwordlessSent = url.searchParams.get('passwordless') === 'sent';
    // URLSearchParams decodes an unencoded "+" as a space; emails never contain spaces.
    const email = url.searchParams.get('email')?.trim().replace(/ /g, '+') || null;

    const tokenFromUrl = url.searchParams.get('token');
    const legacyOtpCode = url.searchParams.get('otpCode');
    const token = tokenFromUrl ?? legacyOtpCode;
    const pendingAction = url.searchParams.get('action');
    const actionParams = url.searchParams.get('actionParams');
    const error = url.searchParams.get('error');

    const config = getConfig(context);
    // To enable passwordless login, the "Enable Email Verification" site preference under "Storefront Login Preferences" must be enabled.
    const { emailVerificationEnabled } = await getLoginPreferences(context);
    const isPasswordlessLoginEnabled = (() => {
        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        // Token-only mechanisms complete an OAuth request only with a private SLAS client.
        if (emailVerificationEnabled && pendingOAuth && !canFinishWithTokens()) return false;
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        return emailVerificationEnabled;
    })();
    const isSocialLoginEnabled = Boolean(config.features.socialLogin?.enabled);

    // Ignore `?mode` when passwordless is disabled - force standard password login so the
    // passwordless form (and its Turnstile widget) cannot render for a flow that's turned off.
    const mode = isPasswordlessLoginEnabled ? url.searchParams.get('mode') || 'passwordless' : 'password';
    // Ignore `?otp=true` when passwordless is disabled - suppresses the OTP modal and its
    // Turnstile widget when the email-verification site permission is off.
    const showOTPForm = isPasswordlessLoginEnabled && url.searchParams.get('otp') === 'true';

    // Auto-verify the token when a magic link lands here. SLAS requires the exact email the link
    // was requested with; the link doesn't carry it, so use the email remembered at request time.
    if (token) {
        const guestWishlistSnapshot = await captureGuestWishlistSnapshot(context);
        const guestWishlistCount = guestWishlistSnapshot?.items.length ?? 0;
        // Only read the cookie when the URL has no email; set means the email came from the cookie
        const rememberedEmail = email ? undefined : await readPasswordlessEmailCookie(request, context);
        const loginId = email || rememberedEmail;

        // Link opened in a different browser or device: ask the shopper to confirm their email
        // instead of sending SLAS a token exchange that is certain to fail.
        if (!loginId) {
            logger.info('Login: passwordless email not remembered, asking shopper to confirm');
            return {
                mode: 'passwordless',
                isPasswordlessLoginEnabled,
                isSocialLoginEnabled,
                returnUrl,
                action: pendingAction,
                actionParams,
                otpLength: config.auth.otpLength,
                pageUrl,
                guestWishlistCount,
                confirmEmailToken: token,
                // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
                oauth:
                    pendingOAuth && 'request' in pendingOAuth ? oauthBannerData(context, pendingOAuth.request) : null,
                // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            };
        }

        try {
            return await completePasswordlessLogin(context, token, loginId, returnUrl, guestWishlistSnapshot);
        } catch (verifyError) {
            // React Router renders thrown route Responses.
            if (verifyError instanceof CommerceContextError)
                throw commerceContextRecoveryResponse(verifyError, context);
            // Auto-verification failed - show error with OTP form
            logger.warn('Login: passwordless auto-verification failed');
            const errorMessage = extractErrorMessage(verifyError);
            const { t } = getTranslation(context);

            // The remembered email belongs to someone else who requested a link in this browser.
            // SLAS has already consumed the token, so drop the stale email (and don't show it) and
            // ask for a new link. Other errors (e.g. an expired link) keep the remembered email.
            if (rememberedEmail && isLoginIdMismatchError(errorMessage)) {
                return data(
                    {
                        error: t('errors:magicLinkEmailMismatch'),
                        mode: 'passwordless',
                        isPasswordlessLoginEnabled,
                        isSocialLoginEnabled,
                        returnUrl,
                        action: pendingAction,
                        actionParams,
                        otpLength: config.auth.otpLength,
                        pageUrl,
                        guestWishlistCount,
                        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
                        oauth:
                            pendingOAuth && 'request' in pendingOAuth
                                ? oauthBannerData(context, pendingOAuth.request)
                                : null,
                        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
                    },
                    { headers: { 'Set-Cookie': await clearPasswordlessEmailCookie(context) } }
                );
            }

            const errorKey = getPasswordlessErrorMessageKey(errorMessage);
            return {
                error: t(errorKey),
                showOTPForm: isPasswordlessLoginEnabled,
                email: loginId,
                mode,
                isPasswordlessLoginEnabled,
                isSocialLoginEnabled,
                returnUrl,
                action: pendingAction,
                actionParams,
                otpLength: config.auth.otpLength,
                pageUrl,
                guestWishlistCount,
                // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
                oauth:
                    pendingOAuth && 'request' in pendingOAuth ? oauthBannerData(context, pendingOAuth.request) : null,
                // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            };
        }
    }

    // Drives the guest-saved-items banner above the form. Helper gates on guest userType
    // and swallows SCAPI errors; a missing snapshot must not block sign-in.
    const guestWishlistSnapshot = await captureGuestWishlistSnapshot(context);

    const { t } = getTranslation(context);
    const resolvedError = error === 'session_expired' ? t('errors:api.unauthorized') : error;
    const guestWishlistCount = (() => {
        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        if (pendingOAuth) return 0;
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        return guestWishlistSnapshot?.items.length ?? 0;
    })();

    return {
        error: resolvedError,
        passwordlessSent,
        showOTPForm,
        email,
        mode,
        isPasswordlessLoginEnabled,
        isSocialLoginEnabled,
        returnUrl,
        action: pendingAction,
        actionParams,
        otpLength: config.auth.otpLength,
        pageUrl,
        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        oauth: pendingOAuth && 'request' in pendingOAuth ? oauthBannerData(context, pendingOAuth.request) : null,
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        guestWishlistCount,
    };
}

/**
 * Server action for authentication. Login is handled server-side for security (httpOnly cookies,
 * PKCE code verifier storage) and integration with SLAS.
 *
 * Returns `LoginActionResponse | Response | ReturnType<data<LoginActionResponse>>` because the action has three distinct outcomes:
 * - `Response` (redirect): successful login or social IDP authorization. React Router intercepts
 *   the redirect before it reaches the component, so `useActionData()` never sees it.
 * - `data(LoginActionResponse, { headers })`: passwordless OTP intermediate state that also sets
 *   the Turnstile `cc-tv` cookie and the remembered-email cookie via Set-Cookie.
 * - `LoginActionResponse`: errors or intermediate states without extra headers. This data is
 *   serialized and delivered to the component via `useActionData()` for rendering.
 */
export async function action({
    request,
    context,
}: Route.ActionArgs): Promise<LoginActionResponse | Response | ReturnType<typeof data<LoginActionResponse>>> {
    const logger = getLogger(context);
    const config = getConfig(context);
    const { t } = getTranslation(context);
    const genericError = t('errors:genericTryAgain');

    try {
        const formData = await request.formData();

        const email = formData.get('email')?.toString()?.trim();
        const password = formData.get('password')?.toString();
        const loginMode = formData.get('loginMode')?.toString();
        const provider = formData.get('provider')?.toString();
        const redirectPath = formData.get('redirectPath')?.toString();
        const skipUsid = formData.get('skipUsid') === 'true';
        const isSocialLoginEnabled = Boolean(config.features.socialLogin?.enabled);

        if (loginMode === 'social') {
            // Social login flow
            if (!provider || !isSocialLoginEnabled) {
                return { success: false, error: genericError };
            }
            const socialCallback = config.features.socialLogin.callbackUri;
            const socialLoginRedirectURI = isAbsoluteURL(socialCallback)
                ? socialCallback
                : `${getAppOrigin(context)}${buildUrlFromContext(socialCallback, context)}`;
            // Preserve the registered callback's spelling (including explicit default ports).
            // URL serialization here would differ from the callback used for token exchange.
            let finalRedirectURI = socialLoginRedirectURI;
            if (redirectPath) {
                const hashIndex = socialLoginRedirectURI.indexOf('#');
                const callback = hashIndex === -1 ? socialLoginRedirectURI : socialLoginRedirectURI.slice(0, hashIndex);
                const fragment = hashIndex === -1 ? '' : socialLoginRedirectURI.slice(hashIndex);
                const returnParam = new URLSearchParams({ redirectUrl: getSafeReturnUrl(redirectPath) });
                finalRedirectURI = `${callback}${callback.includes('?') ? '&' : '?'}${returnParam}${fragment}`;
            }
            // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            // An OAuth app's login keeps its own PKCE challenge and never touches the web session.
            const oauthSocial = await readPendingOAuthRequest(
                context,
                redirectPath || new URL(request.url).searchParams.get('returnUrl')
            );
            if (oauthSocial && 'rejection' in oauthSocial) return rejectionResponse(context, oauthSocial.rejection);
            // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            const result = await authorizeIDP(context, {
                hint: provider,
                redirectURI: finalRedirectURI,
                // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
                ...(oauthSocial && { codeChallenge: oauthSocial.request.codeChallenge }),
            });
            if (result.success && result.redirectUrl) {
                logger.info('Login: social redirect initiated', { provider });
                return redirect(result.redirectUrl);
            }
            logger.warn('Login: social authorization failed', { provider });
            return { success: false, error: genericError };
        } else if (loginMode === 'passwordless') {
            // Passwordless login flow
            if (!email) {
                return { success: false, error: genericError };
            }

            const turnstileToken = formData.get('turnstileToken')?.toString();
            const { allowed, cookieValue } = await enforceTurnstile({
                request,
                config,
                turnstileToken,
                logger,
                actionName: 'login-passwordless',
                email,
                turnstileCookieName: getCookieNameWithSiteId(COOKIE_TURNSTILE_VERIFIED, context),
            });
            if (!allowed) {
                return data(
                    { success: false, error: t('errors:api.forbidden'), errorCode: 'NOT_AUTHORIZED' },
                    { status: 403 }
                );
            }

            // Write the cc-tv cookie when enforceTurnstile performed a fresh siteverify.
            // Null means the request was already covered by a valid HMAC-bound cookie;
            // nothing new to record. The cookie lets downstream endpoints (e.g. OTP resend)
            // skip a fresh challenge within the 30-minute window.
            const loginHeaders = new Headers();
            if (cookieValue !== null) {
                const tvCookie = createCookie<string>(
                    COOKIE_TURNSTILE_VERIFIED,
                    getCookieConfig({ httpOnly: true, maxAge: TURNSTILE_VERIFIED_MAX_AGE }, context),
                    context
                );
                loginHeaders.append('Set-Cookie', await tvCookie.serialize(cookieValue));
            }

            // Build redirectPath from returnUrl, action, and actionParams for passwordless flow
            const url = new URL(request.url);
            const returnUrl = getSafeReturnUrl(url.searchParams.get('returnUrl'));
            const pendingAction = url.searchParams.get('action');
            const actionParams = url.searchParams.get('actionParams');

            // Construct redirectPath with all params encoded
            let finalRedirectPath = redirectPath || returnUrl || routes.home;
            if (returnUrl && (pendingAction || actionParams)) {
                const redirectParams = new URLSearchParams();
                if (pendingAction) {
                    redirectParams.set('action', pendingAction);
                }
                if (actionParams) {
                    redirectParams.set('actionParams', actionParams);
                }
                const queryString = redirectParams.toString();
                finalRedirectPath = queryString ? `${returnUrl}?${queryString}` : returnUrl;
            }

            try {
                await authorizePasswordless(context, { userid: email, redirectPath: finalRedirectPath });
                logger.info('Login: passwordless code sent');
                // Passwordless authorization sent - redirect to login page with OTP form
                const params = new URLSearchParams();
                params.set('otp', 'true');
                params.set('email', email);
                if (returnUrl) {
                    params.set('returnUrl', returnUrl);
                }
                if (pendingAction) {
                    params.set('action', pendingAction);
                }
                if (actionParams) {
                    params.set('actionParams', actionParams);
                }
                // Remember the email for the magic-link landing page; the link doesn't carry it
                loginHeaders.append('Set-Cookie', await serializePasswordlessEmailCookie(context, email));
                return data({ success: true, showOTPForm: true, email }, { headers: loginHeaders });
            } catch (error) {
                const errorMessage = extractErrorMessage(error);
                const errorKey = getPasswordlessErrorMessageKey(errorMessage);

                logger.error('Login: passwordless authorize failed', {
                    status: error instanceof ApiError ? error.status : undefined,
                    errorMessage,
                    errorKey,
                    rawBody: error instanceof ApiError ? error.rawBody : undefined,
                });

                return loginHeaders.has('Set-Cookie')
                    ? data({ success: false, error: t(errorKey) }, { headers: loginHeaders })
                    : { success: false, error: t(errorKey) };
            }
        } else if (loginMode === 'magicLinkConfirm') {
            // Finish a magic-link login with the email the shopper confirmed on the landing page
            const token = formData.get('token')?.toString();
            if (!email || !token) {
                return { success: false, error: genericError };
            }
            const returnUrl = getSafeReturnUrl(new URL(request.url).searchParams.get('returnUrl'));
            const guestWishlistSnapshot = await captureGuestWishlistSnapshot(context);
            try {
                return await completePasswordlessLogin(context, token, email, returnUrl, guestWishlistSnapshot);
            } catch (error) {
                if (error instanceof CommerceContextError) throw error;
                logger.warn('Login: passwordless verification with confirmed email failed');
                return { success: false, error: t(getPasswordlessErrorMessageKey(extractErrorMessage(error))) };
            }
        } else {
            // Standard password login flow (default case - handles 'password' mode or undefined/null)
            if (!email || !password) {
                return { success: false, error: genericError };
            }
            // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            // An OAuth app's request: SLAS issues a code for the app; the web session, basket and wishlist stay as they are.
            const oauthPassword = await readPendingOAuthRequest(
                context,
                formData.get('returnUrl')?.toString()?.trim() || new URL(request.url).searchParams.get('returnUrl')
            );
            if (oauthPassword) {
                if ('rejection' in oauthPassword) return rejectionResponse(context, oauthPassword.rejection);
                try {
                    const oauthRequest = oauthPassword.request;
                    const url = await finishOAuthPasswordLogin(context, oauthRequest, { email, password }, request);
                    const headers = new Headers();
                    if (oauthRequest.guest && oauthRequest.state) {
                        const cookie = await guestContextCookie(
                            context,
                            oauthRequest.state,
                            oauthRequest.codeChallenge,
                            getAppOrigin(context).startsWith('https://')
                        );
                        headers.append('Set-Cookie', await cookie.serialize('', { maxAge: 0 }));
                    }
                    return redirectDocument(url, { headers });
                } catch (error) {
                    logger.warn('Login: OAuth password login failed', {
                        status: error instanceof ApiError ? error.status : undefined,
                    });
                    return { success: false, error: genericError };
                }
            }
            // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            // Snapshot the guest wishlist BEFORE the SLAS swap; the registered token can't authorize a read against the guest customerId.
            const guestWishlistSnapshot = await captureGuestWishlistSnapshot(context);
            const result = await loginRegisteredUser(context, { email, password }, { skipUsid });
            if (!result.success) {
                logger.warn('Login: standard login failed');
                return { success: false, error: genericError };
            }

            logger.info('Login: standard login succeeded');
            // Login successful - merge basket on server before redirecting
            let mergedBasket: Awaited<ReturnType<typeof mergeBasket>> | undefined;
            try {
                mergedBasket = await mergeBasket(context);
                if (mergedBasket) {
                    updateBasketResource(context, mergedBasket);
                }
            } catch (error) {
                if (error instanceof CommerceContextError) throw error;
                logger.error('Login: basket merge failed', { error });
            }

            // Guest may have entered a different email at checkout contact-info before signing in.
            // transferBasket keeps the guest email; reconcile so the order shows the signed-in customer's email.
            // Skipped when no active basket exists (login is used outside checkout too).
            if (mergedBasket?.basketId) {
                try {
                    const auth = getAuth(context);
                    if (auth.customerId) {
                        const customer = await getCustomer(context, auth.customerId);
                        const customerEmail =
                            customer.email || (customer.login?.includes('@') ? customer.login : undefined);
                        const basketEmail = mergedBasket.customerInfo?.email;
                        if (customerEmail && basketEmail && basketEmail.toLowerCase() !== customerEmail.toLowerCase()) {
                            const clients = createApiClients(context);
                            const { data: reconciledBasket } = await clients.shopperBasketsV2.updateCustomerForBasket({
                                params: { path: { basketId: mergedBasket.basketId } },
                                body: { email: customerEmail },
                            });
                            updateBasketResource(context, reconciledBasket);
                        }
                    }
                } catch (reconcileError) {
                    logger.error('Login: basket email reconciliation failed', { error: reconcileError });
                }
            }

            let wishlistMergeResult: WishlistMergeResult | null = null;
            if (guestWishlistSnapshot) {
                try {
                    wishlistMergeResult = await mergeWishlist(context, guestWishlistSnapshot);
                } catch (wishlistError) {
                    logger.error('Login: wishlist merge failed', { error: wishlistError });
                }
            }

            // Helper to prepare redirect with wishlist merge cookie. Uses redirectDocument (full
            // page navigation) rather than redirect only when passkeys are enabled — a
            // client-side transition never unloads the document, so a native passkey picker
            // left open by the login page's conditional mediation (usePasskeyLogin, below)
            // would otherwise persist visibly over the next page. An actual document unload is
            // the only reliable way to dismiss it. When passkeys are disabled, conditional
            // mediation never starts, so there's no picker to dismiss and a plain redirect
            // avoids the unnecessary full-page reload.
            //
            // Background re-authentication (account page password/email change) submits here via
            // a fetcher and opts out with `skipDocumentRedirect`: it never opened a picker, and a
            // document reload would tear down the page — including the just-queued success toast —
            // before it can render.
            const skipDocumentRedirect = formData.get('skipDocumentRedirect') === 'true';
            const doRedirect = config.features.passkey.enabled && !skipDocumentRedirect ? redirectDocument : redirect;
            const prepareRedirect = (target: string) => {
                if (wishlistMergeResult) {
                    const { url, setCookie } = appendWishlistMergeFlag(context, target, wishlistMergeResult);
                    return doRedirect(getSafeReturnUrl(url), { headers: { 'Set-Cookie': setCookie } });
                }
                return doRedirect(getSafeReturnUrl(target));
            };

            // Login successful - redirect to returnUrl if provided, otherwise home
            // Try to get returnUrl from formData first (in case it was submitted as hidden input)
            // Otherwise fall back to URL query params
            const returnUrlFromForm = formData.get('returnUrl')?.toString()?.trim();
            const returnUrlFromUrl = new URL(request.url).searchParams.get('returnUrl');
            const returnUrl = getSafeReturnUrl(returnUrlFromForm || returnUrlFromUrl);

            // Get action and actionParams to preserve in redirect URL
            const actionFromForm = formData.get('action')?.toString();
            const actionParamsFromForm = formData.get('actionParams')?.toString();
            const actionFromUrl = new URL(request.url).searchParams.get('action');
            const actionParamsFromUrl = new URL(request.url).searchParams.get('actionParams');
            const pendingAction = actionFromForm || actionFromUrl;
            const actionParams = actionParamsFromForm || actionParamsFromUrl;

            // Redirect to returnUrl (with preserved action params) or home.
            // `returnUrl` is guaranteed relative by `getSafeReturnUrl` above, so we mutate
            // its query string in place rather than constructing a `URL` object; that
            // keeps the redirect target relative end-to-end and removes any temptation
            // for a future refactor to forward an absolute URL past the open-redirect
            // guard.
            if (returnUrl) {
                if (pendingAction || actionParams) {
                    const [pathAndQuery, fragment] = returnUrl.split('#');
                    const [pathname, existingQuery] = pathAndQuery.split('?');
                    const params = new URLSearchParams(existingQuery);
                    if (pendingAction) params.set('action', pendingAction);
                    if (actionParams) params.set('actionParams', actionParams);
                    const queryString = params.toString();
                    const target = pathname + (queryString ? `?${queryString}` : '') + (fragment ? `#${fragment}` : '');
                    return prepareRedirect(buildUrlFromContext(target, context));
                }
                return prepareRedirect(buildUrlFromContext(returnUrl, context));
            }

            return prepareRedirect(buildUrlFromContext(routes.home, context));
        }
    } catch (error) {
        // React Router renders thrown route Responses.
        if (error instanceof CommerceContextError) throw commerceContextRecoveryResponse(error, context);
        return { success: false, error: genericError };
    }
}

export default function Login({ loaderData }: { loaderData: LoginLoaderData }): ReactElement {
    const authContextVersion = useAuth()?.authContextVersion;
    const { t } = useTranslation('login');
    const actionData = useActionData<typeof action>();
    const navigate = useNavigate();
    const config = useConfig();

    const {
        error: loaderError,
        passwordlessSent,
        email,
        mode,
        isPasswordlessLoginEnabled,
        isSocialLoginEnabled,
        returnUrl,
        action: pendingActionName,
        actionParams,
        showOTPForm,
        otpLength,
        pageUrl,
        guestWishlistCount,
        confirmEmailToken,
        // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        oauth,
    } = loaderData;
    const oauthReturnUrl = (() => {
        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        if (oauth) return returnUrl ?? null;
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        return null;
    })();

    const [resendTurnstileToken, setResendTurnstileToken] = useState<string | null>(null);
    const resendTurnstileResetRef = useRef<(() => void) | null>(null);
    const [resendTurnstileBypassed, setResendTurnstileBypassed] = useState(false);
    const [passkeyLoginError, setPasskeyLoginError] = useState<string | null>(null);

    const { loginWithPasskey, abortPasskeyLogin } = usePasskeyLogin(
        (result) => {
            const target = returnUrl || routes.home;
            if (result.wishlistMerge) {
                const separator = target.includes('?') ? '&' : '?';
                void navigate(`${target}${separator}wishlistMerge=${result.wishlistMerge}`);
            } else {
                void navigate(target);
            }
        },
        // The shopper picked a passkey but the server couldn't complete the login — surface it
        // instead of leaving the sign-in form silently unchanged.
        () => setPasskeyLoginError(t('passkeyError')),
        oauthReturnUrl
    );

    // Conditional mediation on mount — the browser surfaces matching passkeys as autofill
    // suggestions on the email input (autoComplete="username webauthn" in StandardLoginForm).
    // Abort on unmount so a pending ceremony doesn't resolve after the shopper navigates away.
    useEffect(() => {
        if (!config?.features.passkey.enabled) return;
        // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        if (oauth && !oauth.tokenLogin) return;
        void loginWithPasskey();
        return () => abortPasskeyLogin();
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
    }, [config?.features.passkey.enabled]);

    const turnstileEnabled = config ? isTurnstileEnabled(config) : false;
    const turnstileMode = config ? getTurnstileMode(config) : 'managed';
    const turnstileSiteKey = useMemo(() => {
        if (!config || !turnstileEnabled) return null;
        if (typeof window !== 'undefined') {
            const baseUrl = `${window.location.protocol}//${window.location.host}`;
            return getTurnstileSiteKey(config, baseUrl);
        }
        return null;
    }, [config, turnstileEnabled]);

    const handleResendTurnstileSuccess = useCallback((token: string) => {
        setResendTurnstileToken(token);
    }, []);
    const handleResendTurnstileError = useCallback(() => {
        setResendTurnstileToken(null);
    }, []);
    const handleResendTurnstileExpire = useCallback(() => {
        setResendTurnstileToken(null);
    }, []);
    // CDN failure — resend proceeds without a token; the server may allow it based on
    // the existing cc-tv cookie set when the first OTP was dispatched.
    const handleResendTurnstileBypass = useCallback(() => {
        setResendTurnstileBypassed(true);
    }, []);
    // Prefer actionData error (from form submission) over loaderData error (from URL params);
    // a post-gesture passkey failure takes precedence since it reflects the shopper's latest action.
    const error = passkeyLoginError || actionData?.error || loaderError || undefined;
    const actionErrorCode = actionData?.errorCode;

    // Check if we should show OTP form from actionData (after email submission) or loaderData (from URL)
    const shouldShowOTPForm = actionData?.showOTPForm || showOTPForm;
    const showOTPModal = Boolean(shouldShowOTPForm);
    const otpEmail = actionData?.email || email;

    // Show passwordless success state
    if (passwordlessSent && email) {
        return (
            <div
                data-section="auth"
                className="min-h-screen flex items-center justify-center bg-background py-12 section-container">
                <div className="max-w-md w-full space-y-8">
                    <Card className="p-8">
                        <div className="text-center space-y-4">
                            <h1 className="text-2xl font-semibold">{t('checkEmailTitle')}</h1>
                            <p className="text-sm text-muted-foreground">{t('checkEmailDescription', { email })}</p>
                            <Link
                                to={routes.login}
                                className="inline-flex items-center text-sm text-primary hover:text-primary/80">
                                {t('backToLogin')}
                            </Link>
                        </div>
                    </Card>
                </div>
            </div>
        );
    }

    // Decide which form to render based on mode
    const renderForm = () => {
        if (confirmEmailToken) {
            // Magic link opened in a browser that didn't request it: the token needs the email
            return (
                <Form method="post" className="space-y-6" data-testid="confirm-magic-link-email">
                    <div className="space-y-1">
                        <h2 className="text-lg font-semibold text-foreground">{t('confirmEmailTitle')}</h2>
                        <p className="text-sm text-muted-foreground">{t('confirmEmailDescription')}</p>
                    </div>
                    {error && (
                        <div
                            role="alert"
                            className="bg-destructive/10 border border-destructive/20 text-destructive px-4 py-3 rounded-ui">
                            {error}
                        </div>
                    )}
                    <div>
                        <label htmlFor="confirm-email" className="block text-sm font-medium text-foreground">
                            {t('emailLabel')}
                        </label>
                        <Input
                            id="confirm-email"
                            name="email"
                            type="email"
                            autoComplete="username"
                            required
                            className="mt-1"
                            placeholder={t('emailPlaceholder')}
                        />
                    </div>
                    <input type="hidden" name="loginMode" value="magicLinkConfirm" />
                    <input type="hidden" name="token" value={confirmEmailToken} />
                    <FormSubmitButton defaultText={t('sendLoginLink')} submittingText={t('redirecting')} />
                </Form>
            );
        }
        if (mode === 'passwordless') {
            return (
                <PasswordlessLoginForm
                    error={error}
                    isPasswordlessEnabled={isPasswordlessLoginEnabled}
                    redirectPath={returnUrl || undefined}
                    oauthReturnUrl={oauthReturnUrl}
                    actionErrorCode={actionErrorCode}
                />
            );
        }
        return (
            <StandardLoginForm
                error={error}
                isPasswordlessEnabled={isPasswordlessLoginEnabled}
                returnUrl={returnUrl}
                oauthReturnUrl={oauthReturnUrl}
                action={pendingActionName}
                actionParams={actionParams}
            />
        );
    };

    return (
        <>
            <SeoMeta
                title={t('meta.title', { defaultValue: 'Sign In' })}
                description={t('meta.description', {
                    defaultValue: 'Sign in to your account to view orders, manage your wishlist, and more.',
                })}
                openGraph={{ type: 'website', url: pageUrl }}
            />
            <div
                data-section="auth"
                className="min-h-screen flex items-center justify-center bg-background py-12 section-container">
                <div className="max-w-md w-full space-y-8">
                    <div>
                        <h1 className="mt-6 text-center text-3xl font-bold text-foreground">{t('title')}</h1>
                        <p className="mt-2 text-center text-sm text-muted-foreground">{t('subtitle')}</p>
                    </div>

                    <LoginGuestWishlistBanner count={guestWishlistCount} />
                    {/* @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP */}
                    {oauth ? (
                        <p className="text-center text-sm text-muted-foreground" data-testid="oauth-banner">
                            {t('oauthBanner', { appName: oauth.appName })}{' '}
                            <a className="underline" href={oauth.cancelUrl}>
                                {t('oauthBack', { appName: oauth.appName })}
                            </a>
                            {oauth.agentHost ? (
                                <span className="mt-2 block font-medium text-foreground" data-testid="oauth-consent">
                                    {t('oauthAgentConsent', { appName: oauth.appName, host: oauth.agentHost })}
                                </span>
                            ) : null}
                        </p>
                    ) : null}
                    {/* @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP */}

                    <Card className="p-8">
                        {renderForm()}
                        {isSocialLoginEnabled ? <SocialLoginButtons /> : null}
                    </Card>
                </div>
            </div>

            {/* Turnstile widget for OTP resend - hidden, generates tokens for the resend fetch */}
            {showOTPModal && turnstileEnabled && turnstileSiteKey && !resendTurnstileBypassed && (
                <TurnstileWidget
                    siteKey={turnstileSiteKey}
                    onSuccess={handleResendTurnstileSuccess}
                    onError={handleResendTurnstileError}
                    onExpire={handleResendTurnstileExpire}
                    onBypass={handleResendTurnstileBypass}
                    enabled={turnstileEnabled}
                    mode={turnstileMode}
                    resetRef={resendTurnstileResetRef}
                />
            )}

            {/* OTP Modal - appears over the login page */}
            <OtpModal
                isOpen={showOTPModal}
                otpLength={otpLength}
                initialError={loaderError}
                onClose={() => {
                    // Navigate back to login without OTP modal
                    const url = new URL(window.location.href);
                    url.searchParams.delete('otp');
                    url.searchParams.delete('error');
                    url.searchParams.delete('token');
                    url.searchParams.delete('email');
                    window.history.replaceState({}, '', url.toString());
                    window.location.reload();
                }}
                email={otpEmail || ''}
                oauthReturnUrl={oauthReturnUrl}
                onSuccess={(meta) => {
                    // Redirect to return URL or home after successful login.
                    // Forward the wishlist merge flag so the destination route can render a toast.
                    const target = returnUrl || routes.home;
                    if (meta?.wishlistMerge) {
                        const separator = target.includes('?') ? '&' : '?';
                        void navigate(`${target}${separator}wishlistMerge=${meta.wishlistMerge}`);
                    } else {
                        void navigate(target);
                    }
                }}
                onResendCode={async () => {
                    const formData = new FormData();
                    formData.append('email', otpEmail || '');
                    formData.append('loginMode', 'passwordless');
                    if (returnUrl) {
                        formData.append('redirectPath', returnUrl);
                    }
                    if (resendTurnstileToken) {
                        formData.append('turnstileToken', resendTurnstileToken);
                    }
                    await fetch(bindAuthContext(window.location.pathname, authContextVersion), {
                        method: 'POST',
                        body: formData,
                    });
                    if (turnstileEnabled) {
                        setResendTurnstileToken(null);
                        resendTurnstileResetRef.current?.();
                    }
                }}
            />
        </>
    );
}
