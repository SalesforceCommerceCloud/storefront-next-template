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
import { useMemo, useRef, useCallback, useEffect, useState, lazy, Suspense } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useResolvedPath, useRevalidator } from 'react-router';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import { ToggleCard, ToggleCardEdit, ToggleCardSummary } from '@/components/toggle-card';
import CheckoutContactDetails from '@/components/checkout/contact-details';
import { CheckoutContactFields } from '@/components/checkout/field-layouts';
import { Button } from '@/components/ui/button';
import { FormInput, FormNativeSelect } from '@/components/form-fields';
import { Typography } from '@/components/typography';
import { Form, FormField, FormItem, FormLabel, FormDescription, FormMessage, useFormField } from '@/components/ui/form';
import { useBasket } from '@/providers/basket';
import { createContactInfoSchema, type ContactInfoData } from '@/lib/checkout/schemas';
import { useLoginSuggestion } from '@/hooks/use-customer-lookup';
import { useCustomerProfile } from '@/hooks/checkout/use-customer-profile';
import { getContactInfoFromCustomer } from '@/lib/customer/profile-utils';
import { getCommonPhoneCountryCodes } from '@/lib/address/country-codes';
import type { CheckoutActionData } from '../types';
import type { action as authorizePasswordlessEmailAction } from '@/routes/action.authorize-passwordless-email';
import { useTranslation } from 'react-i18next';
import { useCheckoutContext } from '@/hooks/use-checkout';
import {
    formatPhoneInput,
    stripNonDigits,
    stripCountryCode,
    formatPhoneDisplay,
    extractCountryCode,
} from '@/lib/address/phone-utils';
import type { OtpFlowActiveRef } from '@/hooks/use-checkout-actions';
import { Spinner } from '@/components/spinner';
import { usePasskeyLogin } from '@/hooks/use-passkey-login';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { TurnstileWidget } from '@/components/security/turnstile-widget';
import { getBrowserTurnstileSiteKey, getTurnstileMode, isTurnstileEnabled } from '@/lib/turnstile/utils';
import { checkTurnstileSessionVerified } from '@/lib/turnstile/check-session';
import { Link } from '@/components/link';
import { routes, resourceRoutes } from '@/route-paths';

const OtpModal = lazy(() => import('@/components/login/otp-modal'));
const LoginModal = lazy(() => import('@/components/login/login-modal'));

/**
 * FormInput variant that also references the sibling FormDescription element via
 * aria-describedby so screen readers announce the format instruction when focus
 * enters the field. Required by WCAG 3.3.2 when the description holds instructions
 * the shopper needs to complete the field.
 */
function FormInputWithDescription(props: React.ComponentProps<typeof FormInput>) {
    const { formDescriptionId, formMessageId, error } = useFormField();
    const describedBy = error ? `${formDescriptionId} ${formMessageId}` : formDescriptionId;
    return <FormInput aria-describedby={describedBy} {...props} />;
}

interface ContactInfoProps {
    onSubmit: (data: ContactInfoData) => void;
    isLoading: boolean;
    actionData?: CheckoutActionData;
    onRegisteredUserChoseGuest?: (isGuest: boolean) => void;
    /** Called when shopper completes passwordless OTP at contact (sign-in). Resets UI that was applied for "checkout as guest" skip. */
    onPasswordlessOtpVerified?: () => void;
    /** When true, hide login hints in summary (used after "Checkout as guest" on passwordless OTP — treat as plain guest UX). */
    suppressRegisteredEmailLoginHints?: boolean;
    /** When set, kept in sync so checkout does not advance from contact while OTP modal is open or authorize in flight. */
    otpFlowActiveRef?: OtpFlowActiveRef;
    /** Initial OTP sending state — used in Storybook to show the spinner in the email field without triggering fetcher logic */
    defaultOtpSending?: boolean;
    /** When explicitly false, the Turnstile widget is skipped entirely for this step. Undefined is treated as enabled. */
    emailVerificationEnabled?: boolean;
    // Step state managed by container
    isCompleted: boolean;
    isEditing: boolean;
    onEdit: () => void;
}

export default function ContactInfo({
    onSubmit,
    isLoading,
    actionData: _actionData,
    onRegisteredUserChoseGuest,
    onPasswordlessOtpVerified,
    suppressRegisteredEmailLoginHints = false,
    otpFlowActiveRef,
    defaultOtpSending = false,
    emailVerificationEnabled,
    isCompleted: _isCompleted,
    isEditing,
    onEdit,
}: ContactInfoProps) {
    const cart = useBasket();
    const loginSuggestion = useLoginSuggestion();
    const customerProfile = useCustomerProfile();
    const checkoutContext = useCheckoutContext();
    const { exitEditMode } = checkoutContext;
    // @sfdc-extension-line SFDC_EXT_BOPIS
    const { shipmentDistribution } = checkoutContext;
    const { t } = useTranslation('checkout');
    const appConfig = useConfig();

    const customerContactInfo = getContactInfoFromCustomer(customerProfile);

    const schema = useMemo(() => createContactInfoSchema(t), [t]);
    const authorizePasswordlessEmailPath = useResolvedPath(resourceRoutes.authorizePasswordlessEmail).pathname;
    const turnstileSessionPath = useResolvedPath(resourceRoutes.turnstileSession).pathname;
    const revalidator = useRevalidator();
    // E2e tests can stub this fetcher's response per scenario via
    // e2e/src/utils/login-prefs-stub.ts (`stubLoginPrefs({ branch })`).
    const passwordlessEmailFetcher = useFetcher<typeof authorizePasswordlessEmailAction>({
        key: 'contact-authorize-passwordless-email',
    });
    const lastEmailSentRef = useRef<string | null>(null);
    const otpSuccessRevalidatingRef = useRef(false);
    const [isOtpOpen, setIsOtpOpen] = useState(false);
    const [otpModalEmail, setOtpModalEmail] = useState('');
    const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
    const passkeyEnabled = Boolean(appConfig.features.passkey.enabled);

    const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
    const [turnstileBypassed, setTurnstileBypassed] = useState(false);
    // True when BFF reports the httpOnly cc-tv cookie already matches this email —
    // widget stays unmounted; server enforceTurnstile remains the allow authority.
    const [turnstileSessionVerified, setTurnstileSessionVerified] = useState(false);
    const [turnstileSessionChecking, setTurnstileSessionChecking] = useState(false);
    const sessionVerifiedEmailRef = useRef<string | null>(null);
    const turnstileResetRef = useRef<(() => void) | null>(null);
    const turnstileExecuteRef = useRef<(() => void) | null>(null);
    const tokenConsumedRef = useRef(false);
    // Set to true when the widget exhausts its own retry cap (onRetryExhausted fires).
    // Unblocks guest Continue so the shopper isn't silently stuck; clears on email re-focus
    // when we remount the widget for a fresh attempt (recovery path — distinct from first show).
    const [turnstileRetryExhausted, setTurnstileRetryExhausted] = useState(false);
    // Incrementing this key forces the TurnstileWidget to fully unmount + remount,
    // giving the shopper a clean challenge after retry exhaustion.
    const [turnstileWidgetKey, setTurnstileWidgetKey] = useState(0);
    // Error message shown when server-side Turnstile verification rejects the request.
    // Generic copy by design - we never tell the shopper *why* (bot detection, replay, etc.)
    // to avoid leaking detection signals to attackers. See README-TURNSTILE.md.
    const [verificationError, setVerificationError] = useState<string | null>(null);
    // Cap auto-retries on consecutive verification failures so a misconfigured key or a
    // genuinely-blocked client doesn't loop forever. After N failures, we still show the
    // error but stop resetting the widget; shopper must refresh to try again.
    const verificationFailureCountRef = useRef(0);
    const MAX_VERIFICATION_RETRIES = 3;

    const turnstileEnabled = isTurnstileEnabled(appConfig) && emailVerificationEnabled !== false;
    const turnstileMode = getTurnstileMode(appConfig);
    const turnstileSiteKey = useMemo(() => {
        if (!turnstileEnabled) return null;
        return getBrowserTurnstileSiteKey(appConfig);
    }, [appConfig, turnstileEnabled]);

    const [showTurnstile, setShowTurnstile] = useState(false);

    // Session-verified (cc-tv match) and CDN bypass both unblock the form without a fresh token.
    // Session-checking keeps Continue gated until the blur-time cookie check settles.
    const turnstilePending = !!(
        turnstileEnabled &&
        turnstileSiteKey &&
        (turnstileSessionChecking || (!turnstileToken && !turnstileBypassed && !turnstileSessionVerified))
    );

    const resetTurnstile = useCallback(() => {
        setTurnstileToken(null);
        turnstileResetRef.current?.();
    }, []);

    const handleTurnstileSuccess = useCallback((token: string) => {
        tokenConsumedRef.current = false;
        setTurnstileToken(token);
        setTurnstileRetryExhausted(false);
    }, []);

    const handleTurnstileError = useCallback(() => {
        setTurnstileToken(null);
    }, []);

    const handleTurnstileExpire = useCallback(() => {
        setTurnstileToken(null);
    }, []);

    // Interactive challenge timeout: Cloudflare's widget auto-refreshes (refresh-timeout
    // 'auto') and a fresh challenge is in flight. Clear our local token so the form waits
    // for the new one; do not surface a message to the shopper since this is normal
    // idle-time recovery, not an error. Genuine retry exhaustion is handled by
    // handleTurnstileRetryExhausted below.
    const handleTurnstileTimeout = useCallback(() => {
        setTurnstileToken(null);
    }, []);

    const handleTurnstileBypass = useCallback(() => {
        setTurnstileBypassed(true);
    }, []);

    // Widget-side retry exhaustion (3 consecutive non-infrastructure errors). The widget
    // could not produce a token, so no place-order request will fire and the server will
    // never send a 403. Surface the same generic verification-error message that WI-10
    // shows for server-side rejection so the shopper isn't silently stuck. We do not
    // auto-reset here - the widget already exhausted its own retry cap; further resets
    // would just loop. The error clears when the shopper focuses the email field again,
    // which also remounts the widget via turnstileWidgetKey and gives them a fresh try.
    // We set turnstileRetryExhausted so guest Continue is unblocked (the passwordless
    // path is still gated since there is no token).
    const handleTurnstileRetryExhausted = useCallback(() => {
        setVerificationError(t('contactInfo.verificationFailed'));
        setTurnstileRetryExhausted(true);
        // Clear any pending submission so the form doesn't try to re-trigger the widget.
        pendingEmailRef.current = null;
    }, [t]);

    const form = useForm<ContactInfoData, void, ContactInfoData>({
        resolver: zodResolver(schema),
        mode: 'onChange',
        defaultValues: {
            email: cart?.customerInfo?.email || customerContactInfo.email || '',
            countryCode: extractCountryCode(
                String(cart?.billingAddress?.phone || cart?.customerInfo?.phone || customerContactInfo.phone || '')
            ),
            phone: stripCountryCode(
                String(cart?.billingAddress?.phone || cart?.customerInfo?.phone || customerContactInfo.phone || '')
            ),
        },
    });

    const formPhone = form.watch('phone');
    const formCountryCode = form.watch('countryCode');
    // Logged-in shoppers: always prefer the saved profile phone over any persisted cart value.
    // Guest shoppers: prefer what they entered in the form, falling back to cart data.
    const summaryPhone = customerProfile
        ? String(
              customerContactInfo.phone || cart?.billingAddress?.phone || cart?.customerInfo?.phone || formPhone || ''
          )
        : String(formPhone || cart?.billingAddress?.phone || cart?.customerInfo?.phone || '');
    const summaryCountryCode = formCountryCode || '+1';

    const countryCodeOptions = useMemo(
        () =>
            getCommonPhoneCountryCodes()
                .filter((c, i, arr) => arr.findIndex((x) => x.dialingCode === c.dialingCode) === i)
                .map((c) => (
                    <option key={c.dialingCode} value={c.dialingCode}>
                        {c.dialingCode}
                    </option>
                )),
        []
    );

    const handleFormSubmit = (data: ContactInfoData) => {
        onSubmit({ ...data, phone: stripNonDigits(data.phone) });
    };

    const pendingEmailRef = useRef<string | null>(null);

    // Focus does not mount the widget (first show is email blur). Focus still clears
    // verification errors and remounts after retry exhaustion so the shopper can recover
    // without a full page refresh.
    const handleEmailFocus = useCallback(() => {
        // Clear any prior verification error when the shopper engages with the field again.
        if (verificationError) {
            setVerificationError(null);
        }
        // After widget retry exhaustion, give the shopper a clean challenge by remounting
        // the widget. We clear the token, reset the consumed flag, and bump the widget key
        // so React unmounts the old exhausted instance and mounts a fresh one.
        if (turnstileRetryExhausted) {
            setTurnstileRetryExhausted(false);
            setTurnstileToken(null);
            tokenConsumedRef.current = false;
            setTurnstileWidgetKey((k) => k + 1);
        }
    }, [verificationError, turnstileRetryExhausted]);

    const lastPasskeyEmailRef = useRef<string | null>(null);

    const handlePasskeyLoginSuccess = useCallback(
        () => {
            // A passkey login supersedes any passwordless-email OTP or the sign-in modal
            // already in flight for this blur — the conditional mediation suggestion can
            // resolve while LoginModal is open (its email input also carries
            // autoComplete="username webauthn"), so both must be dismissed here or they'd
            // stay open after the shopper has already signed in via the autofill suggestion.
            setIsOtpOpen(false);
            setIsLoginModalOpen(false);
            onPasswordlessOtpVerified?.();
            otpSuccessRevalidatingRef.current = true;
            void revalidator.revalidate();
            if (otpFlowActiveRef) otpFlowActiveRef.current = false;
        },
        // Ref is stable; .current is mutated intentionally — omit from deps
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- otpFlowActiveRef
        [onPasswordlessOtpVerified, revalidator]
    );

    const handlePasskeyLoginError = useCallback(() => {
        // The shopper picked a passkey suggestion but the server couldn't complete the login.
        // Surface the generic verification-error message so they aren't left silently stuck;
        // it clears when they focus the email field again (see the effect that resets it).
        setVerificationError(t('contactInfo.passkeyLoginFailed'));
    }, [t]);

    const {
        loginWithPasskey,
        abortPasskeyLogin,
        isAuthenticating: isPasskeyLoginPending,
    } = usePasskeyLogin(handlePasskeyLoginSuccess, handlePasskeyLoginError);

    const handleEmailBlur = useCallback(
        (e: React.FocusEvent<HTMLInputElement>, fieldOnBlur: (e: React.FocusEvent<HTMLInputElement>) => void) => {
            fieldOnBlur(e);
            const raw = (e?.target?.value ?? form.getValues('email'))?.trim() ?? '';
            if (!raw) return;
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return;
            const normalized = raw.toLowerCase();

            // Runs in parallel with (not blocking) the passwordless-email authorization below —
            // conditional mediation is a passive browser suggestion, not a server round trip, so
            // it doesn't need to wait on Turnstile or dedupe against the same guards.
            if (passkeyEnabled && lastPasskeyEmailRef.current !== normalized) {
                lastPasskeyEmailRef.current = normalized;
                abortPasskeyLogin();
                void loginWithPasskey();
            }

            const submitPasswordless = (email: string, token: string | null) => {
                if (lastEmailSentRef.current === normalized) return;
                if (passwordlessEmailFetcher.state === 'submitting' || passwordlessEmailFetcher.state === 'loading') {
                    return;
                }
                lastEmailSentRef.current = normalized;
                const formData = new FormData();
                formData.append('email', email);
                formData.append('strictVerify', 'true');
                if (token) {
                    formData.append('turnstileToken', token);
                    tokenConsumedRef.current = true;
                }
                void passwordlessEmailFetcher.submit(formData, {
                    method: 'POST',
                    action: authorizePasswordlessEmailPath,
                });
                // Set immediately so "Continue" submit that follows blur does not advance to shipping before OTP modal
                if (otpFlowActiveRef) otpFlowActiveRef.current = true;
            };

            if (!turnstileEnabled) {
                submitPasswordless(raw, null);
                return;
            }

            // Already verified for this email via cc-tv — skip widget, submit without a fresh token.
            // Server enforceTurnstile short-circuits on the same cookie.
            if (turnstileSessionVerified && sessionVerifiedEmailRef.current === normalized) {
                submitPasswordless(raw, null);
                return;
            }

            // Email changed since a prior session verify — clear so we re-check / remount.
            if (sessionVerifiedEmailRef.current && sessionVerifiedEmailRef.current !== normalized) {
                setTurnstileSessionVerified(false);
                sessionVerifiedEmailRef.current = null;
            }

            void (async () => {
                setTurnstileSessionChecking(true);
                const verified = await checkTurnstileSessionVerified(turnstileSessionPath, raw);
                const stillCurrent = (form.getValues('email')?.trim() ?? '').toLowerCase() === normalized;
                if (!stillCurrent) {
                    setTurnstileSessionChecking(false);
                    return;
                }
                setTurnstileSessionChecking(false);

                if (verified) {
                    setTurnstileSessionVerified(true);
                    sessionVerifiedEmailRef.current = normalized;
                    setShowTurnstile(false);
                    setTurnstileToken(null);
                    submitPasswordless(raw, null);
                    return;
                }

                setTurnstileSessionVerified(false);
                sessionVerifiedEmailRef.current = null;

                // First show: mount the widget on blur of a valid email (not on focus), so the
                // Cloudflare script is not loaded until the shopper finishes entering email.
                if (!showTurnstile) {
                    setShowTurnstile(true);
                }

                if (lastEmailSentRef.current === normalized) return;
                if (passwordlessEmailFetcher.state === 'submitting' || passwordlessEmailFetcher.state === 'loading') {
                    return;
                }

                if (!turnstileBypassed && (!turnstileToken || tokenConsumedRef.current)) {
                    pendingEmailRef.current = raw;
                    if (tokenConsumedRef.current) {
                        resetTurnstile();
                    } else if (turnstileMode === 'non-interactive') {
                        // Only non-interactive widgets use execution: 'execute'. Managed /
                        // invisible / visible already run on render; calling execute() there
                        // races the challenge and can block WI-10 onRetryExhausted.
                        // When the widget is mounting on this same blur, executeRef may still
                        // be null — the effect below retries once showTurnstile flips true.
                        turnstileExecuteRef.current?.();
                    }
                    return;
                }

                submitPasswordless(raw, turnstileToken);
            })();
        },
        // Ref is stable; .current is mutated intentionally — omit from deps
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- otpFlowActiveRef
        [
            form,
            passwordlessEmailFetcher,
            authorizePasswordlessEmailPath,
            turnstileSessionPath,
            turnstileToken,
            turnstileBypassed,
            turnstileEnabled,
            turnstileMode,
            turnstileSessionVerified,
            showTurnstile,
            resetTurnstile,
            passkeyEnabled,
            abortPasskeyLogin,
            loginWithPasskey,
        ]
    );

    useEffect(() => {
        if (
            turnstileMode === 'non-interactive' &&
            turnstileToken === null &&
            pendingEmailRef.current &&
            turnstileEnabled &&
            !turnstileBypassed &&
            !turnstileSessionVerified &&
            showTurnstile
        ) {
            // showTurnstile in deps: when the widget first mounts on blur, child effects
            // wire executeRef before this parent effect re-runs.
            turnstileExecuteRef.current?.();
        }
    }, [turnstileToken, turnstileEnabled, turnstileBypassed, turnstileSessionVerified, turnstileMode, showTurnstile]);

    useEffect(() => {
        if (!turnstileBypassed || !pendingEmailRef.current) return;
        const raw = pendingEmailRef.current;
        const normalized = raw.toLowerCase();
        if (lastEmailSentRef.current === normalized) return;
        lastEmailSentRef.current = normalized;
        pendingEmailRef.current = null;

        const formData = new FormData();
        formData.append('email', raw);
        formData.append('strictVerify', 'true');
        void passwordlessEmailFetcher.submit(formData, {
            method: 'POST',
            action: authorizePasswordlessEmailPath,
        });
        if (otpFlowActiveRef) otpFlowActiveRef.current = true;
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- otpFlowActiveRef is a ref
    }, [turnstileBypassed, passwordlessEmailFetcher, authorizePasswordlessEmailPath]);

    useEffect(() => {
        if (!turnstileToken || !pendingEmailRef.current || tokenConsumedRef.current) return;
        const raw = pendingEmailRef.current;
        const normalized = raw.toLowerCase();
        if (lastEmailSentRef.current === normalized) return;
        lastEmailSentRef.current = normalized;
        pendingEmailRef.current = null;

        const formData = new FormData();
        formData.append('email', raw);
        formData.append('strictVerify', 'true');
        formData.append('turnstileToken', turnstileToken);
        tokenConsumedRef.current = true;
        void passwordlessEmailFetcher.submit(formData, {
            method: 'POST',
            action: authorizePasswordlessEmailPath,
        });
        if (otpFlowActiveRef) otpFlowActiveRef.current = true;
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- otpFlowActiveRef is a ref
    }, [turnstileToken, passwordlessEmailFetcher, authorizePasswordlessEmailPath]);

    // When authorize (blur) succeeds, open OTP modal so user can enter the code
    useEffect(() => {
        const { state, data } = passwordlessEmailFetcher;
        if (state === 'idle' && data?.success === true && data?.email) {
            setOtpModalEmail(data.email);
            setIsOtpOpen(true);
        }
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- only open modal when state/data from last submit
    }, [passwordlessEmailFetcher.state, passwordlessEmailFetcher.data?.success, passwordlessEmailFetcher.data?.email]);

    useEffect(() => {
        const { state, data } = passwordlessEmailFetcher;
        if (state === 'idle' && data?.requiresLogin === true) {
            setIsLoginModalOpen(true);
        }
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- only react to requiresLogin flag
    }, [passwordlessEmailFetcher.state, passwordlessEmailFetcher.data?.requiresLogin]);

    // Server-side Turnstile rejection (403 NOT_AUTHORIZED) handling.
    // Without this the shopper is silently stuck on the contact step with no feedback.
    // Industry guidance (Cloudflare, Stripe, Shopify): show a generic retry message,
    // reset the widget so a fresh token can be generated, and cap auto-retries so a
    // misconfigured key cannot loop forever.
    useEffect(() => {
        const { state, data } = passwordlessEmailFetcher;
        if (state !== 'idle' || data?.success !== false) return;
        if (data.error?.code !== 'NOT_AUTHORIZED') return;

        verificationFailureCountRef.current += 1;
        setVerificationError(t('contactInfo.verificationFailed'));

        if (verificationFailureCountRef.current < MAX_VERIFICATION_RETRIES) {
            // Allow the same email to retry by clearing the dedupe ref, and reset the
            // widget so the next blur produces a fresh token.
            lastEmailSentRef.current = null;
            tokenConsumedRef.current = false;
            resetTurnstile();
        }
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- only react to verification rejection
    }, [
        passwordlessEmailFetcher.state,
        passwordlessEmailFetcher.data?.success,
        passwordlessEmailFetcher.data?.error?.code,
    ]);

    const handleOtpSuccess = useCallback(
        () => {
            onPasswordlessOtpVerified?.();
            otpSuccessRevalidatingRef.current = true;
            void revalidator.revalidate();
            // Clear immediately so useCheckoutActions can exit contact step (ref sync effect runs next render)
            if (otpFlowActiveRef) otpFlowActiveRef.current = false;
            setIsOtpOpen(false);
        },
        // Ref is stable; .current is mutated intentionally — omit from deps
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- otpFlowActiveRef
        [onPasswordlessOtpVerified, revalidator]
    );

    const handleLoginModalSuccess = useCallback(
        () => {
            onPasswordlessOtpVerified?.();
            otpSuccessRevalidatingRef.current = true;
            void revalidator.revalidate();
            if (otpFlowActiveRef) otpFlowActiveRef.current = false;
            setIsLoginModalOpen(false);
        },
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- otpFlowActiveRef
        [onPasswordlessOtpVerified, revalidator]
    );

    // After OTP login, revalidate runs the checkout loader (prefill). When it finishes, clear edit
    // mode so the step advances to computedStep (e.g. REVIEW_ORDER) and summary view shows.
    useEffect(() => {
        if (otpSuccessRevalidatingRef.current && revalidator.state === 'idle') {
            otpSuccessRevalidatingRef.current = false;
            exitEditMode();
        }
    }, [revalidator.state, exitEditMode]);

    const handleResendOtp = useCallback(() => {
        const email = form.getValues('email')?.trim() || otpModalEmail;
        if (!email) return Promise.resolve();
        lastEmailSentRef.current = null;
        const fd = new FormData();
        fd.append('email', email);
        fd.append('strictVerify', 'true');
        if (turnstileToken) {
            fd.append('turnstileToken', turnstileToken);
        }
        void passwordlessEmailFetcher.submit(fd, { method: 'POST', action: authorizePasswordlessEmailPath });
        if (turnstileEnabled) resetTurnstile();
        return Promise.resolve();
    }, [
        form,
        otpModalEmail,
        passwordlessEmailFetcher,
        authorizePasswordlessEmailPath,
        turnstileToken,
        turnstileEnabled,
        resetTurnstile,
    ]);

    /**
     * Checkout only: close OTP without calling verify-passwordless-otp — shopper stays a guest (no SLAS session from OTP).
     * Persists a newly-typed email if it differs from the basket email, then unblocks the contact step.
     */
    const handleCheckoutAsGuestFromOtp = useCallback(() => {
        const typedEmail = form.getValues('email');
        const basketEmail = cart?.customerInfo?.email || '';
        if (typedEmail && typedEmail.toLowerCase() !== basketEmail.toLowerCase()) {
            void form.handleSubmit(handleFormSubmit)();
        }
        lastEmailSentRef.current = null;
        onRegisteredUserChoseGuest?.(true);
        // form and cart are stable across renders; handleFormSubmit is defined above in the same scope
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [form, cart, onRegisteredUserChoseGuest]);

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    const hasPickupItems = shipmentDistribution.hasPickupItems;

    const { t: tBopis } = useTranslation('extBopis');
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    const nextStepButtonLabel =
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        !isLoading && hasPickupItems
            ? tBopis('checkout.contactInfo.continueToPickup')
            : // @sfdc-extension-block-end SFDC_EXT_BOPIS
              isLoading
              ? t('contactInfo.saving')
              : t('contactInfo.continue');

    const stepTitle = (
        <span id="contact-info-heading" className="text-2xl font-bold tracking-tight text-card-foreground">
            {t('contactInfo.title')}
        </span>
    );

    const isSendingOtp =
        defaultOtpSending ||
        passwordlessEmailFetcher.state === 'submitting' ||
        passwordlessEmailFetcher.state === 'loading';

    // Keep parent ref in sync so checkout does not advance to shipping while OTP/login modal is open or authorize in flight
    useEffect(
        () => {
            if (otpFlowActiveRef) {
                otpFlowActiveRef.current = isSendingOtp || isOtpOpen || isLoginModalOpen || isPasskeyLoginPending;
            }
        },
        // Ref is stable; .current is mutated intentionally — omit from deps
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- otpFlowActiveRef
        [isSendingOtp, isOtpOpen, isLoginModalOpen, isPasskeyLoginPending]
    );

    // Abort any in-flight conditional mediation ceremony on unmount (step exit) so it
    // doesn't resolve — and potentially call onSuccess — after this component is gone.
    useEffect(() => abortPasskeyLogin, [abortPasskeyLogin]);

    const otpLength = (appConfig?.auth as { otpLength?: number } | undefined)?.otpLength ?? 6;

    return (
        <>
            <ToggleCard
                id="contact-info"
                title={stepTitle}
                titleAs="h2"
                titleClassName="text-2xl font-bold tracking-tight text-card-foreground"
                editing={isEditing}
                onEdit={onEdit}
                editLabel={t('common.edit')}
                disableEdit={!!customerProfile}
                showHeaderSeparator
                isLoading={isLoading}>
                <ToggleCardEdit>
                    <Form {...form}>
                        <form
                            onSubmit={(e) => void form.handleSubmit(handleFormSubmit)(e)}
                            className="flex flex-col gap-4 pt-2 pb-2"
                            noValidate>
                            <fieldset
                                className="flex flex-col gap-4 border-0 p-0 m-0 min-w-0"
                                aria-labelledby="contact-info-heading">
                                <CheckoutContactFields
                                    email={
                                        <FormField
                                            control={form.control}
                                            name="email"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormLabel>{t('contactInfo.emailLabel')}*</FormLabel>
                                                    <div className="relative">
                                                        <FormInput
                                                            type="email"
                                                            placeholder={t('contactInfo.emailPlaceholder')}
                                                            // Opt the email field into WebAuthn conditional mediation
                                                            // so a saved passkey can autofill during checkout sign-in.
                                                            autoComplete="username webauthn"
                                                            // oxlint-disable-next-line jsx-a11y/no-autofocus -- focus first field on toggle card edit mode (WCAG 2.4.3 focus order); expanding section is the exception the rule warns about
                                                            autoFocus={isEditing}
                                                            disabled={isSendingOtp}
                                                            className="pr-12"
                                                            {...field}
                                                            onChange={(e) => {
                                                                field.onChange(e);
                                                                const next = (e.target.value ?? '')
                                                                    .trim()
                                                                    .toLowerCase();
                                                                if (
                                                                    sessionVerifiedEmailRef.current &&
                                                                    next !== sessionVerifiedEmailRef.current
                                                                ) {
                                                                    setTurnstileSessionVerified(false);
                                                                    sessionVerifiedEmailRef.current = null;
                                                                }
                                                            }}
                                                            onFocus={handleEmailFocus}
                                                            onBlur={(e) => handleEmailBlur(e, field.onBlur)}
                                                        />
                                                        {isSendingOtp && (
                                                            <div
                                                                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2"
                                                                aria-hidden>
                                                                <Spinner size="sm" className="text-muted-foreground" />
                                                            </div>
                                                        )}
                                                    </div>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    }
                                    afterEmail={
                                        <>
                                            {turnstileEnabled &&
                                                turnstileSiteKey &&
                                                showTurnstile &&
                                                !turnstileSessionVerified && (
                                                    <TurnstileWidget
                                                        key={turnstileWidgetKey}
                                                        siteKey={turnstileSiteKey}
                                                        onSuccess={handleTurnstileSuccess}
                                                        onError={handleTurnstileError}
                                                        onExpire={handleTurnstileExpire}
                                                        onTimeout={handleTurnstileTimeout}
                                                        onBypass={handleTurnstileBypass}
                                                        onRetryExhausted={handleTurnstileRetryExhausted}
                                                        enabled={turnstileEnabled}
                                                        mode={turnstileMode}
                                                        resetRef={turnstileResetRef}
                                                        executeRef={turnstileExecuteRef}
                                                    />
                                                )}

                                            {verificationError && (
                                                <div
                                                    role="alert"
                                                    className="text-destructive text-sm"
                                                    data-testid="contact-info-verification-error">
                                                    {verificationError}
                                                </div>
                                            )}
                                        </>
                                    }
                                    phoneCountryCode={
                                        <FormField
                                            control={form.control}
                                            name="countryCode"
                                            render={({ field }) => (
                                                <FormItem className="w-20 [&_[data-slot=native-select-wrapper]]:w-full">
                                                    <FormLabel>{t('contactInfo.countryCodeLabel')}</FormLabel>
                                                    <FormNativeSelect
                                                        aria-label={t('contactInfo.countryCodeLabel')}
                                                        value={field.value}
                                                        onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                                                            field.onChange(e.target.value)
                                                        }>
                                                        {countryCodeOptions}
                                                    </FormNativeSelect>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    }
                                    phone={
                                        <FormField
                                            control={form.control}
                                            name="phone"
                                            render={({ field }) => (
                                                <FormItem className="flex-1">
                                                    <FormLabel>{t('contactInfo.phoneLabel')}*</FormLabel>
                                                    <FormDescription className="sr-only">
                                                        {t('contactInfo.phoneFormatDescription')}
                                                    </FormDescription>
                                                    <div className="relative">
                                                        <FormInputWithDescription
                                                            type="tel"
                                                            inputMode="numeric"
                                                            autoComplete="tel-national"
                                                            maxLength={14}
                                                            {...field}
                                                            onChange={(e) => {
                                                                field.onChange(
                                                                    stripNonDigits(e.target.value).slice(0, 10)
                                                                );
                                                            }}
                                                            onBlur={(e) => {
                                                                field.onBlur();
                                                                // Skip reformat when the field is empty so we don't
                                                                // fire an onChange that triggers required-phone
                                                                // validation before the shopper has typed anything.
                                                                if (e.target.value) {
                                                                    field.onChange(formatPhoneInput(e.target.value));
                                                                }
                                                            }}
                                                            onFocus={(e) => {
                                                                const digits = stripNonDigits(e.target.value);
                                                                if (digits !== e.target.value) field.onChange(digits);
                                                            }}
                                                        />
                                                        {!field.value && (
                                                            <span
                                                                aria-hidden="true"
                                                                className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-base text-muted-foreground md:text-sm">
                                                                {t('contactInfo.phonePlaceholder')}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    }
                                />
                            </fieldset>

                            <div
                                data-checkout-mobile-bar
                                className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-background px-6 py-4 lg:static lg:inset-auto lg:z-auto lg:w-full lg:border-0 lg:bg-transparent lg:p-0 lg:pt-2">
                                <Button
                                    type="submit"
                                    disabled={
                                        isLoading ||
                                        (turnstilePending && !turnstileRetryExhausted) ||
                                        isOtpOpen ||
                                        isLoginModalOpen
                                    }
                                    className="w-full">
                                    {nextStepButtonLabel}
                                </Button>
                            </div>
                        </form>
                    </Form>
                </ToggleCardEdit>

                <ToggleCardSummary>
                    <CheckoutContactDetails
                        email={
                            customerContactInfo.email ||
                            cart?.customerInfo?.email ||
                            (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('checkoutEmail')) ||
                            t('contactInfo.notProvided')
                        }
                        phone={summaryPhone ? formatPhoneDisplay(summaryPhone, summaryCountryCode) : undefined}>
                        {!customerProfile &&
                            loginSuggestion.shouldSuggestLogin &&
                            !suppressRegisteredEmailLoginHints && (
                                <Typography variant="small" className="text-accent-foreground">
                                    {t('contactInfo.loginSuggestion')}
                                    <Link to={routes.login} className="underline hover:no-underline">
                                        {t('contactInfo.loginSuggestionLink')}
                                    </Link>
                                </Typography>
                            )}
                        {loginSuggestion.isCurrentUser && (
                            <Typography variant="small" className="text-success-foreground">
                                {t('contactInfo.usingRegisteredAccount')}
                            </Typography>
                        )}
                    </CheckoutContactDetails>
                </ToggleCardSummary>
            </ToggleCard>

            {isOtpOpen && (
                <Suspense fallback={null}>
                    <OtpModal
                        isOpen={isOtpOpen}
                        onClose={() => setIsOtpOpen(false)}
                        email={otpModalEmail}
                        onSuccess={handleOtpSuccess}
                        onCheckoutAsGuest={onRegisteredUserChoseGuest ? handleCheckoutAsGuestFromOtp : undefined}
                        onResendCode={handleResendOtp}
                        otpLength={otpLength}
                    />
                </Suspense>
            )}

            {isLoginModalOpen && (
                <Suspense fallback={null}>
                    <LoginModal
                        isOpen={isLoginModalOpen}
                        onOpenChange={(open) => {
                            setIsLoginModalOpen(open);
                            if (!open) {
                                lastEmailSentRef.current = null;
                                if (otpFlowActiveRef) otpFlowActiveRef.current = false;
                            }
                        }}
                        mode="password"
                        isPasswordlessEnabled={false}
                        returnUrl="/checkout"
                        initialEmail={passwordlessEmailFetcher.data?.email || form.getValues('email')}
                        onSuccess={handleLoginModalSuccess}
                        onCheckoutAsGuest={
                            onRegisteredUserChoseGuest
                                ? () => {
                                      const typedEmail = form.getValues('email');
                                      const basketEmail = cart?.customerInfo?.email || '';
                                      if (typedEmail && typedEmail.toLowerCase() !== basketEmail.toLowerCase()) {
                                          void form.handleSubmit(handleFormSubmit)();
                                      }
                                      setIsLoginModalOpen(false);
                                      lastEmailSentRef.current = null;
                                      if (otpFlowActiveRef) otpFlowActiveRef.current = false;
                                      onRegisteredUserChoseGuest(true);
                                  }
                                : undefined
                        }
                    />
                </Suspense>
            )}
        </>
    );
}
