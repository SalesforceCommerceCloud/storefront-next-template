//#region src/runtime/runtime.ts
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
* start-up (the Cloudflare worker factory does this as `Runtime.CLOUDFLARE`; the generated Vercel
* server entry as `Runtime.VERCEL`).
*
* This module must stay free of `node:*` imports so it is safe in MRT and browser bundles.
*/
/** The runtimes a storefront can execute on. `MRT` is Salesforce Managed Runtime (the default). */
const Runtime = {
	MRT: "mrt",
	CLOUDFLARE: "cloudflare",
	VERCEL: "vercel"
};
/** Deep-freezes a descriptor so capabilities cannot be mutated after start-up. */
function define(descriptor) {
	Object.freeze(descriptor.capabilities);
	return Object.freeze(descriptor);
}
const DESCRIPTORS = Object.freeze({
	[Runtime.MRT]: define({
		id: Runtime.MRT,
		capabilities: {
			dataStore: true,
			renderer: "node"
		}
	}),
	[Runtime.CLOUDFLARE]: define({
		id: Runtime.CLOUDFLARE,
		capabilities: {
			dataStore: false,
			renderer: "web"
		}
	}),
	[Runtime.VERCEL]: define({
		id: Runtime.VERCEL,
		capabilities: {
			dataStore: false,
			renderer: "node"
		}
	})
});
const STATE_KEY = Symbol.for("@salesforce/storefront-next-runtime/runtime");
const globalSlots = globalThis;
const state = globalSlots[STATE_KEY] ??= { current: void 0 };
/**
* Declare the runtime this process executes on. Call once, at process/isolate start-up.
* Passing `undefined` clears the registration, restoring the MRT default.
*/
function registerRuntime(id) {
	if (id !== void 0 && !Object.hasOwn(DESCRIPTORS, id)) throw new Error(`Unknown runtime "${String(id)}". Expected one of: ${Object.keys(DESCRIPTORS).join(", ")}.`);
	state.current = id;
}
/** The descriptor of the registered runtime, or of MRT when none has been registered. */
function getRuntime() {
	return DESCRIPTORS[state.current ?? Runtime.MRT];
}

//#endregion
export { getRuntime as n, registerRuntime as r, Runtime as t };
//# sourceMappingURL=runtime2.js.map