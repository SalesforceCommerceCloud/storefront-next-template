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
import { redirect, useActionData } from 'react-router';
import type { Route } from './+types/_empty.reset-password';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/card';
import { ResetPasswordForm } from '@/components/reset-password-form';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { getPasswordResetErrorMessageKey, extractErrorMessage } from '@/lib/auth/error-handler';
// biome-ignore format: extension stripping must remove only the optional import member
import {
    buildUrlFromContext,
    // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    stripMrtBasePathFromUrl,
} from '@/lib/url.server';
// biome-ignore format: extension stripping must remove only the optional import member
import {
    isPasswordValid,
    // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    getSafeReturnUrl,
} from '@/lib/utils';
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { readPendingOAuthRequest } from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { completeRegisteredLogin } from '@/lib/api/auth/complete-registered-login.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { commerceContextRecoveryResponse } from '@/lib/auth/commerce-context-recovery.server';
import { resetPasswordWithToken } from '@/middlewares/auth.server';
import { getLogger } from '@/lib/logger.server';
import { clearPasswordResetEmailCookie, readPasswordResetEmailCookie } from '@/lib/auth/remembered-email-cookie.server';
import { routes } from '@/route-paths';

type ResetPasswordLoaderData = {
    token: string;
    /** Email remembered from the reset request; empty when the shopper must enter it */
    email: string;
    oauth?: boolean;
};

type ResetPasswordActionData = {
    error?: string;
};

export async function loader({ request, context }: Route.LoaderArgs): Promise<ResetPasswordLoaderData | Response> {
    const url = new URL(request.url);
    const token = url.searchParams.get('token');

    if (!token) {
        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        const returnUrl = url.searchParams.get('returnUrl');
        if (returnUrl) {
            const forgotUrl = `${routes.forgotPassword}?${new URLSearchParams({ returnUrl: getSafeReturnUrl(returnUrl) })}`;
            return redirect(buildUrlFromContext(forgotUrl, context));
        }
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        return redirect(buildUrlFromContext(routes.forgotPassword, context));
    }

    // Reset links don't carry the email (and an `email` param is ignored); use the one remembered
    // by this browser when it requested the link, otherwise the shopper enters it.
    const email = (await readPasswordResetEmailCookie(request, context)) || '';
    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    const rawReturnUrl = url.searchParams.get('returnUrl');
    const pending = rawReturnUrl
        ? await readPendingOAuthRequest(context, stripMrtBasePathFromUrl(getSafeReturnUrl(rawReturnUrl)))
        : null;
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

    return {
        token,
        email,
        // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        ...(rawReturnUrl ? { oauth: Boolean(pending && 'request' in pending) } : {}),
    };
}

// Server action required for authentication - password reset must be handled
// server-side to maintain security and proper integration with SFCC's authentication system
export async function action({ request, context }: Route.ActionArgs): Promise<ResetPasswordActionData | Response> {
    const logger = getLogger(context);
    const { t } = getTranslation(context);
    const formData = await request.formData();
    const token = formData.get('token')?.toString();
    const email = formData.get('email')?.toString()?.trim();
    const newPassword = formData.get('newPassword')?.toString();
    const confirmPassword = formData.get('confirmPassword')?.toString();

    // Separate validation for token - critical security field
    if (!token) {
        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        const returnUrl = new URL(request.url).searchParams.get('returnUrl');
        if (returnUrl) {
            const forgotUrl = `${routes.forgotPassword}?${new URLSearchParams({ returnUrl: getSafeReturnUrl(returnUrl) })}`;
            return redirect(buildUrlFromContext(forgotUrl, context));
        }
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        return redirect(buildUrlFromContext(routes.forgotPassword, context));
    }

    if (!email || !newPassword || !confirmPassword) {
        return { error: t('signup:allFieldsRequired') };
    }

    if (newPassword !== confirmPassword) {
        return { error: t('resetPassword:passwordsMustMatch') };
    }

    if (!isPasswordValid(newPassword)) {
        return { error: t('signup:passwordNotSecure') };
    }

    try {
        // Reset the password
        await resetPasswordWithToken(context, {
            email,
            token,
            newPassword,
        });

        logger.info('ResetPassword: password reset succeeded');
        // Auto-login the user with new password to maintain session validity
        // This matches the behavior when hasPassword={true} users change their password
        // and is especially important for users who previously had hasPassword=false
        const { loginRegisteredUser } = await import('@/middlewares/auth.server');
        await completeRegisteredLogin(context, () =>
            loginRegisteredUser(context, email, newPassword, { skipUsid: true })
        );

        // Password reset successful - redirect to login
        const loginPath = await (() => {
            // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            const rawReturnUrl = new URL(request.url).searchParams.get('returnUrl');
            const returnUrl = rawReturnUrl ? stripMrtBasePathFromUrl(getSafeReturnUrl(rawReturnUrl)) : null;
            if (returnUrl) {
                return readPendingOAuthRequest(context, returnUrl).then((pending) =>
                    pending && 'request' in pending
                        ? `${routes.login}?${new URLSearchParams({ returnUrl })}`
                        : routes.login
                );
            }
            // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            return Promise.resolve(routes.login);
        })();
        return redirect(buildUrlFromContext(loginPath, context), {
            headers: { 'Set-Cookie': await clearPasswordResetEmailCookie(context) },
        });
    } catch (error) {
        // Password reset may already have completed; render recovery.
        if (error instanceof CommerceContextError) throw commerceContextRecoveryResponse(error, context);
        logger.error('ResetPassword: failed', { error });
        const errorMessage = extractErrorMessage(error);
        const errorKey = getPasswordResetErrorMessageKey(errorMessage);
        return { error: t(errorKey) };
    }
}

export default function ResetPassword({ loaderData }: { loaderData: ResetPasswordLoaderData }): ReactElement {
    const { token, email } = loaderData;
    const actionData = useActionData<typeof action>();
    const { t } = useTranslation('resetPassword');

    return (
        <div
            data-section="auth"
            className="min-h-screen flex items-center justify-center bg-background py-12 section-container">
            <div className="max-w-md w-full space-y-8">
                <div>
                    <h2 className="mt-6 text-center text-3xl font-bold text-foreground">{t('title')}</h2>
                    <p className="mt-2 text-center text-sm text-muted-foreground">{t('enterNewPassword')}</p>
                </div>

                <Card className="p-8">
                    <ResetPasswordForm error={actionData?.error} token={token} email={email} />
                </Card>
            </div>
        </div>
    );
}
