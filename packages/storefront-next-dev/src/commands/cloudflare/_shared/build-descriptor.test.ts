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
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    ABI_VERSION,
    buildDescriptor,
    FRAMEWORK_ID,
    RUNTIME_PACKAGE,
    resolveRuntimeVersion,
    writeBuildDescriptor,
} from './build-descriptor';

let projectDir: string;

/** Create `<projectDir>/node_modules/@salesforce/storefront-next-runtime/package.json`. */
function installFakeRuntime(version: unknown, extra: Record<string, unknown> = {}): void {
    const runtimeDir = path.join(projectDir, 'node_modules', '@salesforce', 'storefront-next-runtime');
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(
        path.join(runtimeDir, 'package.json'),
        JSON.stringify({ name: RUNTIME_PACKAGE, ...(version === undefined ? {} : { version }), ...extra })
    );
}

beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), 'build-descriptor-test-'));
    writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'customer-project' }));
});

afterEach(() => {
    rmSync(projectDir, { recursive: true, force: true });
});

describe('resolveRuntimeVersion', () => {
    it('resolves the version from the project directory’s own node_modules', () => {
        installFakeRuntime('4.5.6');
        expect(resolveRuntimeVersion(projectDir)).toBe('4.5.6');
    });

    it('resolves the version when the package’s exports map does not expose ./package.json', () => {
        installFakeRuntime('4.5.6', { exports: { './design': './dist/design.js' } });
        expect(resolveRuntimeVersion(projectDir)).toBe('4.5.6');
    });

    it('throws a clear error when the runtime package is not installed', () => {
        expect(() => resolveRuntimeVersion(projectDir)).toThrow(
            /Could not resolve "@salesforce\/storefront-next-runtime"/
        );
    });

    it('throws a clear error when the resolved package.json has no version field', () => {
        installFakeRuntime(undefined);
        expect(() => resolveRuntimeVersion(projectDir)).toThrow(/has no "version" field/);
    });

    it('throws when the version field is present but not a string', () => {
        installFakeRuntime(123);
        expect(() => resolveRuntimeVersion(projectDir)).toThrow(/has no "version" field/);
    });

    it('never resolves this SDK’s own dependency tree instead of the project’s', () => {
        // No node_modules in `projectDir` at all — if this resolved
        // storefront-next-dev's own installed copy of the runtime instead
        // of failing, that would silently misreport the customer's
        // version.
        expect(() => resolveRuntimeVersion(projectDir)).toThrow(/Could not resolve/);
    });
});

describe('buildDescriptor', () => {
    it('builds the exact contract shape, all string values', () => {
        installFakeRuntime('1.2.3');
        const descriptor = buildDescriptor(projectDir);
        expect(descriptor).toEqual({
            schemaVersion: '1',
            framework: {
                frameworkId: FRAMEWORK_ID,
                runtimePackage: RUNTIME_PACKAGE,
                runtimeVersion: '1.2.3',
            },
        });
    });

    it('omits abiVersion entirely while the ABI_VERSION seam is undefined', () => {
        expect(ABI_VERSION).toBeUndefined();
        installFakeRuntime('1.2.3');
        const descriptor = buildDescriptor(projectDir);
        expect(descriptor.framework).not.toHaveProperty('abiVersion');
        expect(JSON.stringify(descriptor)).not.toContain('abiVersion');
    });

    it('never includes a compatibility date or flags field', () => {
        installFakeRuntime('1.2.3');
        const descriptor = buildDescriptor(projectDir);
        const json = JSON.stringify(descriptor);
        expect(json).not.toMatch(/compat/i);
    });

    it('propagates resolveRuntimeVersion’s error when the runtime is unresolvable', () => {
        expect(() => buildDescriptor(projectDir)).toThrow(/Could not resolve/);
    });
});

describe('writeBuildDescriptor', () => {
    it('writes the descriptor as pretty-printed JSON with a trailing newline', () => {
        installFakeRuntime('1.2.3');
        const descriptor = buildDescriptor(projectDir);
        const buildDir = path.join(projectDir, 'build');
        mkdirSync(buildDir, { recursive: true });

        writeBuildDescriptor(buildDir, descriptor);

        const written = readFileSync(path.join(buildDir, 'edge-build.json'), 'utf8');
        expect(written.endsWith('\n')).toBe(true);
        expect(JSON.parse(written)).toEqual(descriptor);
    });
});
