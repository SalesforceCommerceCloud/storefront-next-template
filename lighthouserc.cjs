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
const vertical = process.env.VERTICAL ?? 'fashion';
// Per-vertical Lighthouse script/document ceilings. This branch (@W-23493124@) and main each raised
// sizes independently; on merge we keep the LARGER ceiling per vertical so neither side's headroom
// regresses.
//   - Footwear PDP: both sides land at 486 KB (this branch's main-baseline-drift absorption; main's
//     canonical `useVariationMedia` hook W-24144914 + Shopper Agent shell helper W-24210721). The
//     attribution feature this PR adds is not the cause — it contributes ~91B (482092 without vs
//     482183 with, within run-to-run noise).
//   - Cart: footwear 538 KB (this branch, above main's 535 KB) plus main's luxury tier, raised to
//     536 KB (luxury joined the Lighthouse matrix in W-24144914); other verticals stay at 530 KB.
//   - Luxury drift (post-merge CI): the merged shared shell (this branch's attribution capture +
//     main's baseline) pushed luxury just past two tiers — home 411584 (> the shared 411 KB) and
//     cart 534285 (> the 533 KB luxury tier). Both are luxury-only overages (the other five verticals
//     still pass unchanged), so luxury takes a dedicated 413 KB home tier and a 536 KB cart ceiling,
//     each with modest headroom (~1.4-1.7 KB) over the measured median.
// Raised for the inline Add-to-Cart quantity stepper (@W-24184213@). ProductCartActions grew to
// host the stepper's error boundary, Suspense fallback, and lazy-loaded controller; it's reachable
// eagerly from the cart-item edit modal (cart route) and from every vertical's PDP. Three size
// mitigations already landed in this branch (deduping the fallback button markup, lazy-loading the
// connected controller, splitting the child-product gallery into its own chunk) before these ceilings
// were touched.
//   - PDP zoom (@W-24184223@, 2026-09-21, merged from main): the accessible image-zoom feature
//     extracts the shared gallery rendering out of `image-gallery/index.tsx` into
//     `image-gallery/gallery-content.tsx` so ProductZoomGallery can reuse it without duplicating
//     markup. That seam ships to every vertical's product page; the lightbox chunk stays lazy-loaded.
// Both features land on the shared PDP/home product-view chunks, so on merge we keep the LARGER
// ceiling per vertical and re-measured the combined build. Per-route numbers are CI-measured.
// Home tiers absorb baseline drift the rebase pulled in from main's stepper (@W-24184213@), not this
// PR (CI medians: luxury 415294, footwear 413151, cosmetic 411404, furniture 411099).
// Raised across the non-canonical home tiers for the mini-cart close-flush confirmation toast
// (@W-24310245@): the fix mounts a root-level CartMutationToastWatcher plus a tiny module-scoped mutation
// registry so a quantity change or remove that was flushed as the drawer closed still fires its toast after
// the owning line item unmounted. That watcher and its store ship in the shared root chunk every page loads,
// adding ~1.6 KB (measured uniformly on cosmetic/footwear/luxury, which the furniture-only home commits do
// not touch, so the growth is attributable to this fix, not baseline drift). CI medians rose to luxury
// 417596, footwear 415592, cosmetic 413822, furniture 413507; each tier keeps ~1.5 KB headroom. Lazy-loading
// the toast leaf was rejected: the async import gap lets React Router purge the settled fetcher before the
// leaf re-attaches, reintroducing the lost-toast bug. Fashion/foundations (411000) still pass, untouched.
// Raised ~2.4 KB on the non-canonical home tiers for the native preferred-store selection workflow
// (@W-24887497@): the root-mounted selection provider, serialized selection coordinator and store-locator
// provider/store changes ship in the shared root chunk every page loads. The chooser UI is already
// lazy-loaded and the coordinator cannot be (its first-gesture ordering depends on synchronous creation),
// so the growth stays in the root chunk. CI medians: luxury 420276, footwear 417835, furniture 416134,
// cosmetic 415926; each tier keeps ~1.5 KB headroom. Fashion/foundations (411000) still passed then.
// Raised again for the shop-by-store merge into main (@W-24926803@): the merged root chunk grew every tier
// (CI medians: fashion 412386, foundations 411750, footwear 419503, furniture 417653, luxury 422013), so
// each tier keeps ~1.5 KB headroom over its median, including fashion/foundations.
// Raised again after merging the trusted-agent work with main's store-qualified pricing: every tier grew 0.5-3 KB
// (CI medians, home: fashion 419766, foundations 418961, footwear 426560, furniture 424040, cosmetic 424204,
// luxury 429608, grocery 428811), and each tier keeps ~1.5 KB headroom. Fashion and foundations share the default tier.
// Grocery raised again for the one-row header's Departments dropdown (pages.navigation.categoryRow), whose Radix
// dropdown-menu code ships in the shared header chunk: CI median 439097 B against the 430400 B ceiling, so the tier rises ~10 KB.
// Non-grocery tiers raised after merging main (the department bar and the other changes that landed with it grew
// the shared chunks; this PR adds no runtime code outside the grocery overlay). CI, identical across all seven runs,
// home: fashion 421304, footwear 428186, cosmetic 425931, luxury 431319; PDP: fashion 499007, foundations 498463,
// footwear 517091, luxury 502671. Each tier keeps ~1.5 KB headroom; the furniture home tier shares cosmetic's.
// Current-main CI script medians (seven identical runs each) exceed the prior ceilings after Cloudflare support:
// Home fashion 423210, footwear 430068, cosmetic 428027, furniture 427955, luxury 433555 B;
// PDP footwear 518658, foundations 500198, luxury 504644, grocery 516380 B.
// Only failing tiers are updated, keeping about 1.5 KB headroom; score/document/cart limits stay unchanged.
// Combined Grocery/main mirror on the native US/USD fixture: Home 456778 B in all seven local runs.
// Grocery keeps about 1.5 KB headroom; other verticals and score requirements are unchanged.
// Merge keeps the higher independently measured ceiling per vertical. Main contributes
// foundations/default Home 424700 B and cosmetic PDP 505700 B; score requirements stay unchanged.
// Combined main tab-bar/toast and Grocery changes, measured on both PR heads (seven identical
// script-size results per route): Home fashion 425496, cosmetic 430203, foundations 424797,
// footwear 432347, furniture 430270, luxury 435613 B; PDP foundations 502527, footwear 520944,
// furniture 518830, luxury 506730, grocery 519617 B. Only failing tiers gain about 1.5 KB
// headroom. Grocery Home, cosmetic/fashion PDP, cart, document and score limits stay unchanged.
// Merge with main's CCT integration: retain the higher measured script ceiling per vertical.
// Verify the combined artifact before any further adjustment; score/document/cart limits are unchanged.
// The combined Grocery PDP measured 521716 B in a local CI-mode byte audit after CCT integration.
// Its PDP tier retains about 1.5 KB headroom; Grocery Home/cart and all score limits stay unchanged.
// W-25060762 delivery-slots routes land on the shared root chunk, adding ~600-930 B to home across
// all verticals. CI medians: luxury 439975, footwear 436992, cosmetic/furniture ~434700, fashion 430230,
// foundations 429528. Each tier raised to ~1.5 KB above its measured median.
// Baseline drift on main, not this PR (W-24310357 only adds the grocery extension default and a mirror merge hook, no
// client code): CI measured the same bytes before and after merging main, and unrelated PRs fail the same jobs.
// Measured (seven identical runs each) vs prior ceiling. Home: fashion 432089/431800, footwear 438847/438500,
// grocery 458445/458300, luxury 441746/441500. PDP: foundations 509480/509400, furniture 525706/525400,
// footwear 527798/527600, grocery 527357/527200, luxury 513048/512900. Each failing tier is raised to ~1.5 KB above
// its measurement; cosmetic and the fashion PDP tier still pass. Cart, document and score limits are unchanged.
// Cosmetic/furniture home raised 436400 -> 438100: CI measured 436624 B (seven identical runs) after main's
// consent (#3234) and DIS-realm warning (#3249) changes grew the shared chunks. The Vercel runtime PR adds
// no client bytes (byte-identical client build against its base). ~1.5 KB headroom; other tiers unchanged.
// Re-measured after the SCAPI resource-guard change (CI medians, seven runs identical per route). This change
// drops the browser-route query allowlist and adds a small SDK guard module, so its net bundle impact is
// ~neutral; the overages are main baseline drift. Only breaching tiers rise, to ~1.5 KB above the measured
// median. Home: fashion 432069, footwear 438800, grocery 458419, luxury 441725. PDP: foundations 509517,
// luxury 513004, furniture 525604, grocery 527359, footwear 527746. On merge with main we keep the larger
// ceiling per tier (cosmetic/furniture take main's 438100). Cart, document and score limits are unchanged.
// W-25126602 grocery delivery-slots overlays (store-locator badge, home-store-prompt, StoreLocator)
// add extra code to the grocery home bundle. CI median: grocery 461989 B. Tier raised to ~1.5 KB headroom.
// W-25301401 preview route reporting reads SiteContext in PageDesignerProvider and adds siteId/localeId to
// ClientRouteChanged, adding ~650 B to the shared client chunk. CI, all seven runs, home: fashion 434442,
// foundations 433759, cosmetic 439471, furniture 438885, footwear 440403, luxury 444813 B. Each failing tier is
// raised to ~1.5 KB above its highest measurement; grocery, cart, document and score limits are unchanged.
// Resolved merchant metadata renders in the initial head. Luxury CI measured Home at 447190 B
// and PDP at 516644 B (seven identical runs each). Keep about 1.5 KB of measured headroom.
// Controlled base/feature builds add 198 gzip B on Home and save 79 B on PDP, with unchanged static request counts.
const homeScriptSizeLimit =
    vertical === 'luxury'
        ? 448700
        : vertical === 'footwear'
          ? 445000
          : vertical === 'grocery'
            ? 463500
            : vertical === 'cosmetic' || vertical === 'furniture'
              ? 445000
              : 440000;
// Product ceilings re-measured after the latest upstream/main merge: the combined PDP chunk landed a
// touch above the earlier raise on the three verticals that carry the most PDP code (CI medians:
// footwear 499656, luxury 491466, cosmetic 486286). Each ceiling sits ~1.5 KB above its measured
// median. Cosmetic and luxury get their own tiers so the fashion/foundations default (485 KB), which
// still passes, keeps its existing headroom.
// Furniture raised 489000 -> 495000 (@W-24184219@): its 489 KB tier was a carryover that was never
// re-measured against the inline Add-to-Cart stepper baseline, and post-#2790 main merges drifted the
// shared PDP chunk up. Furniture now medians 493467 across the five CI runs. This PR (opt-in quantity
// mode) only adds a ~30 B config literal to the furniture config, so it is not the cause; 495000 keeps
// the file's ~1.5 KB headroom over the measured median.
// Furniture PDP raised 495000 -> 498000 for the same close-flush watcher (@W-24310245@): the shared root
// chunk lands on the product view too, so furniture's PDP median rose to 496618. 498000 keeps ~1.4 KB
// headroom. The other verticals' PDP tiers still pass (only furniture breached here) and stay untouched.
// Raised for the shop-by-store merge into main (@W-24926803@): the larger shared root chunk and the
// root-mounted store-locator provider land on the product view too (CI medians: footwear 505826,
// furniture 503827, cosmetic 492150, fashion 487549, grocery 487320, foundations 487034). Each tier keeps
// ~1.5 KB headroom; luxury still passes and is untouched.
// Raised again with the home tiers above (CI medians: footwear 512823, furniture 513190, cosmetic 498923, luxury 499847,
// fashion 494804, foundations 494303, grocery 496284). Grocery gets its own tier because it lands above the shared default.
// Store entry (W-24858769), after deferring optional UI/actions: all seven CI runs measured
// fashion 496543 B, cosmetic 500975 B, footwear 514425 B and grocery 498081 B. The PDP-only
// increases below add 600–1000 B and retain 519–575 B headroom. Foundations keeps its passing
// 496400 B ceiling; homepage/cart bytes, document budgets and performance scores are unchanged.
// Art-directed DynamicImage `src` arrays add the source-scoping module to the shared product-view chunk
// (CI, all seven runs: footwear 515112 B, foundations 496600 B, grocery 498627 B, fashion 497228 B). Those four
// tiers rise by ~1.5 KB; cosmetic, furniture and luxury still pass and are untouched.
// Cosmetic PDP drift (CI, all seven runs: 502102 B against the 501500 B ceiling) raises its tier by ~2.1 KB.
// Grocery PDP (CI median 500199 B against 500100 B) picks up the same header dropdown code, so its tier rises ~1.6 KB.
// Combined Grocery/main against CI's RefArchGlobal PDP, seven identical runs: Grocery 514292 B,
// furniture 515702 B. These two tiers retain about 1.5 KB headroom; score requirements stay unchanged.
// Safe browsing while store context fails (W-24876113): the PDP client chunk grows by 300-450 B. CI, all seven runs:
// footwear 524486 B, foundations 506149 B, furniture 522403 B, luxury 509881 B. Only these four tiers rise, each to
// ~1.5 KB above its measurement; cosmetic, grocery and fashion still pass. Score, document and cart limits are unchanged.
// W-25060762 GraphQL BFF config (excludeRoutes in app config) adds ~200 B to PDP pages. CI medians: footwear 526124,
// foundations 507908, furniture 523932. Each tier raised to ~1.5 KB above measured. Luxury PDP: CI measured 511409, raised to 512900.
// W-25025484 grocery PDP editorial (BrandContent + "Goes well with" rail) adds components to the shared grocery
// product-view chunk. CI median (all seven runs): 531288 B. Grocery PDP ceiling raised to ~1.5 KB headroom;
// other verticals and score/document/cart limits unchanged.
// react-router 7.18.5 grows the shared client chunk by ~0.5 KB. CI, all seven runs: fashion 506376 B, cosmetic 510661 B.
// Only those two tiers failed; each is raised to ~1.5 KB above its measurement.
// Adding `/robots.txt` to url.excludeRoutes (@W-24752439@) grows the app config shipped to the client by ~120-390 B on
// home and PDP. CI, failing tiers only: home fashion/foundations default 432131, footwear 438886, grocery 458489,
// luxury 441790; PDP footwear 527837, luxury 513092, furniture 525747, grocery 527401, foundations 509523. Each failing
// tier is raised to ~1.5 KB above its measurement; cosmetic and the cart/document limits are unchanged.
// W-25126602 grocery delivery-slots overlays add extra PDP code. CI median: grocery 535188 B after main merge. Tier raised to ~1.5 KB headroom.
// W-25301401 preview route reporting (same shared-chunk growth as home). CI, all seven runs: fashion 510502 B,
// cosmetic 513436 B; after rebasing onto main, foundations 511210 B, grocery 537192 B, luxury 515145 B. Only
// those five tiers failed; each is raised to ~1.5 KB above its measurement.
// Dense PLP sync with main (W-24670672, W-24670674): PDP script size, seven identical CI runs each: furniture 527485 B,
// grocery 538994 B. Only those two tiers failed; each is raised to ~1.5 KB above its measurement.
const productScriptSizeLimit =
    vertical === 'footwear'
        ? 535000
        : vertical === 'luxury'
          ? 518200
          : vertical === 'furniture'
            ? 529000
            : vertical === 'cosmetic'
              ? 520000
              : vertical === 'grocery'
                ? 540500
                : vertical === 'foundations'
                  ? 515000
                  : 515000;
const productDocumentSizeLimit = vertical === 'furniture' ? 69000 : 55000;
// The same seven-run Grocery mirror check measured Cart at 546157 B in every run.
// Shopper Agent locale forwarding (W-25010610) adds the locale/translation option mapping to the shared
// client code. Grocery measured 547779 B in all seven CI runs, so retain the usual ~1.5 KB headroom.
// OAuth branch cart measurements were stable over seven CI runs: fashion 536383 B, foundations 536155 B,
// cosmetic 538465 B, furniture 537466 B, luxury 546158 B and grocery 549770 B. Keep ~1.5 KB headroom.
const cartScriptSizeLimit =
    vertical === 'footwear'
        ? 543000
        : vertical === 'luxury'
          ? 547700
          : vertical === 'grocery'
            ? 551300
            : vertical === 'cosmetic'
              ? 540000
              : vertical === 'furniture'
                ? 539000
                : vertical === 'foundations'
                  ? 537700
                  : 538000;
/**
 * Lighthouse route configuration.
 *
 * @env LIGHTHOUSE_BASE_URL Optional LHCI preview origin. Defaults to
 * `http://localhost:3001` (for example, `http://localhost:3001`).
 * @env LIGHTHOUSE_PATHS Optional comma-separated target-valid paths. Defaults
 * to `/,/cart` for compatibility and local runs (for example,
 * `/Furniture/en-US/,/Furniture/en-US/cart`).
 */
const lighthouseBaseUrl = process.env.LIGHTHOUSE_BASE_URL ?? 'http://localhost:3001';
const lighthousePaths = (process.env.LIGHTHOUSE_PATHS ?? '/,/cart')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

// Advisory engineering budgets; calibrate against each storefront's routes and integrations.
// Total includes the document and all resource types. Keep byte budgets alongside counts.
const resourceCountWarnings = {
    'resource-summary:script:count': ['warn', { maxNumericValue: 200, aggregationMethod: 'median' }],
    'resource-summary:total:count': ['warn', { maxNumericValue: 200, aggregationMethod: 'median' }],
};

module.exports = {
    ci: {
        collect: {
            // Seven runs per URL: scores swing widely run to run (0.28-0.90 observed on one URL), and the
            // median of seven is far less sensitive to a single cold or CPU-starved run than the median of five.
            numberOfRuns: 7,
            // CI starts and warms the server itself (LIGHTHOUSE_SERVER_RUNNING=true) so the first measured
            // run does not pay for cold SSR. Locally, LHCI boots the server.
            ...(process.env.LIGHTHOUSE_SERVER_RUNNING === 'true'
                ? {}
                : {
                      startServerCommand:
                          'cross-env NODE_OPTIONS=--conditions=dev-data-store pnpm start --port 3001',
                      startServerReadyPattern: 'SFCC Storefront Next',
                      startServerReadyTimeout: 30000,
                  }),
            url: lighthousePaths.map((pathname) => new URL(pathname, lighthouseBaseUrl).toString()),
            settings: {
                chromeFlags: '--no-sandbox --disable-dev-shm-usage',
                formFactor: 'mobile',
                screenEmulation: {
                    mobile: true,
                    width: 360,
                    height: 780,
                    deviceScaleFactor: 3,
                    disabled: false,
                },
                throttling: {
                    rttMs: 100,
                    cpuSlowdownMultiplier: 3.5,
                    downloadThroughputKbps: 9000,
                    uploadThroughputKbps: 3000,
                },
                extraHeaders: {
                    Cookie: 'dw_dnt=1;',
                },
            },
        },
        assert: {
            // TEMPORARY (2026-06-19): `categories:best-practices` lowered from 0.96 to 0.7.
            // The cause is external to this codebase: the DIS image CDN edge (fronted by
            // Cloudflare) began setting a `_cfuvid` third-party cookie on every image
            // response. Chrome flags it, failing the `third-party-cookies` (weight 5) and
            // `inspector-issues` (weight 1) audits, which drops the category score to ~0.79
            // (home) / ~0.75 (product) on every branch — no code change can fix it here.
            // RESTORE to 0.96 once the cookie is removed at the CDN. Mirrors the retail-app
            // baseline (`template-retail-rsc-app/lighthouserc.cjs`, #2074).
            //
            // LHCI tests each `matchingUrlPattern` against the page's final URL after redirects. A URL
            // that matches no pattern is scored but never asserted, so a pattern must name the route
            // segment the app actually serves (`/p/` for products, `/c/` for categories).
            assertMatrix: [
                {
                    matchingUrlPattern: '.*\\/$',
                    assertions: {
                        'is-on-https': 'off',
                        'redirects-http': 'off',
                        'render-blocking-resources': ['warn', { maxNumericValue: 0 }],
                        ...resourceCountWarnings,
                        'categories:performance': ['error', { minScore: vertical === 'luxury' ? 0.6 : 0.65, aggregationMethod: 'median' }],
                        'categories:accessibility': ['error', { minScore: 0.91, aggregationMethod: 'median' }],
                        'categories:seo': ['error', { minScore: 0.91, aggregationMethod: 'median' }],
                        'categories:best-practices': ['error', { minScore: 0.7, aggregationMethod: 'median' }],
                        'resource-summary:script:size': [
                            'error',
                            { maxNumericValue: homeScriptSizeLimit, aggregationMethod: 'median' },
                        ],
                        'resource-summary:document:size': [
                            'error',
                            { maxNumericValue: 54000, aggregationMethod: 'median' },
                        ],
                    },
                },
                {
                    matchingUrlPattern: '/c/',
                    assertions: {
                        'is-on-https': 'off',
                        'redirects-http': 'off',
                        'render-blocking-resources': ['warn', { maxNumericValue: 0 }],
                        ...resourceCountWarnings,
                        'categories:performance': ['error', { minScore: 0.67, aggregationMethod: 'median' }],
                        'categories:accessibility': ['error', { minScore: 0.91, aggregationMethod: 'median' }],
                        'categories:seo': ['error', { minScore: 0.91, aggregationMethod: 'median' }],
                        'categories:best-practices': ['error', { minScore: 0.7, aggregationMethod: 'median' }],
                        'resource-summary:script:size': [
                            'error',
                            { maxNumericValue: 365000, aggregationMethod: 'median' },
                        ],
                        'resource-summary:document:size': [
                            'error',
                            { maxNumericValue: 60000, aggregationMethod: 'median' },
                        ],
                    },
                },
                {
                    matchingUrlPattern: '/p/',
                    assertions: {
                        'is-on-https': 'off',
                        'redirects-http': 'off',
                        'render-blocking-resources': ['warn', { maxNumericValue: 0 }],
                        ...resourceCountWarnings,
                        'categories:performance': ['error', { minScore: 0.6, aggregationMethod: 'median' }],
                        'categories:accessibility': ['error', { minScore: 0.91, aggregationMethod: 'median' }],
                        'categories:seo': ['error', { minScore: 0.91, aggregationMethod: 'median' }],
                        'categories:best-practices': ['error', { minScore: 0.7, aggregationMethod: 'median' }],
                        // Per-vertical ceilings above (`productScriptSizeLimit`) absorb each vertical's
                        // own PDP baseline: footwear's size/width/colorway controls and SEO URL generator
                        // plus its zoom trigger, furniture's product overlay plus its zoom trigger,
                        // luxury's baseline drift plus the shared gallery-content extraction, and
                        // cosmetic's shared gallery-content extraction alone. See the top-of-file comment
                        // for the measured medians behind each tier.
                        'resource-summary:script:size': [
                            'error',
                            { maxNumericValue: productScriptSizeLimit, aggregationMethod: 'median' },
                        ],
                        // Furniture's PDP server-renders its service configuration and recommendation
                        // rails. Its measured mirrored document median is 68051 B across five runs.
                        'resource-summary:document:size': [
                            'error',
                            { maxNumericValue: productDocumentSizeLimit, aggregationMethod: 'median' },
                        ],
                    },
                },
                {
                    matchingUrlPattern: '.*cart.*',
                    assertions: {
                        'is-on-https': 'off',
                        'redirects-http': 'off',
                        'render-blocking-resources': ['warn', { maxNumericValue: 0 }],
                        ...resourceCountWarnings,
                        'categories:performance': ['error', { minScore: 0.64, aggregationMethod: 'median' }],
                        'categories:accessibility': ['error', { minScore: 0.91, aggregationMethod: 'median' }],
                        // The cart is intentionally `noindex,nofollow` (shopper-specific, transactional). Lighthouse
                        // weights `is-crawlable` so that failing it always fails the SEO category, so the category
                        // score can't be asserted on a noindex page. Turn off the category and `is-crawlable` (LHCI
                        // can only assert a minimum score, so the noindex itself is covered by the `_app.cart` route
                        // test) and hold the remaining page-level SEO audits to a full score.
                        // `robots-txt` is site-level and covered by the other URLs. Apply the same block to any
                        // other page that must stay out of search (account, checkout).
                        'categories:seo': 'off',
                        'is-crawlable': 'off',
                        'document-title': ['error', { minScore: 1 }],
                        'meta-description': ['error', { minScore: 1 }],
                        'http-status-code': ['error', { minScore: 1 }],
                        'link-text': ['error', { minScore: 1 }],
                        'crawlable-anchors': ['error', { minScore: 1 }],
                        'image-alt': ['error', { minScore: 1 }],
                        hreflang: ['error', { minScore: 1 }],
                        canonical: ['error', { minScore: 1 }],
                        'categories:best-practices': ['error', { minScore: 0.7, aggregationMethod: 'median' }],
                        // Slightly above the baseline (`template-retail-rsc-app`: 420000) to absorb the
                        // ~2KB overhead from cart-route imports going through `@salesforce/storefront-ui`
                        // instead of inlined `@/components/ui/*`. Mirror output flattens those back to
                        // local imports so customer artifacts re-tighten under the baseline budget.
                        // Raised again (+2KB, @W-23383562@) because `_app.tsx` now calls
                        // `useWishlistSession` unconditionally on every route, pulling the wishlist
                        // provider into the shared shell bundle instead of only the routes that
                        // mount it directly (cart, wishlist page).
                        // Raised 490000 → 495000: the feature/passkeys baseline grew the cart route
                        // chunk (cosmetic mirror measured 492663). Raised further 495000 → 500000
                        // on main; keep the higher ceiling to absorb both baselines.
                        // Raised again (+1KB, @W-23521393@) for the guest order cancel/return i18n
                        // strings added to the en-GB locale chunk (order cancel keys, order return +
                        // a11y strings), which this URL's script payload includes.
                        // Raised 500000 → 501000: cosmetic mirror measured 500094 after merging the
                        // cancel/return work into split-commits.
                        // Raised 501000 → 502000: mega-menu embedded region wiring grew the cart
                        // shared chunk (CI measured 501930 across 5 runs).
                        // Raised 502000 → 502500: the shared CarouselSection `centerWhenPartial`
                        // opt-in (a prop default + one conditional `justify-center-safe` class)
                        // ships in the cart recommendations carousel chunk (CI measured 502064
                        // across 5 runs). The prop is irreducible — it is the feature — so absorb
                        // the ~64B with a small headroom bump rather than dropping the capability.
                        // Raised 502500 → 505000: cosmetic mirror measured 504405 after merging
                        // cancel/return + main into split-commits.
                        // Raised 505000 → 506000 (@W-23729798@): the Image design-mode empty state
                        // adds the `showEmptyState`/`resolveAssetUrl` branch, the placeholder URL
                        // constant, and its i18n string to the shared DynamicImage module, which the
                        // cart line-item images pull in (CI measured 505567 across 5 runs). The
                        // branch is irreducible — it is the feature — so absorb the ~567B rather
                        // than dropping the authoring affordance.
                        // Raised 506000 → 508000 (@W-23908487@): the Product Tile design-mode empty
                        // state adds the no-product placeholder branch (placeholder card, currency
                        // guard, star-rating group) to the shared ProductTile module, which the cart
                        // recommendations carousel chunk pulls in (CI measured 506687, zero variance
                        // across 5 runs). The branch is irreducible — it is the feature — so absorb
                        // the ~687B rather than dropping the authoring affordance.
                        // Also absorbed within this 508000 ceiling (@W-23325668@): the cart mobile
                        // summary panel reserves its measured height as real content bottom padding
                        // via a ResizeObserver that mirrors the live panel height into a CSS custom
                        // property, with save/restore of the documentElement scroll-padding, so the
                        // final cart action stays visible and focusable under the fixed panel at 400%
                        // zoom. That wiring adds ~91B on top of the Product Tile median (combined
                        // ~506778), which 508000 still clears with headroom.
                        // (@W-23729831@ Hero Carousel: no further raise — its empty state ships only in
                        // the homepage chunk, not cart; the 508000 ceiling already absorbs the ~506201
                        // main baseline drift this branch previously observed.)
                        // Footwear PDP work (@W-23751953@) also lands a generic `thumbnailLabel`
                        // accessible-name fallback in this shared chunk via the canonical
                        // ImageGallery (~83B). It fits under this same 508000 ceiling; the
                        // lighthouse-cosmetic CI run on the merged branch confirms the combined median.
                        // Raised 508000 → 509000 (@W-23751957@): the footwear colorway overlay needs
                        // the selected variant's authoritative inventory before purchase, so the
                        // canonical ProductViewProvider now threads an `isVariantInventoryLoading`
                        // flag and ProductCartActions gates Add to Cart / Buy Now / express payments
                        // on it. That wiring ships in the shared chunk the cart recommendations
                        // carousel pulls in (cosmetic mirror measured 508054, zero variance across 5
                        // runs). The gate is irreducible — it is the fix that stops purchasing a SKU
                        // whose inventory has not resolved — so absorb the ~54B with headroom rather
                        // than dropping it.
                        // Raised 509000 → 513000: delivery-estimate integration, private destination-cookie
                        // hydration, and the Furniture PDP feature add canonical
                        // image-swatch rendering (swatch-group image tiles + the `custom-swatch-images`
                        // resolver), ProductCartActions `additionalItems` product-set batching, and the
                        // ProductTile inline quick-add placement. None touch the cart route directly, but
                        // they ship in the shared chunk the cart recommendations carousel and the
                        // bundle/set child-product-card swatches pull in. The combined feature branch
                        // measures 513399 (fashion), 513374 (foundations), and 516592 (cosmetic) across
                        // five deterministic runs, so 520000 preserves the smallest measured headroom.
                        // Raised 520000 → 530000: critical Page Designer regions now preload their
                        // component modules before hydration. Lighthouse counts those intentionally
                        // early module requests as cart script resources even though the cart entry
                        // bundle itself has not grown by the same amount.
                        // Footwear additionally loads the configurable SEO URL generator for cart-item
                        // PDP links. Its mirrored payload measures 533586 B across five deterministic runs.
                        'resource-summary:script:size': [
                            'error',
                            { maxNumericValue: cartScriptSizeLimit, aggregationMethod: 'median' },
                        ],
                        // Cart SSR HTML sits right at ~31025-31040 bytes across 5 runs.
                        // The 31000 ceiling was too tight - multiple unrelated PRs hit
                        // 25-40 byte overshoots even on retry. 32000 gives ~1kB headroom
                        // above the observed variance without loosening the intent.
                        'resource-summary:document:size': [
                            'error',
                            { maxNumericValue: 33000, aggregationMethod: 'median' },
                        ],
                    },
                },
            ],
        },
        upload: {
            target: 'temporary-public-storage',
        },
    },
};
