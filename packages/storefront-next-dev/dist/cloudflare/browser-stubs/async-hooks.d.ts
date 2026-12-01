//#region src/runtimes/cloudflare/browser-stubs/async-hooks.d.ts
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
 * Browser-side stub for `node:async_hooks`. The edge-context registry
 * does a static `import { AsyncLocalStorage } from 'node:async_hooks'`
 * — The edge runtime resolves it via `nodejs_compat`, but the customer's client
 * bundle would otherwise emit a bare `node:async_hooks` import that
 * the browser tries to fetch as a URL (NAME_NOT_RESOLVED / CORS error).
 *
 * The edge Vite plugin aliases `node:async_hooks` → this file for the
 * client target only, so the bare specifier never reaches the browser.
 * The client never executes the registry (it's server-only), so the
 * stub's behavior is unreachable — the constructor exists purely so
 * the import resolves cleanly at module evaluation.
 */
declare class AsyncLocalStorage<T> {
  run<R>(_store: T, fn: () => R): R;
  getStore(): T | undefined;
}
//#endregion
export { AsyncLocalStorage };
//# sourceMappingURL=async-hooks.d.ts.map