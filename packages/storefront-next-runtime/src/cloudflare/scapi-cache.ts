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

/// <reference types="@cloudflare/workers-types" />

/**
 * Template-facing Cloudflare cache for local dev (`sfnext cloudflare dev`).
 *
 * Provides SCAPI response caching so the template sees production-like
 * latency locally: the first request hits SCAPI, subsequent requests
 * serve the cached body until the TTL expires. State persists across
 * dev-server reloads — the cache survives restarts.
 *
 * In production, caching is handled by the deployed platform
 * transparently; templates don't interact with it.
 *
 * Cache-key format is deliberately aligned with the production Cloudflare
 * so the same SCAPI URL produces identical keys across environments.
 * No cache data flows between local and prod — only the mental model
 * stays consistent.
 */
import { DurableObject } from 'cloudflare:workers';

/** Per-instance state handed to the stateful store by the local Cloudflare runtime. */
type ScapiCacheStoreState = ConstructorParameters<typeof DurableObject>[0];

const FRESH_TTL_MS = 5 * 60 * 1000;
const STALE_TTL_MS = 30 * 60 * 1000;

interface ScapiCacheRow extends Record<string, SqlStorageValue> {
    key: string;
    body: string;
    fresh_until: number;
    stale_until: number;
    cached_at: number;
}

/**
 * Local-dev SCAPI response cache. Exposes the minimal surface
 * `LocalCloudflarePlatformContext` speaks:
 * - `getScapiResponse(key)` — returns `{ body, stale }` or null.
 * - `cacheScapiResponse(key, body, freshMs?, staleMs?)` — writes.
 *
 * Implementation detail: backed by a SQLite-capable stateful Cloudflare store so
 * cache state survives `sfnext cloudflare dev` reloads. Templates never reach
 * into this class directly — it's bound by name in the in-memory Cloudflare
 * runtime config and consumed exclusively via `LocalCloudflarePlatformContext`.
 *
 * @internal Imported only by the generated Cloudflare worker entry; not part of the template API.
 */
export class ScapiCache extends DurableObject {
    private sql: SqlStorage;
    private tableReady = false;

    constructor(ctx: ScapiCacheStoreState, env: Record<string, unknown>) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
    }

    private ensureTable(): void {
        if (this.tableReady) return;
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS scapi_cache (
                key TEXT PRIMARY KEY,
                body TEXT NOT NULL,
                fresh_until INTEGER NOT NULL,
                stale_until INTEGER NOT NULL,
                cached_at INTEGER NOT NULL DEFAULT 0
            )
        `);
        this.tableReady = true;
    }

    // `async` is required by the Cloudflare runtime's RPC: cross-isolate invocations must
    // return a Promise even when the body is sync. Lint can't see that
    // this is the contract, so we disable `require-await` here and below.
    // eslint-disable-next-line @typescript-eslint/require-await
    async getScapiResponse(key: string): Promise<{ body: string; stale: boolean; ageMs: number } | null> {
        this.ensureTable();
        const rows = this.sql
            .exec<ScapiCacheRow>(
                'SELECT key, body, fresh_until, stale_until, cached_at FROM scapi_cache WHERE key = ?',
                key
            )
            .toArray();
        const row = rows[0];
        if (!row) return null;
        const now = Date.now();
        if (now >= row.stale_until) {
            this.sql.exec('DELETE FROM scapi_cache WHERE key = ?', key);
            return null;
        }
        return { body: row.body, stale: now >= row.fresh_until, ageMs: now - row.cached_at };
    }

    // eslint-disable-next-line @typescript-eslint/require-await
    async cacheScapiResponse(key: string, body: string, freshTtlMs?: number, staleTtlMs?: number): Promise<void> {
        this.ensureTable();
        const now = Date.now();
        const fresh = now + (freshTtlMs ?? FRESH_TTL_MS);
        const stale = now + (staleTtlMs ?? STALE_TTL_MS);
        this.sql.exec(
            'INSERT OR REPLACE INTO scapi_cache (key, body, fresh_until, stale_until, cached_at) VALUES (?, ?, ?, ?, ?)',
            key,
            body,
            fresh,
            stale,
            now
        );
    }
}
