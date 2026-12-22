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
import { createMockBackend, startMockControl } from './backend.ts';
import fs from 'node:fs';
import { basename } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { isMainThread } from 'node:worker_threads';

/**
 * Preloaded only by the mock runner, before SDK startup. Prevent local credentials
 * from being loaded into the test-owned process; Vite sees synthetic PUBLIC overrides.
 * @env SFNEXT_MOCK_CONTROL_PORT Optional loopback control port, e.g. `5189`; absent during build.
 */
async function bootstrap() {
    process.loadEnvFile = () => {};
    const read = fs.readFileSync;
    fs.readFileSync = function (path, options) {
        // Vite explicitly loads .env files separately from process.loadEnvFile.
        if (typeof path === 'string' && /^\.env(?:\.|$)/.test(basename(path))) {
            return typeof options === 'string' || options?.encoding ? '' : Buffer.alloc(0);
        }
        return read.call(this, path, options);
    };
    syncBuiltinESMExports();
    if (!isMainThread) return;
    const backend = createMockBackend();
    backend.server.listen({ onUnhandledRequest: 'error' });
    if (process.env.SFNEXT_MOCK_CONTROL_PORT) await startMockControl(Number(process.env.SFNEXT_MOCK_CONTROL_PORT), backend);
}
await bootstrap();
