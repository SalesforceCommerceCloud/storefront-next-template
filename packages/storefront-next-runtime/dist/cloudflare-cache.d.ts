import { DurableObject } from "cloudflare:workers";

//#region src/cloudflare/scapi-cache.d.ts

/** Per-instance state handed to the stateful store by the local Cloudflare runtime. */
type ScapiCacheStoreState = ConstructorParameters<typeof DurableObject>[0];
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
declare class ScapiCache extends DurableObject {
  private sql;
  private tableReady;
  constructor(ctx: ScapiCacheStoreState, env: Record<string, unknown>);
  private ensureTable;
  getScapiResponse(key: string): Promise<{
    body: string;
    stale: boolean;
    ageMs: number;
  } | null>;
  cacheScapiResponse(key: string, body: string, freshTtlMs?: number, staleTtlMs?: number): Promise<void>;
}
//#endregion
export { ScapiCache };
//# sourceMappingURL=cloudflare-cache.d.ts.map