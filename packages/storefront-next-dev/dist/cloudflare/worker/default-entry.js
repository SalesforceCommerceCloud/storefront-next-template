import { t as createCloudflareWorker } from "./createCloudflareWorker2.js";
import { ScapiCache } from "@salesforce/storefront-next-runtime/cloudflare/cache";

//#region src/runtimes/cloudflare/worker/default-entry.ts
var default_entry_default = createCloudflareWorker({ serverBuild: () => import("virtual:react-router/server-build") });

//#endregion
export { ScapiCache, default_entry_default as default };
//# sourceMappingURL=default-entry.js.map