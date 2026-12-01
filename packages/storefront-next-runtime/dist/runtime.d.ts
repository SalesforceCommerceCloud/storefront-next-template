//#region src/runtime/runtime.d.ts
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
 * Runtime identity.
 *
 * A {@link RuntimeDescriptor} names the runtime the process is executing on and carries its
 * capabilities as data, so call sites ask "can this runtime do X?" rather than negating a check
 * for one specific runtime (which would be wrong for a third runtime).
 *
 * MRT is the default. A non-default runtime registers its id once at process/isolate
 * start-up (the Cloudflare worker factory does this as `Runtime.CLOUDFLARE`).
 *
 * This module must stay free of `node:*` imports so it is safe in MRT and browser bundles.
 */
/** The runtimes a storefront can execute on. `MRT` is Salesforce Managed Runtime (the default). */
declare const Runtime: {
  readonly MRT: "mrt";
  readonly CLOUDFLARE: "cloudflare";
};
type Runtime = (typeof Runtime)[keyof typeof Runtime];
interface RuntimeCapabilities {
  /** MRT Data Store (AWS-backed) reachable. */
  dataStore: boolean;
  /** In-flight outbound fetch can be cancelled via `AbortSignal`. */
  fetchCancellation: boolean;
  /** Which server renderer to use. */
  renderer: 'node' | 'web';
}
interface RuntimeDescriptor {
  id: Runtime;
  capabilities: RuntimeCapabilities;
}
/**
 * Declare the runtime this process executes on. Call once, at process/isolate start-up.
 * Passing `undefined` clears the registration, restoring the MRT default.
 */
declare function registerRuntime(id: Runtime | undefined): void;
/** The descriptor of the registered runtime, or of MRT when none has been registered. */
declare function getRuntime(): Readonly<RuntimeDescriptor>;
//#endregion
export { Runtime, RuntimeCapabilities, RuntimeDescriptor, getRuntime, registerRuntime };
//# sourceMappingURL=runtime.d.ts.map