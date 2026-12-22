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
 * Canonical exit codes for every `sfnext cloudflare *` command. The contract
 * is stable across commands so CI pipelines can branch on specific
 * failure modes without parsing stderr.
 *
 *   0 — success
 *   1 — generic failure (platform error, unexpected condition)
 *   2 — usage error (missing required flag, invalid combo, bad value)
 *   3 — auth failure (bad / missing admin secret, 401/403 from platform)
 *   4 — not-found (realm / version / secret not present)
 *   5 — transport failure (network error, DNS, TLS, timeout)
 *
 * Numeric values <=5 are reserved by this contract; commands MUST NOT
 * reuse them for other meanings. New classes of failure should either
 * extend this file or remain `EXIT_FAILURE`.
 */
export const EXIT_SUCCESS = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;
export const EXIT_AUTH = 3;
export const EXIT_NOT_FOUND = 4;
export const EXIT_TRANSPORT = 5;

export type ExitCode =
    | typeof EXIT_SUCCESS
    | typeof EXIT_FAILURE
    | typeof EXIT_USAGE
    | typeof EXIT_AUTH
    | typeof EXIT_NOT_FOUND
    | typeof EXIT_TRANSPORT;

/**
 * Resolve whether `--json` should be enforced for this invocation.
 *
 *   1. `--plain` flag (opt-out) → human mode even when piped.
 *   2. Explicit `--json` flag → JSON mode on.
 *   3. stdout is not a TTY (piped/redirected) → JSON mode on.
 *   4. Otherwise human mode.
 *
 * Callers stash the resolved boolean once at the top of `run()` and pipe
 * it through every `this.log` / prose branch — once a command has
 * decided it's in JSON mode it MUST emit one well-formed JSON payload
 * and nothing else to stdout.
 */
export function resolveJsonMode(flags: { json?: boolean; plain?: boolean }): boolean {
    if (flags.plain) return false;
    if (flags.json) return true;
    return !process.stdout.isTTY;
}

/**
 * Stable error payload shape emitted on stderr in JSON mode. Keys are
 * minimal and never change — added diagnostics go under `detail` so CI
 * scripts keying off `ok` / `code` / `error` stay green.
 */
export interface JsonErrorPayload {
    ok: false;
    error: string;
    code: ExitCode;
    detail?: Record<string, unknown>;
}

/**
 * Build a canonical error payload. The caller prints the JSON and
 * invokes `this.exit(code)` — kept as two steps so oclif's own exit
 * semantics stay authoritative.
 */
export function buildJsonError(error: string, code: ExitCode, detail?: Record<string, unknown>): JsonErrorPayload {
    return detail !== undefined ? { ok: false, error, code, detail } : { ok: false, error, code };
}
