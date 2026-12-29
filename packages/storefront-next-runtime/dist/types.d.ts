import * as react_router27 from "react-router";

//#region src/scapi-client/scapi-methods.d.ts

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
/** The HTTP methods `scapi.fetch` accepts, upper case. */
declare const SCAPI_METHODS: readonly ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
type CloudflareScapiMethod = (typeof SCAPI_METHODS)[number];
//#endregion
//#region src/cloudflare/types.d.ts
/**
 * Mirrors the binding contract with the Cloudflare Workers-for-Platforms platform worker, which
 * injects it into the user worker as `env.PLATFORM`. Wire names (`env.PLATFORM`, `scapi.fetch`) are fixed
 * externally by the platform shim and must not be renamed; the TypeScript names are free to change.
 *
 * CloudflarePlatformContext — shared contract between the two ways the template can
 * reach platform services:
 *
 * 1. In production, the platform shim wraps the platform worker's RPC target and exposes
 *    it to the user worker as `env.PLATFORM`.
 *
 * 2. In local dev (`sfnext cloudflare dev`), the SDK-hosted Cloudflare entry
 *    (`createCloudflareWorker`) constructs a `LocalCloudflarePlatformContext` in the
 *    `import.meta.env.DEV` branch. It implements the same interface as a
 *    plain class against emulator-bound state + direct HTTPS fetch to SCAPI.
 *
 * Shopper authentication is not part of this contract. SLAS runs in the user worker with the
 * SDK's standard auth helpers, the same as on MRT Lambda: SLAS calls go directly to SLAS, and every
 * `scapi.fetch` call carries the shopper's own `Authorization` header. The SLAS client secret never
 * crosses this boundary.
 *
 * Template loaders and middleware read a single `cloudflareContextKey` off
 * the `RouterContextProvider` — they don't know or care which
 * implementation they have. Production and development are the same
 * codepath.
 */
interface CloudflarePlatformContext {
  /** SCAPI access routed through the platform. */
  scapi: CloudflarePlatformScapi;
}
/**
 * The body types the platform shim can pass over RPC. `Blob`, `FormData` and `URLSearchParams` are valid `fetch`
 * bodies but not here: the shim rejects them with a `TypeError`. A typed array must be backed by an `ArrayBuffer`,
 * not a `SharedArrayBuffer`, as with `fetch`.
 */
type CloudflareScapiBody = string | ArrayBuffer | ArrayBufferView<ArrayBuffer> | ReadableStream;
/**
 * The `RequestInit` fields `scapi.fetch` uses. The platform shim reads only these and ignores the rest of
 * `RequestInit`, so they are the whole surface here.
 */
interface CloudflareScapiInit {
  /** Defaults to `GET`. */
  method?: CloudflareScapiMethod;
  headers?: HeadersInit;
  /** Not sent for `GET` or `HEAD`. */
  body?: CloudflareScapiBody;
  /**
   * Aborts the call, which then rejects with the signal's reason. The signal crosses the RPC boundary (the shim
   * sets `enable_abortsignal_rpc`), so the platform stops its own request to SCAPI too, including a response body
   * that is still streaming.
   */
  signal?: AbortSignal | null;
}
interface CloudflarePlatformScapi {
  /**
   * SCAPI fetch routed through the platform's proxy transport, shaped like `fetch(resource, init)`.
   * Returns a `Response` so SDK clients see a normal HTTP shape.
   * The caller supplies `Authorization` in `init.headers`; the platform
   * forwards it and does not add a token of its own. SLAS (`/shopper/auth/`)
   * requests must not be sent here — they carry the client secret.
   * The caching layer is intentionally absent from this surface —
   * the platform chooses when (and how) to add caching in front of
   * this call. Template code shouldn't assume or care.
   *
   * On a production `CloudflarePlatformContext`, can throw a `RealmConfigError`
   * (`./realm-config-error.ts`) when realm config can't be resolved for this request.
   *
   * @param resource - A SCAPI path with its query string, e.g. `/product/shopper-products/v1/...?siteId=...`, or a
   *   full URL on the realm's SCAPI host. The platform rejects any other host.
   * @param init - The request's method, headers, body and abort signal.
   */
  fetch(resource: string, init?: CloudflareScapiInit): Promise<Response>;
}
/**
 * Router context key — populated by the Cloudflare entry
 * (production: platform-generated entry module; local dev: the
 * SDK-hosted Cloudflare entry under `import.meta.env.DEV`). Template loaders and
 * middleware read it via `context.get(cloudflareContextKey)`.
 */
declare const cloudflareContextKey: react_router27.RouterContext<CloudflarePlatformContext | null>;
/**
 * Server-only per-request values the Cloudflare entry reads from the incoming request.
 * Held in the request's async context (see `runWithCloudflareContext`) and never serialized to the browser.
 */
interface CloudflareRequestScope {
  /** Shopper IP from the incoming request's `cf-connecting-ip` header. */
  clientIp?: string;
}
//#endregion
export { CloudflareScapiInit as a, CloudflareScapiBody as i, CloudflarePlatformScapi as n, cloudflareContextKey as o, CloudflareRequestScope as r, CloudflareScapiMethod as s, CloudflarePlatformContext as t };
//# sourceMappingURL=types.d.ts.map