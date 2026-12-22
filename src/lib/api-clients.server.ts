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
import { registerCommerceGuards } from '@/lib/scapi/commerce-guards.server';
import type { RouterContextProvider } from 'react-router';
import {
    createCommerceApiClients,
    createOpenApiFetchClient,
    createAuthHelpers,
    createTrustedAgentHelpers,
    createBasketHelpers,
    defaultQuerySerializer,
    BUILT_IN_CLIENT_DEFAULTS,
    wrapPlatformFetch,
    abortable,
    SLAS_AUTH_ENDPOINTS,
    type OperationMap,
    type Middleware,
    AuthTokenInvalidError,
} from '@salesforce/storefront-next-runtime/scapi';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import {
    AUTH_TOKEN_INVALID_ERROR,
    authContext,
    authStorageContext,
    authTokenInvalidApiContext,
    completedLoginRecoveryContext,
    getScapiApiName,
    scapiAuthenticationContext,
    supersededCredentialsContext,
    uncertainBasketHandoffContext,
} from '@/middlewares/auth.utils';
import { correlationContext } from '@/lib/correlation';
import { getLogger } from '@/lib/logger.server';
import { maintenanceContext } from '@/lib/maintenance';
import {
    getPageMetaTagsRemainingMs,
    getPageMetaTagsSignal,
    isPageMetaTagsRequest,
} from '@/lib/seo/page-meta-tags-policy';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getScapiBaseUrl, isAbsoluteURL } from '@/lib/utils';
import { maskSensitivePath } from '@/lib/utils.server';
import { getAppOrigin } from '@/lib/origin';
import { customClients, type AppClients } from '@/scapi/custom-clients';
import { scapiMiddlewareContext } from '@/lib/scapi-middleware';
import { getApiClientStats, type ApiClientStats } from '@/lib/api-clients.stats.server';
import {
    createNonPersonalizedResponseMiddleware,
    type ScapiClientProvenance,
} from '@/lib/scapi/non-personalized-response.server';
import { contextDegradedError, isContextDegraded } from '@/lib/auth/context-readiness.server';
import { hasContextDependentExpansion } from '@/lib/api/degraded-catalog.server';
import { defaultNonPersonalizedResponseClassifier } from '@/lib/scapi/non-personalized-response-policy.server';
import {
    getTrustedAgentSettings,
    trustedAgentContext,
    requireTrustedAgentReauthorization,
} from '@/lib/auth/trusted-agent/session.server';
import { onAuthenticationChange } from '@/lib/auth/commerce-context.server';
import { fingerprintCredential } from '@/lib/auth/credential-fingerprint';

type CustomClientConfigEntry = {
    key: string;
    apiType?: 'scapi' | 'slas';
    basePath: string;
    ops: OperationMap;
    locale: boolean;
    orgPrefix: boolean;
    serviceAccount?: boolean;
};

type ActiveClient = {
    key: string;
    provenance: ScapiClientProvenance;
    basePath: string;
    expectedBaseUrl: string;
    client: { use(middleware: Middleware): void };
};

type ContextLike = RouterContextProvider | Readonly<RouterContextProvider>;

export type ApiClientOptions = {
    /** Bypass the request-local GET/HEAD registry for authoritative rereads. Not a native writer fence. */
    readCache?: 'request' | 'bypass';
};

/** Header name for SFCC Session ID */
const DWSID_HEADER = 'sfdc_dwsid';

/** Module-local registry. See `createApiClients` for lifetime/TTL semantics. */
const REGISTRIES = new WeakMap<ContextLike, Map<string, Promise<Response>>>();
const AUTH_INVALIDATION_REGISTERED = new WeakSet<ContextLike>();

/**
 * Query keys whose values are global SCAPI request parameters (site/locale routing). They are not PII or secrets and
 * are highly useful in logs for diagnosing per-site / per-locale behavior, so `maskUrl` preserves their values verbatim
 * instead of replacing them with `*`.
 */
const UNMASKED_QUERY_KEYS = new Set(['locale', 'siteId']);

const LOGGER_PREFIX = '[ApiClients]';

/** Authentication must keep working while degraded so existing credentials are never dropped. */
const DEGRADED_EXEMPT_CLIENT = 'shopperLogin';

/**
 * Clients whose responses are store-dependent by purpose (inventory, promotions). The reviewed classifier accepts
 * them as non-personalized, but safe browsing must not read them, so they are refused while degraded.
 */
const DEGRADED_BLOCKED_CLIENTS: ReadonlySet<string> = new Set(['shopperAvailability', 'shopperPromotions']);

/**
 * Search suggestions carry prices and personalized phrases, and the classifier approves them whatever they expand.
 * The header stops requesting them only when the page loaded degraded, so a first failure on the suggestions fetch
 * itself must be refused here.
 */
const SEARCH_SUGGESTIONS_PATH = /\/search-suggestions(\/|$)/;

/**
 * Per-request marker for "we've already warned about an invalid `MRT_REQUEST_TIMEOUT` in this request", so multiple
 * `createApiClients` calls within a single request produce at most one warn line. Keyed by the request context, same
 * lifetime model as `REGISTRIES`.
 */
const MRT_TIMEOUT_WARNED = new WeakSet<ContextLike>();

function getRegistry(context: ContextLike): Map<string, Promise<Response>> {
    let map = REGISTRIES.get(context);
    if (!map) {
        map = new Map();
        REGISTRIES.set(context, map);
    }
    return map;
}

/**
 * Build a request-scoped cache key from a method+URL pair. The URL's query string is sorted so that the same
 * logical request issued with differently-ordered query parameters resolves to the same key.
 */
function buildDedupeKey(method: string, url: string): string {
    const normalized = new URL(url);
    normalized.searchParams.sort();
    return `${method.toUpperCase()} ${normalized.toString()}`;
}

/**
 * Render a URL for logging: pathname + sorted query parameter keys with values masked. Preserves enough structure to
 * diagnose cache behavior (which endpoint, which params were sent) without leaking values that may include access
 * tokens, basket IDs, customer IDs, or other PII/secrets.
 *
 * Values for keys in `UNMASKED_QUERY_KEYS` (`locale`, `siteId`) are kept verbatim — they are global SCAPI routing
 * parameters, never sensitive, and useful for diagnostics.
 *
 * @example
 * `/baskets/abc?token=xyz&siteId=site&locale=en-US` → `/baskets/abc?locale=en-US&siteId=site&token=*`
 */
function maskUrl(url: string): string {
    const parsed = new URL(url);
    const pathname = maskSensitivePath(parsed.pathname);
    const keys = [...parsed.searchParams.keys()].sort();
    if (!keys.length) {
        return pathname;
    }
    const masked = [...new Set(keys)]
        .map((k) => (UNMASKED_QUERY_KEYS.has(k) ? `${k}=${parsed.searchParams.get(k) ?? ''}` : `${k}=*`))
        .join('&');
    return `${pathname}?${masked}`;
}

/**
 * Resolve the hard-timeout for outgoing SCAPI fetches from the platform-provided environment variable.
 *
 * @env {string} [MRT_REQUEST_TIMEOUT] - Optional. Per-request budget in milliseconds, set by Managed Runtime
 *   to communicate the platform's request window. Example: `"15000"`. Unset or non-positive → no timeout.
 *   Misconfiguration (set but unparseable to a finite number) → no timeout.
 */
export function getMrtRequestTimeoutMs(): number | null {
    const raw = process.env.MRT_REQUEST_TIMEOUT;
    if (!raw) {
        return null;
    }
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
}

/**
 * Wrap a base `fetch` so SCAPI requests within a single React Router request share fetches and invalidate on
 * mutation. Build the `fetch` option of `createCommerceApiClients` and `createOpenApiFetchClient` with the SDK's
 * `wrapPlatformFetch` around this wrapper, as `createApiClients` does, so every SCAPI call routes through it, including
 * those issued via the SDK's `clients.auth.*` and `clients.basket.*` helpers. On Cloudflare a `fetch` not built by
 * `wrapPlatformFetch` is replaced by the platform's `fetchScapi`, and this wrapper with it.
 *
 * # Behavior
 *
 * - **Reads (GET/HEAD)**: identical concurrent calls share one underlying fetch promise. Cache key is
 *   `METHOD URL` with sorted query params. Each cache hit returns a `clone()` of the shared response so
 *   independent callers can each consume the body.
 * - **Mutations (POST/PUT/PATCH/DELETE)**: never cached. On settle (success or failure) they clear the entire
 *   registry so any subsequent read re-fetches. Concurrent in-flight reads are unaffected — they complete
 *   against their pre-mutation snapshot.
 * - **Rejections and 401 responses**: cached read entries are evicted so transient failures and rejected
 *   credentials don't poison a subsequent retry.
 *
 * # Cache scope
 *
 * The registry is `WeakMap<RouterContextProvider, Map>`. Two requests cannot share entries even when their
 * URLs are byte-identical, and the per-request Map is dropped at end-of-request when the context is GC'd.
 *
 * # Cache key
 *
 * Reads vary by method, URL and the current server-side authentication tuple
 * (access token, customer ID and user type). A login, logout or refresh inside
 * one BFF request cannot reuse reads authorized by the previous credential.
 * Request bodies and other headers are not included. Middleware-derived headers
 * must otherwise remain consistent for callers under the same authentication.
 *
 * Customer extensions that add headers via custom middleware MUST follow the same discipline: derive header
 * values from `context`, not from per-call arguments. A header derived from per-call state (e.g. a multi-tenant
 * tenant ID resolved from a method argument) would cause cross-tenant cache hits within a single request and
 * silently leak data between callers. If you need per-call header variance, key on the header explicitly (extend
 * `buildDedupeKey`) or skip dedupe for that path.
 *
 * # Whole-registry invalidation on mutation — and why
 *
 * Any mutation clears the **entire** per-request registry, not just entries that look related to the mutated
 * resource. SCAPI domains are deeply interdependent and the dependency graph is not stable enough to model
 * statically in template code:
 *
 * - Adding to basket affects baskets, promotions (auto-applied), inventory, and recommendations.
 * - Updating the customer affects baskets (linked customer info), orders, and addresses.
 * - Placing an order clears the basket, appends to order history, and may update the customer.
 * - Changing locale or currency affects basket prices, product detail, search results, and content slots.
 * - Wishlist mutations affect product-display (in-wishlist marker) and customer-product-list summaries.
 *
 * Any narrower invalidation strategy (per-domain, per-URL prefix, tag-based) would have to encode this graph
 * in the template and stay correct as SCAPI evolves. The cost of being wrong is stale data on the page after a
 * mutation; the cost of being conservative is at most a handful of re-fetches inside a single SSR request, which
 * the dedupe itself collapses back to one network call per unique URL on the next render pass. We chose the
 * conservative default. Customers who can prove a narrower invariant for their storefront are free to replace
 * this fetch wrapper with one that exempts those mutations.
 *
 * # Middleware behavior — what cache hits change and what they do not
 *
 * openapi-fetch runs `onRequest` and `onResponse` middleware **per caller**, not once per underlying fetch. Per-
 * caller observability (per-call correlation IDs, per-call logger entries, per-call response inspection) works as
 * written.
 *
 * What a cache hit changes is **which Request actually goes over the wire**: when N callers collide on the same
 * key, the *first* caller's `onRequest` chain produces the Request that hits the network. Subsequent callers'
 * `onRequest` middleware still runs and still produces a Request, but that Request is discarded — they receive a
 * cloned copy of the shared Response. This is invisible as long as headers do not legitimately vary between
 * concurrent callers (see "Cache key" above). Logging shows real durations for the first caller and near-zero
 * durations for cache hits, which is the correct picture of what happened.
 *
 * # Abort handling
 *
 * The caller's signal — whether passed via `init.signal` or carried on a `Request` input — is **not** forwarded
 * to the underlying fetch. Instead, each caller's `await` is raced against its own signal: if the caller aborts,
 * their `await` rejects with an `AbortError`, but the shared underlying fetch keeps running for the benefit of
 * any other caller. This avoids the "first-caller's abort cascades to everyone else" hazard that a naive
 * shared-fetch design would produce.
 *
 * The trade-off is that an orphaned fetch (every caller has aborted) still runs to completion. For SSR within
 * a short-lived React Router request that's bounded and acceptable.
 *
 * @param context - React Router request context, used as the per-request cache key (WeakMap).
 * @param baseFetch - The underlying `fetch` implementation to call when a cache miss occurs.
 * @param options - `readCache: 'bypass'` skips both settled and in-flight read entries and requests no HTTP caching.
 */
export function createDedupedFetch(
    context: ContextLike,
    baseFetch: typeof fetch,
    { readCache = 'request' }: ApiClientOptions = {}
): typeof fetch {
    if (!AUTH_INVALIDATION_REGISTERED.has(context)) {
        AUTH_INVALIDATION_REGISTERED.add(context);
        onAuthenticationChange(context, () => REGISTRIES.delete(context));
    }
    return async (input, init) => {
        const isRequest = input instanceof Request;
        const method = (init?.method ?? (isRequest ? input.method : 'GET')).toString().toUpperCase();
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

        // Strip the caller's signal before invoking the underlying fetch. The signal can come from `init.signal`
        // OR from a `Request` input — both must be neutralized so an abort from one caller can't tear down a
        // fetch that other callers are still awaiting. Each caller awaits its own copy via `abortable(...)`.
        // `init.signal` takes precedence over a Request-borne signal, mirroring the Fetch spec.
        const callerSignal = init?.signal ?? (isRequest ? input.signal : null) ?? null;
        // Like native `fetch`, send nothing when the caller has already aborted: no request, no registry entry.
        callerSignal?.throwIfAborted();
        let effectiveInput: typeof input = input;
        let effectiveInit: typeof init = init;
        if (isRequest) {
            // Always reconstruct when input is a Request so the underlying fetch sees a Request whose signal
            // is independent of the caller's. We use a fresh AbortController whose signal will never abort, so
            // the new Request's signal is guaranteed not to follow `input.signal`.
            effectiveInput = new Request(input, { signal: new AbortController().signal });
        }
        if (callerSignal && init) {
            effectiveInit = { ...init, signal: undefined };
        }

        if (method !== 'GET' && method !== 'HEAD') {
            const result = baseFetch(effectiveInput, effectiveInit);
            // Invalidate on settle (not on start) so concurrent in-flight reads complete against the
            // pre-mutation snapshot they were already awaiting. The trailing `.catch` is a no-op handler on the
            // .finally chain so a rejected mutation doesn't surface as an unhandled rejection — the caller's
            // own `await` is what observes and propagates the rejection.
            // oxlint-disable-next-line @typescript-eslint/no-empty-function
            result.finally(() => REGISTRIES.get(context)?.clear()).catch(() => {});
            return abortable(result, callerSignal);
        }

        // Authoritative rereads must neither reuse nor populate the shared request snapshot.
        // Keep the same authentication, platform transport, timeout and health-observation layers.
        if (readCache === 'bypass') {
            return abortable(baseFetch(effectiveInput, { ...effectiveInit, cache: 'no-store' }), callerSignal);
        }

        const map = getRegistry(context);
        // Authentication can change inside a single action (including with the
        // same USID). Never reuse a guest/previous-account response afterwards.
        const storage = context.get(authStorageContext);
        const headers = new Headers(init?.headers ?? (isRequest ? input.headers : undefined));
        const key = JSON.stringify([
            storage?.get('accessToken'),
            storage?.get('customerId'),
            storage?.get('userType'),
            headers.get('Authorization'),
            headers.get(DWSID_HEADER),
            buildDedupeKey(method, url),
        ]);

        const cached = map.get(key);
        if (cached) {
            getLogger(context).info(`${LOGGER_PREFIX} fetch cache hit ${method} ${maskUrl(url)}`);
            return (await abortable(cached, callerSignal)).clone();
        }

        const promise = baseFetch(effectiveInput, effectiveInit);
        map.set(key, promise);
        // Evict on rejection so transient failures don't poison subsequent identical reads. A resolved 401 must
        // also be evicted: CCT recovery retries the same operation with a replacement credential, and this
        // request-scoped cache key intentionally does not include credentials. Concurrent callers awaiting this
        // promise still observe its response; only *new* calls after eviction retry.
        const evictIfCurrent = () => {
            if (map.get(key) === promise) {
                map.delete(key);
            }
        };
        void promise.then((response) => {
            if (response.status === 401) {
                evictIfCurrent();
            }
        }, evictIfCurrent);
        return (await abortable(promise, callerSignal)).clone();
    };
}

/**
 * Wrap a base `fetch` with a hard timeout. Without a global or request-specific budget, returns `baseFetch`
 * unchanged. Each timed call gets a fresh `AbortController` whose signal is forwarded to `baseFetch`.
 * Request-specific budgets cover headers and body; global-only budgets retain header-time behavior.
 * If the timer fires before completion, the controller aborts with a
 * `DOMException('fetch timed out after Nms', 'TimeoutError')`.
 *
 * # Why "hard"
 *
 * The abort is delivered to `baseFetch`, not just to the caller's `await`. With this layered *under* the
 * dedupe wrapper (see `createApiClients`), the abort propagates: the shared promise stored in the dedupe registry
 * rejects, the registry entry is evicted, and every caller awaiting that same promise (via `abortable(...)`)
 * rejects with the same `TimeoutError`. A subsequent call to the same URL starts fresh. Whether the network
 * request itself is cancelled depends on the `baseFetch`: see below.
 *
 * # Composition with `createDedupedFetch`
 *
 * Wrap the transport with this helper, then pass the result into `createDedupedFetch`. That ordering means
 * **one timer per real network call**, not per caller — N concurrent callers colliding on the same dedupe key
 * share one timeout, and on expiry all N reject together. A supplied shared metadata signal instead owns one
 * deadline across its participating transports. Reversing the order (dedupe inside, timeout outside)
 * would arm a fresh timer for every caller of a deduped fetch, which is wasteful and produces N log lines per
 * underlying timeout event.
 *
 * Applies on every runtime. Where the underlying call can be cancelled (MRT's `fetch`), the timeout aborts it. Where it
 * cannot (Cloudflare's `fetchScapi` RPC), the SCAPI adapter releases the caller on abort and the call finishes in the
 * background, so the rejection and the log line are the same on both.
 *
 * # Logging
 *
 * On timeout, emits exactly one `warn`-level log via the request-scoped logger:
 *
 *     [ApiClients] fetch timeout
 *         method: GET, url: /masked/path, timeoutMs: 15000
 *
 * The URL is masked via `maskUrl()` so query values are not leaked. The existing `loggingMiddleware.onResponse`
 * inside `createApiClients` doesn't fire on timeout (no `Response` object), so this log line is the only
 * record of the timeout event at the fetch layer. Per-caller errors propagate through openapi-fetch's middleware
 * chain and surface to loaders/actions as the rejected `TimeoutError`.
 *
 * # Signal handling
 *
 * The caller's `AbortSignal` (from `init.signal`, or carried on a `Request` input per the fetch spec) is merged
 * with the timeout controller's signal via `AbortSignal.any`, so an abort from either source is delivered to
 * `baseFetch` (which cancels the network request where it can; see above). Whichever fires first wins; the rejection carries that source's reason
 * (`TimeoutError` for the timer, the caller's reason for an external abort).
 *
 * When this wrapper is composed *under* `createDedupedFetch` (the wired-in case for `createApiClients`), the
 * dedupe wrapper has already stripped the caller's signal from `init` and reconstructed any `Request` input with
 * a no-op signal. So the merge is functionally just the controller's signal, and caller aborts are still raced
 * against each caller's `await` separately by the dedupe wrapper. This means caller aborts never tear down the
 * underlying fetch in the dedupe-composed case, which is intentional: shared fetches must outlive any single
 * caller's abort. In standalone use (no dedupe), the merge ensures caller aborts reach `baseFetch`.
 *
 * @param context - Used for the request-scoped logger. Not used as a cache or registry key.
 * @param baseFetch - The underlying `fetch` to invoke and time out.
 * @param timeoutMs - Hard timeout in milliseconds. Pass `null` (or any non-positive / non-Integer value) to
 * disable the global deadline. Without a request-specific budget, returns `baseFetch` unchanged.
 * @param requestTimeoutMs - Optional request-specific deadline; the smaller valid budget wins. Responses with
 * a request-specific budget are buffered through a clone before returning so the deadline includes the body.
 * @param requestSignal - Optional shared cancellation owner for selected requests, composed below deduplication.
 * When supplied with a request-specific budget, it owns that deadline; a shorter global cap still applies.
 */
export function createTimeoutFetch(
    context: ContextLike,
    baseFetch: typeof fetch,
    timeoutMs: number | null,
    requestTimeoutMs?: (url: string) => number | null,
    requestSignal?: (url: string) => AbortSignal | undefined
): typeof fetch {
    if (timeoutMs == null && !requestTimeoutMs && !requestSignal) {
        return baseFetch;
    }
    const validTimeoutMs = timeoutMs !== null && Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : null;
    if (timeoutMs !== null && validTimeoutMs === null) {
        if (!MRT_TIMEOUT_WARNED.has(context)) {
            MRT_TIMEOUT_WARNED.add(context);
            getLogger(context).warn(
                `${LOGGER_PREFIX} ignoring invalid timeoutMs; expected a positive integer, no timeout will be applied`,
                { timeoutMs }
            );
        }
        if (!requestTimeoutMs && !requestSignal) return baseFetch;
    }
    return async (input, init) => {
        const controller = new AbortController();
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toString().toUpperCase();
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const requestedBudget = requestTimeoutMs?.(url);
        if (requestedBudget === 0) throw new DOMException('Request deadline expired', 'TimeoutError');
        const perRequestBudget =
            requestedBudget != null && Number.isSafeInteger(requestedBudget) && requestedBudget > 0
                ? requestedBudget
                : null;
        const sharedSignal = requestSignal?.(url);
        sharedSignal?.throwIfAborted();
        const budgets = [validTimeoutMs, perRequestBudget].filter((value): value is number => value !== null);
        if (budgets.length === 0 && !sharedSignal) return baseFetch(input, init);
        // An active shared metadata signal owns its deadline; keep a separate timer only for a shorter global cap.
        const budget =
            sharedSignal && perRequestBudget !== null && (validTimeoutMs === null || perRequestBudget <= validTimeoutMs)
                ? null
                : budgets.length
                  ? Math.min(...budgets)
                  : null;
        // `init.signal` takes precedence over a Request-borne signal, mirroring the Fetch spec.
        const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : null);
        const signals = [callerSignal, sharedSignal, controller.signal].filter(
            (value): value is AbortSignal => !!value
        );
        const signal = signals.length === 1 ? controller.signal : AbortSignal.any(signals);
        const timer =
            budget === null
                ? undefined
                : setTimeout(() => {
                      controller.abort(new DOMException(`fetch timed out after ${budget}ms`, 'TimeoutError'));
                      getLogger(context).warn(`${LOGGER_PREFIX} fetch timeout`, {
                          method,
                          url: maskUrl(url),
                          timeoutMs: budget,
                      });
                  }, budget);
        let response: Response | undefined;
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        let cancelled = false;
        const cancelBody = (reason: unknown) => {
            if (cancelled || !response) return;
            cancelled = true;
            // Initiate both tee cancellations synchronously; awaiting them could block fallback indefinitely.
            void reader?.cancel(reason).catch(() => undefined);
            void response.body?.cancel(reason).catch(() => undefined);
        };
        const onAbort = () => {
            cancelBody(signal.reason);
            if (sharedSignal?.aborted && signal.reason === sharedSignal.reason)
                getLogger(context).warn(`${LOGGER_PREFIX} fetch timeout`, {
                    method,
                    url: maskUrl(url),
                    timeoutMs: perRequestBudget,
                });
        };
        signal.addEventListener('abort', onAbort, { once: true });
        try {
            signal.throwIfAborted();
            const pending = baseFetch(input, { ...init, signal });
            // A transport that ignores abort may deliver headers later. Its unused body still needs closing.
            void pending.then(
                (late) => {
                    if (signal.aborted) void late.body?.cancel(signal.reason).catch(() => undefined);
                },
                () => undefined
            );
            response = await abortable(pending, signal);
            // Drain only optional metadata through a clone; leave the original response readable for the SDK.
            reader = perRequestBudget !== null ? response.clone().body?.getReader() : undefined;
            if (reader) {
                while (!(await abortable(reader.read(), signal)).done) {
                    // The unread original branch retains the bytes for SDK parsing.
                }
            }
            return response;
        } catch (error) {
            cancelBody(error);
            throw error;
        } finally {
            signal.removeEventListener('abort', onAbort);
            reader?.releaseLock();
            clearTimeout(timer);
        }
    };
}

/**
 * Wrap a base `fetch` to observe SCAPI health signals and emit one concrete log line per occurrence. Every line shares
 * the `SCAPI health` token after `${LOGGER_PREFIX}` so all categories can be pulled from logs with a single search.
 *
 * # Categories
 *
 * - **Load shedding** (resolve path). SCAPI advertises capacity pressure via response headers, documented at
 *   https://developer.salesforce.com/docs/commerce/commerce-api/guide/throttle-rates.html:
 *   - `sfdc_load` — system capacity in use, integer 0–100 (percent). Present only on origin-backed responses.
 *   - `sfdc_load_status` — `WARN` at 80% capacity, `THROTTLE` at 90%. Present on both the advertised (still-served)
 *     responses and the synthetic 503 the Cloudflare worker returns when it actually sheds a request.
 *
 *   The log **level is driven by HTTP status, not the header value**: a load signal on a served response (non-503)
 *   logs at `warn` (the request still succeeded); the shed `503` logs at `error`. On the shed 503 `sfdc_load` is
 *   absent (the worker generates the 503 itself and has no origin load value to copy through), so `load` is `null`.
 *
 *   Load shedding is **per-realm** and is **not applied** to checkout (Shopper Baskets/Orders) or OCI. `shopper/auth`
 *   (SLAS) does participate in Cloudflare load shedding and can emit `WARN`/`THROTTLE`; SLAS additionally has its own
 *   per-tenant token rate limits with no advance signal.
 *
 * - **Rate limiting** (resolve path). An HTTP `429` logs at `warn`, with the raw `Retry-After` header value recorded
 *   verbatim (`retryAfter`, or `null` when the header is absent).
 *
 * # Composition order
 *
 * Designed to sit *innermost* (closest to the network fetch) so every real network response is observed once. Cache
 * hits served from `createDedupedFetch` do **not** re-emit a log — observation happens once per actual fetch.
 *
 * # Logging
 *
 *     [ApiClients] SCAPI health load GET /products/abc?...   {status: 'warn', load: '82'}
 *     [ApiClients] SCAPI health load GET /products/abc?...   {status: 'throttle', load: null}   (503 → error)
 *     [ApiClients] SCAPI health rate GET /products/abc?...   {retryAfter: '30'}
 */
export function createHealthObserverFetch(context: ContextLike, baseFetch: typeof fetch): typeof fetch {
    const getMethod = (input: URL | RequestInfo, init?: RequestInit) =>
        (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const getUrl = (input: URL | RequestInfo) =>
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    return async (input, init) => {
        const response = await baseFetch(input, init);
        const loadStatus = response.headers.get('sfdc_load_status')?.trim();
        if (loadStatus) {
            const method = getMethod(input, init);
            const url = getUrl(input);
            const load = response.headers.get('sfdc_load');
            const message = `${LOGGER_PREFIX} SCAPI health load ${method} ${maskUrl(url)}`;
            const meta = { status: loadStatus.toLowerCase(), load: load ?? null };
            const logger = getLogger(context);
            // Level is driven by status, not header value: a served response (non-503) is a warning; the shed 503 is an
            // error. A request that succeeded despite advertised pressure didn't actually fail.
            if (response.status === 503) {
                logger.error(message, meta);
            } else {
                logger.warn(message, meta);
            }
        } else if (response.status === 429) {
            const method = getMethod(input, init);
            const url = getUrl(input);
            const retryAfter = response.headers.get('Retry-After');
            getLogger(context).error(`${LOGGER_PREFIX} SCAPI health rate ${method} ${maskUrl(url)}`, {
                retryAfter: retryAfter ?? null,
            });
        }

        return response;
    };
}

/**
 * Get the SLAS client secret from environment variable.
 * Only returns the secret on the server - client secrets must never reach client code.
 *
 * @env COMMERCE_API_SLAS_SECRET - optional. SLAS private-client secret. Unset means a public SLAS client.
 *   Example: `'s3cr3t-value'`.
 */
export const getSlasClientSecret = (): string | undefined => {
    // Only access process.env on the server to avoid "process is not defined" on client
    if (typeof window !== 'undefined') {
        return undefined;
    }
    return process.env.COMMERCE_API_SLAS_SECRET;
};

/** The context headers a bearer client may forward to SCAPI. */
export const BEARER_CONTEXT_HEADERS = ['sfdc_usid', 'sfdc_dw_dnt', 'sfdc_shopper_context'] as const;

/**
 * Where the credentials of outgoing SCAPI requests come from. Set by the edge of a request (`publishRequestAuth`),
 * never by a caller of `createApiClients`:
 * - `session`: the storefront session in the router context (cookie-backed). The default.
 * - `bearer`: only the given SLAS access token, plus the listed context headers. The session's `sfdc_dwsid` is never
 *   sent, SLAS auth endpoints (login, token exchange) carry neither the token nor the headers, and a trusted agent
 *   session is refused (the two never combine).
 *
 * This is a different axis than `authMode` (whose identity the session carries).
 */
export type ScapiAuthentication =
    | { type: 'session' }
    | {
          type: 'bearer';
          token: string;
          contextHeaders?: Readonly<Partial<Record<(typeof BEARER_CONTEXT_HEADERS)[number], string>>>;
      };

/** The clients of one request, with the statistics of the calls they send to the network. */
export type ApiClients = AppClients & { stats: ApiClientStats };

/** Options that configure the clients and their outgoing SCAPI requests. */
export interface ScapiRequestOptions extends ApiClientOptions {
    /** Parent request signal. Aborting it aborts every network call the clients make. */
    signal?: AbortSignal;
}

/**
 * Create Commerce API clients with authentication middleware.
 *
 * API requests always target the B2C Commerce API endpoints directly (server-side). All SCAPI calls flow through
 * React Router loaders, actions, and resource routes.
 *
 * # Request-scoped fetch deduplication (opinionated reference implementation)
 *
 * The base `fetch` passed to the SCAPI clients is wrapped with `createDedupedFetch` so that identical concurrent
 * GET/HEAD calls within the same request share one underlying fetch promise, and any mutation
 * (POST/PUT/PATCH/DELETE) clears the registry on settle. This is an opinionated optimization that ships with the
 * storefront template — customers are free to keep, modify, replace, or remove it entirely (different cache scope,
 * eviction strategy, observability hooks, alternative key construction, etc.). The SDK surfaces it consumes are
 * the standard `fetch` injection point, which is openapi-fetch's public API, and `wrapPlatformFetch`, which keeps
 * a replacement on the platform transport on Cloudflare.
 *
 * Because the wrapper sits at the `fetch` layer, it covers every SCAPI request — including those issued via the
 * SDK's `clients.auth.*` and `clients.basket.*` helpers. See `createDedupedFetch` for the full behavior, including
 * caveats around middleware on cache hits. Successful reads remain cached for this request, not just while in flight.
 * Use `{readCache: 'bypass'}` for authoritative basket/context/inventory rereads: every GET/HEAD reaches the
 * underlying transport without reading or populating the registry, with the same middleware and no-store fetch
 * policy. This does not override backend cache policy, establish an atomic snapshot or protect a later write.
 *
 * # Hard timeout (opt-in)
 *
 * When the `MRT_REQUEST_TIMEOUT` environment variable is set (Managed Runtime provides this to communicate the
 * platform's per-request budget), every outgoing SCAPI fetch is bracketed with a hard timeout sourced from that
 * value. The timeout layer sits *under* the dedupe layer, so one timer governs each real network call: on expiry
 * the dedupe registry evicts the entry and every caller awaiting the same deduped promise rejects with a
 * `TimeoutError`. When the env var is unset (or invalid) the wrapper is a no-op. See `createTimeoutFetch`.
 *
 * # Cloudflare routing
 *
 * The transport is the SDK's (`wrapPlatformFetch`): the platform's `fetchScapi` where one is registered,
 * `globalThis.fetch` otherwise. The hard timeout applies on both. Both apply to built-in and
 * custom-API clients alike.
 *
 * ## Lifetime
 *
 * The registry is a module-local `WeakMap<RouterContextProvider, Map>`. Cache entries are dropped when:
 * 1. A mutation through any client settles — clears the registry so revalidating loaders re-fetch fresh data
 *    after actions that mutated SCAPI state.
 * 2. The request's `RouterContextProvider` is garbage-collected at end-of-request — the Map becomes unreachable.
 *
 * There's no timer, no LRU, no per-key TTL.
 *
 * ## No cross-request leakage
 *
 * Each request receives a fresh `RouterContextProvider`. Because the registry is keyed by that object and held in
 * a `WeakMap`, two requests never share a Map even if the underlying SCAPI URLs are byte-identical.
 *
 * ## Not a substitute for SCAPI server-side web-tier caching
 *
 * This dedupe layer is per-request, mutation-invalidated, and user-scoped — it collapses identical reads within a
 * single storefront request. SCAPI's server-side web-tier cache is cross-request, TTL-driven, and shared across users
 * for cacheable endpoints. The two layers are complementary, not substitutes: this one does nothing for cross-request
 * load, and SCAPI's cache does nothing for the N loaders/components in one render that all need the same basket.
 *
 * Every request the clients make must target the configured SCAPI origin (the SCAPI host, or `SCAPI_PROXY_HOST` when
 * set); a request to any other origin is rejected before it is sent.
 *
 * @param context - React Router context provider
 * @param requestOptions - Transport options applied to every SCAPI operation issued by the created clients
 * @param requestOptions.readCache - Set to 'bypass' for authoritative rereads.
 * @param requestOptions.signal - Parent request signal. Aborting it aborts every network call the clients make
 * @returns Configured commerce API clients, with `stats` for the calls they send to the network
 */
export function createApiClients(
    context: RouterContextProvider | Readonly<RouterContextProvider>,
    requestOptions: ScapiRequestOptions = {}
): ApiClients {
    const appOrigin = getAppOrigin(context);
    const config = getConfig(context);
    const { shortCode, callback, organizationId, clientId } = config.commerce.api;

    // Site and locale are always resolved by site context middleware.
    const siteCtx = context.get(siteContext);
    if (!siteCtx?.site?.id || !siteCtx.locale?.id) {
        throw new Error('Site context not initialized. Ensure site context middleware is configured.');
    }
    const siteId = siteCtx.site.id;
    const locale = siteCtx.locale.id;
    const scapiProxyHost = typeof window === 'undefined' ? process.env.SCAPI_PROXY_HOST : undefined;

    const baseUrl = scapiProxyHost || getScapiBaseUrl(shortCode);
    const scapiOrigin = new URL(baseUrl).origin;
    // Use absolute URL if provided, otherwise construct from app origin
    const redirectUri = callback && isAbsoluteURL(callback) ? callback : `${appOrigin}${callback || ''}`;

    const responseCredentials = new WeakMap<Response, string | null>();
    // `response` is absent when the failure is detected before a request is sent (no access token in the
    // session); `url` then names the request that would have been sent.
    const onAuthTokenInvalid = (response: Response | undefined, url: string | undefined = response?.url) => {
        if (context.get(trustedAgentContext)?.lifecycle.mode === 'active') requireTrustedAgentReauthorization(context);
        const failedCredential = response ? responseCredentials.get(response) : undefined;
        // Storage is cleared during refresh; credential hashes remain request-scoped.
        const recovery = context.get(completedLoginRecoveryContext);
        if (
            recovery?.refresh &&
            !recovery.failed &&
            failedCredential &&
            failedCredential === recovery.supersededCredential &&
            failedCredential !== recovery.recoveredCredential
        )
            return;
        // A loader still in flight with a token that recovery already replaced is expected to fail; flagging
        // it would make the recovery rethrow even though its refresh succeeded.
        if (failedCredential && context.get(supersededCredentialsContext).includes(failedCredential)) return;
        try {
            const authStorage = context.get(authStorageContext);
            if (authStorage && !authStorage.has('error')) {
                authStorage.set('error', AUTH_TOKEN_INVALID_ERROR);
                // Recorded for the recovery audit log; the API name only, never the path (it carries IDs).
                if (!context.get(authTokenInvalidApiContext)) {
                    context.set(authTokenInvalidApiContext, url ? getScapiApiName(url) : null);
                }
            }
        } catch {
            // Intentionally ignore if auth storage is unavailable (client-side)
        }
    };

    const getRequestAuth = async () => {
        const session = await context.get(authContext).ref;
        return clients.auth.resolveSCAPIRequestAuth({
            session,
            trackingConsent: session?.trackingConsent,
        });
    };

    // The statistics belong to the request signal the clients are bound to (the operation that runs inside the request)
    // or, without one, to the router context: clients of the same scope share them. The calls of an operation also
    // count in the statistics of the router context, the request's own.
    const { stats, count } = getApiClientStats(requestOptions.signal ?? context, context);

    // The fetch layers around the transport the SDK hands in (see `wrapPlatformFetch`): the
    // platform's `fetchScapi` where one is registered, else `globalThis.fetch` (read at call time, so late
    // stubs/polyfills are honored). Layer order is `dedupe(timeout(healthObserver(originBound(count(transport)))))`:
    //   - count innermost: `stats` counts each call that is sent and lets its guards refuse one first, so a refused call
    //     is never sent, a call the origin check rejects is not counted, and a read the dedupe collapses counts once.
    //   - origin-bound fetch next: rejects a non-SCAPI origin, merges the request signal and calls the counted transport.
    //   - SCAPI health observer next: every real network response is inspected so we log SCAPI's
    //     `sfdc_load_status` capacity pressure and HTTP 429 rate limiting once per actual fetch (not once per
    //     deduped caller). Detection/logging only — no retry.
    //   - timeout next: one timer governs EACH real network call — the deadline comes from the
    //     MRT-provided `MRT_REQUEST_TIMEOUT` env var.
    //   - dedupe outermost: identical concurrent reads collapse to one underlying fetch and one timer, then
    //     receive cloned copies of the resolved response. It wraps every SCAPI request for request-scoped GET/HEAD
    //     deduplication and mutation invalidation.
    // See `getApiClientStats`, `createHealthObserverFetch`, `createTimeoutFetch`, and `createDedupedFetch`.
    const layerFetch = (transport: typeof globalThis.fetch): typeof globalThis.fetch => {
        const countedTransport = count(transport);
        const originBoundFetch: typeof globalThis.fetch = (input, init) => {
            const requestUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
            if (new URL(requestUrl).origin !== scapiOrigin) {
                return Promise.reject(new Error('SCAPI request origin does not match the configured origin'));
            }
            const { signal } = requestOptions;
            if (!signal) return countedTransport(input, init);
            // The timeout wrapper hands down its own signal (timeout plus the caller's); the request signal is added to
            // it so that aborting the request and the fetch timeout both cancel the network call.
            return countedTransport(input, {
                ...init,
                signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
            });
        };
        return createDedupedFetch(
            context,
            createTimeoutFetch(
                context,
                createHealthObserverFetch(context, originBoundFetch),
                getMrtRequestTimeoutMs(),
                (url) =>
                    isPageMetaTagsRequest(url)
                        ? getPageMetaTagsRemainingMs(context, config.features?.pageMetaTags?.timeoutMs)
                        : null,
                (url) => (isPageMetaTagsRequest(url) ? getPageMetaTagsSignal(context) : undefined)
            ),
            requestOptions
        );
    };
    // The custom-API clients below use the very fetch the built-ins use.
    const dedupedFetch = wrapPlatformFetch(layerFetch);

    // Note: Currency is NOT passed as a global parameter because not all Shopper* APIs support it.
    // Each caller should read currency from context and pass it in their specific API calls.
    const clients = createCommerceApiClients({
        baseUrl,
        organizationId,
        siteId,
        locale,
        clientId,
        clientSecret: getSlasClientSecret(),
        clientContextTokenEnabled: config.auth?.clientContextTokenEnabled ?? false,
        authLogger: getLogger(context),
        getRequestAuth,
        redirectUri,
        onAuthTokenInvalid,
        proxyHost: scapiProxyHost, // SDK handles org ID rewriting and auth flow selection internally
        fetch: dedupedFetch,
    });

    // Keep DWSID session bridging in the template while runtime owns SCAPI authorization headers.
    const authMiddleware: Middleware = {
        async onRequest({ request }) {
            const url = new URL(request.url);
            if (url.origin !== scapiOrigin) {
                throw new Error('SCAPI request origin does not match the configured origin');
            }
            const isSlasAuthEndpoint = SLAS_AUTH_ENDPOINTS.some((path) => url.pathname.includes(path));
            if (!isSlasAuthEndpoint && context.get(completedLoginRecoveryContext)?.failed)
                throw new AuthTokenInvalidError();
            if (
                context.get(uncertainBasketHandoffContext) &&
                (url.pathname.includes('/baskets') || (request.method !== 'GET' && request.method !== 'HEAD'))
            ) {
                throw new Error('Login basket handoff remains uncertain');
            }

            // Read per request, not when the clients are created: a request that changes identity
            // publishes the new source before its next SCAPI call.
            const authentication = context.get(scapiAuthenticationContext);
            if (authentication.type === 'bearer') {
                request.headers.delete(DWSID_HEADER);
                // SLAS authenticates its own calls (credential login, token exchange): they carry neither the bearer
                // token nor the context headers. A bearer request signs in through them (password change).
                if (isSlasAuthEndpoint) return request;
                // A bearer token and a trusted agent session are different credential models. Whatever publishes
                // both on one request has a bug; refuse rather than send one identity with the other's credentials.
                if ((await context.get(authContext).ref)?.authMode === 'trusted-agent') {
                    throw new Error('Bearer authentication cannot carry a trusted agent session');
                }
                request.headers.set('Authorization', `Bearer ${authentication.token}`);
                for (const name of BEARER_CONTEXT_HEADERS) {
                    const value = authentication.contextHeaders?.[name];
                    if (value !== undefined) request.headers.set(name, value);
                    else request.headers.delete(name);
                }
                return request;
            }

            // Get the auth session from context
            const authPromise = context.get(authContext);
            const session = await authPromise.ref;
            if (
                !isSlasAuthEndpoint &&
                session?.authMode === 'trusted-agent' &&
                (context.get(trustedAgentContext)?.lifecycle.mode !== 'active' ||
                    context.get(trustedAgentContext)?.invalidated ||
                    !session.accessToken ||
                    !session.accessTokenExpiry ||
                    session.accessTokenExpiry <= Date.now())
            ) {
                requireTrustedAgentReauthorization(context);
                throw new AuthTokenInvalidError();
            }

            // Inject sfdc_dwsid when available:
            // - For SCAPI endpoints: always send it (maintains app-server affinity)
            // - For SLAS refresh_token calls: send it (reuses existing bridged session)
            // - For other SLAS calls (login, guest, social, passwordless): skip it
            //   so SLAS issues a fresh session-bridged dwsid for the new auth state
            if (session?.dwsid) {
                if (!isSlasAuthEndpoint) {
                    request.headers.set(DWSID_HEADER, session.dwsid);
                } else {
                    // For SLAS token endpoint, only send dwsid for refresh_token grant
                    const clonedRequest = request.clone();
                    const bodyText = await clonedRequest.text();
                    const params = new URLSearchParams(bodyText);
                    if (params.get('grant_type') === 'refresh_token') {
                        request.headers.set(DWSID_HEADER, session.dwsid);
                    }
                }
            }

            // CCT guests receive authorization from the runtime immediately before dispatch.
            if (
                !isSlasAuthEndpoint &&
                session &&
                session.authMode !== 'client-context-token' &&
                !request.headers.has('Authorization')
            ) {
                if (!session.accessToken) {
                    onAuthTokenInvalid(undefined, request.url);
                    throw new AuthTokenInvalidError('No access token in session');
                }
            }

            return request;
        },
        async onResponse({ request, response }) {
            const credential = request.headers.get('Authorization');
            responseCredentials.set(response, credential ? await fingerprintCredential(credential) : null);
            return response;
        },
    };

    // Provide compatibility with (previously) proxied requests and identify the source of requests
    // to SCAPI
    const identifyingHeadersMiddleware: Middleware = {
        onRequest({ request }) {
            request.headers.set('x-mobify', 'true');
            return request;
        },
    };

    const correlationMiddleware: Middleware = {
        onRequest({ request }) {
            const correlationId = context.get(correlationContext);
            if (correlationId) {
                // see https://developer.salesforce.com/docs/commerce/commerce-api/guide/scapi-logs-request-tracking.html
                request.headers.set('correlation-id', correlationId);
            }
            return request;
        },
    };

    /**
     * Middleware to ensure that at least one SCAPI call per route request detects maintenance mode from API responses.
     * It keeps track of all SCAPI requests running until the first response is received.
     */
    const requestMap = new Map<string, [Request, (...args: unknown[]) => void, (reason?: unknown) => void]>();
    const maintenanceMiddleware: Middleware = {
        onRequest({ request, id }) {
            if (isPageMetaTagsRequest(request.url)) return request;
            // oxlint-disable-next-line @typescript-eslint/no-empty-function
            let requestResolver: (...args: unknown[]) => void = () => {};
            // oxlint-disable-next-line @typescript-eslint/no-empty-function
            let requestRejecter: (reason?: unknown) => void = () => {};
            const promise = new Promise((resolve, reject) => {
                requestResolver = resolve;
                requestRejecter = reject;
            });
            // The maintenance gate may already be locked, in which case this promise is not retained by
            // maintenance.set(). Observe it immediately so a later transport failure cannot become an unhandled
            // rejection. The original promise remains rejected for maintenance.promise when it is retained.
            void promise.catch(() => undefined);
            requestMap.set(id, [request, requestResolver, requestRejecter]);

            const maintenance = context.get(maintenanceContext);
            void maintenance.set(request, promise);
            return request;
        },
        onResponse({ response, id }) {
            if (!requestMap.has(id)) return response;
            const maintenanceHeader = response.headers.get('sfdc_maintenance');
            const maintenance = context.get(maintenanceContext);
            const [originalRequest, requestResolver, requestRejecter] = requestMap.get(id) ?? [];

            if (
                originalRequest &&
                maintenance.gate(originalRequest) &&
                (maintenanceHeader === 'system' || maintenanceHeader === 'site')
            ) {
                // This will be handled by the middleware, which is waiting for the first promise to resolve
                requestRejecter?.(new Response('Maintenance', { status: 503 }));
                maintenance.detect();
            } else {
                requestResolver?.(response);
            }

            requestMap.delete(id);
            return response;
        },
        onError({ error, id }) {
            const [, , requestRejecter] = requestMap.get(id) ?? [];
            requestRejecter?.(error);
            requestMap.delete(id);
        },
    };

    /**
     * Logging middleware for SCAPI fetch requests.
     *
     * Logs all outgoing SCAPI requests on response with method, URL, status, duration, final query values, and
     * personalization mode.
     * - Success responses (< 400): logged at `debug` level
     * - Error responses (>= 400): logged at `error` level without query values, plus `debug` with query values
     * - Query values may contain sensitive shopper data and are therefore emitted only at `debug` level
     * - Server-side only
     *
     * @example
     * ```
     * [13:21:24.337] DEBUG: fetch GET /search/shopper-search/v1/.../product-search?q=shoes
     *     status: 200
     *     duration: 1280
     *     apiParams: { q: "shoes", personalized: "none" }
     *     personalizationMode: "automatic-none"
     * ```
     */
    const requestTimings = new Map<string, number>();
    const personalizationModes = new Map<string, 'automatic-none' | 'explicit'>();
    const loggingMiddleware: Middleware = {
        onRequest({ request, id }) {
            requestTimings.set(id, performance.now());
            return request;
        },
        onResponse({ request, response, id }) {
            const logger = getLogger(context);
            const url = new URL(request.url);
            const startTime = requestTimings.get(id);
            requestTimings.delete(id);
            const duration = startTime != null ? Math.round(performance.now() - startTime) : undefined;
            const metadata: Record<string, unknown> = {
                status: response.status,
                ...(duration != null && { duration }),
            };
            const apiParams = url.pathname.includes('/oauth2/trusted-agent')
                ? {}
                : Object.fromEntries(
                      [...new Set(url.searchParams.keys())].map((key) => {
                          const values = url.searchParams.getAll(key);
                          return [key, values.length === 1 ? values[0] : values];
                      })
                  );
            const personalizationMode = personalizationModes.get(id) ?? 'absent';
            personalizationModes.delete(id);
            const message = `${LOGGER_PREFIX} fetch ${request.method} ${maskSensitivePath(url.pathname)}`;
            if (response.status >= 400) {
                logger.error(message, metadata);
            }
            logger.debug(message, { ...metadata, apiParams, personalizationMode });
            return response;
        },
        onError({ id }) {
            requestTimings.delete(id);
            personalizationModes.delete(id);
        },
    };

    // Build clients from the declarative registry (see src/scapi/custom-clients.ts).
    // Each entry is either an *override* (key matches a built-in SDK client like
    // `shopperProducts`) or an *addition* (a new custom API). Overrides replace the SDK
    // client in place so middleware and helper rewiring stay consistent; additions are
    // spread onto `clients` afterwards.
    const globalParams = { organizationId, siteId, locale };
    const globalParamsWithoutLocale = { organizationId, siteId };
    const clientOptions = { querySerializer: defaultQuerySerializer, fetch: dedupedFetch };

    // Heterogeneous OperationMap shapes — at this layer we only need `use(middleware)`,
    // which every proxy client exposes.
    type MiddlewareCapable = { use(mw: Middleware): void };
    const additionEntries: Record<string, MiddlewareCapable> = {};
    const activeClients: ActiveClient[] = Object.entries(BUILT_IN_CLIENT_DEFAULTS).flatMap(([key, { basePath }]) => {
        const client = clients[key as keyof typeof BUILT_IN_CLIENT_DEFAULTS];
        return client && 'use' in client
            ? [{ key, provenance: 'built-in' as const, basePath, expectedBaseUrl: `${baseUrl}${basePath}`, client }]
            : [];
    });
    let shopperLoginOverridden = false;
    let shopperBasketsV2Overridden = false;

    // Each custom key becomes a property on the returned clients object, so keys must be unique.
    const seenKeys = new Set<string>();
    for (const { key } of customClients as readonly CustomClientConfigEntry[]) {
        if (seenKeys.has(key)) {
            throw new Error(`Duplicate custom client key '${key}' in customClients registry.`);
        }
        seenKeys.add(key);
    }

    for (const {
        key,
        apiType,
        basePath,
        ops,
        locale: supportsLocale,
        orgPrefix,
        serviceAccount,
    } of customClients as readonly CustomClientConfigEntry[]) {
        const orgPath = orgPrefix ? `/organizations/${organizationId}` : '';
        const expectedBaseUrl = `${baseUrl}${basePath}${orgPath}`;
        // Older generated registries do not include apiType. Preserve their behavior
        // by recognizing the canonical SLAS endpoint while new registries persist it.
        const resolvedApiType =
            apiType ?? (key === 'shopperLogin' || basePath === '/shopper/auth/v1' ? 'slas' : 'scapi');
        const createCustomClient = resolvedApiType === 'slas' ? clients.createSLASClient : clients.createSCAPIClient;
        const c = createCustomClient(
            createOpenApiFetchClient({ baseUrl: expectedBaseUrl, ...clientOptions }),
            ops,
            supportsLocale ? globalParams : globalParamsWithoutLocale,
            { serviceAccount }
        );

        if (key in BUILT_IN_CLIENT_DEFAULTS) {
            // Substitute the SDK client and its active-client metadata in place.
            (clients as unknown as Record<string, MiddlewareCapable>)[key] = c;
            const activeClient = activeClients.find((entry) => entry.key === key);
            if (activeClient) {
                activeClient.provenance = 'override';
                activeClient.basePath = basePath;
                activeClient.expectedBaseUrl = expectedBaseUrl;
                activeClient.client = c;
            }
            if (key === 'shopperLogin') shopperLoginOverridden = true;
            if (key === 'shopperBasketsV2') shopperBasketsV2Overridden = true;
        } else {
            additionEntries[key] = c;
            activeClients.push({
                key,
                provenance: 'custom',
                basePath,
                expectedBaseUrl,
                client: c,
            });
        }
    }

    // Rebuild auth/basket helpers when their underlying clients are overridden so the
    // helper namespaces talk to the override schema rather than the original SDK client.
    if (shopperLoginOverridden) {
        clients.auth = createAuthHelpers({
            // oxlint-disable-next-line @typescript-eslint/no-explicit-any
            shopperLoginClient: clients.shopperLogin as any,
            clientId,
            clientSecret: getSlasClientSecret(),
            logger: getLogger(context),
            redirectUri,
            organizationId,
            siteId,
            baseUrl,
            ...(scapiProxyHost ? { proxyHost: scapiProxyHost } : {}),
        });
    }
    if (shopperBasketsV2Overridden) {
        // oxlint-disable-next-line @typescript-eslint/no-explicit-any
        clients.basket = createBasketHelpers({ shopperBasketsClient: clients.shopperBasketsV2 as any });
    }

    // Apply middleware to all clients (base SDK clients + override + addition clients)
    const applyToAllClients = (mw: Middleware) => {
        activeClients.forEach(({ client }) => client.use(mw));
    };

    const appClients = { ...clients, ...additionEntries, use: applyToAllClients, stats } as ApiClients;

    // Apply context-registered SCAPI middleware factories. The context
    // default is `null` — only middleware that actually registered
    // factories for this request will have populated the registry.
    // Synthetic-response middleware runs first. Each phase preserves registry insertion order.
    const registry = context.get(scapiMiddlewareContext);
    const applyRegistryPhase = (phase: 'synthetic' | 'ordinary') => {
        if (!registry) return;
        const selectsSyntheticResponses = phase === 'synthetic';
        for (const entry of registry.entries()) {
            // openapi-fetch stops the chain when onRequest returns a Response and skips all response/error handlers.
            // Run those entries before stateful middleware so they cannot leave cleanup state pending.
            if ((entry.mayReturnResponse === true) !== selectsSyntheticResponses) continue;
            const middleware = entry.factory(context, appClients);
            if (!middleware) continue;
            // A synthetic response ends the chain, so it would skip the final degraded check below. Refuse it up front.
            if (selectsSyntheticResponses && middleware.onRequest) {
                const onRequest = middleware.onRequest.bind(middleware);
                middleware.onRequest = (args) => {
                    if (isContextDegraded(context)) throw contextDegradedError();
                    return onRequest(args);
                };
            }

            if (entry.clients) {
                for (const clientName of entry.clients) {
                    clients[clientName].use(middleware);
                }
            } else {
                applyToAllClients(middleware);
            }
        }
    };

    // A host owns commerce policy; the transport preserves its early-rejection ordering.
    registerCommerceGuards(context, activeClients, async (basketId, signal) => {
        const { data: basket } = await createApiClients(context, {
            readCache: 'bypass',
        }).shopperBasketsV2.getBasket({ params: { path: { basketId } }, signal });
        return basket;
    });

    // Synthetic Page Designer responses must run before middleware that creates response cleanup state.
    applyRegistryPhase('synthetic');

    // openapi-fetch runs onRequest in registration order and response/error handlers in reverse.
    if (typeof window === 'undefined') applyToAllClients(loggingMiddleware);
    applyToAllClients(correlationMiddleware);
    applyToAllClients(authMiddleware);
    applyToAllClients(identifyingHeadersMiddleware);
    if (typeof window === 'undefined') applyToAllClients(maintenanceMiddleware);

    applyRegistryPhase('ordinary');

    // Classification must observe the final request after all template-owned global request shaping. Register it last
    // so its detached snapshot includes effective destinations, query values, and response-affecting headers.
    for (const activeClient of activeClients) {
        const classification = createNonPersonalizedResponseMiddleware({
            client: activeClient.key,
            provenance: activeClient.provenance,
            clientBasePath: activeClient.basePath,
            expectedBaseUrl: activeClient.expectedBaseUrl,
            classifier: defaultNonPersonalizedResponseClassifier,
            onError(_error, metadata) {
                getLogger(context).error(`${LOGGER_PREFIX} non-personalized response classification failed`, {
                    ...metadata,
                });
            },
            onPersonalization(id, mode) {
                personalizationModes.set(id, mode);
            },
        });
        // Invariant: every request path must pass through one of the two degraded checks, this classification
        // `onRequest` or the synthetic-response wrapper in `applyRegistryPhase`. A new middleware kind that returns
        // a response or skips `onRequest` would bypass the guard, so extend a check before adding one.
        // Fail closed while native context reconciliation is unavailable: after every request-shaping middleware,
        // only requests the reviewed classifier marked `personalized=none` may proceed. A caller-supplied
        // `personalized` value does not count, and non-GET or unreviewed operations are never classified.
        const classify = classification.onRequest?.bind(classification);
        if (classify) {
            classification.onRequest = (args) => {
                const result = classify(args);
                if (
                    isContextDegraded(context) &&
                    activeClient.key !== DEGRADED_EXEMPT_CLIENT &&
                    (DEGRADED_BLOCKED_CLIENTS.has(activeClient.key) ||
                        hasContextDependentExpansion(args.request.url) ||
                        (activeClient.key === 'shopperSearch' && SEARCH_SUGGESTIONS_PATH.test(args.schemaPath)) ||
                        (personalizationModes.get(args.id) !== 'automatic-none' &&
                            !isExplicitNonPersonalizedCategoryRead(activeClient, args.request, args.schemaPath)))
                ) {
                    personalizationModes.delete(args.id);
                    throw contextDegradedError();
                }
                return result;
            };
        }
        activeClient.client.use(classification);
    }

    return appClients;
}

/**
 * Navigation reads category trees with an explicit `personalized=none`. Category payloads carry no price,
 * promotion or inventory data, so that one reviewed shape stays available while context is degraded. It applies only
 * to the built-in Shopper Products transport (never an override or custom client), and only when the final request,
 * after all middleware, still targets the category operation on the expected SCAPI host.
 */
function isExplicitNonPersonalizedCategoryRead(
    client: Pick<ActiveClient, 'key' | 'provenance' | 'basePath' | 'expectedBaseUrl'>,
    request: Request,
    schemaPath: string
): boolean {
    if (client.key !== 'shopperProducts' || client.provenance !== 'built-in') return false;
    if (request.method !== 'GET' || !/\/categories(\/|$)/.test(schemaPath)) return false;
    const url = new URL(request.url);
    return (
        url.origin === new URL(client.expectedBaseUrl).origin &&
        url.pathname.startsWith(`${client.basePath}/organizations/`) &&
        /\/categories(\/|$)/.test(url.pathname) &&
        url.searchParams.getAll('personalized').join() === 'none'
    );
}

/** Bind to the final merchant-configured ShopperLogin client, including overrides and transport middleware. */
export function createTrustedAgentClient(context: Readonly<RouterContextProvider>) {
    return createTrustedAgentHelpers({
        ...getTrustedAgentSettings(context),
        shopperLoginClient: createApiClients(context).shopperLogin,
    });
}
