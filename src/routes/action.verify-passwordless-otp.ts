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
import { completeRegisteredLogin } from '@/lib/api/auth/complete-registered-login.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import type { Route } from './+types/action.verify-passwordless-otp';
import { data } from 'react-router';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { calculateBasket, getBasketCurrency, mergeBasket } from '@/lib/api/basket.server';
import { captureGuestWishlistSnapshot, mergeWishlist } from '@/lib/api/wishlist.server';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { isTrackingConsentEnabled } from '@/middlewares/auth.utils';
import { trackingConsentToBoolean } from '@/types/tracking-consent';
import { createActionError } from '@/lib/action-error-helpers.server';
import { ErrorCode, type ActionError } from '@/lib/error-codes';
import { extractErrorMessage } from '@/lib/auth/error-handler';
import { getLogger } from '@/lib/logger.server';
import { getCustomerProfileForCheckout } from '@/lib/api/customer.server';
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import {
    canFinishWithTokens,
    finishOAuthWithTokens,
    readPendingOAuthRequest,
} from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

/** Response shape returned by the verify-passwordless-otp action. */
export type VerifyPasswordlessOtpResponse = {
    success: boolean;
    code?: string;
    error?: ActionError;
    message?: string;
    /** Set for an OAuth app request: where to send the shopper (the app's redirect URI with the sealed code). */
    redirectTo?: string;
    /** `'success'` when items merged with no failures, `'partial'` when some items failed, otherwise omitted. */
    wishlistMerge?: 'success' | 'partial';
};

/**
 * Server action to verify OTP code and authenticate the user
 * This is called when the user submits the OTP code from the modal
 */
export async function action({
    request,
    context,
}: Route.ActionArgs): Promise<ReturnType<typeof data<VerifyPasswordlessOtpResponse>>> {
    const logger = getLogger(context);

    try {
        const formData = await request.formData();
        const otpCode = formData.get('otpCode')?.toString();
        const email = formData.get('email')?.toString();
        const isRegistration = formData.get('isRegistration') === 'true';

        if (!otpCode) {
            return data(
                {
                    success: false,
                    error: createActionError({ code: ErrorCode.REQUIRED_FIELD, message: 'OTP code is required' }),
                },
                { status: 400 }
            );
        }

        if (!email) {
            return data(
                {
                    success: false,
                    error: createActionError({ code: ErrorCode.REQUIRED_FIELD, message: 'Email is required' }),
                },
                { status: 400 }
            );
        }

        const clients = createApiClients(context);

        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        // An OAuth app request: the shopper's web session, basket and wishlist stay as they are; the app gets a sealed code.
        const oauth = await readPendingOAuthRequest(context, formData.get('returnUrl')?.toString());
        if (oauth) {
            if ('rejection' in oauth || !canFinishWithTokens()) {
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.INVALID_INPUT,
                            message: 'This sign-in method is not available for apps',
                        }),
                    },
                    { status: 400 }
                );
            }
            const tokens = await clients.auth.passwordless.exchangeToken({
                pwdlessLoginToken: otpCode,
                loginId: email.trim(),
            });
            return data({
                success: true,
                message: 'Login successful',
                redirectTo: await finishOAuthWithTokens(context, oauth.request, tokens),
            });
        }
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

        const session = getAuth(context);

        // Snapshot the guest wishlist BEFORE the SLAS swap; the registered token can't authorize a read against the guest customerId.
        const guestWishlistSnapshot = await captureGuestWishlistSnapshot(context);

        let dnt: boolean | undefined;
        if (isTrackingConsentEnabled(context) && session.trackingConsent) {
            dnt = trackingConsentToBoolean(session.trackingConsent);
        }

        await completeRegisteredLogin(context, () =>
            clients.auth.passwordless.exchangeToken({
                pwdlessLoginToken: otpCode,
                loginId: email.trim(),
                ...(dnt !== undefined && { dnt }),
            })
        );

        // For registrations, mergeBasket is not needed — SLAS creates the account under the same
        // guest usid, so the basket is already owned by the new registered customer.
        let mergedBasket: Awaited<ReturnType<typeof mergeBasket>> | undefined;
        if (!isRegistration) {
            try {
                mergedBasket = await mergeBasket(context);
            } catch (error) {
                if (error instanceof CommerceContextError) throw error;
                logger.error('VerifyPasswordlessOtp: basket merge failed', { error });
            }

            if (mergedBasket) {
                updateBasketResource(context, mergedBasket);
            }
        }

        // mergeBasket already recalculates transferred baskets. Registration or
        // a missing transfer result still needs qualification of the current basket.
        try {
            const { current } = await getBasket(context);
            if (current?.basketId && current.basketId !== mergedBasket?.basketId) {
                const currency = getBasketCurrency(context, current);
                const recalculatedBasket = await calculateBasket(context, current.basketId, currency);
                updateBasketResource(context, recalculatedBasket);
                logger.info('VerifyPasswordlessOtp: basket recalculated after auth swap', {
                    basketId: recalculatedBasket.basketId,
                    itemCount: recalculatedBasket.productItems?.length ?? 0,
                    orderTotal: recalculatedBasket.orderTotal,
                });
            } else if (!current?.basketId) {
                logger.warn('VerifyPasswordlessOtp: no basket found after auth swap');
            }
        } catch (error) {
            logger.error('VerifyPasswordlessOtp: basket recalculation after authentication failed', { error });
        }

        // Guest may have entered a different email at contact-info before signing in.
        // transferBasket keeps the guest email; reconcile so the order shows the signed-in customer's email.
        try {
            const authSession = getAuth(context);
            const customerId = authSession.customerId;
            if (customerId) {
                const customerProfile = await getCustomerProfileForCheckout(context, customerId);
                const customerEmail =
                    customerProfile?.customer?.email ||
                    (customerProfile?.customer?.login?.includes('@') ? customerProfile.customer.login : undefined);
                const { current: currentBasket } = await getBasket(context);
                const basketEmail = currentBasket?.customerInfo?.email;
                const basketId = currentBasket?.basketId;
                if (
                    basketId &&
                    customerEmail &&
                    basketEmail &&
                    basketEmail.toLowerCase() !== customerEmail.toLowerCase()
                ) {
                    const { data: reconciledBasket } = await clients.shopperBasketsV2.updateCustomerForBasket({
                        params: { path: { basketId } },
                        body: { email: customerEmail },
                    });
                    updateBasketResource(context, reconciledBasket);
                }
            }
        } catch (error) {
            logger.error('VerifyPasswordlessOtp: basket email reconciliation failed', { error });
        }

        let wishlistMerge: 'success' | 'partial' | undefined;
        if (guestWishlistSnapshot) {
            try {
                const merge = await mergeWishlist(context, guestWishlistSnapshot);
                if (merge.merged > 0 || merge.failed > 0) {
                    wishlistMerge = merge.failed > 0 ? 'partial' : 'success';
                }
            } catch (error) {
                logger.error('VerifyPasswordlessOtp: wishlist merge failed', { error });
            }
        }

        logger.info('VerifyPasswordlessOtp: succeeded');
        return data({
            success: true,
            message: 'Login successful',
            ...(wishlistMerge ? { wishlistMerge } : {}),
        });
    } catch (error: unknown) {
        if (error instanceof CommerceContextError) {
            return data(
                {
                    ...error.change,
                    success: false,
                    code: error.code,
                    error: createActionError({ code: ErrorCode.OPERATION_FAILED, message: error.code }),
                },
                { status: error.status, headers: { 'Cache-Control': 'private, no-store' } }
            );
        }
        logger.error('VerifyPasswordlessOtp: failed', { error });
        const errorMessage = extractErrorMessage(error);
        return data(
            {
                success: false,
                error: createActionError({ code: ErrorCode.OPERATION_FAILED, message: errorMessage }),
            },
            { status: 500 }
        );
    }
}
