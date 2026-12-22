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
 * `<projectDir>/build/edge-build.json` — a small manifest, written next
 * to `build/server` and `build/client`, that tells `b2c edge push --from`
 * which framework and runtime produced the build. `../push.ts` writes it
 * once the build output is confirmed to exist, whether or not that `push`
 * invocation ran the build itself (`--skip-build` against an existing
 * build still gets a fresh descriptor).
 *
 * This descriptor carries no compatibility-date or compatibility-flags
 * field, deliberately: the platform's bundle upload and shim own the
 * deployed bundle's compatibility date, not this SDK (see the
 * `COMPATIBILITY_DATE` / `COMPATIBILITY_FLAGS` comments in
 * `../../../runtimes/cloudflare/config-loader.ts`, which exist only for local
 * `sfnext cloudflare dev`).
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Stable identifier for this framework, as agreed with the platform team. */
export const FRAMEWORK_ID = 'storefront-next';

/** The runtime SDK package whose installed version is reported as `framework.runtimeVersion`. */
export const RUNTIME_PACKAGE = '@salesforce/storefront-next-runtime';

/**
 * ABI version to report alongside the framework descriptor. The platform
 * team hasn't decided what this means or what value it should carry yet
 * — leave it `undefined` (and omitted from the emitted JSON, see
 * {@link buildDescriptor}) until a real value is confirmed. Never
 * invent one.
 */
export const ABI_VERSION: string | undefined = undefined;

/** `framework` member of the `edge-build.json` descriptor. Every value is a string. */
export interface FrameworkDescriptor {
    frameworkId: string;
    runtimePackage: string;
    runtimeVersion: string;
    abiVersion?: string;
}

/** Full shape written to `<buildDir>/edge-build.json`. */
export interface BuildDescriptor {
    schemaVersion: string;
    framework: FrameworkDescriptor;
}

/**
 * `<dir>/node_modules/<pkg>/package.json` for `projectDir` and each of its
 * ancestors, nearest first — Node's own package lookup order, minus the
 * global folders (`NODE_PATH`, `~/.node_modules`, …), which aren't the
 * customer's project.
 */
function runtimePackageJsonCandidates(projectDir: string): string[] {
    const candidates: string[] = [];
    for (let dir = resolve(projectDir); ; dir = dirname(dir)) {
        candidates.push(join(dir, 'node_modules', RUNTIME_PACKAGE, 'package.json'));
        if (dirname(dir) === dir) return candidates;
    }
}

/**
 * Resolve `@salesforce/storefront-next-runtime`'s installed version from
 * the *customer's* `node_modules` — never this SDK's own dependency tree
 * — by walking up from `projectDir`.
 *
 * Reads `package.json` straight off disk rather than via
 * `require.resolve('<pkg>/package.json')`: the runtime's `exports` map
 * doesn't expose `./package.json`, so that subpath fails with
 * `ERR_PACKAGE_PATH_NOT_EXPORTED`.
 *
 * @throws If the package can't be resolved from `projectDir`, or its
 *   `package.json` has no `version` string. Never guesses at a version.
 */
export function resolveRuntimeVersion(projectDir: string): string {
    const pkgJsonPath = runtimePackageJsonCandidates(projectDir).find((candidate) => existsSync(candidate));
    if (pkgJsonPath === undefined) {
        throw new Error(
            `Could not resolve "${RUNTIME_PACKAGE}" from ${projectDir}. Install it as a dependency of your project before running this command.`
        );
    }

    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { version?: unknown };
    if (typeof pkgJson.version !== 'string' || pkgJson.version.length === 0) {
        throw new Error(`"${RUNTIME_PACKAGE}/package.json" (resolved to ${pkgJsonPath}) has no "version" field.`);
    }
    return pkgJson.version;
}

/**
 * Build the `edge-build.json` descriptor for `projectDir`. Pure — callers
 * decide what to do with the result (write it, inspect it in a test).
 *
 * @throws Propagates {@link resolveRuntimeVersion}'s error when the
 *   runtime package can't be resolved.
 */
export function buildDescriptor(projectDir: string): BuildDescriptor {
    const runtimeVersion = resolveRuntimeVersion(projectDir);
    const framework: FrameworkDescriptor = {
        frameworkId: FRAMEWORK_ID,
        runtimePackage: RUNTIME_PACKAGE,
        runtimeVersion,
        ...(ABI_VERSION !== undefined ? { abiVersion: ABI_VERSION } : {}),
    };
    return { schemaVersion: '1', framework };
}

/** Write `descriptor` to `<buildDir>/edge-build.json`, pretty-printed with a trailing newline. */
export function writeBuildDescriptor(buildDir: string, descriptor: BuildDescriptor): void {
    writeFileSync(resolve(buildDir, 'edge-build.json'), `${JSON.stringify(descriptor, null, 2)}\n`, 'utf8');
}
