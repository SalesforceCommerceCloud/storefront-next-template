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
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Runtime } from '@salesforce/storefront-next-runtime/runtime';
import { detectRuntime, getRuntime } from './runtime';
import { initVercel } from './runtimes/vercel/init';

describe('runtime', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-runtime-'));
    });

    afterEach(() => {
        fs.removeSync(dir);
    });

    describe('detectRuntime', () => {
        it('defaults to MRT', () => {
            expect(detectRuntime({})).toBe(Runtime.MRT);
        });

        it.each(['1', 'true', 'yes'])('selects Vercel when VERCEL=%s', (value) => {
            expect(detectRuntime({ VERCEL: value })).toBe(Runtime.VERCEL);
        });

        it.each(['', '0', 'false'])('stays on MRT when VERCEL=%j', (value) => {
            expect(detectRuntime({ VERCEL: value })).toBe(Runtime.MRT);
        });

        it.each(['mrt', 'cloudflare', 'vercel'])('selects %s from RUNTIME_TARGET', (value) => {
            expect(detectRuntime({ RUNTIME_TARGET: value })).toBe(value);
        });

        it('normalizes case and whitespace in RUNTIME_TARGET', () => {
            expect(detectRuntime({ RUNTIME_TARGET: ' Vercel ' })).toBe(Runtime.VERCEL);
        });

        it('accepts RUNTIME_TARGET and VERCEL when they agree', () => {
            expect(detectRuntime({ RUNTIME_TARGET: 'vercel', VERCEL: '1' })).toBe(Runtime.VERCEL);
        });

        it('ignores a VERCEL value that does not select Vercel', () => {
            expect(detectRuntime({ RUNTIME_TARGET: 'mrt', VERCEL: '0' })).toBe(Runtime.MRT);
            expect(detectRuntime({ RUNTIME_TARGET: 'cloudflare', VERCEL: 'false' })).toBe(Runtime.CLOUDFLARE);
        });

        it('throws when RUNTIME_TARGET and VERCEL name different runtimes', () => {
            expect(() => detectRuntime({ RUNTIME_TARGET: 'mrt', VERCEL: '1' })).toThrow(
                /Conflicting runtime targets: RUNTIME_TARGET = "mrt" \(mrt\), VERCEL = "1" \(vercel\)/
            );
            expect(() => detectRuntime({ RUNTIME_TARGET: 'cloudflare', VERCEL: '1' })).toThrow(/Conflicting/);
        });

        it('falls back to VERCEL when RUNTIME_TARGET is empty', () => {
            expect(detectRuntime({ RUNTIME_TARGET: '', VERCEL: '1' })).toBe(Runtime.VERCEL);
        });

        it('treats a blank RUNTIME_TARGET as unset', () => {
            expect(detectRuntime({ RUNTIME_TARGET: '   ' })).toBe(Runtime.MRT);
            expect(detectRuntime({ RUNTIME_TARGET: '   ', VERCEL: '1' })).toBe(Runtime.VERCEL);
        });

        it('throws on an unknown RUNTIME_TARGET, listing valid values', () => {
            expect(() => detectRuntime({ RUNTIME_TARGET: 'edge' })).toThrow(/"edge".*mrt, cloudflare, vercel/);
            expect(() => detectRuntime({ RUNTIME_TARGET: 'edge', VERCEL: '1' })).toThrow(/RUNTIME_TARGET/);
        });

        it('selects the explicit runtime when no environment variable is set', () => {
            expect(detectRuntime({}, Runtime.CLOUDFLARE)).toBe(Runtime.CLOUDFLARE);
        });

        it('accepts an explicit runtime that agrees with the environment', () => {
            expect(detectRuntime({ RUNTIME_TARGET: 'vercel', VERCEL: '1' }, Runtime.VERCEL)).toBe(Runtime.VERCEL);
        });

        it('throws when the explicit runtime conflicts with the environment, naming every source', () => {
            expect(() => detectRuntime({ VERCEL: '1' }, Runtime.MRT)).toThrow(
                /`runtime` option = "mrt" \(mrt\), VERCEL = "1" \(vercel\)/
            );
            expect(() => detectRuntime({ RUNTIME_TARGET: 'cloudflare' }, Runtime.MRT)).toThrow(
                /`runtime` option = "mrt" \(mrt\), RUNTIME_TARGET = "cloudflare" \(cloudflare\)/
            );
        });

        it('throws on an unknown explicit runtime, naming the option', () => {
            expect(() => detectRuntime({}, 'edge' as Runtime)).toThrow(/"edge" \(from `runtime` option\)/);
        });
    });

    describe('getRuntime', () => {
        it('returns MRT without touching the project directory', () => {
            expect(getRuntime(path.join(dir, 'missing'), {})).toBe(Runtime.MRT);
        });

        it('throws on Vercel when init has not been run', () => {
            expect(() => getRuntime(dir, { VERCEL: '1' })).toThrow(/sfnext vercel init/);
        });

        it('throws on Vercel when vercel.json lacks the asset rewrite', () => {
            fs.writeJsonSync(path.join(dir, 'vercel.json'), { framework: 'react-router' });
            expect(() => getRuntime(dir, { VERCEL: '1' })).toThrow(/rewrite/);
        });

        it('throws on Vercel selected via RUNTIME_TARGET when init has not been run', () => {
            expect(() => getRuntime(dir, { RUNTIME_TARGET: 'vercel' })).toThrow(/sfnext vercel init/);
        });

        it('returns Vercel once init has been run', () => {
            initVercel({ projectDirectory: dir });
            expect(getRuntime(dir, { VERCEL: '1' })).toBe(Runtime.VERCEL);
        });
    });
});
