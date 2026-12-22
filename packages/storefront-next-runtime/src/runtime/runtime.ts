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
export const Runtime = {
    MRT: 'mrt',
    CLOUDFLARE: 'cloudflare',
    VERCEL: 'vercel',
} as const;

export type Runtime = (typeof Runtime)[keyof typeof Runtime];

export interface RuntimeCapabilities {
    /** MRT Data Store (AWS-backed) reachable. */
    dataStore: boolean;
    /** Which server renderer to use. */
    renderer: 'node' | 'web';
}

export interface RuntimeDescriptor {
    id: Runtime;
    capabilities: RuntimeCapabilities;
}

/** Deep-freezes a descriptor so capabilities cannot be mutated after start-up. */
function define(descriptor: RuntimeDescriptor): Readonly<RuntimeDescriptor> {
    Object.freeze(descriptor.capabilities);
    return Object.freeze(descriptor);
}

const DESCRIPTORS: Readonly<Record<Runtime, Readonly<RuntimeDescriptor>>> = Object.freeze({
    /** Managed Runtime (Node, AWS-backed). Also the default when nothing is registered. */
    [Runtime.MRT]: define({
        id: Runtime.MRT,
        capabilities: {
            dataStore: true,
            renderer: 'node',
        },
    }),
    /**
     * Cloudflare Workers. No AWS access.
     */
    [Runtime.CLOUDFLARE]: define({
        id: Runtime.CLOUDFLARE,
        capabilities: {
            dataStore: false,
            renderer: 'web',
        },
    }),
    /**
     * Vercel Functions (Node). The Data Store is an AWS-backed MRT service and is unreachable from
     * Vercel Functions, so consumers skip it and fall back to SCAPI or `config.server.ts`.
     */
    [Runtime.VERCEL]: define({
        id: Runtime.VERCEL,
        capabilities: {
            dataStore: false,
            renderer: 'node',
        },
    }),
});

/**
 * State lives on a global key, not in a module variable: separately-built entries each carry
 * their own copy of this module and must still see the same registration.
 */
interface RuntimeState {
    current: Runtime | undefined;
}

const STATE_KEY = Symbol.for('@salesforce/storefront-next-runtime/runtime');
const globalSlots = globalThis as typeof globalThis & { [STATE_KEY]?: RuntimeState };
const state: RuntimeState = (globalSlots[STATE_KEY] ??= { current: undefined });

/**
 * Declare the runtime this process executes on. Call once, at process/isolate start-up.
 * Passing `undefined` clears the registration, restoring the MRT default.
 */
export function registerRuntime(id: Runtime | undefined): void {
    if (id !== undefined && !Object.hasOwn(DESCRIPTORS, id)) {
        throw new Error(`Unknown runtime "${String(id)}". Expected one of: ${Object.keys(DESCRIPTORS).join(', ')}.`);
    }
    state.current = id;
}

/** The descriptor of the registered runtime, or of MRT when none has been registered. */
export function getRuntime(): Readonly<RuntimeDescriptor> {
    return DESCRIPTORS[state.current ?? Runtime.MRT];
}
