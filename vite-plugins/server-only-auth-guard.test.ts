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
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function buildClient(testCase: string) {
    return execFileSync(
        process.execPath,
        [resolve('node_modules/vite/bin/vite.js'), 'build', '--config', 'vite-plugins/test-auth-guard.config.ts'],
        {
            encoding: 'utf8',
            env: { ...process.env, CCT_GUARD_TEST_CASE: testCase },
            stdio: 'pipe',
        }
    );
}

describe('client authentication build guard', () => {
    it('rejects client bundles containing SDK identity signing', () => {
        expect(() => buildClient('auth')).toThrow('server-only shopper identity');
    });

    it('allows browser-safe exports from the SCAPI package', () => {
        expect(() => buildClient('safe')).not.toThrow();
    });
});
