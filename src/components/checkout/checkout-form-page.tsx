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
import { getCheckoutDeliveryShipment, getActiveDeliveryShipments } from '@/lib/cart/shipments';
import {
    useCallback,
    useEffect,
    lazy,
    Suspense,
    use,
    useRef,
    useState,
    useSyncExternalStore,
    type FormEvent,
    type ReactElement,
} from 'react';
import { useNavigation } from 'react-router';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import { useAuthoritativeSlotStore } from '@/extensions/delivery-slots/lib/use-authoritative-slot-store';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import { useCheckoutContext } from '@/hooks/use-checkout';
import { useBasket, useBasketHydrated, useBasketUpdater } from '@/providers/basket';
import { useCheckoutActions, type PaymentSubmissionRef } from '@/hooks/use-checkout-actions';
import { normalizePlaceOrderResult } from '@/hooks/place-order-result';
import { resourceRoutes, routes, routeHref } from '@/route-paths';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Typography } from '@/components/typography';
import { useCustomerProfile } from '@/hooks/checkout/use-customer-profile';
import { useAuth } from '@/providers/auth';
import { bindAuthContext } from '@/lib/auth/context-binding';
import type { ShopperBasketsV2, ShopperProducts, ShopperPromotions } from '@/scapi';
import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { useSite, buildUrl } from '@salesforce/storefront-next-runtime/site-context';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useCurrentSiteAndLocaleRef } from '@/hooks/use-current-site-and-locale-ref';
import { createPaymentSchema, type PaymentData } from '@/lib/checkout/schemas';
import { useAnalytics } from '@/hooks/use-analytics';
import { scheduleIdleTick } from '@/hooks/use-deferred-render';
import { UITarget } from '@/targets/ui-target';
import { PaymentSubmissionRefProvider } from './payment-submission-context';
import { clearCheckoutCorrelationId, getOrCreateCheckoutCorrelationId } from '@/lib/checkout/correlation';
// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
const DeliverySlotMethodExpansion = lazy(
    () => import('@/extensions/delivery-slots/components/DeliverySlotMethodExpansion')
);
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
const CheckoutSlotAutoSync = lazy(() => import('@/extensions/delivery-slots/components/CheckoutSlotAutoSync'));

// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import type { AppConfig } from '@/types/config';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
const CheckoutStoreSlotCard = lazy(() => import('@/extensions/delivery-slots/components/CheckoutStoreSlotCard'));
// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
const DeliverySlotShippingSummary = lazy(
    () => import('@/extensions/delivery-slots/components/DeliverySlotShippingSummary')
);
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
import {
    readPreSelectedSlot,
    clearPreSelectedSlot,
    setPreConfirmedCache,
    getPreConfirmedCache,
    clearPreConfirmedCache,
} from '@/extensions/delivery-slots/lib/pre-selected-slot-cookie';
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
import { Spinner } from '@/components/spinner';
import { getCheckoutDisplayError, isUnauthorizedError } from './utils/checkout-display-error';
import { SessionExpiredBanner } from './components/session-expired-banner';
import {
    // @sfdc-extension-line SFDC_EXT_BOPIS
    CHECKOUT_STEPS,
    type CheckoutStep,
} from './utils/checkout-context-types';
import {
    hasValidShippingMethodForEveryShipment,
    getCommonDeliveryShippingMethods,
    // @sfdc-extension-line SFDC_EXT_BOPIS
    handlePickupContinueAction,
} from './utils/checkout-utils';
import { isAddressEmpty } from '@/lib/address/address-utils';
import { OrderSummaryMobileAccordion } from '@/components/order-summary/mobile-heading';
import { isOrderTotalEstimated } from '@/components/order-summary/mobile-heading-utils';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { filterDeliveryShippingMethods } from '@/extensions/bopis/lib/basket-utils';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import { isPickupShippingMethod } from '@/extensions/bopis/lib/pickup-shipping-method-utils';
import ContactInfo from './components/contact-info';
import Payment from './components/payment';
import ShippingAddress from './components/shipping-address';
import ShippingOptions from './components/shipping-options';

// Lazy load heavy components
/** @feature-stub Express checkout buttons - remove this import and its JSX below to strip the stub */
const ExpressPayments = lazy(() => import('./components/express-payments'));
// @sfdc-extension-line SFDC_EXT_BOPIS
const CheckoutPickupWithData = lazy(() => import('@/extensions/bopis/components/checkout/checkout-pickup-with-data'));
// @sfdc-extension-block-start SFDC_EXT_MULTISHIP
const ShippingMultiAddressWithData = lazy(
    () => import('@/extensions/multiship/components/checkout/shipping-multi-address-with-data')
);
const ShippingMultiOptions = lazy(() => import('@/extensions/multiship/components/checkout/shipping-multi-options'));
// @sfdc-extension-block-end SFDC_EXT_MULTISHIP
const RegisterCustomerSelection = lazy(() => import('./components/register-customer-selection'));
const MyCart = lazy(() => import('@/components/my-cart'));
const OrderSummary = lazy(() => import('@/components/order-summary'));

// Import skeleton components for accurate loading states
import {
    CheckoutSkeleton,
    ContactInfoSkeleton,
    ExpressPaymentsSkeleton,
    MyCartSkeleton,
    OrderSummarySkeleton,
    PaymentPlaceholder,
    PaymentSkeleton,
    // @sfdc-extension-line SFDC_EXT_BOPIS
    PickupSkeleton,
    ShippingAddressSkeleton,
    ShippingOptionsSkeleton,
} from './components/checkout-skeletons';

/**
 * Determines whether the user's current payment form selection differs from the payment
 * instrument already on the basket. When they differ, payment must be re-submitted before
 * place order so the basket reflects the user's actual choice (e.g. switching from a saved
 * card to a new card, or choosing a different saved card).
 */
function doesPaymentSelectionDiffer(
    paymentData: PaymentData,
    basket: ShopperBasketsV2.schemas['Basket'] | null | undefined
): boolean {
    const basketInstrument = basket?.paymentInstruments?.[0];
    if (!basketInstrument) return false;

    // User chose "enter a new card" - the basket's existing instrument (from a prior saved-card
    // auto-apply or a previous payment submit) is stale and must be replaced.
    if (!paymentData.useSavedPaymentMethod) {
        return true;
    }

    // User chose a saved card. The basket instrument doesn't store the customerPaymentInstrumentId
    // (v2 basket API limitation), so we can't reliably detect whether the user picked a different
    // saved card than what's already on the basket. Always re-submit to guarantee the correct card
    // is applied - the server action is idempotent (removes old instrument, adds the selected one).
    if (paymentData.useSavedPaymentMethod && paymentData.selectedSavedPaymentMethod) {
        return true;
    }

    return false;
}

// Reserves 119px of vertical space matching RegisterCustomerSelection's rendered label so
// its lazy chunk arriving during hydration does not shift adjacent checkout content.
export function RegisterCustomerFallback(): ReactElement {
    return (
        <div
            aria-hidden="true"
            data-testid="register-customer-fallback"
            className="min-h-[119px] w-full rounded-ui border border-input"
        />
    );
}

interface GuestAccountCreationProps {
    cart: ShopperBasketsV2.schemas['Basket'];
    customerProfile: ReturnType<typeof useCustomerProfile>;
    onSaved: (shouldCreate: boolean) => void;
    savePaymentToProfile?: boolean;
    showToast?: (message: string, type: 'success' | 'error', options?: { duration?: number }) => void;
    /** When true, hide create-account-at-place-order (e.g. shopper chose "Checkout as guest" on passwordless OTP modal). */
    hideCreateAccountOption?: boolean;
}

function GuestAccountCreation({
    cart: _cart,
    customerProfile,
    onSaved,
    savePaymentToProfile,
    showToast,
    hideCreateAccountOption = false,
}: GuestAccountCreationProps) {
    const auth = useAuth();
    const isRegisteredUser = Boolean(customerProfile?.customer?.customerId);

    // The ref preserves the state from when the component first rendered
    const enteredAsRegistered = useRef(auth?.userType === 'registered' || isRegisteredUser);

    if (enteredAsRegistered.current) {
        return null;
    }

    const justRegistered =
        typeof sessionStorage !== 'undefined' && sessionStorage.getItem('registeredViaCheckout') === 'true';

    // When email verification is disabled, registration is offered on the order confirmation page instead
    if (hideCreateAccountOption && !justRegistered) {
        return null;
    }

    const customerLookupResultStr =
        typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('customerLookupResult') : null;

    let customerLookupResult = null;
    try {
        customerLookupResult = customerLookupResultStr ? JSON.parse(customerLookupResultStr) : null;
    } catch {
        // Failed to parse customer lookup result
    }

    // Show for guest shoppers: lookup confirmed 'guest', lookup not yet performed, or just registered in this session.
    const shouldShow = justRegistered || !customerLookupResult || customerLookupResult?.recommendation === 'guest';

    if (!shouldShow) {
        return null;
    }

    return (
        <Suspense fallback={<RegisterCustomerFallback />}>
            <RegisterCustomerSelection
                onSaved={onSaved}
                savePaymentToProfile={savePaymentToProfile}
                showToast={showToast}
            />
        </Suspense>
    );
}

interface CheckoutFormPageProps {
    /**
     * Streamed rather than awaited by the loader (see `CheckoutPageData.shippingMethodsMap`) so
     * first paint does not block on the ECOM basket calculation.
     */
    shippingMethodsMapPromise?: Promise<Record<string, ShopperBasketsV2.schemas['ShippingMethodResult']>>;
    productMapPromise: Promise<Record<string, ShopperProducts.schemas['Product']>>;
    promotionsPromise?: Promise<Record<string, ShopperPromotions.schemas['Promotion']>>;
    showToast?: (message: string, type: 'success' | 'error', options?: { duration?: number }) => void;
    emailVerificationEnabled?: boolean;
}

/**
 * Resolves the streamed shipping-methods promise inside a Suspense boundary and hoists the map
 * into parent state via `onResolved`.
 */
function ShippingMethodsBridge({
    promise,
    onResolved,
}: {
    promise: Promise<Record<string, ShopperBasketsV2.schemas['ShippingMethodResult']>>;
    onResolved: (map: Record<string, ShopperBasketsV2.schemas['ShippingMethodResult']>) => void;
}) {
    const resolved = use(promise);
    useEffect(() => {
        onResolved(resolved);
    }, [resolved, onResolved]);
    return null;
}

/**
 * Wrapper component that resolves productMap and promotions Promises within Suspense boundary.
 */
function MyCartWithData({
    basket,
    productMapPromise,
    promotionsPromise,
}: {
    basket: ShopperBasketsV2.schemas['Basket'];
    productMapPromise: Promise<Record<string, ShopperProducts.schemas['Product']>>;
    promotionsPromise?: Promise<Record<string, ShopperPromotions.schemas['Promotion']>>;
}) {
    const productMap = use(productMapPromise);
    const promotions = promotionsPromise ? use(promotionsPromise) : undefined;

    return <MyCart basket={basket} productMap={productMap} promotions={promotions} />;
}

export default function CheckoutFormPage({
    shippingMethodsMapPromise,
    productMapPromise,
    promotionsPromise,
    showToast,
    emailVerificationEnabled,
}: CheckoutFormPageProps) {
    const auth = useAuth();
    const { t, i18n } = useTranslation('checkout');
    const { t: tErrors } = useTranslation('errors');
    const tAny = t as (key: string) => string;
    const {
        currency,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        site,
    } = useSite();
    const config = useConfig();
    const { siteRef, localeRef } = useCurrentSiteAndLocaleRef();

    // Streamed shipping-methods map hoisted from `ShippingMethodsBridge` once the loader promise
    // resolves. `undefined` means "not resolved yet" — different from `{}` which means "resolved,
    // no methods".
    const [resolvedShippingMethodsMap, setResolvedShippingMethodsMap] = useState<
        Record<string, ShopperBasketsV2.schemas['ShippingMethodResult']> | undefined
    >(undefined);
    const handleShippingMethodsResolved = useCallback(
        (map: Record<string, ShopperBasketsV2.schemas['ShippingMethodResult']>) => {
            setResolvedShippingMethodsMap(map);
        },
        []
    );

    const cart = useBasket();
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const authoritativeSlotStore = useAuthoritativeSlotStore();
    const updateBasket = useBasketUpdater();
    const basketHydrated = useBasketHydrated();
    const { step, STEPS, goToStep, pinToStep, editingStep, shipmentDistribution, exitEditMode } = useCheckoutContext();
    const customerProfile = useCustomerProfile();
    const isRegisteredUser = Boolean(customerProfile?.customer?.customerId);
    const registrationFetcher = useFetcher({ key: 'checkout-registration' });
    const isRegistrationInProgress = registrationFetcher.state !== 'idle';

    const paymentSubmissionRef = useRef<PaymentSubmissionRef['current']>({
        formDataGetter: null,
        billingAddressGetter: null,
        shouldPlaceOrderAfterPayment: false,
        options: null,
        setFormErrors: null,
        onPlaceOrder: null,
    });
    // Once Payment has mounted, keep it mounted even if pinToStep drops currentStep below
    // PAYMENT (e.g. undeliverable address). Unmounting would destroy RHF card state.
    const hasReachedPaymentRef = useRef(false);
    const otpFlowActiveRef = useRef(false);
    const noShippingMethodsRef = useRef(false);
    const [hideCreateAccountAfterSkippedPasswordlessOtp, setHideCreateAccountAfterSkippedPasswordlessOtp] =
        useState(false);

    // Checkout actions hook with all fetchers and submission handlers
    const {
        submitContactInfo,
        submitShippingAddress,
        submitShippingOptions,
        submitShippingOptionsForRecalculation,
        submitPayment,
        submitPlaceOrder,
        buildPlaceOrderFinalizeFormData,
        contactFetcher,
        shippingAddressFetcher,
        shippingOptionsFetcher,
        paymentFetcher,
        placeOrderFetcher,
        isSubmitting,
        handleCreateAccountPreferenceChange,
        shouldCreateAccount,
    } = useCheckoutActions({ paymentSubmissionRef, otpFlowActiveRef, noShippingMethodsRef });

    // Stale `registeredViaCheckout` / `shouldCreateAccount` session from a prior visit can leave
    // `shouldCreateAccount` true and hide the "Save payment" checkbox (see hidePaymentSaveCheckbox).
    // Established returning shoppers already have wallet data - clear those flags so the checkbox shows.
    // Uses a ref guard so the cleanup runs at most once per mount, avoiding mid-checkout resets when
    // customerProfile loads asynchronously or paymentInstruments array changes during basket updates.
    const sessionCleanupDoneRef = useRef(false);
    useEffect(() => {
        if (typeof sessionStorage === 'undefined' || sessionCleanupDoneRef.current) {
            return;
        }
        const hasSavedPaymentMethods = (customerProfile?.paymentInstruments?.length ?? 0) > 0;
        if (!isRegisteredUser || !hasSavedPaymentMethods) {
            return;
        }
        sessionStorage.removeItem('registeredViaCheckout');
        sessionStorage.removeItem('shouldCreateAccount');
        handleCreateAccountPreferenceChange(false);
        sessionCleanupDoneRef.current = true;
    }, [isRegisteredUser, customerProfile?.paymentInstruments?.length, handleCreateAccountPreferenceChange]);

    /**
     * Shopper closed passwordless OTP via "Checkout as guest" - do not verify OTP / sign in.
     * Unblock contact step and hide place-order create-account checkbox for this checkout session.
     */
    const handleRegisteredUserChoseGuest = useCallback(() => {
        setHideCreateAccountAfterSkippedPasswordlessOtp(true);
        otpFlowActiveRef.current = false;
        if (contactFetcher.state === 'idle' && contactFetcher.data?.success === true) {
            exitEditMode();
        }
    }, [contactFetcher.state, contactFetcher.data, exitEditMode]);

    /** After successful OTP verification at contact, restore create-account UI if still applicable */
    const handlePasswordlessOtpVerifiedAtContact = useCallback(() => {
        setHideCreateAccountAfterSkippedPasswordlessOtp(false);
    }, []);

    const showAddressAndOptionsState = { value: true };
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    showAddressAndOptionsState.value = shipmentDistribution.hasDeliveryItems;
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    const showAddressAndOptions = showAddressAndOptionsState.value;

    // Determine shipping methods: prefer action response over loader data (avoids flash when advancing to shipping step).
    // Loader data is a streamed promise now (see `shippingMethodsMapPromise`); read the resolved value out of state.
    const actionShippingMethods = shippingAddressFetcher.data?.data?.shippingMethodsMap as
        | Record<string, ShopperBasketsV2.schemas['ShippingMethodResult']>
        | undefined;
    // `undefined` while the loader promise is still in flight (first paint), otherwise the resolved map
    // (possibly `{}` when no methods came back). Callers that must distinguish "loading" from "empty"
    // check `shippingMethodsResolved` below.
    const shippingMethodsState: {
        value: Record<string, ShopperBasketsV2.schemas['ShippingMethodResult']> | undefined;
    } = {
        value:
            actionShippingMethods && Object.keys(actionShippingMethods).length > 0
                ? actionShippingMethods
                : resolvedShippingMethodsMap,
    };
    const shippingMethodsResolved =
        (actionShippingMethods && Object.keys(actionShippingMethods).length > 0) ||
        resolvedShippingMethodsMap !== undefined;

    // @sfdc-extension-block-start SFDC_EXT_MULTISHIP
    // @sfdc-extension-line SFDC_EXT_BOPIS
    const bopisIsDeliveryProductItem = shipmentDistribution.isDeliveryProductItem;
    const isDeliveryProductItem =
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        bopisIsDeliveryProductItem ||
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
        ((_item: ShopperBasketsV2.schemas['ProductItem']) => true);
    // @sfdc-extension-block-end SFDC_EXT_MULTISHIP

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    const flag = config.commerce.perCurrencyShippingMethodIds ?? false;
    const pickupCurrencies = flag ? site.supportedCurrencies : undefined;
    shippingMethodsState.value = shippingMethodsState.value
        ? filterDeliveryShippingMethods(shippingMethodsState.value, pickupCurrencies, cart?.shipments)
        : undefined;
    const hasPickupItems = shipmentDistribution.hasPickupItems;
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Hide all slot-tier methods (c_supportsDeliverySlots=true) and BOPIS pickup methods from
    // the radio list whenever delivery slots are enabled. Tier methods (standard, premium, collect)
    // are hidden entry points selected automatically by the slot WorkType via delivery-slot-confirm.
    // In store mode this also removes them because CheckoutStoreSlotCard is the unified entry point.
    if ((config as AppConfig).deliverySlots?.enabled && shippingMethodsState.value) {
        shippingMethodsState.value = Object.fromEntries(
            Object.entries(shippingMethodsState.value).map(([shipmentId, result]) => [
                shipmentId,
                {
                    ...result,
                    applicableShippingMethods: (result.applicableShippingMethods ?? []).filter(
                        (m) => !(m as Record<string, unknown>).c_supportsDeliverySlots && !isPickupShippingMethod(m)
                    ),
                },
            ])
        );
    }
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    const shippingMethodsMap = shippingMethodsState.value;

    // Keep ref in sync so useCheckoutActions can block advance before rendering the next step.
    // Only reflect "no methods" after the promise has actually resolved — while pending, treat as
    // "not yet known" and leave the ref at its default `false` so the advance guard doesn't fire
    // pre-resolve. useCheckoutActions consults this ref inside the SHIPPING_ADDRESS submit-completes
    // effect, which by construction runs after the action response has landed and the map is known.
    noShippingMethodsRef.current =
        showAddressAndOptions && shippingMethodsResolved && !hasValidShippingMethodForEveryShipment(shippingMethodsMap);

    // @sfdc-extension-block-start SFDC_EXT_MULTISHIP
    const enableMultiAddress = shipmentDistribution.enableMultiAddress;
    const hasMultipleDeliveryAddresses = shipmentDistribution.hasMultipleDeliveryAddresses;
    const deliveryShipments = shipmentDistribution.deliveryShipments;
    // this tracks if the user pressed the multi address mode toggle button
    const [selectedMultiAddressMode, setSelectedMultiAddressMode] = useState(hasMultipleDeliveryAddresses);
    const handleToggleShippingAddressMode = () => {
        setSelectedMultiAddressMode((prev) => !prev);
    };
    // @sfdc-extension-block-end SFDC_EXT_MULTISHIP

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    const { t: tBopis } = useTranslation('extBopis');
    const { label: pickupProceedButtonLabel, onClick: onPickupContinueClick } = handlePickupContinueAction(
        hasPickupItems,
        showAddressAndOptions,
        goToStep,
        STEPS,
        tBopis as (key: string) => string
    );
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    const analytics = useAnalytics();
    const { state: navigationState } = useNavigation();
    const analyticsRef = useRef(analytics);
    analyticsRef.current = analytics;
    const cartRef = useRef(cart);
    cartRef.current = cart;
    const hasTrackedCheckoutStartRef = useRef(false);
    const previousStepRef = useRef<CheckoutStep | null>(null);
    // Compare data, not basket identity: equivalent store snapshots must not starve idle work.
    const cartKey = JSON.stringify(cart);
    const currentStep = editingStep ?? step;
    const stepName = Object.keys(STEPS).find((key) => STEPS[key as keyof typeof STEPS] === currentStep) || '';
    const { consentKey } = analytics;

    useEffect(() => {
        const currentCart = cartRef.current;
        if (
            navigationState !== 'idle' ||
            !basketHydrated ||
            !currentCart?.basketId ||
            !currentCart.productItems?.length
        ) {
            return;
        }
        if (hasTrackedCheckoutStartRef.current && previousStepRef.current === currentStep) {
            return;
        }
        const controller = new AbortController();
        const { trackCheckoutStart, trackCheckoutStep } = analyticsRef.current;
        const cancelIdle = scheduleIdleTick(
            () => {
                // A skipped/aborted attempt is not a handoff. Recover only the current step.
                if (!hasTrackedCheckoutStartRef.current) {
                    void trackCheckoutStart({ basket: currentCart }, controller.signal)
                        .then((handedOff) => {
                            if (handedOff) hasTrackedCheckoutStartRef.current = true;
                        })
                        .catch(() => undefined);
                }
                if (previousStepRef.current !== currentStep) {
                    void trackCheckoutStep(
                        { stepName, stepNumber: currentStep, basket: currentCart },
                        controller.signal
                    )
                        .then((handedOff) => {
                            if (handedOff) previousStepRef.current = currentStep;
                        })
                        .catch(() => undefined);
                }
            },
            { idleTimeout: 2000, fallbackTimeout: 0 }
        );
        return () => {
            cancelIdle();
            controller.abort();
        };
    }, [basketHydrated, cartKey, currentStep, stepName, consentKey, navigationState]);

    const isPlacingOrder = placeOrderFetcher.state === 'submitting';
    const [isPlaceOrderPending, setIsPlaceOrderPending] = useState(false);
    // Synchronous in-flight guard. `isPlaceOrderPending` is React state, so two clicks
    // within the same paint both see the old `false` value and both run the handler.
    // Basket-consumption semantics in SCAPI usually short-circuit the second createOrder,
    // but relying on that is fragile (race window, future extensions that don't follow
    // the basket-bound pattern). Cheaper to bail synchronously here.
    const placeOrderInFlightRef = useRef(false);
    const [shippingMethodValidationError, setShippingMethodValidationError] = useState<string | null>(null);

    // Form submission handlers - delegated to checkout actions hook
    const handleContactSubmit = submitContactInfo;
    const handleShippingAddressSubmit = submitShippingAddress;
    const handleShippingOptionsSubmit = (formData: FormData) => {
        setShippingMethodValidationError(null);
        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        window.dispatchEvent(
            new CustomEvent('sfcc:shipping-method-change', { detail: { methodId: formData.get('shippingMethodId') } })
        );
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        // When a slot is confirmed and the gateway radio is still checked, replace the gateway
        // method with the slot's tier method so the basket price updates on Continue to Payment.
        if (deliverySlotConfirmed && checkedMethodId.startsWith('home-delivery-slots')) {
            const pre = readPreSelectedSlot();
            if (pre?.methodId) {
                // Inline checkout booking: cookies present — submit the tier method directly.
                formData.set('shippingMethodId', pre.methodId);
            } else {
                // Cart→checkout pre-booked: cookies cleared by pre-select effect;
                // basket already has the tier method from that effect's delivery-slot-confirm call.
                goToStep(STEPS.PAYMENT);
                return;
            }
        }
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
        submitShippingOptions(formData);
    };
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    const handleShippingOptionsAutoSubmit = (formData: FormData) => {
        window.dispatchEvent(
            new CustomEvent('sfcc:shipping-method-change', { detail: { methodId: formData.get('shippingMethodId') } })
        );
        submitShippingOptionsForRecalculation(formData);
    };
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    const handlePaymentSubmit = submitPayment;

    const handlePlaceOrderSubmit = (e: FormEvent<HTMLFormElement>): void => {
        e.preventDefault();
        void handlePlaceOrderSubmitAsync(e);
    };

    // Separated to allow async operations (delivery slot lock) shared across both payment paths.
    const handlePlaceOrderSubmitAsync = async (_e: FormEvent<HTMLFormElement>) => {
        // Synchronous double-submit guard: the React-state pending flag updates on the
        // next render, so two clicks in the same paint would both pass it. The ref bails
        // the second click before any work starts.
        if (placeOrderInFlightRef.current) {
            return;
        }

        // Block submission while a non-payment section is being edited. The Place Order button
        // is hidden via the render condition, but this guard handles edge cases (e.g. mobile
        // fixed bar overlap, stale UI state, or buttons without explicit type="button").
        if (editingStep !== null && editingStep !== STEPS.PAYMENT) {
            return;
        }

        // Validate that all non-empty shipments have a shipping method selected.
        // Without this, the request goes through payment sync -> server place-order round-trip
        // before the user sees the error, making the UI appear stuck.
        if (cart?.shipments && cart?.productItems) {
            const shipmentItemCounts = new Map<string, number>();
            for (const item of cart.productItems) {
                if (item.shipmentId) {
                    shipmentItemCounts.set(item.shipmentId, (shipmentItemCounts.get(item.shipmentId) || 0) + 1);
                }
            }
            const missingShippingMethod = cart.shipments.some(
                (shipment) =>
                    shipment.shipmentId &&
                    (shipmentItemCounts.get(shipment.shipmentId) || 0) > 0 &&
                    !shipment.shippingMethod
            );
            if (missingShippingMethod) {
                setShippingMethodValidationError(tErrors('checkout.shippingMethodRequired'));
                goToStep(STEPS.SHIPPING_OPTIONS);
                return;
            }
        }

        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        // Lock the delivery slot hold (None → Scheduled) before EITHER payment path.
        // Must run here — not inside the onPlaceOrder branch — so the default
        // submitPlaceOrder() path also confirms the slot.
        const deliverySlotId = heldDeliverySlotSaIdRef.current;
        if (deliverySlotId) {
            const correlationId = getOrCreateCheckoutCorrelationId();
            const lockResp = await fetch('/resource/delivery-slot-lock', {
                method: 'POST',
                headers: { 'x-correlation-id': correlationId, 'Content-Type': 'application/json' },
                body: JSON.stringify({ serviceAppointmentId: deliverySlotId }),
            });
            if (!lockResp.ok) {
                // Slot expired or taken — go back to shipping step to re-select.
                goToStep(STEPS.SHIPPING_OPTIONS);
                return;
            }
            // Lock succeeded — slot is now Scheduled; picker should not cancel it on unmount.
            checkoutOwnedSlotRef.current = true; // lock is done, SA is confirmed on the order
        }
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

        // Payment-extension delegation. The storefront owns the surrounding
        // sequence (prepare -> extension's onPlaceOrder -> finalize) so the
        // extension only does payment work. See `PaymentSubmissionRef.onPlaceOrder`.
        const onPlaceOrder = paymentSubmissionRef.current.onPlaceOrder;
        if (onPlaceOrder) {
            placeOrderInFlightRef.current = true;
            setIsPlaceOrderPending(true);
            // Checkout correlation id - shared across the cart-to-confirmation journey so log
            // lines from any checkout-flow request can be stitched together. Sent on the
            // standard `x-correlation-id` header that the storefront's correlationMiddleware
            // already consumes, so the logger picks it up automatically with no per-route
            // plumbing. Extensions can echo the same header on their own routes.
            const correlationId = getOrCreateCheckoutCorrelationId();
            const correlationHeaders = { 'x-correlation-id': correlationId };
            void (async () => {
                let orderNo: string | null = null;
                const recoverAfterFailure = async (opts: {
                    clearPrimaryPaymentInstrument: boolean;
                    paymentMethodId?: string;
                }) => {
                    try {
                        const recoverResponse = await fetch(
                            bindAuthContext(resourceRoutes.placeOrderRecover, auth?.authContextVersion),
                            {
                                method: 'POST',
                                headers: { ...correlationHeaders, 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    clearPrimaryPaymentInstrument: opts.clearPrimaryPaymentInstrument,
                                    ...(opts.clearPrimaryPaymentInstrument && opts.paymentMethodId
                                        ? { paymentMethodId: opts.paymentMethodId }
                                        : {}),
                                }),
                            }
                        );
                        if (recoverResponse.ok) {
                            const recoverBody = (await recoverResponse.json()) as {
                                basket?: ShopperBasketsV2.schemas['Basket'];
                            };
                            if (recoverBody.basket) {
                                updateBasket(recoverBody.basket);
                            }
                        } else {
                            // Recover was rejected. Leave the in-memory basket as it is.
                            // oxlint-disable-next-line no-console
                            console.error('[Checkout] place-order-recover rejected', {
                                correlationId,
                                status: recoverResponse.status,
                            });
                        }
                    } catch (recoverError) {
                        // oxlint-disable-next-line no-console
                        console.error('[Checkout] place-order-recover failed', {
                            correlationId,
                            error: recoverError,
                        });
                    }
                };
                try {
                    // 0. Persist billing address from the extension's getter, if any.
                    //    Sheet flows do not call submit-payment, so basket.billingAddress
                    //    would otherwise still hold the shipping-step default.
                    const billing = paymentSubmissionRef.current.billingAddressGetter?.();
                    if (billing) {
                        const billingResp = await fetch(
                            bindAuthContext(resourceRoutes.updateBasketBillingAddress, auth?.authContextVersion),
                            {
                                method: 'POST',
                                headers: { ...correlationHeaders, 'Content-Type': 'application/json' },
                                body: JSON.stringify(billing),
                            }
                        );
                        if (!billingResp.ok) {
                            // Fail-closed: if we cannot persist billing, do not delegate
                            // to the extension with stale billing on the basket.
                            // oxlint-disable-next-line no-console
                            console.error('[Checkout] failed to persist billing before onPlaceOrder', {
                                correlationId,
                                status: billingResp.status,
                            });
                            placeOrderInFlightRef.current = false;
                            setIsPlaceOrderPending(false);
                            showToast?.(tErrors('checkout.placeOrderFailed'), 'error');
                            return;
                        }
                    }

                    // 1. Prepare: validate basket, resolve multiship shipments, recalculate.
                    const prepareResponse = await fetch(
                        bindAuthContext(resourceRoutes.placeOrderPrepare, auth?.authContextVersion),
                        {
                            method: 'POST',
                            headers: correlationHeaders,
                        }
                    );
                    if (!prepareResponse.ok) {
                        const prepareBody = await prepareResponse.json().catch(() => ({}));
                        // oxlint-disable-next-line no-console
                        console.error('[Checkout] place-order-prepare rejected the basket', {
                            correlationId,
                            status: prepareResponse.status,
                            body: prepareBody,
                        });
                        placeOrderInFlightRef.current = false;
                        setIsPlaceOrderPending(false);
                        showToast?.(tErrors('checkout.placeOrderFailed'), 'error');
                        return;
                    }

                    // 2. Extension owns createOrder + PSP confirm.
                    // The extension also owns its own latency bound; see PaymentSubmissionRef.onPlaceOrder.
                    const placeOrderResult = normalizePlaceOrderResult(await onPlaceOrder());
                    if (!placeOrderResult.ok) {
                        // Reload the reopened basket. Clear the failed primary only when
                        // this was a payment decline and reopen did not fail.
                        // Omitted basketRecovered means reopen succeeded — still clear on payment.
                        await recoverAfterFailure({
                            clearPrimaryPaymentInstrument:
                                placeOrderResult.reason === 'payment' && placeOrderResult.basketRecovered !== false,
                            paymentMethodId: placeOrderResult.paymentMethodId,
                        });
                        placeOrderInFlightRef.current = false;
                        setIsPlaceOrderPending(false);
                        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
                        if (deliverySlotId)
                            navigator.sendBeacon(
                                '/resource/delivery-slot-cancel',
                                JSON.stringify({ serviceAppointmentId: deliverySlotId })
                            );
                        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
                        return;
                    }
                    orderNo = placeOrderResult.orderNo;

                    // 3. Finalize: profile saves + basket teardown + confirmation URL.
                    const finalizeFormData = buildPlaceOrderFinalizeFormData();
                    finalizeFormData.set('orderNo', orderNo);
                    const finalizeResponse = await fetch(
                        bindAuthContext(resourceRoutes.placeOrderFinalize, auth?.authContextVersion),
                        {
                            method: 'POST',
                            headers: correlationHeaders,
                            body: finalizeFormData,
                        }
                    );
                    const rawBody = await finalizeResponse.text();
                    let body: { success?: boolean; redirectUrl?: string } = {};
                    let parseError: unknown;
                    try {
                        body = rawBody ? JSON.parse(rawBody) : {};
                    } catch (error) {
                        parseError = error;
                    }
                    if (body.redirectUrl) {
                        // The server returned a redirect URL. Two sub-cases:
                        //   - Success: navigate to confirmation as normal.
                        //   - !success: the server tore the basket down (e.g. getOrder
                        //     failed after retry, but the order itself was already created
                        //     by onPlaceOrder). Still navigate, since the order is real -
                        //     out-of-band reconciliation handles any missed profile saves.
                        // Intentionally leave placeOrderInFlightRef set: navigation is in
                        // progress; clearing it would re-enable the button mid-redirect.
                        if (!finalizeResponse.ok || !body.success) {
                            // oxlint-disable-next-line no-console
                            console.error(
                                '[Checkout] place-order-finalize failed with order created; navigating to confirmation for reconciliation',
                                { correlationId, orderNo, status: finalizeResponse.status, rawBody, parseError }
                            );
                        }
                        clearCheckoutCorrelationId();
                        window.location.href = body.redirectUrl;
                    } else {
                        // oxlint-disable-next-line no-console
                        console.error(
                            '[Checkout] place-order-finalize returned non-success; order may need manual reconciliation',
                            { correlationId, orderNo, status: finalizeResponse.status, rawBody, parseError }
                        );
                        placeOrderInFlightRef.current = false;
                        setIsPlaceOrderPending(false);
                        showToast?.(tErrors('checkout.placeOrderFailed'), 'error');
                    }
                } catch (error) {
                    // oxlint-disable-next-line no-console
                    console.error('[Checkout] place-order delegation failed', { correlationId, orderNo, error });
                    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
                    if (!orderNo && deliverySlotId)
                        navigator.sendBeacon(
                            '/resource/delivery-slot-cancel',
                            JSON.stringify({ serviceAppointmentId: deliverySlotId })
                        );
                    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
                    if (orderNo) {
                        // Network drop / browser timeout on the finalize fetch, but
                        // onPlaceOrder already created the order. Build a site-prefixed
                        // confirmation URL on the client and hard-navigate; the
                        // confirmation loader's idempotent destroyBasket clears the
                        // cookie. Out-of-band reconciliation handles missed profile saves.
                        const confirmationUrl = buildUrl({
                            to: routeHref(routes.orderConfirmation, { orderNo }),
                            urlConfig: config.url,
                            params: { siteId: siteRef, localeId: localeRef },
                        });
                        clearCheckoutCorrelationId();
                        window.location.href = confirmationUrl;
                        return;
                    }
                    // onPlaceOrder threw before producing an orderNo — reload keep PI.
                    await recoverAfterFailure({ clearPrimaryPaymentInstrument: false });
                    placeOrderInFlightRef.current = false;
                    setIsPlaceOrderPending(false);
                    showToast?.(tErrors('checkout.placeOrderFailed'), 'error');
                }
            })();
            return;
        }

        const paymentData = paymentSubmissionRef.current.formDataGetter?.();
        const basketAlreadyHasPayment = Boolean(cart?.paymentInstruments?.[0]);

        // Payment must be submitted before place order when the basket has no instrument, or
        // when the user's current selection differs from what's on the basket (e.g. returning
        // shopper switched from saved card to "enter new card").
        const needsPaymentSync =
            paymentData && (!basketAlreadyHasPayment || doesPaymentSelectionDiffer(paymentData, cart));

        if (needsPaymentSync) {
            // Validate client-side before submitting so the user sees inline errors.
            // Runs for new card entry (card fields) and for different billing address (billing fields).
            if (!paymentData.useSavedPaymentMethod || paymentData.useDifferentBilling) {
                const schema = createPaymentSchema(t);
                const result = schema.safeParse(paymentData);
                if (!result.success) {
                    const { setFormErrors } = paymentSubmissionRef.current;
                    if (setFormErrors) {
                        const fieldErrors: Record<string, { type: string; message: string }> = {};
                        for (const issue of result.error.issues) {
                            const field = issue.path[0]?.toString();
                            if (field && !fieldErrors[field]) {
                                fieldErrors[field] = { type: 'validation', message: issue.message };
                            }
                        }
                        setFormErrors(fieldErrors);
                    }
                    goToStep(STEPS.PAYMENT);
                    return;
                }
            }

            placeOrderInFlightRef.current = true;
            setIsPlaceOrderPending(true);
            paymentSubmissionRef.current.shouldPlaceOrderAfterPayment = true;
            paymentSubmissionRef.current.options = {
                savePaymentToProfile: paymentData.savePaymentToProfile ?? false,
                useDifferentBilling: paymentData.useDifferentBilling,
            };
            submitPayment(paymentData);
        } else {
            placeOrderInFlightRef.current = true;
            setIsPlaceOrderPending(true);
            paymentSubmissionRef.current.shouldPlaceOrderAfterPayment = false;
            paymentSubmissionRef.current.options = paymentData
                ? {
                      savePaymentToProfile: paymentData.savePaymentToProfile ?? false,
                      useDifferentBilling: paymentData.useDifferentBilling,
                  }
                : null;
            submitPlaceOrder();
        }
    };

    // Step state logic - centralized in container for single page layout
    // For single page layout: show all steps, current step is editable, completed steps show summary
    const contactInfoState = {
        isCompleted: step > STEPS.CONTACT_INFO,
        isEditing: step === STEPS.CONTACT_INFO || editingStep === STEPS.CONTACT_INFO,
        onEdit: () => goToStep(STEPS.CONTACT_INFO),
    };

    const shippingAddressState = {
        isCompleted: step > STEPS.SHIPPING_ADDRESS,
        isEditing: step === STEPS.SHIPPING_ADDRESS || editingStep === STEPS.SHIPPING_ADDRESS,
        onEdit: () => {
            goToStep(STEPS.SHIPPING_ADDRESS);
        },
    };

    const shippingOptionsState = {
        isCompleted: step > STEPS.SHIPPING_OPTIONS,
        isEditing: step === STEPS.SHIPPING_OPTIONS || editingStep === STEPS.SHIPPING_OPTIONS,
        onEdit: () => goToStep(STEPS.SHIPPING_OPTIONS),
    };

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Gate: blocked when a home-delivery tier is selected but no slot confirmed.
    // The expansion dispatches sfcc:delivery-slot-state to drive deliverySlotConfirmed.
    // Using event + useState avoids triggering Suspense boundaries (no loader revalidation).
    // heldDeliverySlotSaIdRef captures the held SA ID from the same event so place-order
    // can lock the slot without reading stale cart data (revalidation is suppressed).
    const [deliverySlotConfirmed, setDeliverySlotConfirmed] = useState(false);
    const heldDeliverySlotSaIdRef = useRef<string | undefined>(undefined);
    // Set to true once heldDeliverySlotSaIdRef is populated so DeliverySlotPicker's
    // unmount cleanup (sendBeacon) is suppressed when the shipping step collapses.
    const checkoutOwnedSlotRef = useRef<boolean>(false);
    useEffect(() => {
        const h = (e: Event) => {
            const detail = (e as CustomEvent<{ required: boolean; serviceAppointmentId?: string }>).detail;
            const required = detail?.required ?? true;
            setDeliverySlotConfirmed(!required);
            if (!required && detail?.serviceAppointmentId !== undefined) {
                // Slot confirmed — capture SA ID and suppress picker's unmount cancel.
                heldDeliverySlotSaIdRef.current = detail.serviceAppointmentId || undefined;
                checkoutOwnedSlotRef.current = !!detail.serviceAppointmentId;
            } else if (required) {
                // Slot expired or invalidated — clear both so a fresh selection is required.
                heldDeliverySlotSaIdRef.current = undefined;
                checkoutOwnedSlotRef.current = false;
            }
        };
        window.addEventListener('sfcc:delivery-slot-state', h);
        return () => window.removeEventListener('sfcc:delivery-slot-state', h);
    }, []);
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Store mode: pin checkout to SHIPPING_OPTIONS until a slot is confirmed.
    // Without this, computeStepFromBasket jumps straight to PAYMENT when the basket already
    // has an address + shipping method, collapsing the slot card above the payment form.
    useEffect(() => {
        if (!deliverySlotsEnabled || deliverySlotsMode !== 'store') return;
        if (deliverySlotConfirmed) return;
        if (step <= STEPS.SHIPPING_OPTIONS) return;
        goToStep(STEPS.SHIPPING_OPTIONS);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deliverySlotConfirmed, step]);
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Pre-fill: when a slot was booked pre-checkout (DeliverySlotSheet), auto-confirm it once
    // the basket is available at the SHIPPING_OPTIONS step so Continue is unblocked without
    // re-selection. Deps include cart?.basketId so the effect retries when the basket resolves
    // (guarded by preSelectFiredRef so it fires at most once).
    const preSelectShipmentId = cart?.shipments?.[0]?.shipmentId;
    const preSelectFiredRef = useRef(false);
    const preSelectRequestRef = useRef<{
        cache: ReturnType<typeof getPreConfirmedCache>;
        slotId: string;
        basketId: string;
        shipmentId: string;
        status: 'pending' | 'success';
    } | null>(null);
    const preSelectScopeRef = useRef({
        basketId: cart?.basketId,
        shipmentId: preSelectShipmentId,
        storeId: authoritativeSlotStore,
    });
    preSelectScopeRef.current = {
        basketId: cart?.basketId,
        shipmentId: preSelectShipmentId,
        storeId: authoritativeSlotStore,
    };
    useEffect(
        () => () => {
            preSelectRequestRef.current = null;
        },
        [cart?.basketId, preSelectShipmentId]
    );
    useEffect(() => {
        if ((config as AppConfig).deliverySlots?.mode !== 'store') return;
        try {
            const current = readPreSelectedSlot() ?? getPreConfirmedCache();
            if (!current) return;
            if (!authoritativeSlotStore || !current.storeId || current.storeId !== authoritativeSlotStore) {
                preSelectFiredRef.current = false;
                window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
            }
        } catch {
            preSelectFiredRef.current = false;
            window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
        }
    }, [authoritativeSlotStore, config]);
    useEffect(() => {
        if (preSelectFiredRef.current) return;
        let preSelected: ReturnType<typeof readPreSelectedSlot>;
        try {
            preSelected = readPreSelectedSlot();
        } catch {
            return;
        }
        const currentRequest = preSelectRequestRef.current;
        if (
            currentRequest &&
            (!preSelected || preSelected.slotId === currentRequest.slotId) &&
            currentRequest.cache === getPreConfirmedCache() &&
            currentRequest.basketId === cart?.basketId &&
            currentRequest.shipmentId === preSelectShipmentId
        ) {
            if (
                currentRequest.status === 'success' &&
                authoritativeSlotStore &&
                currentRequest.cache?.storeId === authoritativeSlotStore
            ) {
                preSelectFiredRef.current = true;
                window.dispatchEvent(
                    new CustomEvent('sfcc:delivery-slot-state', {
                        detail: { required: false, serviceAppointmentId: currentRequest.slotId },
                    })
                );
            }
            return;
        }
        // Wait for the basket to be available — basketId is required by the action.
        if (!cart?.basketId || !cart?.shipments?.[0]?.shipmentId) return;
        if (!preSelected) return;
        if (
            (config as AppConfig).deliverySlots?.mode === 'store' &&
            (!authoritativeSlotStore || !preSelected.storeId || preSelected.storeId !== authoritativeSlotStore)
        )
            return;
        preSelectFiredRef.current = true;
        // Persist slot data in module-level cache before clearing cookies so components
        // that render after the clear (DeliverySlotMethodExpansion) can still read it.
        const ownedCache = {
            window: preSelected.window,
            storeId: preSelected.storeId,
            storeName: preSelected.storeName,
            mode: preSelected.mode,
            timezone: preSelected.timezone,
        };
        setPreConfirmedCache(ownedCache);
        const request = {
            cache: ownedCache,
            slotId: preSelected.slotId,
            basketId: cart.basketId,
            shipmentId: cart.shipments[0].shipmentId,
            status: 'pending' as 'pending' | 'success',
        };
        preSelectRequestRef.current = request;
        const ownsCurrentBooking = () => {
            if (preSelectRequestRef.current !== request || getPreConfirmedCache() !== ownedCache) return false;
            const scope = preSelectScopeRef.current;
            if (scope.basketId !== request.basketId || scope.shipmentId !== request.shipmentId) return false;
            try {
                const liveSlot = readPreSelectedSlot();
                return !liveSlot || liveSlot.slotId === request.slotId;
            } catch {
                return false;
            }
        };
        clearPreSelectedSlot();
        // Dispatch optimistically so the slot card transitions to summary immediately
        // rather than waiting for the network round-trip to delivery-slot-confirm.
        window.dispatchEvent(
            new CustomEvent('sfcc:delivery-slot-state', {
                detail: { required: false, serviceAppointmentId: preSelected.slotId },
            })
        );
        void fetch('/action/delivery-slot-confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                basketId: cart.basketId,
                shipmentId: cart.shipments[0].shipmentId,
                deliverySlotId: preSelected.slotId,
                deliveryWindow: preSelected.window,
                shippingMethodId: preSelected.methodId,
                ...(preSelected.storeName ? { storeName: preSelected.storeName } : {}),
                ...(preSelected.mode ? { deliveryMode: preSelected.mode } : {}),
                ...(preSelected.timezone ? { deliveryTimezone: preSelected.timezone } : {}),
            }),
        })
            .then((r) => {
                if (!ownsCurrentBooking()) return;
                if (r.ok) {
                    request.status = 'success';
                    if (!preSelectFiredRef.current && preSelectScopeRef.current.storeId === ownedCache.storeId) {
                        preSelectFiredRef.current = true;
                        window.dispatchEvent(
                            new CustomEvent('sfcc:delivery-slot-state', {
                                detail: { required: false, serviceAppointmentId: request.slotId },
                            })
                        );
                    }
                    // Address mode: auto-select the gateway radio so DeliverySlotMethodExpansion
                    // renders and shows the pre-confirmed slot state without user interaction.
                    const gatewayInput = document.querySelector<HTMLInputElement>(
                        'input[name="shippingMethodId"][value^="home-delivery-slots"]'
                    );
                    if (gatewayInput) {
                        gatewayInput.checked = true;
                        document.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                } else {
                    // Confirm failed — clear the cache and revert so shopper can re-select.
                    clearPreConfirmedCache();
                    window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
                }
            })
            .catch(() => {
                if (!ownsCurrentBooking()) return;
                clearPreConfirmedCache();
                window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cart?.basketId, preSelectShipmentId, authoritativeSlotStore]);
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    const domShippingMethodId = useSyncExternalStore(
        (cb) => {
            document.addEventListener('click', cb);
            document.addEventListener('change', cb);
            return () => {
                document.removeEventListener('click', cb);
                document.removeEventListener('change', cb);
            };
        },
        () => {
            const r = document.querySelector<HTMLInputElement>('input[name="shippingMethodId"]:checked');
            return r?.value ?? '';
        },
        () => ''
    );
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    const basketShipmentMethodId = cart?.shipments?.[0]?.shippingMethod?.id ?? '';
    const checkedMethodId = domShippingMethodId || basketShipmentMethodId;
    // home-delivery-slots-* is the visible gateway method; standard/premium are the hidden tier methods
    // kept as a fallback for environments that have not yet imported the gateway method.
    const isHomeDeliverySelected =
        checkedMethodId.startsWith('home-delivery-standard') ||
        checkedMethodId.startsWith('home-delivery-premium') ||
        checkedMethodId.startsWith('home-delivery-slots');
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    // Reset confirmed state via effect (not render body) to avoid React rules violation.
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    useEffect(() => {
        if (!isHomeDeliverySelected) setDeliverySlotConfirmed(false);
    }, [isHomeDeliverySelected]);
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const deliverySlotsEnabled = (config as AppConfig).deliverySlots?.enabled ?? false;
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const deliverySlotsMode = (config as AppConfig).deliverySlots?.mode ?? 'address';
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    const deliverySlotBlocksContinue =
        (isHomeDeliverySelected && !deliverySlotConfirmed) ||
        (deliverySlotsEnabled && deliverySlotsMode === 'store' && !deliverySlotConfirmed);
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    // ── Auto-resolve boutique + slot coverage validation (lazy side-effect component) ──────────
    // Extracted to avoid pulling store-locator.tsx into the checkout chunk at load time.

    // Block payment if an occupied delivery shipment still needs an address or if the entered
    // address has no valid delivery methods. A stale method can otherwise advance the step on reload.
    //
    // Also block while the streamed shipping-methods map is still pending (`!shippingMethodsResolved`)
    // whenever an address is present. With prefill streamed, a returning customer with a complete
    // saved profile computes to PLACE_ORDER on the post-prefill paint before the methods map lands;
    // if that saved address turns out to be undeliverable, the reload-pin below would bounce them
    // back to Shipping Address — a visible PLACE_ORDER → Shipping Address flash. Gating the section
    // on resolution holds Place Order/Payment until methods confirm, so the shopper only ever sees
    // the correct step.
    const hasShippingAddress = cart?.shipments?.some((shipment) => !isAddressEmpty(shipment.shippingAddress));
    const shippingBlocked =
        showAddressAndOptions &&
        (shipmentDistribution.hasUnaddressedDeliveryItems ||
            (!!hasShippingAddress && (!shippingMethodsResolved || noShippingMethodsRef.current)));

    // Latch Payment mount: guests defer until PAYMENT (TBT win); registered users keep early
    // Change access; once mounted, never unmount when pinToStep moves step backwards.
    const shouldMountPayment =
        isRegisteredUser || step >= STEPS.PAYMENT || editingStep === STEPS.PAYMENT || hasReachedPaymentRef.current;
    if (shouldMountPayment) {
        hasReachedPaymentRef.current = true;
    }

    const paymentState = {
        isCompleted: step > STEPS.PAYMENT && !shippingBlocked,
        isEditing: (step === STEPS.PAYMENT || editingStep === STEPS.PAYMENT) && !shippingBlocked,
        onEdit: () => goToStep(STEPS.PAYMENT),
        // Guest: collapsed until PAYMENT (or after latch when step moves backwards).
        // Registered: Change stays available below PAYMENT unless shipping is blocked.
        disabled: (!isRegisteredUser && step < STEPS.PAYMENT) || shippingBlocked,
    };

    // Surface blocking API errors as error toasts for immediate visibility.
    useEffect(() => {
        if (
            placeOrderFetcher.state === 'idle' &&
            placeOrderFetcher.data &&
            !placeOrderFetcher.data.success &&
            placeOrderFetcher.data.error
        ) {
            placeOrderInFlightRef.current = false;
            setIsPlaceOrderPending(false);
            const error = getCheckoutDisplayError(placeOrderFetcher.data, undefined, tAny);
            if (error) showToast?.(error, 'error');
        }
    }, [placeOrderFetcher.state, placeOrderFetcher.data, showToast, tAny]);

    useEffect(() => {
        if (contactFetcher.state !== 'idle' || !contactFetcher.data || contactFetcher.data.success) return;
        const error = getCheckoutDisplayError(contactFetcher.data, 'contactInfo', tAny);
        if (error) showToast?.(error, 'error');
    }, [contactFetcher.state, contactFetcher.data, showToast, tAny]);

    useEffect(() => {
        if (
            shippingAddressFetcher.state !== 'idle' ||
            !shippingAddressFetcher.data ||
            shippingAddressFetcher.data.success
        )
            return;
        const error = getCheckoutDisplayError(shippingAddressFetcher.data, 'shippingAddress', tAny);
        if (error) showToast?.(error, 'error');
    }, [shippingAddressFetcher.state, shippingAddressFetcher.data, showToast, tAny]);

    useEffect(() => {
        if (
            shippingOptionsFetcher.state !== 'idle' ||
            !shippingOptionsFetcher.data ||
            shippingOptionsFetcher.data.success
        )
            return;
        const error = getCheckoutDisplayError(shippingOptionsFetcher.data, 'shippingOptions', tAny);
        if (error) showToast?.(error, 'error');
    }, [shippingOptionsFetcher.state, shippingOptionsFetcher.data, showToast, tAny]);

    useEffect(() => {
        if (paymentFetcher.state !== 'idle' || !paymentFetcher.data || paymentFetcher.data.success) return;
        const error = getCheckoutDisplayError(paymentFetcher.data, 'payment', tAny);
        if (error) showToast?.(error, 'error');
    }, [paymentFetcher.state, paymentFetcher.data, showToast, tAny]);

    // Place the order once the payment fetcher we kicked off resolves; reset on failure so we
    // never place an order without valid payment.
    //
    // A fetcher reads `idle` both before its submission starts and after it completes, so the
    // raw `state === 'idle'` check cannot tell "payment not submitted yet" from "payment done".
    // We must only react to the transition INTO idle (the fetcher was in flight and just
    // finished). Acting on the pre-submission idle tick — which now occurs because React Router
    // defers fetcher state updates, letting an unrelated render run while the fetcher is still
    // idle — would misread "not started" as "payment failed" and silently cancel place order.
    const previousPaymentFetcherStateRef = useRef(paymentFetcher.state);
    useEffect(() => {
        const previousState = previousPaymentFetcherStateRef.current;
        previousPaymentFetcherStateRef.current = paymentFetcher.state;

        if (!paymentSubmissionRef.current.shouldPlaceOrderAfterPayment) return;
        const paymentJustResolved = paymentFetcher.state === 'idle' && previousState !== 'idle';
        if (!paymentJustResolved) return;

        if (paymentFetcher.data?.success) {
            paymentSubmissionRef.current.shouldPlaceOrderAfterPayment = false;
            submitPlaceOrder();
        } else {
            paymentSubmissionRef.current.shouldPlaceOrderAfterPayment = false;
            placeOrderInFlightRef.current = false;
            setIsPlaceOrderPending(false);
        }
    }, [paymentFetcher.state, paymentFetcher.data, submitPlaceOrder]);

    // Keep reload and post-submit failures on Shipping Address, with one toast per result.
    const noMethodsToastShownRef = useRef<unknown>(null);
    useEffect(() => {
        if (
            !showAddressAndOptions ||
            !cart ||
            !basketHydrated ||
            !shippingMethodsResolved ||
            shippingAddressFetcher.state !== 'idle'
        )
            return;
        const result = shippingAddressFetcher.data;
        if (result ? !result.success : !cart.shipments?.some((s) => !isAddressEmpty(s.shippingAddress))) return;
        const source = result ?? cart.basketId;
        if (noMethodsToastShownRef.current === source || hasValidShippingMethodForEveryShipment(shippingMethodsMap))
            return;
        noMethodsToastShownRef.current = source;
        showToast?.(tErrors('checkout.noShippingMethodsForAddress'), 'error');
        pinToStep?.(STEPS.SHIPPING_ADDRESS);
    }, [
        cart,
        basketHydrated,
        showAddressAndOptions,
        shippingMethodsMap,
        shippingMethodsResolved,
        shippingAddressFetcher.state,
        shippingAddressFetcher.data,
        showToast,
        tErrors,
        pinToStep,
        STEPS,
    ]);

    if (!cart || !basketHydrated) {
        return <CheckoutSkeleton />;
    }

    if (!cart.basketId || !cart.productItems || cart.productItems.length === 0) {
        return (
            <div className="min-h-screen bg-muted flex items-center justify-center">
                <Card className="w-full max-w-md">
                    <CardContent className="pt-6">
                        <Typography variant="muted" className="text-center">
                            {t('common.emptyCart')}
                        </Typography>
                    </CardContent>
                </Card>
            </div>
        );
    }

    let shippingAddressComponent = (
        <ShippingAddress
            onSubmit={handleShippingAddressSubmit}
            isLoading={isSubmitting('shipping-address')}
            actionData={shippingAddressFetcher.data}
            // @sfdc-extension-block-start SFDC_EXT_MULTISHIP
            enableMultiAddress={enableMultiAddress}
            handleToggleShippingAddressMode={handleToggleShippingAddressMode}
            // @sfdc-extension-block-end SFDC_EXT_MULTISHIP
            {...shippingAddressState}
        />
    );
    const defaultShipmentId = getCheckoutDeliveryShipment(cart)?.shipmentId ?? 'me';
    const singleRecipientShippingMethods = getCommonDeliveryShippingMethods(
        shippingMethodsMap,
        defaultShipmentId,
        getActiveDeliveryShipments(cart).map((group) => group.shipmentId)
    );
    const shippingAddressSubmittedThisSession = shippingAddressFetcher.data?.success === true;
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Address mode: slot summary is shown inline under the gateway radio via DeliverySlotMethodExpansion.
    // Do NOT render a separate CheckoutStoreSlotCard section above ShippingOptions in address mode —
    // it creates a duplicate section and shows stale cookie data after a page refresh.
    const addressModeSlotSummary = null;
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    let shippingOptionsComponent = shippingMethodsResolved ? (
        <>
            {/* @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS */}
            {addressModeSlotSummary}
            <ShippingOptions
                onSubmit={handleShippingOptionsSubmit}
                // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
                onAutoSubmit={handleShippingOptionsAutoSubmit}
                isLoading={isSubmitting('shipping-options')}
                actionData={shippingOptionsFetcher.data}
                shippingMethods={singleRecipientShippingMethods}
                validationError={shippingMethodValidationError}
                justEnteredAddress={shippingAddressSubmittedThisSession}
                // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
                additionalDisabled={deliverySlotBlocksContinue}
                slotSummaryLine={
                    deliverySlotConfirmed ? (
                        <Suspense fallback={null}>
                            <DeliverySlotShippingSummary />
                        </Suspense>
                    ) : null
                }
                renderMethodExpansion={(method) =>
                    method.id.startsWith('home-delivery-slots') ||
                    method.id.startsWith('home-delivery-standard') ||
                    method.id.startsWith('home-delivery-premium') ? (
                        <Suspense fallback={null}>
                            <DeliverySlotMethodExpansion methodId={method.id} checkoutOwnedRef={checkoutOwnedSlotRef} />
                        </Suspense>
                    ) : null
                }
                // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
                {...shippingOptionsState}
            />
        </>
    ) : (
        <ShippingOptionsSkeleton />
    );
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Store mode: replace ShippingOptions entirely with CheckoutStoreSlotCard (single slot entry point).
    // Address mode: ShippingOptions renders as usual — the slot gateway radio + DeliverySlotMethodExpansion
    // handles inline slot booking. Same BOPIS pattern: goToStep(STEPS.PAYMENT) on Continue.
    if (
        (config as AppConfig).deliverySlots?.enabled &&
        ((config as AppConfig).deliverySlots?.mode ?? 'address') === 'store'
    ) {
        // CheckoutStoreSlotCard does not need shippingMethodsMap — it owns the slot
        // picker independently. Rendering it unconditionally avoids the invisible
        // ShippingOptionsSkeleton flash when shippingMethodsResolved is false.
        shippingOptionsComponent = (
            <Suspense fallback={null}>
                <CheckoutStoreSlotCard
                    onContinue={() => {
                        goToStep(STEPS.PAYMENT as Parameters<typeof goToStep>[0]);
                    }}
                    isEditing={shippingOptionsState.isEditing || !deliverySlotConfirmed}
                    isCompleted={shippingOptionsState.isCompleted}
                    onEdit={shippingOptionsState.onEdit}
                />
            </Suspense>
        );
    }
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    // @sfdc-extension-block-start SFDC_EXT_MULTISHIP
    // this is true if has multiple delivery addresses or user selected multi address mode and isediting addresses
    const isMultiAddressMode = shippingAddressState.isEditing ? selectedMultiAddressMode : hasMultipleDeliveryAddresses;
    if (isMultiAddressMode) {
        shippingAddressComponent = (
            <ShippingMultiAddressWithData
                isLoading={isSubmitting('shipping-address')}
                actionData={shippingAddressFetcher.data}
                productMapPromise={productMapPromise}
                isDeliveryProductItem={isDeliveryProductItem}
                deliveryShipments={deliveryShipments}
                handleToggleShippingAddressMode={handleToggleShippingAddressMode}
                onSubmit={handleShippingAddressSubmit}
                hasMultipleDeliveryAddresses={hasMultipleDeliveryAddresses}
                {...shippingAddressState}
            />
        );
        shippingOptionsComponent = shippingMethodsResolved ? (
            <ShippingMultiOptions
                onSubmit={handleShippingOptionsSubmit}
                isLoading={isSubmitting('shipping-options')}
                actionData={shippingOptionsFetcher.data}
                shipments={deliveryShipments}
                shippingMethodsMap={shippingMethodsMap ?? {}}
                {...shippingOptionsState}
            />
        ) : (
            <ShippingOptionsSkeleton />
        );
    }
    // @sfdc-extension-block-end SFDC_EXT_MULTISHIP

    const showPlaceOrderSection =
        step >= STEPS.PAYMENT && (editingStep === null || editingStep === STEPS.PAYMENT) && !shippingBlocked;
    const isEstimate = cart ? isOrderTotalEstimated(cart) : true;

    const showSessionExpiredBanner =
        isUnauthorizedError(contactFetcher.data) ||
        isUnauthorizedError(shippingAddressFetcher.data) ||
        isUnauthorizedError(shippingOptionsFetcher.data) ||
        isUnauthorizedError(paymentFetcher.data) ||
        isUnauthorizedError(placeOrderFetcher.data);

    const isSaving =
        isSubmitting('contact') ||
        isSubmitting('shipping-address') ||
        isSubmitting('shipping-options') ||
        isSubmitting('payment');

    // Single live region handles both section-save and place-order states.
    // isPlaceOrderPending takes priority: it can overlap with isSubmitting('payment')
    // when payment must be submitted before place order, and "Placing order" is the
    // more specific status the shopper should hear in that case.
    let statusMessage = '';
    if (isPlaceOrderPending) {
        statusMessage = t('placingOrderStatus');
    } else if (isSaving) {
        statusMessage = t('savingStatus');
    }

    return (
        <div data-section="checkout" className="bg-background">
            {/* @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS */}
            {deliverySlotsEnabled && (
                <Suspense fallback={null}>
                    <CheckoutSlotAutoSync
                        deliverySlotsEnabled={deliverySlotsEnabled}
                        deliverySlotsMode={deliverySlotsMode}
                        shippingAddressFetcherState={shippingAddressFetcher.state}
                        shippingAddressFetcherData={shippingAddressFetcher.data}
                        cart={cart}
                        basketShippingMethodId={cart?.shipments?.[0]?.shippingMethod?.id}
                    />
                </Suspense>
            )}
            {/* @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS */}
            {shippingMethodsMapPromise && (
                <Suspense fallback={null}>
                    <ShippingMethodsBridge
                        promise={shippingMethodsMapPromise}
                        onResolved={handleShippingMethodsResolved}
                    />
                </Suspense>
            )}
            <span role="status" aria-live="polite" className="sr-only">
                {statusMessage}
            </span>
            <div className="section-container pt-8 pb-6">
                <Typography variant="h2" as="h1" className="mb-8">
                    {t('pageTitle')}
                </Typography>
                {showSessionExpiredBanner && (
                    <div className="mb-6">
                        <SessionExpiredBanner returnUrl={routes.checkout} />
                    </div>
                )}
                {/* Mobile Order Summary + My Cart */}
                <div className="md:hidden mb-6 border border-border">
                    <UITarget targetId="sfcc.checkout.orderSummary.mobile.before" />
                    <Suspense fallback={<OrderSummarySkeleton />}>
                        {/* Pass lazy <OrderSummary /> as children to preserve checkout route code-splitting. */}
                        <OrderSummaryMobileAccordion
                            basket={cart}
                            defaultExpanded={false}
                            showPrice
                            isEstimate={isEstimate}>
                            <OrderSummary
                                basket={cart}
                                showCartItems={false}
                                showHeading={false}
                                showPromoCodeForm={true}
                                productsByItemId={{}}
                                isEstimate={isEstimate}
                                showTotal={false}
                                showCheckoutAction={false}
                                className="border-none !py-0 [--cart-summary-px:1rem]"
                            />
                        </OrderSummaryMobileAccordion>
                    </Suspense>

                    <Suspense fallback={<MyCartSkeleton itemCount={cart?.productItems?.length || 2} />}>
                        <MyCartWithData
                            basket={cart}
                            productMapPromise={productMapPromise}
                            promotionsPromise={promotionsPromise}
                        />
                    </Suspense>
                </div>

                {/* Grid children are ordered in the DOM to match the desktop visual reading
                    order (main → sidebar → place order), so keyboard Tab flows the same way
                    the eye scans. Visual position on each breakpoint is applied via order-*. */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                    <div className="space-y-6 md:order-2 lg:order-1 lg:col-span-2 [&_[data-slot=card-header].border-b]:pb-4">
                        <UITarget targetId="sfcc.checkout.mainContent.before" />
                        {/* Express Payments - Apple Pay, Google Pay, Amazon Pay, PayPal & Venmo (mobile only) */}
                        <UITarget targetId="sfcc.checkout.expressPayments.header.before" />
                        <Suspense fallback={<ExpressPaymentsSkeleton />}>
                            <UITarget targetId="sfcc.checkout.expressPayments.before" />
                            <UITarget targetId="sfcc.checkout.expressPayments">
                                <ExpressPayments separatorText={t('expressPayments.separator')} />
                            </UITarget>
                            <UITarget targetId="sfcc.checkout.expressPayments.after" />
                        </Suspense>

                        <UITarget targetId="sfcc.checkout.contactInfo.header.before" />
                        <Suspense fallback={<ContactInfoSkeleton />}>
                            <UITarget targetId="sfcc.checkout.contactInfo.before" />
                            <UITarget targetId="sfcc.checkout.contactInfo">
                                {!cart ? (
                                    <ContactInfoSkeleton />
                                ) : (
                                    <ContactInfo
                                        onSubmit={handleContactSubmit}
                                        isLoading={isSubmitting('contact')}
                                        actionData={contactFetcher.data}
                                        otpFlowActiveRef={otpFlowActiveRef}
                                        onRegisteredUserChoseGuest={handleRegisteredUserChoseGuest}
                                        onPasswordlessOtpVerified={handlePasswordlessOtpVerifiedAtContact}
                                        suppressRegisteredEmailLoginHints={hideCreateAccountAfterSkippedPasswordlessOtp}
                                        emailVerificationEnabled={emailVerificationEnabled}
                                        {...contactInfoState}
                                    />
                                )}
                            </UITarget>
                            <UITarget targetId="sfcc.checkout.contactInfo.after" />
                        </Suspense>

                        {/* @sfdc-extension-block-start SFDC_EXT_BOPIS */}
                        {/* Store Pickup Information */}
                        {hasPickupItems && (
                            <Suspense fallback={<PickupSkeleton />}>
                                <CheckoutPickupWithData
                                    cart={cart}
                                    productMapPromise={productMapPromise}
                                    isEditing={editingStep === CHECKOUT_STEPS.PICKUP}
                                    onEdit={() => goToStep(CHECKOUT_STEPS.PICKUP)}
                                    onContinue={onPickupContinueClick}
                                    continueButtonLabel={pickupProceedButtonLabel}
                                />
                            </Suspense>
                        )}

                        {/* @sfdc-extension-block-end SFDC_EXT_BOPIS */}

                        {/* Shipping Address & Options */}
                        {showAddressAndOptions && (
                            <>
                                <UITarget targetId="sfcc.checkout.shippingAddress.header.before" />
                                <Suspense fallback={<ShippingAddressSkeleton />}>
                                    <UITarget targetId="sfcc.checkout.shippingAddress.before" />
                                    <UITarget targetId="sfcc.checkout.shippingAddress">
                                        {shippingAddressComponent}
                                    </UITarget>
                                    <UITarget targetId="sfcc.checkout.shippingAddress.after" />
                                </Suspense>

                                <UITarget targetId="sfcc.checkout.shippingOptions.header.before" />
                                <Suspense fallback={<ShippingOptionsSkeleton />}>
                                    <UITarget targetId="sfcc.checkout.shippingOptions.before" />
                                    <UITarget targetId="sfcc.checkout.shippingOptions">
                                        {shippingOptionsComponent}
                                    </UITarget>
                                    <UITarget targetId="sfcc.checkout.shippingOptions.after" />
                                </Suspense>
                            </>
                        )}

                        <PaymentSubmissionRefProvider refValue={paymentSubmissionRef}>
                            <UITarget targetId="sfcc.checkout.payment.header.before" />
                            {shouldMountPayment ? (
                                <Suspense fallback={<PaymentSkeleton />}>
                                    <UITarget targetId="sfcc.checkout.payment.before" />
                                    <UITarget targetId="sfcc.checkout.payment">
                                        <Payment
                                            onSubmit={handlePaymentSubmit}
                                            isLoading={isSubmitting('payment')}
                                            actionData={paymentFetcher.data}
                                            showUseDifferentBilling={showAddressAndOptions}
                                            paymentSubmissionRef={paymentSubmissionRef}
                                            hidePaymentSaveCheckbox={shouldCreateAccount}
                                            {...paymentState}
                                        />
                                    </UITarget>
                                    <UITarget targetId="sfcc.checkout.payment.after" />
                                </Suspense>
                            ) : (
                                <PaymentPlaceholder />
                            )}
                        </PaymentSubmissionRefProvider>

                        {/* Create Account Option - Show for guest users when Place Order is visible (step >= PAYMENT).
                           Kept in main content so it tabs before Promo Code and Place Order. */}
                        {showPlaceOrderSection && step >= STEPS.PAYMENT && (
                            <div className="w-full">
                                <UITarget targetId="sfcc.checkout.createAccount.before" />
                                <UITarget targetId="sfcc.checkout.createAccount">
                                    <GuestAccountCreation
                                        cart={cart}
                                        customerProfile={customerProfile}
                                        onSaved={handleCreateAccountPreferenceChange}
                                        savePaymentToProfile={
                                            paymentSubmissionRef.current.options?.savePaymentToProfile
                                        }
                                        showToast={showToast}
                                        hideCreateAccountOption={
                                            hideCreateAccountAfterSkippedPasswordlessOtp ||
                                            emailVerificationEnabled === false
                                        }
                                    />
                                </UITarget>
                                <UITarget targetId="sfcc.checkout.createAccount.after" />
                            </div>
                        )}
                        <UITarget targetId="sfcc.checkout.mainContent.after" />
                    </div>

                    <div
                        className="hidden md:block md:order-1 lg:order-2 lg:col-span-1"
                        data-testid="checkout-order-summary-sidebar">
                        <UITarget targetId="sfcc.checkout.sidebar.before" />
                        <div className="space-y-6">
                            {/* Order Summary + Cart Items */}
                            <Card className="[--cart-divider-extend:1.5rem] gap-4 py-4 pb-0">
                                <CardHeader className="border-b-[1px] border-border pb-2">
                                    <CardTitle
                                        as="h2"
                                        className="text-2xl font-bold tracking-tight text-card-foreground">
                                        {t('orderSummary.title')}
                                    </CardTitle>
                                </CardHeader>
                                <CardContent>
                                    <UITarget targetId="sfcc.checkout.orderSummary.before" />
                                    <UITarget targetId="sfcc.checkout.orderSummary">
                                        <Suspense fallback={<OrderSummarySkeleton />}>
                                            <OrderSummary
                                                basket={cart}
                                                surface="checkout"
                                                showCartItems={false}
                                                showHeading={false}
                                                showPromoCodeForm={true}
                                                productsByItemId={{}}
                                                isEstimate={isEstimate}
                                                className="border-none !py-0 [&_[data-slot=card-content]]:px-0 [--cart-summary-px:1.5rem]"
                                            />
                                        </Suspense>
                                    </UITarget>
                                    <UITarget targetId="sfcc.checkout.orderSummary.after" />

                                    <hr className="border-border -mx-6" />

                                    <UITarget targetId="sfcc.checkout.myCart.before" />
                                    <UITarget targetId="sfcc.checkout.myCart">
                                        <Suspense
                                            fallback={<MyCartSkeleton itemCount={cart?.productItems?.length || 2} />}>
                                            <MyCartWithData
                                                basket={cart}
                                                productMapPromise={productMapPromise}
                                                promotionsPromise={promotionsPromise}
                                            />
                                        </Suspense>
                                    </UITarget>
                                    <UITarget targetId="sfcc.checkout.myCart.after" />
                                </CardContent>
                            </Card>
                        </div>
                        <UITarget targetId="sfcc.checkout.sidebar.after" />
                    </div>

                    {showPlaceOrderSection && (
                        <div className="flex flex-col items-end gap-4 w-full md:order-3 lg:order-3 lg:col-start-1 lg:col-span-2 lg:-mt-4">
                            <UITarget targetId="sfcc.checkout.placeOrder.before" />
                            <UITarget targetId="sfcc.checkout.placeOrder">
                                <form
                                    data-checkout-mobile-bar
                                    onSubmit={handlePlaceOrderSubmit}
                                    className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-background px-6 py-4 lg:static lg:inset-auto lg:z-auto lg:w-full lg:border-0 lg:bg-transparent lg:p-0">
                                    <Button
                                        type="submit"
                                        disabled={
                                            isPlacingOrder ||
                                            isPlaceOrderPending ||
                                            isSubmitting('payment') ||
                                            paymentFetcher.state === 'submitting'
                                        }
                                        className="w-full shadow-2xs"
                                        size="lg">
                                        <Lock className="size-4" />
                                        {isPlacingOrder || isPlaceOrderPending || isSubmitting('payment')
                                            ? t('placeOrder.processing')
                                            : t('placeOrder.button', {
                                                  total: formatCurrency(
                                                      cart?.orderTotal ?? cart?.productTotal ?? 0,
                                                      i18n.language,
                                                      currency
                                                  ),
                                              })}
                                    </Button>
                                </form>
                            </UITarget>
                            <UITarget targetId="sfcc.checkout.placeOrder.after" />
                        </div>
                    )}
                </div>
            </div>
            <UITarget targetId="sfcc.checkout.page.after" />
            {isRegistrationInProgress && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/60">
                    <Spinner size="lg" />
                </div>
            )}
        </div>
    );
}
