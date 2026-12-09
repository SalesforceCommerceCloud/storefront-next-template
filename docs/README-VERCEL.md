# Deploying to Vercel

The template runs on Vercel Functions as well as Managed Runtime (MRT). The Vercel build lives in the SDK (`@salesforce/storefront-next-dev`) and is driven by the standard Vercel CLI (`vercel build`, `vercel deploy`); the template needs no config edits. `sfnext vercel init|build|push` are optional helpers.

The runtime is chosen by `getRuntime()` from three inputs: the `runtime` option of `storefrontNextTargets()` in `vite.config.ts`, `RUNTIME_TARGET` (`mrt`, `cloudflare` or `vercel`; any other value is an error) and `VERCEL=1`. Every input that is set must name the same runtime, otherwise the build fails with a `Conflicting runtime targets` error; with none set, the build targets MRT. Do not set `runtime` in `vite.config.ts` for a project you also deploy to Vercel. Vercel sets `VERCEL=1` on its own builds and `vercel build` sets it on local ones; `sfnext vercel build|push` set both variables. `pnpm build` and `pnpm push` without either variable target MRT. Never use `pnpm push` for Vercel: it deploys to Managed Runtime.

> **Status:** proof of concept on `*.vercel.app`. Deployed and verified on `storefront-next-template.vercel.app`: the home and a site page return 200, assets load from `/mobify/bundle/<BUNDLE_ID>/client/`, and `window._BUNDLE_PATH` matches `BUNDLE_ID`. Streaming, checkout flows and Hobby limits are not verified. Multi-domain, hybrid routing and production SLAS/domain setup are not covered. See [Limitations](#limitations).

## Command reference

Run everything from `packages/template`. Commands marked "linked" need `vercel link` and a matching `vercel pull` first.

### Setup (once)

| Goal | Command |
|---|---|
| Log in and link the Vercel project | `vercel login`, then `vercel link` |
| Set project variables (see [Project settings](#project-settings)) | Dashboard, or `vercel env add <NAME> <environment>` |
| Create `vercel.json` (only if the project lacks it; the template ships one) | `pnpm exec sfnext vercel init [--force]` |

### Pull environment variables (linked)

`vercel pull --environment=<env>` writes the project's variables for one environment to `.vercel/`. The environment must match the build that follows.

| Build that follows | Pull with |
|---|---|
| `vercel build` (preview) | `vercel pull --environment=preview` |
| `vercel build --prod` (production) | `vercel pull --environment=production` |

### Local

| Goal | Command | Result |
|---|---|---|
| Develop | `pnpm dev` | Dev server at `http://localhost:5173` on the MRT-style runtime. No Vercel involved. |
| Build for a Vercel preview (linked) | `vercel build` | `.vercel/output`, deployable. Uses the Preview variables. |
| Build for Vercel production (linked) | `vercel build --prod` | `.vercel/output`, deployable. Uses the Production variables. |
| Check that the Vercel-targeted build compiles | `VERCEL=1 BUNDLE_ID=vercel pnpm build` | `build/` and `.vercel/react-router-build-result.json` only. **Not deployable.** Reads variables from the shell only. |
| Run on Vercel's runtime | `vercel dev` | **Does not work.** See [Commands that do not work](#commands-that-do-not-work). |
| Unit tests and static checks | `pnpm test && pnpm typecheck && pnpm lint` | No Vercel needed. |

`vercel build` runs `pnpm build` (the `buildCommand` in `vercel.json`) with `VERCEL=1` and the pulled variables, then packages the result into `.vercel/output`: the function with its traced file list, the static assets, and the rewrites and headers from `vercel.json`. The plain `pnpm build` stops before that packaging. `pnpm start` and `pnpm preview` serve the MRT build, never a Vercel build.

### Deploy commands

A preview deployment gets its own URL and the Preview variables. A production deployment (`--prod`) gets the Production variables and, unless `--skip-domain` is passed, takes over the production domain.

| Goal | Command | Built where |
|---|---|---|
| Preview | `git push` (Git integration), or `vercel deploy` | On Vercel |
| Production | Merge to the production branch, or `vercel deploy --prod` | On Vercel |
| Preview from a local build (linked) | `vercel build && vercel deploy --prebuilt` | Locally |
| Production from a local build (linked) | `vercel build --prod && vercel deploy --prebuilt --prod` | Locally |
| Production, not live until promoted | `vercel deploy --prebuilt --prod --skip-domain`, then `vercel promote <url>` | Locally |
| **In this monorepo**: any local build (`--prod`, `--skip-domain` optional) | `pnpm exec sfnext vercel push [--prod [--skip-domain]]` | Locally |
| Undo a production deployment | `vercel rollback <previous-deployment-url>` | |
| Request a protected deployment | `vercel curl <path> --deployment <url>` | |
| Runtime logs | `vercel logs --deployment <url>` | |

The build target and the deploy target must match: a `vercel build --prod` output is rejected by `vercel deploy --prebuilt` without `--prod`, and the reverse. When the project is a subdirectory of a repository, as in this monorepo, plain `vercel deploy --prebuilt` does not work; use `sfnext vercel push` ([why](#prebuilt-deploy-from-a-monorepo-checkout)).

### Commands that do not work

| Command | Why | Use instead |
|---|---|---|
| `vercel dev` | Starts `react-router dev` directly, bypassing `pnpm dev` (locale/config aggregation, `dev-data-store` condition, `sfnext dev`), deletes `.vercel/output`, and does not run on the Vercel runtime. | `pnpm dev` to develop; a staged or preview deployment to test the Vercel runtime. |
| `vercel deploy --prebuilt` from `packages/template` | Fails because the project is a subdirectory of a repository. | `pnpm exec sfnext vercel push` ([details](#prebuilt-deploy-from-a-monorepo-checkout)) |
| `vercel deploy --prebuilt` after `vercel build --prod` (no `--prod`), or the reverse | Rejected: the prebuilt output's target must equal the deploy target. | `--prod` on both, or neither. |
| `vercel build` before `vercel link` and `vercel pull` | Refuses to run without project settings. | `vercel link`, then `vercel pull --environment=<env>`. |
| `pnpm push` | Uploads a bundle to Managed Runtime, never to Vercel. | `vercel deploy`, or `sfnext vercel push`. |
| `pnpm start`, `pnpm preview` | Fail after building: they expect the MRT entry `build/server/index.js`, which a Vercel build does not emit. | A staged or preview deployment. |
| Plain `curl` on a deployment | Returns 401 while Deployment Protection is on. | `vercel curl <path> --deployment <url>` |
| `vercel logs <url>` | The positional URL is deprecated and `--no-follow` was removed. | `vercel logs --deployment <url>` |

### Optional `sfnext vercel` helpers

Run as `pnpm exec sfnext vercel <command>` (the `sfnext` binary lives in `node_modules/.bin`, which is not on your `PATH`) or add package scripts. Every command accepts `-d <dir>`.

| Command | Does | Over plain `vercel` |
|---|---|---|
| `init [--force]` | Writes `vercel.json`, adds `.vercel` and `.env.local` to `.gitignore` | Only needed for projects without the template's `vercel.json` |
| `build [--prod]` | Runs `vercel build` | Loads `.env` (shell values win) and fails early with a hint if `vercel.json` is invalid |
| `push [--prod [--skip-domain]] [--skip-build]` (alias `deploy`) | `vercel build`, then `vercel deploy --prebuilt` | Same as `build`, in one step; `--skip-build` uploads the existing `.vercel/output`; `--skip-domain` stages a production deployment without assigning the domain. Inside a monorepo checkout it deploys from a [staged copy](#prebuilt-deploy-from-a-monorepo-checkout) automatically. |

## Prerequisites

- Vercel CLI (`npm i -g vercel`), Node 24.x and pnpm.
- `@vercel/react-router` `>=1.3.0` in the project's `package.json` (an optional peer of the SDK; the template pins `1.3.7`). The build fails with an install hint without it.
- A Vercel project: `vercel login`, then `vercel link` from this package.
- A SLAS client with `https://<host>/callback` registered as a redirect URI. Without it `oauth2/authorize` returns 400, every SCAPI call 401s and pages return 500. The redirect URI is derived from the request origin, so register one per preview or production host.

## Initialize the project

The template ships a `vercel.json`. For a project without one, run once and commit the result:

```bash
pnpm exec sfnext vercel init
```

It writes `vercel.json` (framework `react-router`, `installCommand`/`buildCommand` set to `pnpm`, the asset rewrite and the immutable cache header) and adds `.vercel` and `.env.local` to `.gitignore` when they are missing. It is safe to re-run: an existing Storefront Next `vercel.json` is left alone. If `vercel.json` exists but is not a Storefront Next config, it stops; merge the settings by hand or pass `--force` to overwrite it. Use `-d <dir>` to target another project directory.

A Vercel build fails with a hint to run `sfnext vercel init` until `vercel.json` exists, sets `"framework": "react-router"` and contains the `/mobify/bundle/:id/client/:path*` rewrite.

## Project settings

Configure these in the Vercel dashboard. Variables apply to build **and** runtime unless noted.

| Setting | Value | Why |
|---|---|---|
| Node.js version | `24.x` | `engines.node` is `>=24.0.0`, which otherwise makes Vercel select `nodejs26.x`. A local `vercel build` still declared `nodejs26.x` with this setting; see [Limitations](#limitations). |
| `BUNDLE_ID` | Any stable non-empty value, e.g. `vercel` | Must be identical at build and runtime. It is baked into the asset URLs and emitted into the HTML; it defaults to `local`. A non-empty value also makes `isRemote()` true, which enables Secure cookies, HSTS and CSP `upgrade-insecure-requests`. |
| `PUBLIC__app__*` | clientId, organizationId, shortCode, defaultSiteId, sites | Inlined by Vite at build time and merged by `config.server.ts` at runtime. See [README-CONFIG.md](./README-CONFIG.md). |
| `COMMERCE_API_SLAS_SECRET` | SLAS client secret | Read from `process.env`. |
| `GUEST_ORDER_LOOKUP_COOKIE_SECRET`, `TURNSTILE_SECRET_KEYS`, `MARKETING_CLOUD_CLIENT_SECRET`, `SCHEDULER_CLIENT_SECRET` | As needed by the features you enable | Secrets read from `process.env`; unchanged code. |
| `EXTERNAL_DOMAIN_NAME` | Public host | Fallback host used for the SLAS `redirect_uri` and emailed links (else `localhost:5173`). |
| `MRT_REQUEST_TIMEOUT` | Less than the function `maxDuration` | Without it SCAPI calls have no timeout and a hung call holds the function. |
| `SFCC_LOG_LEVEL` | Optional | `MRT_LOG_LEVEL` is injected by MRT only; the logger falls back to `SFCC_LOG_LEVEL`. |

The MRT Data Store needs AWS/MRT identity that does not exist on Vercel. No setting is required: the Data Store is never called on Vercel. Custom site and global preferences are read from the Shopper Configurations `getConfigurations` API (registered in `src/root.tsx`; needs the `app_storefrontnext_base` cartridge), and other consumers fall back to SCAPI and `config.server.ts`.

`.env.default` is not touched: it lists required variables only (see [README-CONFIG.md](./README-CONFIG.md)).

## Build

See [Local](#local) for which command to use. Rules for the variables a build reads:

- `vercel build` reads the variables pulled into `.vercel/` (see [Pull environment variables](#pull-environment-variables-linked)), plus the shell. `BUNDLE_ID` normally comes from the pulled set.
- `sfnext vercel build|push` also load `.env` from the project directory (shell values win) and pass everything on to `vercel`.
- Plain `vercel build` and `pnpm build` do not load `.env` into `process.env` (Vite only exposes `PUBLIC*` keys), and Vercel's own builds and runtime ignore it. The dashboard value is still required.
- A plain `pnpm build` reads the shell only: set `BUNDLE_ID` on the command line.
- `BUNDLE_ID` must be identical at build and runtime. If they differ, the build bakes in one asset path and the deployment uses the other, and assets 404. A prebuilt deployment keeps the `PUBLIC__*` and `BUNDLE_ID` values of the local build, so keep them in sync with the dashboard.

**Local environment notes:**

- With Volta, set `VOLTA_FEATURE_PNPM=1` so the `pnpm`/`node` pins in `package.json` are honored. Without it the global pnpm runs on a different Node and `pnpm add` can fail with `ERR_PNPM_TRUST_DOWNGRADE`.
- Local `vercel build` runs `pnpm install` through the Volta shim and fails with "Node is not available". Put the Volta image `bin` directories first on `PATH` (e.g. `~/.volta/tools/image/pnpm/10.28.0/bin` and `~/.volta/tools/image/node/24.13.0/bin`).
- `vercel link` creates `.vercel/` and `.env.local` (OIDC token). Make sure your `.gitignore` does not match the tracked `.env.default` (use `.env.local`, not `.env*`).

## Test

Run the static checks and unit tests locally (no Vercel needed), deploy, then run `pnpm e2e` or `pnpm lighthouse:ci` against the URL. Deployment Protection is on by default, so plain `curl` gets 401; use `vercel curl`.

Pages return 500 on a unique deployment URL (`<project>-<hash>-<scope>.vercel.app`) even when the build is healthy: the SLAS redirect URI is derived from the request host, and only registered hosts work (SCAPI answers `401 Access token is invalid or revoked`). Test through the production domain, or register the host.

Check:

- **Assets:** home, PLP and PDP load with zero 404s on `/mobify/bundle/<BUNDLE_ID>/client/assets/...`, and `window._BUNDLE_PATH` in the HTML matches `BUNDLE_ID`.
- **Hydration:** no `useContext` errors in the browser console.
- **Auth and cart:** guest session and SLAS callback, add to cart, checkout, login/logout with Secure cookies. Login and cart responses carry several `Set-Cookie` headers, so test them explicitly.
- **Streaming:** `curl -N` a PDP; the shell arrives before deferred data, and the console shows no CSP violations.
- **Headers:** CSP and HSTS are present, and HTML is not cached.

## Deploy procedures

The commands are in [Deploy commands](#deploy-commands); this section covers the procedures.

### Safe production rollout

Stage the build without touching the live domain, test it, then promote. Roll back if the promoted deployment misbehaves.

```bash
vercel pull --environment=production
pnpm exec sfnext vercel push --prod --skip-domain   # build + deploy; prints <url>; the production domain is unchanged
# outside a monorepo: vercel build --prod && vercel deploy --prebuilt --prod --skip-domain
vercel curl /<site>/<locale>/ --deployment <url> # expect 200 or a redirect; see Test for the unique-URL caveat
vercel promote <url>
vercel rollback <previous-deployment-url>        # only if needed
```

### Prebuilt deploy from a monorepo checkout

`sfnext vercel push` handles this automatically; nothing to configure.

Vercel records the function's files (`filePathMap` in `.vercel/output/functions/*/.vc-config.json`) relative to the git repository root. When the project is a subdirectory of that repository, `vercel deploy --prebuilt` resolves them from the project directory instead and fails with `File does not exist: "packages/template/build/server/..."`. Standalone projects, such as one generated from the template, are not affected.

`sfnext vercel push` detects the situation, copies exactly the referenced files (symlinks preserved), `.vercel/output` and `.vercel/project.json` into a temporary directory outside any repository, runs `vercel deploy --prebuilt` there, and deletes the directory.

## What the Vercel build changes

The build logic lives in the SDK and applies only when `getRuntime()` returns Vercel, so the MRT build is unchanged.

| Change | Where | Why |
|---|---|---|
| `vercelPreset()` merged into `storefrontNextPreset()` | SDK `configs/react-router.config.ts` (`loadVercelPreset` in `runtimes/vercel/vite.ts`) | Wraps the RR server build as a Vercel Function. It coexists with the SDK's pinned `ssr`, `serverModuleFormat: "cjs"`, `basename` and `future` flags. Ungated, it moves the server build to `build/server/nodejs_*/` and breaks the MRT entry, which imports `./server/index.js`. |
| `package.json` `{"type":"commonjs"}` next to the server entry | SDK `vercelPlugin()` (`writeBundle`) | The project's `"type": "module"` would otherwise make Node load the CommonJS `index.js` as ESM and crash on startup. |
| Bundle server dependencies in `ssr` / `ssrBundle_*` environments | SDK `vercelPlugin()` | The MRT plugin sets `noExternal` on the `ssr` environment only, but the preset builds in `ssrBundle_*` environments. Without it the CJS server `require()`s ESM-only SDK subpaths at runtime (`ERR_PACKAGE_PATH_NOT_EXPORTED`). |
| `base: /mobify/bundle/<BUNDLE_ID>/client/` | SDK `vercelPlugin()` | MRT rewrites asset URLs at runtime in its Express server, which Vercel does not run. Without `base`, the HTML preloads `/assets/x.js` while chunks import the prefixed URL: each module loads twice, two React copies exist, and hydration fails with `Cannot read properties of null (reading 'useContext')`. |
| MRT bundle plugins (`managedRuntimeBundlePlugin`, `fixReactRouterManifestUrlsPlugin`) skipped | SDK `storefrontNextTargets()` | They write MRT entry files and rewrite asset URLs at runtime; `base` replaces the latter. |
| `"framework": "react-router"`, rewrite `/mobify/bundle/:id/client/:path*` to `/:path*`, immutable cache on `/assets/*` | `vercel.json`, written by `sfnext vercel init` | The browser requests the prefixed asset URLs, but Vercel serves `build/client` at `/assets/...`; the rewrite maps one to the other. A project created by `vercel link` has framework `null`, which produces a static-only output. |
| Ignore `.vercel` and `.env.local` | `.gitignore`, added by `sfnext vercel init` | CLI artifacts and OIDC token. |

### What stays the same

`src/routes/*` (loaders, actions, resource routes), the RR middleware stack, auth and cookie logic, i18n, `<DynamicImage>` with Commerce Cloud DIS (no Vercel Image Optimization), `entry.server.tsx` and `entry.client.tsx`.

- **Streaming SSR and CSP:** `entry.server.tsx` already returns a web `Response` built with `createReadableStreamFromReadable`, which the Vercel Node handler streams. The per-request CSP nonce lives in RR middleware, so it works as is.
- **SCAPI proxy:** the `/mobify/proxy/api` Express proxy is dev/preview-only and `src/` calls SCAPI directly, so nothing replaces it.

## Build output

Measured with `VERCEL=1 BUNDLE_ID=vercel pnpm build`:

- The preset produces a single `nodejs` server bundle containing all routes (`build/server/nodejs_<id>/`); there is no per-route split by default. `.vercel/react-router-build-result.json` maps every route to it.
- All server dependencies are bundled (`server-build-*.cjs` is about 7.7 MB). The bundle requires only Node built-ins, plus the optional `@aws-sdk/signature-v4-crt`. `build/server` is 26 MB including source maps; `build/client` is 16 MB.
- The server entry is CommonJS (`index.js`) while the project is `"type": "module"`, so the build writes `{"type":"commonjs"}` as `package.json` next to it. Without it the function fails at startup with `exports is not defined in ES module scope`.
- The only other extra file in `build/server` is `middleware-registry.mjs`. The MRT entry files (`streamingHandler.mjs`, `sfnext-server-*.mjs`) are not emitted.
- Server and client chunks reference `/mobify/bundle/<BUNDLE_ID>/client/`, matching `window._BUNDLE_PATH`.
- `cartridge:generate` (part of `pnpm build`) succeeds without MRT credentials.

Not re-measured with the current build: the `vercel build` output (one SSR function with `supportsResponseStreaming: true`, plus per-route entries that are symlinks to it; an earlier run produced 179 `.func` directories) and the deployed function size. Both need a linked Vercel project.

## Limitations

- **Data Store:** skipped on Vercel. Custom site and global preferences come from Shopper Configurations `getConfigurations`; other consumers (Page Designer content resolution, site URL config, checkout loaders, Google Cloud API provider) fall back to SCAPI or `config.server.ts`.
- **Multi-domain, hybrid routing and pinned host:** not supported yet. `resolveRequestOrigin` (`src/lib/origin.ts`) trusts `x-forwarded-host`. Vercel sets it and strips client values, but every `*.vercel.app` URL is then a valid origin, so use a dedicated SLAS client and set `EXTERNAL_DOMAIN_NAME` for the proof of concept. Hybrid routing rules (`HYBRID_ROUTING_RULES`) would need to become `vercel.json` rewrites.

## Planned improvements

- **Remove the Data Store; use REST (SCAPI first).** Drops `dataStoreMiddlewareLazy` in `src/root.tsx` and the `@aws-sdk/*` weight pulled in by `@salesforce/mrt-utilities`. The middleware is already skipped on Vercel, so this only removes the dependency weight. Measure Page Designer latency before and after.
- **Fluid compute and region.** Set `regions` near the SCAPI region and tune `memory`/`maxDuration` in `vercel.json`. `maxDuration` must exceed the longest deferred promise plus SCAPI latency; `entry.server.tsx` aborts the stream after `streamTimeout + 1000` ms. Module-level state was audited: per-request state lives in WeakMaps, and cross-request singletons (security-headers middleware, Turnstile metrics) are per-instance by design.
- **Cache anonymous data, not HTML.** Add `s-maxage` / `stale-while-revalidate` through route `headers` on anonymous PLP/PDP `.data` responses. HTML cannot be CDN-cached yet because the per-request CSP nonce appears in both the header and the document body; caching it would need hash-based CSP or a nonce-free shell.
- **Bundle size and cold start.** Use the preset's `serverBundles` to split per route, analyze with `BUNDLES_SIZE_ANALYZE`, and run `pnpm bundlesize` on the Vercel build.
- **Observability.** Add `@vercel/analytics` / Speed Insights, loaded async or lazily (see [README-PERFORMANCE.md](./README-PERFORMANCE.md)).

## Related docs

- [README-CONFIG.md](./README-CONFIG.md) — Configuration system and `PUBLIC__` env-var overrides
- [README-MULTI-DOMAIN.md](./README-MULTI-DOMAIN.md) — Multiple domains on one environment
- [README-HYBRID-PROXY.md](./README-HYBRID-PROXY.md) — Hybrid proxy and routing rules
- [README-SECURITY-HEADERS.md](./README-SECURITY-HEADERS.md) — CSP, HSTS and the per-request nonce
- [README-AUTH.md](./README-AUTH.md) — SLAS authentication and cookies
- [README-PERFORMANCE.md](./README-PERFORMANCE.md) — Bundle size and third-party scripts
