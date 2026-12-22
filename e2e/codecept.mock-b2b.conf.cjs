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
const path = require('node:path');
/**
 * Dedicated profile, populated by e2e:mock-b2b.
 * @env BASE_URL Required owned storefront origin, e.g. `http://localhost:5188`.
 * @env SFNEXT_MOCK_OUTPUT Required per-run artifact directory, e.g. `output/mock-b2b/run`.
 * @env PLAYWRIGHT_MOBILE Optional `true` selects mobile emulation; otherwise desktop.
 */
process.env.TS_NODE_PROJECT = path.join(__dirname, 'tsconfig.codecept.json');
const { flows } = require('./src/flows/index.ts');
exports.config = {
    name: 'B2B mock checkout',
    require: ['ts-node/register'],
    tests: './src/mock-b2b/specs/*.spec.ts',
    output: process.env.SFNEXT_MOCK_OUTPUT,
    helpers: {
        Playwright: {
            url: process.env.BASE_URL,
            browser: 'chromium',
            show: false,
            waitForTimeout: 20000,
            waitForAction: 0,
            restart: true,
            ...(process.env.PLAYWRIGHT_MOBILE === 'true'
                ? { emulate: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }
                : { windowSize: '1440x1000' }),
        },
    },
    include: { b2bMockFlow: flows.b2bMockFlow },
    plugins: { screenshotOnFail: { enabled: false }, heal: { enabled: false }, retryFailedStep: { enabled: false } },
    retry: { Scenario: 0 },
    mocha: { timeout: 120000 },
};
