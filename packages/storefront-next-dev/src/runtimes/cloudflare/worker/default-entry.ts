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

/// <reference types="vite/client" />
/// <reference types="@cloudflare/workers-types" />

/**
 * SDK-hosted default Cloudflare entry.
 *
 * Shipped with `@salesforce/storefront-next-dev` so the Cloudflare Vite plugin
 * can point the Cloudflare runtime's `main` at an absolute `node_modules/` path —
 * leaving no trace in the customer's project tree. Customers never
 * author a Cloudflare entry file.
 */

import { createCloudflareWorker } from './createCloudflareWorker';

export { ScapiCache } from '@salesforce/storefront-next-runtime/cloudflare/cache';

export default createCloudflareWorker({
    // @ts-expect-error — virtual module provided by React Router's Vite plugin
    serverBuild: () => import('virtual:react-router/server-build'),
});
