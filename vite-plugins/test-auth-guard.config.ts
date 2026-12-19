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
import { defineConfig } from 'vite';
import { serverOnlyAuthGuard } from './server-only-auth-guard';

/** CCT_GUARD_TEST_CASE selects an auth import (auth) or a safe SCAPI import (safe). */
export default defineConfig({
    plugins: [
        {
            name: 'test-client-entry',
            resolveId(id) {
                return id === 'test-entry' ? '\0test-entry' : undefined;
            },
            load(id) {
                if (id !== '\0test-entry') return;
                return process.env.CCT_GUARD_TEST_CASE === 'auth'
                    ? "import { createAuthHelpers } from '@salesforce/storefront-next-runtime/scapi'; globalThis.auth = createAuthHelpers({});"
                    : "import { ApiError } from '@salesforce/storefront-next-runtime/scapi'; globalThis.ApiError = ApiError;";
            },
        },
        serverOnlyAuthGuard(),
    ],
    build: { write: false, minify: true, rollupOptions: { input: 'test-entry' } },
});
