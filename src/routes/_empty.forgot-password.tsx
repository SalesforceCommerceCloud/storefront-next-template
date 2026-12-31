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
import type { ReactElement } from 'react';
import { data, redirect, useActionData } from 'react-router';
import type { Route } from './+types/_empty.forgot-password';
import { useTranslation } from 'react-i18next';
import { getSurfacedPasswordResetErrorMessageKey, extractErrorMessage } from '@/lib/auth/error-handler';

// Components
import { Link } from '@/components/link';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ForgotPasswordForm } from '@/components/forgot-password-form';

// Lib
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
// biome-ignore format: extension stripping must remove only the optional import member
import {
    buildUrlFromContext,
    // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    stripMrtBasePathFromUrl,
} from '@/lib/url.server';
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { getSafeReturnUrl } from '@/lib/utils';
import { readPendingOAuthRequest } from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { routes } from '@/route-paths';

// Middleware
import { getAuth, getPasswordResetToken } from '@/middlewares/auth.server';
import { getLogger } from '@/lib/logger.server';
import { serializePasswordResetEmailCookie } from '@/lib/auth/remembered-email-cookie.server';
import { PASSWORD_RESET_MIN_RESPONSE_MS, withMinimumDuration } from '@/lib/auth/response-time-floor.server';

type ForgotPasswordActionData = {
    error?: string;
    success?: boolean;
    email?: string;
};

export function loader({
    context,
    // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    request,
}: Route.LoaderArgs): Response | void | Promise<Response | { oauth: boolean; oauthReturnUrl: string | null }> {
    // If user is already logged in as registered user, redirect to login page
    const session = getAuth(context);
    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    const raw = new URL(request.url).searchParams.get('returnUrl');
    if (raw) {
        const returnUrl = stripMrtBasePathFromUrl(getSafeReturnUrl(raw));
        return readPendingOAuthRequest(context, returnUrl).then((pending) => {
            const valid = Boolean(pending && 'request' in pending);
            if (session.userType === 'registered') {
                const loginPath = valid ? `${routes.login}?${new URLSearchParams({ returnUrl })}` : routes.login;
                return redirect(buildUrlFromContext(loginPath, context));
            }
            return { oauth: valid, oauthReturnUrl: valid ? returnUrl : null };
        });
    }
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    if (session.userType === 'registered') {
        return redirect(buildUrlFromContext(routes.login, context));
    }
}

// Server action required for authentication - password reset token generation must be handled
// server-side to maintain security and proper integration with SFCC's authentication system
export async function action({
    request,
    context,
}: Route.ActionArgs): Promise<ForgotPasswordActionData | ReturnType<typeof data<ForgotPasswordActionData>>> {
    const logger = getLogger(context);
    const { t } = getTranslation(context);
    const formData = await request.formData();
    const email = formData.get('email')?.toString();
    if (!email) {
        return { error: t('resetPassword:emailRequired') };
    }

    // Everything below depends on the submitted email, so it all takes at least the floor: a
    // rate-limited known account otherwise answers measurably slower than an unknown one.
    return withMinimumDuration(PASSWORD_RESET_MIN_RESPONSE_MS, async () => {
        try {
            //Send password reset token using SLAS and Marketing Cloud
            await getPasswordResetToken(context, { email });
            logger.info('ForgotPassword: reset token sent');
        } catch (error) {
            logger.error('ForgotPassword: failed', { error });
            // Only configuration failures (same for every email) are shown. Any other failure, including
            // "no such account" and rate limiting, is suppressed so this public route answers identically
            // whether or not the email has an account.
            const errorKey = getSurfacedPasswordResetErrorMessageKey(extractErrorMessage(error));
            if (errorKey) {
                return { error: t(errorKey) };
            }
        }

        // Remember the email for the reset page; the reset link doesn't carry it. Set on every
        // non-configuration outcome so the response headers can't distinguish known from unknown emails.
        return data(
            { success: true, email },
            { headers: { 'Set-Cookie': await serializePasswordResetEmailCookie(context, email) } }
        );
    });
}

export default function ForgotPassword({
    loaderData,
}: {
    loaderData?: { oauthReturnUrl?: string | null };
} = {}): ReactElement {
    const actionData = useActionData<typeof action>();
    const { t } = useTranslation('resetPassword');
    const loginUrl = loaderData?.oauthReturnUrl
        ? `${routes.login}?${new URLSearchParams({ returnUrl: loaderData.oauthReturnUrl })}`
        : routes.login;

    if (actionData?.success && actionData?.email) {
        return (
            <div data-section="auth" className="flex items-center justify-center bg-background py-12 section-container">
                <div className="max-w-md w-full space-y-8">
                    <div className="text-center">
                        <h2 className="mt-6 text-center text-3xl font-bold text-foreground">{t('checkEmailTitle')}</h2>
                        <p className="mt-2 text-center text-sm text-muted-foreground">
                            {t('checkEmailDescription', { email: actionData.email })}
                        </p>
                    </div>

                    <Card className="p-8">
                        <div className="space-y-6">
                            <Link to={loginUrl}>
                                <Button className="w-full cursor-pointer">{t('backToSignIn')}</Button>
                            </Link>
                        </div>
                    </Card>
                </div>
            </div>
        );
    }

    // Initial form state
    return (
        <div data-section="auth" className="flex items-center justify-center bg-background py-12 section-container">
            <div className="max-w-md w-full space-y-8">
                <div>
                    <h2 className="mt-6 text-center text-3xl font-bold text-foreground">{t('title')}</h2>
                    <p className="mt-2 text-center text-sm text-muted-foreground">{t('subtitle')}</p>
                </div>

                <Card className="p-8">
                    <ForgotPasswordForm error={actionData?.error} loginUrl={loginUrl} />
                </Card>
            </div>
        </div>
    );
}
