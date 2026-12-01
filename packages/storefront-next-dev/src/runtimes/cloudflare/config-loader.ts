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

/**
 * In-memory Cloudflare runtime config loader for the Cloudflare target.
 *
 * **The customer template has no Cloudflare runtime config file.** This module
 * assembles a fully-resolved Cloudflare runtime configuration object in memory
 * from `process.env` (populated from the project's `.env`) plus SDK-pinned
 * constants, and hands the result to the Cloudflare Vite plugin via its
 * `config:` option. Nothing is written to the customer's project tree — no
 * config file, no custom entry module, no state directory, no `.gitignore`
 * entry.
 *
 * The SDK ships a default Cloudflare entry (`worker/default-entry`) and the
 * generated config's `main` points at it via an absolute filesystem path.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/**
 * Pinned compatibility date. Bumped via SDK releases — customers don't
 * override this. Internal to this module's own `'build'`- and `'dev'`-
 * mode Cloudflare runtime config assembly below; `cloudflare push` no longer builds a
 * config payload of its own — the platform it uploads to rejects that
 * field outright.
 *
 * Not authoritative for deployed bundles: the platform's bundle upload
 * and shim set the actual deployed compatibility date. This
 * constant only ever drives `sfnext cloudflare dev`'s local Cloudflare emulator
 * and build-mode's throwaway, never-written-to-disk config (see
 * `stripOutputConfigWriters` in `./vite.ts`). Do not change this value
 * without the platform team's sign-off.
 */
const COMPATIBILITY_DATE = '2025-04-14';

/**
 * Pinned compatibility flags. `nodejs_compat` is required by the Cloudflare
 * runtime (SCAPI client + session tooling both pull Node-style shims).
 * Not authoritative for deployed bundles, for the same reason as
 * {@link COMPATIBILITY_DATE}.
 */
const COMPATIBILITY_FLAGS: ReadonlyArray<string> = ['nodejs_compat'];

/**
 * Constant config `name` used in `'build'` mode, where no realm
 * identity is available (and none is needed — the build-time Cloudflare runtime
 * config exists only to satisfy the Cloudflare Vite plugin's static
 * analysis, not to describe a specific deployment).
 */
const BUILD_MODE_WORKER_NAME = 'sfnext-cloudflare';

/**
 * Environment-variable prefixes emitted into the config `vars`. Anything
 * not under these prefixes is considered platform-internal and never
 * baked into the user Cloudflare bundle.
 *
 * - `PUBLIC_` / `PUBLIC__` — template config + client-exposed flags.
 * - `SCAPI_`               — `SCAPI_PROXY_HOST` full-origin SCAPI/SLAS base URL override.
 */
const ALLOWED_VAR_PREFIXES: ReadonlyArray<string> = ['PUBLIC_', 'PUBLIC__', 'SCAPI_'];

/**
 * Exact-match allowed env vars (prefix-allowlist would be too broad).
 *
 * - `DIS_HOST`     — DIS host override.
 * - `NODE_ENV`     — runtime env marker.
 */
const ALLOWED_VAR_EXACT: ReadonlyArray<string> = [
    'DIS_HOST',
    'NODE_ENV',
    // Local-dev opt-in for the SCAPI cache (read by `LocalCloudflarePlatformContext`).
    // Disabled by default; set `SFNEXT_CLOUDFLARE_LOCAL_CACHE=true` to engage.
    // Stamped into the config `vars` so the Cloudflare bundle sees it; the dev banner
    // reads it directly from `process.env` to surface the status.
    'SFNEXT_CLOUDFLARE_LOCAL_CACHE',
];

/**
 * Required env vars. `loadWorkerConfig` hard-fails with a collated message
 * when any are missing — operators see every missing key at once rather
 * than one whack-a-mole failure per re-run.
 */
interface RequiredEnvVar {
    name: string;
    description: string;
    example: string;
}
const REQUIRED_ENV_VARS: ReadonlyArray<RequiredEnvVar> = [
    {
        name: 'PUBLIC__app__commerce__api__organizationId',
        description: "SFCC organization id — used to derive the realm's unique identifier",
        example: "'f_ecom_acme_001'",
    },
    {
        name: 'PUBLIC__app__commerce__api__clientId',
        description: 'SLAS public client id',
        example: "'1d763261-6522-4913-9d52-5d947d3b94c4'",
    },
    {
        name: 'PUBLIC__app__defaultSiteId',
        description: 'default SFCC site id',
        example: "'RefArch'",
    },
];

/**
 * SFCC short code — required in `'dev'` mode unless `SCAPI_PROXY_HOST` is
 * set. A `SCAPI_PROXY_HOST` origin already stands in for the derived
 * `https://<shortCode>.api.commercecloud.salesforce.com` default, so no
 * short code is needed in that case. Kept out of {@link REQUIRED_ENV_VARS}
 * so `loadWorkerConfig` can apply that conditional check instead of a flat
 * presence test.
 */
const SHORT_CODE_VAR: RequiredEnvVar = {
    name: 'PUBLIC__app__commerce__api__shortCode',
    description: 'SFCC short code',
    example: "'zzrf_001'",
};

/**
 * Public loader options.
 */
export interface LoadWorkerConfigOptions {
    /** Absolute path to the project root (typically `process.cwd()`). Ignored in `'build'` mode. */
    cwd: string;
    /**
     * `'dev'` resolves a fully realm-specific config — it reads the
     * project's `.env` plus `process.env`, hard-requires the vars listed
     * under `@env` on {@link loadWorkerConfig}, and derives the config
     * `name` from the realm's organization id. Used for local development
     * via the local Cloudflare emulator, where `env.EDGE` (RpcTarget) needs real realm
     * identity to reach the right platform backend.
     *
     * `'build'` produces a realm-agnostic config: no env file is read, no
     * vars are required, and `vars` is always empty. The config `name`
     * is a fixed constant instead of being derived from an org id. This
     * mode exists only to satisfy the Cloudflare Vite plugin's build-time
     * static analysis (entry resolution, output format) — it carries no
     * realm config. Real realm config is applied later, at `cloudflare push`
     * time, by the platform.
     */
    mode: 'dev' | 'build';
}

/**
 * Result of a `loadWorkerConfig` call.
 */
export interface LoadWorkerConfigResult {
    /**
     * Fully-resolved Cloudflare runtime configuration object, ready to pass to
     * the Cloudflare Vite plugin's `config` option. Nothing is written to
     * disk — the caller owns what happens next.
     */
    workerConfig: Record<string, unknown>;
}

/**
 * Load and assemble the Cloudflare runtime configuration in-memory.
 *
 * The env vars below are **`'dev'`-mode-only requirements** — `'build'`
 * mode (see {@link LoadWorkerConfigOptions.mode}) reads none of them and
 * never throws.
 *
 * @env PUBLIC__app__commerce__api__organizationId — required in `'dev'`
 *   mode. Used to derive the config `name` as `sfnext-<realm-slug>` and
 *   to populate `vars`. Example: `'f_ecom_acme_001'`.
 * @env PUBLIC__app__commerce__api__shortCode — required in `'dev'` mode
 *   unless `SCAPI_PROXY_HOST` is set. Echoed into `vars`.
 * @env PUBLIC__app__commerce__api__clientId — required in `'dev'` mode. Echoed into `vars`.
 * @env PUBLIC__app__defaultSiteId — required in `'dev'` mode. Echoed into `vars`.
 * @env SCAPI_PROXY_HOST — optional, `'dev'` mode only. Full SCAPI/SLAS
 *   base origin (scheme + host, no path, query, or trailing slash) that
 *   stands in for the derived
 *   `https://<shortCode>.api.commercecloud.salesforce.com` default. When
 *   set, `PUBLIC__app__commerce__api__shortCode` is not required. Echoed
 *   into `vars`. Example: `'https://acme-001.api.commercecloud.salesforce.com'`.
 * @env DIS_HOST — optional, `'dev'` mode only. DIS image host override. Echoed when set.
 * @env NODE_ENV — optional, `'dev'` mode only. Runtime env marker. Echoed when set.
 * @env PUBLIC_* / PUBLIC__* / SCAPI_* — `'dev'` mode only. Any additional
 *   variables under these prefixes are echoed verbatim into `vars`.
 * @env SFNEXT_CLOUDFLARE_DUMP_CONFIG — optional debugging flag, both modes.
 *   When truthy, logs the resolved Cloudflare runtime config to stderr before
 *   returning.
 *
 * @throws In `'dev'` mode, if any required env var is missing — including
 *   the short code, unless `SCAPI_PROXY_HOST` is set. Never throws in
 *   `'build'` mode.
 */
export async function loadWorkerConfig(opts: LoadWorkerConfigOptions): Promise<LoadWorkerConfigResult> {
    const { cwd, mode } = opts;

    if (mode === 'build') {
        // Realm-agnostic: no env file read, no required vars, no realm
        // identity. This config exists only so the Cloudflare Vite plugin
        // has something to statically analyze during `react-router
        // build` — it is never used to inform an actual deployment.
        // `cloudflare push` doesn't build a config payload of its own and
        // never calls this loader; the compat fields below never reach
        // disk (`stripOutputConfigWriters` in `./vite.ts` disables the
        // plugin's config-file write) or the upload — the deployed
        // bundle's compatibility date comes from the platform's bundle
        // upload / shim instead.
        const workerConfig: Record<string, unknown> = {
            name: BUILD_MODE_WORKER_NAME,
            main: resolveDefaultWorkerEntry(),
            compatibility_date: COMPATIBILITY_DATE,
            compatibility_flags: [...COMPATIBILITY_FLAGS],
            observability: { enabled: true, head_sampling_rate: 1 },
            vars: {},
        };
        if (isTruthyEnv(process.env.SFNEXT_CLOUDFLARE_DUMP_CONFIG)) {
            const label = `[sfnext-cloudflare] resolved Cloudflare runtime config (mode=${mode}):`;
            process.stderr.write(`${label}\n${JSON.stringify(workerConfig, null, 2)}\n`);
        }
        return { workerConfig };
    }

    // 1. Parse .env file (if present) and merge env var sources.
    //    Precedence: process.env > .env (process.env wins so operators
    //    can override a committed .env without editing it).
    const envFileVars = await readEnvFile(path.resolve(cwd, '.env'));
    const mergedEnv: Record<string, string> = { ...envFileVars };
    for (const [k, v] of Object.entries(process.env)) {
        if (typeof v === 'string') mergedEnv[k] = v;
    }

    // 2. Hard-require the base keys, plus the short code unless a full
    //    SCAPI_PROXY_HOST origin is set to stand in for it; collate all
    //    missing into one error.
    const hasProxyHost = typeof mergedEnv.SCAPI_PROXY_HOST === 'string' && mergedEnv.SCAPI_PROXY_HOST.length > 0;
    const requiredVars: ReadonlyArray<RequiredEnvVar> = hasProxyHost
        ? REQUIRED_ENV_VARS
        : [...REQUIRED_ENV_VARS, SHORT_CODE_VAR];
    const missing = requiredVars.filter((v) => {
        const val = mergedEnv[v.name];
        return typeof val !== 'string' || val.length === 0;
    });
    if (missing.length > 0) {
        const lines = missing.map((v) => `  - ${v.name} (${v.description}, e.g. ${v.example})`);
        throw new Error(
            [
                'Missing required environment variables for Cloudflare config:',
                ...lines,
                '',
                'Set these in your .env (or export them in your shell) before running `sfnext cloudflare dev` / `sfnext cloudflare push`.',
            ].join('\n')
        );
    }

    // 3. Derive the config `name` from the organization id. Keep it DNS-safe
    //    — the Cloudflare runtime rejects dots / underscores / uppercase in
    //    bundle names, and the platform keys by the same slug.
    const orgId = mergedEnv.PUBLIC__app__commerce__api__organizationId;
    const workerName = `sfnext-${realmSlug(orgId)}`;

    // 4. Build the config `vars` object from allowlisted env vars.
    const vars: Record<string, string> = {};
    for (const [k, v] of Object.entries(mergedEnv)) {
        if (!isAllowedVar(k)) continue;
        vars[k] = v;
    }

    // Project `PUBLIC__app__...` vars onto the shorter aliases that
    // `LocalCloudflarePlatformContext.fromFetch` reads at runtime. Only set when the
    // short name isn't already present so an explicit override wins.
    const localAliases: ReadonlyArray<readonly [string, string]> = [
        ['COMMERCE_API_ORG_ID', 'PUBLIC__app__commerce__api__organizationId'],
        ['COMMERCE_API_SHORT_CODE', 'PUBLIC__app__commerce__api__shortCode'],
    ];
    for (const [target, source] of localAliases) {
        if (typeof vars[target] === 'string' && vars[target]) continue;
        const sourceValue = vars[source];
        if (typeof sourceValue === 'string' && sourceValue) {
            vars[target] = sourceValue;
        }
    }

    // 5. Assemble the Cloudflare runtime config object.
    //
    //    Static client assets are NOT declared here. They ride in the
    //    `/edge-ops/upload-bundle` payload alongside the Cloudflare bundle,
    //    and the platform serves static paths before the bundle runs.
    //    Asset serving is platform-owned: the bundle must not depend on
    //    any asset binding.
    //
    //    Every platform capability (config, observability, SCAPI fanout,
    //    etc.) is delivered to the user Cloudflare bundle through `env.EDGE`
    //    (RpcTarget) on the platform side.
    //
    //    DEV MODE ONLY: register the `ScapiCache` stateful Cloudflare store so
    //    the local Cloudflare emulator wires `env.LOCAL_SCAPI_CACHE` as a real
    //    namespace binding. `LocalCloudflarePlatformContext.fromFetch(...)` reads
    //    that binding to back the in-process SCAPI-cache shim. The platform
    //    doesn't allow customer-side store bindings on prod — there, the
    //    platform's SCAPI-cache infrastructure runs platform-side and the
    //    user Cloudflare bundle has no `LOCAL_SCAPI_CACHE` binding.
    void cwd;
    const workerConfig: Record<string, unknown> = {
        name: workerName,
        main: resolveDefaultWorkerEntry(),
        compatibility_date: COMPATIBILITY_DATE,
        compatibility_flags: [...COMPATIBILITY_FLAGS],
        observability: { enabled: true, head_sampling_rate: 1 },
        vars,
    };

    if (mode === 'dev') {
        workerConfig.durable_objects = {
            bindings: [{ name: 'LOCAL_SCAPI_CACHE', class_name: 'ScapiCache' }],
        };
        workerConfig.migrations = [{ tag: 'v1', new_sqlite_classes: ['ScapiCache'] }];
    }

    if (isTruthyEnv(process.env.SFNEXT_CLOUDFLARE_DUMP_CONFIG)) {
        const label = `[sfnext-cloudflare] resolved Cloudflare runtime config (mode=${mode}):`;
        process.stderr.write(`${label}\n${JSON.stringify(workerConfig, null, 2)}\n`);
    }

    return { workerConfig };
}

/**
 * Resolve the absolute filesystem path of the SDK-hosted default Cloudflare
 * entry. Strategy:
 *
 *   1. Resolve via `createRequire` so we honor the customer project's
 *      `node_modules` layout (pnpm, workspaces, hoisted or nested).
 *   2. Walk up from this module's own location for SDK-local dev where
 *      the require hook can't resolve a self-import.
 */
function resolveDefaultWorkerEntry(): string {
    const subpath = '@salesforce/storefront-next-dev/cloudflare/worker/default-entry';
    try {
        const require = createRequire(import.meta.url);
        return require.resolve(subpath);
    } catch {
        // fall through
    }
    let here = path.dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 6; depth++) {
        const dist = path.resolve(here, 'dist', 'cloudflare', 'worker', 'default-entry.js');
        if (existsSync(dist)) return dist;
        const src = path.resolve(here, 'src', 'runtimes', 'cloudflare', 'worker', 'default-entry.ts');
        if (existsSync(src)) return src;
        const parent = path.dirname(here);
        if (parent === here) break;
        here = parent;
    }
    throw new Error(
        `Unable to resolve SDK default Cloudflare runtime entry "${subpath}". ` +
            'Ensure `@salesforce/storefront-next-dev` is installed in the project.'
    );
}

/**
 * Parse a `.env` file with a minimal KEY=VALUE reader. Returns an empty
 * object if the file doesn't exist (it's optional). Only entries whose
 * keys pass `isAllowedVar()` are returned — the file may contain
 * platform-internal vars we don't want baked into the Cloudflare bundle.
 */
async function readEnvFile(filePath: string): Promise<Record<string, string>> {
    if (!existsSync(filePath)) return {};
    const raw = await readFile(filePath, 'utf-8');
    const out: Record<string, string> = {};
    const lines = raw.split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (line.length === 0) continue;
        if (line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq < 1) continue;
        const key = line.slice(0, eq).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        if (!isAllowedVar(key)) continue;
        let value = line.slice(eq + 1).trim();
        if (
            (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
            (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
        ) {
            value = value.slice(1, -1);
        } else {
            const hashIdx = value.indexOf(' #');
            if (hashIdx !== -1) value = value.slice(0, hashIdx).trim();
        }
        out[key] = value;
    }
    return out;
}

/**
 * Whether a given env-var key is allowed to surface in the config `vars`.
 */
function isAllowedVar(key: string): boolean {
    if (ALLOWED_VAR_EXACT.includes(key)) return true;
    return ALLOWED_VAR_PREFIXES.some((p) => key.startsWith(p));
}

/**
 * Loose truthy check for env-var strings. `'0'`, `'false'`, `'no'`,
 * `'off'`, and the empty string are all falsy; anything else is truthy.
 */
function isTruthyEnv(value: string | undefined): boolean {
    if (typeof value !== 'string' || value.length === 0) return false;
    const v = value.trim().toLowerCase();
    return v !== '0' && v !== 'false' && v !== 'no' && v !== 'off';
}

/**
 * Derive a DNS-safe realm slug from an SFCC organization id.
 *
 *   `f_ecom_acme_001`  → `acme-001`
 *   `zzrf_001`         → `zzrf-001`
 *   `ACME.SomeSite`    → `acme-somesite`
 */
function realmSlug(orgId: string): string {
    let s = orgId.trim();
    if (s.startsWith('f_ecom_')) s = s.slice('f_ecom_'.length);
    s = s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    s = s.replace(/-+/g, '-');
    s = s.replace(/^-|-$/g, '');
    return s || 'storefront';
}
