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
import storefront from '../../../vite.config.ts';

/**
 * Test-owned source server: use the application plugins with HMR on its own port.
 * @env SFNEXT_MOCK_APP_PORT Required runner-owned port, e.g. `5188`.
 */
export default async (environment) => ({
    ...(await storefront(environment)),
    server: { port: Number(process.env.SFNEXT_MOCK_APP_PORT), strictPort: true },
});
