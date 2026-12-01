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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// `cloudflare:workers` is a runtime-only specifier. Vitest config aliases it
// to a stub so the static import resolves; per-test behavior overrides via
// `vi.mock` if needed. `ScapiCache` only relies on `ctx`/`env` it stores via
// `super()` — a bare class is enough.
vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

// Import after the mock is registered.
import { ScapiCache } from './scapi-cache';

interface ScapiCacheRow {
    key: string;
    body: string;
    fresh_until: number;
    stale_until: number;
    cached_at: number;
}

/**
 * Minimal in-memory `SqlStorage` substitute. Recognizes the four exact
 * statements `ScapiCache` issues; that's all we need.
 */
function createMockSql() {
    const rows = new Map<string, ScapiCacheRow>();
    let tableCreated = false;

    const exec = vi.fn((stmt: string, ...args: unknown[]) => {
        const sql = stmt.trim();
        if (sql.startsWith('CREATE TABLE')) {
            tableCreated = true;
            return { toArray: () => [] };
        }
        if (sql.startsWith('SELECT')) {
            const [key] = args as [string];
            const row = rows.get(key);
            return { toArray: () => (row ? [row] : []) };
        }
        if (sql.startsWith('DELETE')) {
            const [key] = args as [string];
            rows.delete(key);
            return { toArray: () => [] };
        }
        if (sql.startsWith('INSERT OR REPLACE')) {
            const [key, body, fresh_until, stale_until, cached_at] = args as [string, string, number, number, number];
            rows.set(key, { key, body, fresh_until, stale_until, cached_at });
            return { toArray: () => [] };
        }
        throw new Error(`Unexpected SQL statement: ${sql}`);
    });

    return {
        exec,
        rows,
        wasTableCreated: () => tableCreated,
    };
}

function createCache() {
    const sql = createMockSql();
    const state = {
        storage: { sql },
    } as unknown as ConstructorParameters<typeof ScapiCache>[0];
    const env: Record<string, unknown> = {};
    const cache = new ScapiCache(state, env);
    return { cache, sql };
}

describe('ScapiCache', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-07T00:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('returns null when the key is missing', async () => {
        const { cache } = createCache();
        await expect(cache.getScapiResponse('missing')).resolves.toBeNull();
    });

    it('creates the scapi_cache table lazily on first access', async () => {
        const { cache, sql } = createCache();
        expect(sql.wasTableCreated()).toBe(false);
        await cache.getScapiResponse('whatever');
        expect(sql.wasTableCreated()).toBe(true);

        // Confirm the CREATE TABLE statement matches the source's idempotent form.
        const createCalls = sql.exec.mock.calls.filter(([stmt]) => stmt.trim().startsWith('CREATE TABLE'));
        expect(createCalls).toHaveLength(1);
        expect(createCalls[0][0]).toMatch(/CREATE TABLE IF NOT EXISTS scapi_cache/);
    });

    it('does not re-issue CREATE TABLE on subsequent calls (memoized)', async () => {
        const { cache, sql } = createCache();
        await cache.getScapiResponse('a');
        await cache.cacheScapiResponse('a', 'body');
        await cache.getScapiResponse('a');

        const createCalls = sql.exec.mock.calls.filter(([stmt]) => stmt.trim().startsWith('CREATE TABLE'));
        expect(createCalls).toHaveLength(1);
    });

    it('inserts and reads back a fresh entry', async () => {
        const { cache } = createCache();
        await cache.cacheScapiResponse('k1', 'payload');

        const result = await cache.getScapiResponse('k1');
        expect(result).toEqual({ body: 'payload', stale: false, ageMs: 0 });
    });

    it('returns stale: true once past the fresh TTL but before the stale TTL', async () => {
        const { cache } = createCache();
        await cache.cacheScapiResponse('k2', 'body-stale');

        // Default fresh TTL is 5 minutes; advance 6 minutes.
        vi.advanceTimersByTime(6 * 60 * 1000);

        const result = await cache.getScapiResponse('k2');
        expect(result).toEqual({ body: 'body-stale', stale: true, ageMs: 6 * 60 * 1000 });
    });

    it('returns null and deletes the row once past the stale TTL', async () => {
        const { cache, sql } = createCache();
        await cache.cacheScapiResponse('k3', 'expiring');

        // Default stale TTL is 30 minutes; advance 31 minutes.
        vi.advanceTimersByTime(31 * 60 * 1000);

        await expect(cache.getScapiResponse('k3')).resolves.toBeNull();
        // Row should have been deleted from the underlying storage.
        expect(sql.rows.has('k3')).toBe(false);
    });

    it('honors caller-supplied freshTtlMs override', async () => {
        const { cache } = createCache();
        // 1s fresh, 60s stale.
        await cache.cacheScapiResponse('k4', 'short-fresh', 1_000, 60_000);

        vi.advanceTimersByTime(2_000); // past fresh, before stale

        const result = await cache.getScapiResponse('k4');
        expect(result).toEqual({ body: 'short-fresh', stale: true, ageMs: 2_000 });
    });

    it('honors caller-supplied staleTtlMs override', async () => {
        const { cache } = createCache();
        await cache.cacheScapiResponse('k5', 'short-stale', 100, 500);

        vi.advanceTimersByTime(600); // past stale

        await expect(cache.getScapiResponse('k5')).resolves.toBeNull();
    });

    it('overwrites an existing entry on re-cache (INSERT OR REPLACE)', async () => {
        const { cache } = createCache();
        await cache.cacheScapiResponse('k6', 'first');
        await cache.cacheScapiResponse('k6', 'second');

        const result = await cache.getScapiResponse('k6');
        expect(result).toEqual({ body: 'second', stale: false, ageMs: 0 });
    });
});
