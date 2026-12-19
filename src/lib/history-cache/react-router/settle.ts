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
 * Settling: turning route loader data (with streamed promises in it) into data that renders completely in the
 * first frame, so it can be served from memory without skeletons or late insertions.
 *
 * React Router / React adapter: `resolvedPromise` relies on `<Await>`'s private `_tracked`/`_data` fields and the
 * `status`/`value` fields `use()` reads. Re-check it (the render tests in `settle.test.tsx`) on every upgrade of
 * either package.
 */

/**
 * A promise that is already settled and says so in the shapes React Router's `<Await>` (`_tracked`/`_data`) and
 * React's `use()` (`status`/`value`) read synchronously, so consumers render without suspending.
 */
export function resolvedPromise<T>(value: T): Promise<T> {
    const promise = Promise.resolve(value);
    void Object.defineProperties(promise, {
        status: { value: 'fulfilled', configurable: true },
        value: { value, configurable: true },
        _tracked: { value: true, configurable: true },
        _data: { value, configurable: true },
    });
    return promise;
}

/**
 * The value of an already fulfilled promise (one made by {@link resolvedPromise}), read synchronously, or
 * `undefined` while it is pending, rejected or foreign. Lets a consumer derive from settled data without
 * wrapping it in a new, pending promise that would suspend.
 */
export function peekResolved<T>(promise: Promise<T>): { value: T } | undefined {
    const { status, value } = promise as Promise<T> & { status?: string; value?: T };
    return status === 'fulfilled' ? { value: value as T } : undefined;
}

const settledData = new WeakSet<object>();

/** Whether the object was produced by {@link settleLoaderData}, i.e. came out of (or is ready for) the cache. */
export function isSettledLoaderData(loaderData: object): boolean {
    return settledData.has(loaderData);
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
    typeof (value as { then?: unknown } | null)?.then === 'function';

/**
 * Waits for every promise among the top-level fields of the loader data and returns a settled copy in which each
 * of them is replaced by a pre-resolved one (plain fields are kept). Resolves to `null` if anything rejects - or
 * `adapt` throws - so partial data is never cached. The input is not mutated.
 *
 * `adapt` may reshape the copy before it is sealed; it gets the copy and the resolved values by field name.
 * Every promise is held in memory until it resolves: a route with heavy or per-request personalized streamed
 * data should not feed this.
 */
export async function settleLoaderData<T extends object>(
    loaderData: T,
    adapt?: (settled: Record<string, unknown>, resolved: Record<string, unknown>) => void
): Promise<T | null> {
    try {
        const fields = loaderData as Record<string, unknown>;
        const settled: Record<string, unknown> = { ...fields };
        const resolved: Record<string, unknown> = {};
        await Promise.all(
            Object.entries(fields).map(async ([key, value]) => {
                if (!isThenable(value)) return;
                resolved[key] = await value;
                settled[key] = resolvedPromise(resolved[key]);
            })
        );
        adapt?.(settled, resolved);
        settledData.add(settled);
        return settled as T;
    } catch {
        return null;
    }
}
