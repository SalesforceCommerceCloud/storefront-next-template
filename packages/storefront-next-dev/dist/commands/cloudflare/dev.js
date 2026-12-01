import "../../package.js";
import { i as printShutdownMessage, n as printServerConfig, r as printServerInfo } from "../../logger.js";
import "../../ts-import.js";
import { t as loadProjectConfig } from "../../config2.js";
import { Command, Flags } from "@oclif/core";
import { createServer } from "vite";
import { resolve } from "node:path";

//#region src/commands/cloudflare/dev.ts
/**
* `sfnext cloudflare dev` — run the storefront on a local Cloudflare runtime
* via Vite + the Cloudflare Vite plugin.
*
* Mirrors `sfnext dev`'s shape:
*   1. Stamp `RUNTIME_TARGET=cloudflare` so `storefrontNext()` composes the
*      Cloudflare plugin set without the customer touching their config.
*   2. Run Vite in-process (not a child spawn). The Cloudflare plugin
*      drives the local Cloudflare emulator itself; the plugin set's
*      `loadWorkerConfig` resolves the Cloudflare runtime config in-memory.
*   3. Print the same banner / environment block `sfnext dev` shows.
*/
var Dev = class Dev extends Command {
	static description = "Start the local Cloudflare dev server.";
	static examples = [
		"<%= config.bin %> cloudflare dev",
		"<%= config.bin %> cloudflare dev --port 5174",
		"<%= config.bin %> cloudflare dev --host"
	];
	static flags = {
		"project-directory": Flags.string({
			char: "d",
			description: "Project directory (defaults to cwd).",
			default: process.cwd()
		}),
		port: Flags.integer({
			char: "p",
			description: "Port number (default: 5173)."
		}),
		host: Flags.boolean({
			description: "Listen on all interfaces (`0.0.0.0`) so devices on the LAN can connect.",
			default: false
		})
	};
	async run() {
		const { flags } = await this.parse(Dev);
		const projectDir = resolve(flags["project-directory"]);
		const port = flags.port ?? 5173;
		const startTime = Date.now();
		process.env.RUNTIME_TARGET = "cloudflare";
		process.env.NODE_ENV = process.env.NODE_ENV ?? "development";
		const config = await loadProjectConfig(projectDir);
		const server = await createServer({
			root: projectDir,
			server: {
				port,
				...flags.host && { host: true }
			}
		});
		await server.listen();
		printServerInfo("development", port, startTime, projectDir);
		const cacheEnabled = process.env.SFNEXT_CLOUDFLARE_LOCAL_CACHE === "true" || process.env.SFNEXT_CLOUDFLARE_LOCAL_CACHE === "1";
		printServerConfig({
			mode: "development",
			port,
			enableStaticServing: false,
			enableCompression: false,
			shortCode: config.commerce.api.shortCode,
			organizationId: config.commerce.api.organizationId,
			clientId: config.commerce.api.clientId,
			localCacheEnabled: cacheEnabled
		});
		["SIGTERM", "SIGINT"].forEach((signal) => {
			process.once(signal, () => {
				printShutdownMessage();
				server.close().then(() => process.exit(0));
			});
		});
	}
};

//#endregion
export { Dev as default };