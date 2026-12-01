import { DurableObject } from "cloudflare:workers";

//#region src/cloudflare/scapi-cache.ts
const FRESH_TTL_MS = 300 * 1e3;
const STALE_TTL_MS = 1800 * 1e3;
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
var ScapiCache = class extends DurableObject {
	sql;
	tableReady = false;
	constructor(ctx, env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
	}
	ensureTable() {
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
	async getScapiResponse(key) {
		this.ensureTable();
		const row = this.sql.exec("SELECT key, body, fresh_until, stale_until, cached_at FROM scapi_cache WHERE key = ?", key).toArray()[0];
		if (!row) return null;
		const now = Date.now();
		if (now >= row.stale_until) {
			this.sql.exec("DELETE FROM scapi_cache WHERE key = ?", key);
			return null;
		}
		return {
			body: row.body,
			stale: now >= row.fresh_until,
			ageMs: now - row.cached_at
		};
	}
	async cacheScapiResponse(key, body, freshTtlMs, staleTtlMs) {
		this.ensureTable();
		const now = Date.now();
		const fresh = now + (freshTtlMs ?? FRESH_TTL_MS);
		const stale = now + (staleTtlMs ?? STALE_TTL_MS);
		this.sql.exec("INSERT OR REPLACE INTO scapi_cache (key, body, fresh_until, stale_until, cached_at) VALUES (?, ?, ?, ?, ?)", key, body, fresh, stale, now);
	}
};

//#endregion
export { ScapiCache };
//# sourceMappingURL=cloudflare-cache.js.map