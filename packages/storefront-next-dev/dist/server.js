import { t as logger } from "./logger.js";
import { c as loadRuntimeConfig } from "./config.js";
import { r as validateIntegrations } from "./config2.js";
import { t as importTypescript } from "./ts-import.js";
import path from "path";
import chalk from "chalk";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join as join$1, resolve } from "node:path";
import express from "express";
import { createRequestHandler } from "@react-router/express";
import { pathToFileURL } from "node:url";
import compression from "compression";
import zlib from "node:zlib";
import morgan from "morgan";
import { minimatch } from "minimatch";
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, context, trace } from "@opentelemetry/api";
import { ExportResultCode, W3CTraceContextPropagator, hrTimeToTimeStamp, parseTraceParent } from "@opentelemetry/core";
import { ATTR_HTTP_REQUEST_METHOD, ATTR_HTTP_RESPONSE_STATUS_CODE, ATTR_SERVICE_NAME, ATTR_URL_PATH } from "@opentelemetry/semantic-conventions";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { AlwaysOnSampler, ConsoleSpanExporter, ParentBasedSampler, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { Resource } from "@opentelemetry/resources";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";

//#region src/utils/paths.ts
/**
* Get the configurable base path for the application.
* Reads from MRT_ENV_BASE_PATH environment variable.
*
* The base path is used for CDN routing to the correct MRT environment.
* It is prepended to page routes and /mobify/bundle/ assets.
*
* Validation rules:
* - Must be a single path segment starting with '/'
* - Max 63 characters after the leading slash
* - Only URL-safe characters allowed
* - Returns empty string if not set
*
* @returns The sanitized base path (e.g., '/site-a' or '')
*
* @example
* // No base path configured
* getBasePath() // → ''
*
* // With base path '/storefront'
* getBasePath() // → '/storefront'
*
* // Automatically sanitizes
* // MRT_ENV_BASE_PATH='storefront/' → '/storefront'
*/
function getBasePath() {
	const basePath = process.env.MRT_ENV_BASE_PATH?.trim();
	if (!basePath) return "";
	if (!/^\/[a-zA-Z0-9_.+$~"'@:-]{1,63}$/.test(basePath)) throw new Error(`Invalid base path: "${basePath}". Base path must be a single segment starting with '/' (e.g., '/site-a'), contain only URL-safe characters, and be at most 63 characters after the leading slash.`);
	return basePath;
}
/**
* Get the bundle path for static assets
*/
function getBundlePath(bundleId) {
	return `${getBasePath()}/mobify/bundle/${bundleId}/client/`;
}

//#endregion
//#region src/server/middleware/static.ts
/**
* Create static file serving middleware for client assets
* Serves files from build/client at /mobify/bundle/{BUNDLE_ID}/client/
*/
function createStaticMiddleware(bundleId, projectDirectory) {
	const bundlePath = getBundlePath(bundleId);
	const clientBuildDir = path.join(projectDirectory, "build", "client");
	logger.info(`Serving static assets from ${clientBuildDir} at ${bundlePath}`);
	return express.static(clientBuildDir, { setHeaders: (res) => {
		res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
		res.setHeader("x-local-static-cache-control", "1");
	} });
}

//#endregion
//#region src/server/middleware/compression.ts
/**
* Parse and validate COMPRESSION_LEVEL environment variable
* @returns Valid compression level (0-9) or default compression level
*/
function getCompressionLevel() {
	const raw = process.env.COMPRESSION_LEVEL;
	const DEFAULT = zlib.constants.Z_DEFAULT_COMPRESSION;
	if (raw == null || raw.trim() === "") return DEFAULT;
	const level = Number(raw);
	if (!(Number.isInteger(level) && level >= 0 && level <= 9)) {
		logger.warn(`[compression] Invalid COMPRESSION_LEVEL="${raw}". Using default (${DEFAULT}).`);
		return DEFAULT;
	}
	return level;
}
/**
* Create compression middleware for gzip/brotli compression
* Used in preview mode to optimize response sizes
*/
function createCompressionMiddleware() {
	return compression({
		filter: (req, res) => {
			if (req.headers["x-no-compression"]) return false;
			return compression.filter(req, res);
		},
		level: getCompressionLevel()
	});
}

//#endregion
//#region src/server/middleware/logging.ts
/**
* Patterns for URLs to skip logging (static assets and Vite internals)
*/
const SKIP_PATTERNS = [
	"/@vite/**",
	"/@id/**",
	"/@fs/**",
	"/@react-router/**",
	"/src/**",
	"/node_modules/**",
	"**/*.js",
	"**/*.css",
	"**/*.ts",
	"**/*.tsx",
	"**/*.js.map",
	"**/*.css.map"
];
/**
* Query parameters whose values are masked in request logs. Passwordless and password-reset
* links carry single-use tokens and, in older or merchant-configured links, the shopper email.
*/
const REDACTED_LOG_QUERY_PARAMS = Object.freeze([
	"token",
	"otpCode",
	"email",
	"login_id"
]);
/**
* Masks the values of sensitive query parameters in a request URL so they are not written to
* request logs. Other parameters are left untouched.
*/
function redactUrlForLogging(url) {
	if (!url) return url;
	const queryIndex = url.indexOf("?");
	if (queryIndex === -1) return url;
	const query = url.slice(queryIndex + 1).split("&").map((pair) => {
		const separatorIndex = pair.indexOf("=");
		const rawKey = separatorIndex === -1 ? pair : pair.slice(0, separatorIndex);
		let key = rawKey;
		try {
			key = decodeURIComponent(rawKey);
		} catch {}
		return REDACTED_LOG_QUERY_PARAMS.includes(key) ? `${rawKey}=[REDACTED]` : pair;
	}).join("&");
	return `${url.slice(0, queryIndex)}?${query}`;
}
/**
* Create request logging middleware
* Used in dev and preview modes for request visibility
*/
function createLoggingMiddleware() {
	morgan.token("status-colored", (req, res) => {
		const status = res.statusCode;
		let color = chalk.green;
		if (status >= 500) color = chalk.red;
		else if (status >= 400) color = chalk.yellow;
		else if (status >= 300) color = chalk.cyan;
		return color(String(status));
	});
	morgan.token("method-colored", (req) => {
		const method = req.method;
		const colors = {
			GET: chalk.green,
			POST: chalk.blue,
			PUT: chalk.yellow,
			DELETE: chalk.red,
			PATCH: chalk.magenta
		};
		return (method && colors[method] || chalk.white)(method);
	});
	return morgan((tokens, req, res) => {
		return [
			tokens["method-colored"](req, res),
			redactUrlForLogging(tokens.url(req, res)),
			"-",
			tokens["status-colored"](req, res),
			chalk.gray(`(${tokens["response-time"](req, res)}ms)`)
		].join(" ");
	}, { skip: (req) => {
		return SKIP_PATTERNS.some((pattern) => minimatch(req.url, pattern, { dot: true }));
	} });
}

//#endregion
//#region src/server/middleware/host-header.ts
/**
* Normalizes the X-Forwarded-Host header to support React Router's CSRF validation features.
*
* NOTE: This middleware performs header manipulation as a temporary, internal
* solution for MRT/Lambda environments. It may be updated or removed if React Router
* introduces a first-class configuration for validating against forwarded headers.
*
* React Router v7.12+ uses the X-Forwarded-Host header (preferring it over Host)
* to validate request origins for security. In Managed Runtime (MRT) with a vanity
* domain, the eCDN automatically sets the X-Forwarded-Host to the vanity domain.
* React Router handles cases where this header contains multiple comma-separated
* values by prioritizing the first entry.
*
* This middleware ensures that X-Forwarded-Host is always present by falling back
* to a configured public domain if the header is missing (e.g., local development).
* By only modifying X-Forwarded-Host, we provide a consistent environment for
* React Router's security checks without modifying the internal 'Host' header,
* which is required for environment-specific routing logic (e.g., Hybrid Proxy).
*
* Priority order:
* 1. X-Forwarded-Host: Automatically set by eCDN for vanity domains.
* 2. EXTERNAL_DOMAIN_NAME: Fallback environment variable for the public domain
*    used when no forwarded headers are present (e.g., local development).
*/
function createHostHeaderMiddleware() {
	return (req, _res, next) => {
		if (!req.get("x-forwarded-host") && process.env.EXTERNAL_DOMAIN_NAME) req.headers["x-forwarded-host"] = process.env.EXTERNAL_DOMAIN_NAME;
		next();
	};
}

//#endregion
//#region src/server/middleware/root-public-files.ts
/**
* Client build directories to look in, relative to the project directory.
* Order: Managed Runtime bundle layout (`bld/`), then the local build output (`build/`).
*/
const CLIENT_BUILD_DIR_CANDIDATES = ["bld/client", "build/client"];
/**
* Root files are not content-hashed, so caching stays at one hour rather than `immutable`. The CDN
* caches them for the same hour, so repeat requests rarely reach the app server. A changed file
* (for example a verification file) can take up to an hour to show after a deploy.
*/
const ROOT_PUBLIC_FILE_CACHE_CONTROL = "public, max-age=3600, s-maxage=3600";
/**
* Top-level build outputs that are not public files. React Router `prerender` writes
* `_root.data` (single-fetch data) and `__spa-fallback.html` there, and the live SSR handler
* must keep answering those paths.
*/
function isFrameworkArtifact(name) {
	return name.endsWith(".data") || name === "__spa-fallback.html" || name === "index.html";
}
/** Source maps are never public site files, even if a project emits them at the top level. */
function isSourceMap(name) {
	return name.endsWith(".map");
}
/**
* Percent-decode a request path so files with spaces or non-ASCII names can match.
* Returns `null` for malformed input or when decoding adds a `/`, `\` or NUL.
* The result is only ever used as a key into the startup allow-list, never as a file path.
*/
function decodeRequestPath(path$2) {
	try {
		const decoded = decodeURIComponent(path$2);
		return decoded.split("/").length === path$2.split("/").length && !decoded.includes("\0") && !decoded.includes("\\") ? decoded : null;
	} catch {
		return null;
	}
}
/**
* Find the client build directory for this deployment.
*
* @param projectDirectory - Project root directory
* @returns Absolute path to the client build directory, or `null` if none exists
*/
function resolveClientBuildDir(projectDirectory) {
	for (const candidate of CLIENT_BUILD_DIR_CANDIDATES) {
		const dir = resolve(projectDirectory, candidate);
		if (existsSync(dir)) return dir;
	}
	return null;
}
/** Expand optional segments (`en?`, `robots.txt?`) into every present/absent combination. */
function expandOptionalSegments(path$2) {
	let variants = [""];
	for (const segment of path$2.split("/").filter(Boolean)) {
		const optional = segment.endsWith("?");
		const name = optional ? segment.slice(0, -1) : segment;
		const next = variants.map((v) => `${v}/${name}`);
		variants = optional ? [...variants, ...next] : next;
	}
	return variants;
}
/**
* Collect the full URL paths of explicit (non-splat, non-dynamic) routes in the build,
* for example `/robots.txt` for a `robots[.txt].ts` resource route. Optional segments match
* both ways, so `/:locale?/robots.txt` and `/robots.txt?` both claim `/robots.txt`.
* Routes are case-insensitive unless they (or an ancestor) set `caseSensitive`.
*/
function getExplicitRoutePaths(build) {
	const claimed = {
		exact: /* @__PURE__ */ new Set(),
		insensitive: /* @__PURE__ */ new Set()
	};
	if (!build?.routes) return claimed;
	const routes = build.routes;
	const resolveRoute = (id) => {
		const route = routes[id];
		if (!route) return {
			path: "",
			caseSensitive: false
		};
		const parent = route.parentId ? resolveRoute(route.parentId) : {
			path: "",
			caseSensitive: false
		};
		return {
			path: route.path ? `${parent.path}/${route.path}`.replace(/\/+/g, "/") : parent.path,
			caseSensitive: parent.caseSensitive || Boolean(route.caseSensitive)
		};
	};
	for (const id of Object.keys(routes)) {
		const { path: path$2, caseSensitive } = resolveRoute(id);
		if (!path$2 || path$2.includes("*")) continue;
		for (const variant of expandOptionalSegments(path$2)) {
			if (!variant || variant.includes(":")) continue;
			claimed.exact.add(variant);
			if (!caseSensitive) claimed.insensitive.add(variant.toLowerCase());
		}
	}
	return claimed;
}
/** Whether an explicit route already serves `urlPath`. */
function isClaimedByRoute(claimed, urlPath) {
	return claimed.exact.has(urlPath) || claimed.insensitive.has(urlPath.toLowerCase());
}
/**
* Serve top-level files from the client build (copied there from the template's `public/`
* directory, such as `robots.txt` and search-engine verification files) at the site root,
* ahead of the SSR catch-all.
*
* - Only top-level files are served, matched by exact name. Directories, dotfiles, source maps and framework artifacts are skipped.
* - A file is skipped if an explicit app route already serves the same path, so existing
*   routes keep working.
* - Only `GET` and `HEAD` are handled. Everything else falls through to the next handler.
*
* The file list is read once at startup, because a deployed bundle is immutable.
*
* @param options - Middleware options
* @returns Express middleware, or `null` when there is no client build or no eligible file
*
* @example
* ```ts
* const rootFiles = createRootPublicFilesMiddleware({ projectDirectory: process.cwd(), build });
* if (rootFiles) app.use(rootFiles);
* ```
*/
function createRootPublicFilesMiddleware(options) {
	const { projectDirectory, build, basePath = "", warnIfMissing = false } = options;
	const clientBuildDir = resolveClientBuildDir(projectDirectory);
	if (!clientBuildDir) {
		const message = `Root public files: no client build directory found in ${projectDirectory}, skipping`;
		if (warnIfMissing) logger.warn(message);
		else logger.info(message);
		return null;
	}
	logger.debug(`Root public files: reading ${clientBuildDir}`);
	const claimedPaths = getExplicitRoutePaths(build);
	const files = /* @__PURE__ */ new Map();
	for (const entry of readdirSync(clientBuildDir, { withFileTypes: true })) {
		if (!entry.isFile() || entry.name.startsWith(".") || isFrameworkArtifact(entry.name) || isSourceMap(entry.name)) continue;
		const urlPath = `/${entry.name}`;
		if (isClaimedByRoute(claimedPaths, urlPath) || basePath && isClaimedByRoute(claimedPaths, `${basePath}${urlPath}`)) {
			logger.debug(`Root public files: ${urlPath} is handled by an app route, not serving the file`);
			continue;
		}
		files.set(urlPath, join$1(clientBuildDir, entry.name));
		if (basePath) files.set(`${basePath}${urlPath}`, join$1(clientBuildDir, entry.name));
	}
	if (files.size === 0) return null;
	logger.debug(`Root public files: serving ${[...files.keys()].join(", ")}`);
	return (req, res, next) => {
		if (req.method !== "GET" && req.method !== "HEAD") return next();
		const requestPath = req.path.includes("%") ? decodeRequestPath(req.path) : req.path;
		const filePath = requestPath ? files.get(requestPath) : void 0;
		if (!filePath) return next();
		res.sendFile(filePath, {
			dotfiles: "allow",
			headers: {
				"Cache-Control": ROOT_PUBLIC_FILE_CACHE_CONTROL,
				"X-Content-Type-Options": "nosniff"
			}
		}, (error) => {
			if (!error || res.headersSent || error.code === "ECONNABORTED") return;
			if (error.status === 404 || error.code === "ENOENT" || error.code === "EISDIR") return next();
			next(error);
		});
	};
}

//#endregion
//#region src/server/utils.ts
/**
* Patch React Router build to rewrite asset URLs with the correct bundle path
* This is needed because the build output uses /assets/ but we preview at /mobify/bundle/{BUNDLE_ID}/client/assets/
*/
function patchReactRouterBuild(build, bundleId) {
	const bundlePath = getBundlePath(bundleId);
	const basePath = getBasePath();
	const patchedAssetsJson = JSON.stringify(build.assets).replace(/"\/assets\//g, `"${bundlePath}assets/`);
	const newAssets = JSON.parse(patchedAssetsJson);
	return Object.assign({}, build, {
		publicPath: bundlePath,
		assets: newAssets,
		...basePath && { basename: basePath }
	});
}

//#endregion
//#region src/server/modes.ts
/**
* Default feature configuration for each server mode
*/
const ServerModeFeatureMap = {
	development: {
		enableStaticServing: false,
		enableCompression: false,
		enableLogging: true,
		enableAssetUrlPatching: false,
		enableRootPublicFiles: false
	},
	preview: {
		enableStaticServing: true,
		enableCompression: true,
		enableLogging: true,
		enableAssetUrlPatching: true,
		enableRootPublicFiles: true
	},
	production: {
		enableStaticServing: false,
		enableCompression: true,
		enableLogging: true,
		enableAssetUrlPatching: true,
		enableRootPublicFiles: true
	}
};

//#endregion
//#region src/otel/enabled.ts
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
* Whether OpenTelemetry tracing is enabled for this process.
*
* Tracing is on when either flag is the string `"true"`; otherwise no spans, propagator, or
* instrumentation are installed.
*
* @env SFNEXT_OTEL_ENABLED — optional; `"true"` enables tracing (e.g. `SFNEXT_OTEL_ENABLED=true pnpm dev`)
* @env MRT_DISTRIBUTED_TRACING_ENABLED — optional; `"true"` enables tracing (e.g. set by Managed Runtime)
*/
function isOtelEnabled() {
	return process.env.SFNEXT_OTEL_ENABLED === "true" || process.env.MRT_DISTRIBUTED_TRACING_ENABLED === "true";
}

//#endregion
//#region src/otel/mrt-console-span-exporter.ts
/** URL attributes never export userinfo, query values, or fragments (including OAuth launch/callback material). */
function privateUrlAttributes(attributes) {
	const safe = { ...attributes };
	delete safe["url.query"];
	delete safe["url.fragment"];
	for (const key of [
		"url.full",
		"http.url",
		"http.target",
		"url.path"
	]) {
		if (safe[key] === void 0) continue;
		if (typeof safe[key] !== "string") {
			delete safe[key];
			continue;
		}
		try {
			const absolute = /^https?:\/\//i.test(safe[key]);
			const url = new URL(safe[key], "https://redacted.invalid");
			safe[key] = absolute ? `${url.origin}${url.pathname}` : url.pathname;
		} catch {
			delete safe[key];
		}
	}
	return safe;
}
/** Free-text fields (span names, error messages, stack traces) can embed full request URLs, so strip the same parts there. */
function privateText(text) {
	return text.replace(/\/\/[^/\s@]+@/g, "//").replace(/(?<=\S)[?#][^\s"'`)\]]*/g, "");
}
function privateEventAttributes(attributes) {
	const safe = privateUrlAttributes(attributes);
	for (const key of ["exception.message", "exception.stacktrace"]) {
		const value = safe[key];
		if (typeof value === "string") safe[key] = privateText(value);
	}
	return safe;
}
var MrtConsoleSpanExporter = class extends ConsoleSpanExporter {
	export(spans, resultCallback) {
		for (const span of spans) try {
			const ctx = span.spanContext();
			const spanData = {
				traceId: ctx.traceId,
				parentId: span.parentSpanId,
				name: privateText(span.name),
				id: ctx.spanId,
				kind: span.kind,
				timestamp: hrTimeToTimeStamp(span.startTime),
				duration: span.duration,
				attributes: privateUrlAttributes(span.attributes),
				status: span.status.message === void 0 ? span.status : {
					...span.status,
					message: privateText(span.status.message)
				},
				events: span.events.map((event) => ({
					...event,
					...event.attributes && { attributes: privateEventAttributes(event.attributes) }
				})),
				links: span.links.map((link) => ({
					...link,
					...link.attributes && { attributes: privateUrlAttributes(link.attributes) }
				})),
				start_time: span.startTime,
				end_time: span.endTime,
				forwardTrace: isOtelEnabled()
			};
			console.info(JSON.stringify(spanData));
		} catch {}
		resultCallback({ code: ExportResultCode.SUCCESS });
	}
};

//#endregion
//#region src/otel/setup.ts
/**
* A privately-held W3C Trace Context propagator, used to inject `traceparent` onto
* outbound fetches WITHOUT going through OpenTelemetry's global propagator registry.
*
* ## Why not the global propagator?
*
* `UndiciInstrumentation` injects outbound headers by calling the *global* registered
* propagator (`propagation.inject()`). Registering one with `setGlobalPropagator()`
* works locally, but is a silent no-op on Managed Runtime (MRT):
*
*   - The MRT Lambda wrapper bundles its own copy of `@opentelemetry/api` (declared
*     `^1.9.1`, with core/sdk at 2.x) and boots first, creating the version-keyed
*     global registry object (`globalThis[Symbol.for('opentelemetry.js.api.1')]`,
*     stamped `version: "1.9.1"`).
*   - Our SDK bundle ships a *different* copy of `@opentelemetry/api` (`1.9.0`). When
*     our code calls `setGlobalPropagator()`, OTel's `registerGlobal()` compares the
*     registry's recorded version against ours with an EXACT string match — `"1.9.1"
*     !== "1.9.0"` — refuses the registration, and reports the error only to OTel's
*     internal diag channel (which we do not wire up). The propagation slot stays
*     empty, so undici's `propagation.inject()` injects nothing and no `traceparent`
*     reaches SCAPI. Proven on soak: `propagation.fields() === []`, 0/198 outbound
*     requests carried a header.
*
* This is the same multi-instance split that makes inbound `propagation.extract()`
* fail (see `express/middleware.ts`, which bypasses it with `parseTraceParent` +
* `trace.setSpanContext`). MRT's own data-plane tracer solves it the same way: it
* holds a private `new W3CTraceContextPropagator()` and calls `inject()`/`extract()`
* on it directly, never touching the global registry.
*
* Holding our own instance and injecting it ourselves (in the undici `requestHook`)
* makes outbound propagation deterministic and independent of MRT's bundle, its OTel
* version, and its boot order. We deliberately do NOT call `setGlobalPropagator()` —
* leaving the global propagator as the default no-op guarantees undici's own
* `propagation.inject()` (which runs right after our hook) adds nothing, so the
* `traceparent` is written exactly once in every environment.
*/
const outboundPropagator = new W3CTraceContextPropagator();
const SERVICE_NAME = "storefront-next";
/**
* Initializes OpenTelemetry and returns a Tracer from the provider directly.
*
* Returns the tracer via `provider.getTracer()` instead of the global
* `trace.getTracer()` API. In the Vite SSR module runner, the built
* dist/entry/server.js and the externalized @opentelemetry/sdk-trace-node
* resolve @opentelemetry/api to different module instances (different paths
* through pnpm's strict node_modules). Each instance has its own
* ProxyTracerProvider singleton, so `provider.register()` sets the delegate
* on sdk-trace-node's API instance while our code's `trace.getTracer()`
* reads from a separate API instance with no delegate — returning a tracer
* backed by a bare BasicTracerProvider with NoopSpanProcessor.
*
* Getting the tracer directly from the provider bypasses the global registry
* entirely, guaranteeing the tracer uses our configured span processors.
*/
const TRACER_KEY = Symbol.for("sfnext.otel.tracer");
const UNDICI_REGISTERED_KEY = Symbol.for("sfnext.otel.undici_registered");
function initTelemetry() {
	const cachedTracer = globalThis[TRACER_KEY];
	if (cachedTracer) return cachedTracer;
	try {
		const provider = new NodeTracerProvider({
			resource: new Resource({ [ATTR_SERVICE_NAME]: SERVICE_NAME }),
			sampler: new ParentBasedSampler({ root: new AlwaysOnSampler() })
		});
		provider.addSpanProcessor(new SimpleSpanProcessor(new MrtConsoleSpanExporter()));
		provider.register({ propagator: null });
		if (!globalThis[UNDICI_REGISTERED_KEY]) {
			globalThis[UNDICI_REGISTERED_KEY] = true;
			registerInstrumentations({
				tracerProvider: provider,
				instrumentations: [new UndiciInstrumentation({ requestHook(span, request) {
					try {
						span.updateName("sfnext.fetch");
					} catch {}
					try {
						const ctx = trace.setSpan(context.active(), span);
						outboundPropagator.inject(ctx, request, { set(req, key, value) {
							req.addHeader?.(key, value);
						} });
					} catch {}
				} })]
			});
		}
		const tracer = provider.getTracer(SERVICE_NAME);
		globalThis[TRACER_KEY] = tracer;
		return tracer;
	} catch (error) {
		logger.error("[otel] Failed to initialize OpenTelemetry:", error);
		return null;
	}
}

//#endregion
//#region src/otel/express/middleware.ts
function createOtelExpressMiddleware() {
	const maybeTracer = initTelemetry();
	if (!maybeTracer) return (_req, _res, next) => next();
	const tracer = maybeTracer;
	return (req, res, next) => {
		try {
			const url = new URL(req.originalUrl || req.url, "http://localhost").pathname;
			const method = req.method;
			const traceparent = req.headers.traceparent;
			const inboundSpanContext = typeof traceparent === "string" ? parseTraceParent(traceparent) : null;
			const parentContext = inboundSpanContext ? trace.setSpanContext(ROOT_CONTEXT, {
				...inboundSpanContext,
				isRemote: true
			}) : ROOT_CONTEXT;
			tracer.startActiveSpan("sfnext.request", {
				kind: SpanKind.SERVER,
				attributes: {
					[ATTR_HTTP_REQUEST_METHOD]: method,
					[ATTR_URL_PATH]: url
				}
			}, parentContext, (serverSpan) => {
				try {
					const spanContext = trace.getSpan(context.active())?.spanContext();
					if (spanContext) {
						const flags = spanContext.traceFlags.toString(16).padStart(2, "0");
						const responseTraceparent = `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`;
						res.setHeader("traceparent", responseTraceparent);
					}
				} catch {}
				const serverCtx = context.active();
				const startTime = performance.now();
				let streamingSpan = null;
				let firstByteMs = 0;
				let ended = false;
				function startStreamingSpan() {
					if (streamingSpan) return;
					try {
						firstByteMs = Math.round(performance.now() - startTime);
						streamingSpan = tracer.startSpan("sfnext.response_streaming", { attributes: {
							[ATTR_HTTP_REQUEST_METHOD]: method,
							[ATTR_URL_PATH]: url
						} }, serverCtx);
					} catch {}
				}
				const origWriteHead = res.writeHead.bind(res);
				res.writeHead = ((...args) => {
					startStreamingSpan();
					return origWriteHead(...args);
				});
				const origWrite = res.write.bind(res);
				res.write = ((...args) => {
					startStreamingSpan();
					return origWrite(...args);
				});
				function endSpans() {
					if (ended) return;
					ended = true;
					try {
						const totalMs = Math.round(performance.now() - startTime);
						const statusCode = res.statusCode;
						if (streamingSpan) {
							streamingSpan.setAttribute("http.streaming_duration_ms", totalMs - firstByteMs);
							streamingSpan.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, statusCode);
							if (statusCode >= 500) streamingSpan.setStatus({ code: SpanStatusCode.ERROR });
							streamingSpan.end();
						}
						serverSpan.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, statusCode);
						serverSpan.setAttribute("http.total_duration_ms", totalMs);
						if (statusCode >= 500) serverSpan.setStatus({ code: SpanStatusCode.ERROR });
						serverSpan.end();
					} catch {}
				}
				res.once("close", endSpans);
				res.once("finish", endSpans);
				next();
			});
		} catch {
			next();
		}
	};
}

//#endregion
//#region src/server/handlers/health-check.ts
const DEFAULT_HEALTH_DESCRIPTION = "storefront-next-dev server health";
const PACKAGE_JSON_NAME = "package.json";
const RUNTIME_PACKAGE_NAME = "@salesforce/storefront-next-runtime";
const DEV_PACKAGE_NAME = "@salesforce/storefront-next-dev";
const BUILD_FOLDER_NAME = "build";
const LOCAL_BUNDLE_ID = "local";
const HEALTH_ENDPOINT_PATH = "/sfdc-health";
/**
* Reads a package.json file and returns selected metadata.
*
* @param path - Absolute path to a package.json file
* @returns Parsed metadata, or null if missing/unreadable
*
* @example
* ```ts
* const metadata = readPackageMetadata('/app/package.json');
* console.log(metadata?.version);
* ```
*/
function readPackageMetadata(path$2) {
	if (!existsSync(path$2)) return null;
	try {
		return JSON.parse(readFileSync(path$2, "utf8"));
	} catch (error) {
		logger.debug(`Health check: failed to parse package.json at ${path$2}`, error);
		return null;
	}
}
/**
* Creates an Express handler that returns Health+JSON for the project.
*
* @param options - Handler options
* @returns Express request handler for the health endpoint
*
* @example
* ```ts
* app.get(HEALTH_ENDPOINT_PATH, createHealthCheckHandler({
*     projectDirectory: process.cwd(),
*     bundleId: LOCAL_BUNDLE_ID,
* }));
* ```
*/
function createHealthCheckHandler(options) {
	const { projectDirectory, bundleId } = options;
	const projectPackage = readPackageMetadata(bundleId === LOCAL_BUNDLE_ID ? resolve(projectDirectory, PACKAGE_JSON_NAME) : resolve(projectDirectory, BUILD_FOLDER_NAME, PACKAGE_JSON_NAME));
	const allDependencies = {
		...projectPackage?.dependencies,
		...projectPackage?.devDependencies
	};
	const devVersion = allDependencies?.[DEV_PACKAGE_NAME];
	const runtimeVersion = allDependencies?.[RUNTIME_PACKAGE_NAME];
	const notes = [devVersion ? `Built using ${DEV_PACKAGE_NAME}@${devVersion}.` : null, runtimeVersion ? `Running ${RUNTIME_PACKAGE_NAME}@${runtimeVersion}.` : null].filter(Boolean);
	return (_req, res) => {
		const healthResponse = {
			status: "pass",
			version: projectPackage?.version,
			bundleId,
			description: projectPackage?.description ?? DEFAULT_HEALTH_DESCRIPTION,
			notes: notes.length > 0 ? notes : void 0
		};
		res.status(200).type("application/health+json").json(healthResponse);
	};
}

//#endregion
//#region src/server/platform.ts
/** Relative path to the middleware registry TypeScript source (development). Must match appDirectory + server dir + filename used by buildMiddlewareRegistry plugin. */
const RELATIVE_MIDDLEWARE_REGISTRY_SOURCE = "src/server/middleware-registry.ts";
/** Extensions to try for the built middlewares module (ESM first, then CJS for backwards compatibility). */
const MIDDLEWARE_REGISTRY_BUILT_EXTENSIONS = [
	".mjs",
	".js",
	".cjs"
];
/** All paths to try when loading the built middlewares (base + extension). */
const RELATIVE_MIDDLEWARE_REGISTRY_BUILT_PATHS = ["bld/server/middleware-registry", "build/server/middleware-registry"].flatMap((base) => MIDDLEWARE_REGISTRY_BUILT_EXTENSIONS.map((ext) => `${base}${ext}`));
const DEFAULT_BUNDLE_ID = "local";
/**
* Create the generic Express server for development, preview, or production mode.
* Commerce configuration and middleware are owned by the selected integration.
* @env BUNDLE_ID Optional deployed bundle identifier, e.g. `123`; defaults to `local`.
* @env NODE_ENV Optional React Router request mode, e.g. `production`.
* @env NODE_OPTIONS Optional Node flags; `--enable-source-maps` enables readable request errors in local preview only.
*/
async function createPlatformServer(options) {
	const { mode, projectDirectory = process.cwd(), middleware = [], vite, build, streaming = false, enableStaticServing = ServerModeFeatureMap[mode].enableStaticServing, enableCompression = ServerModeFeatureMap[mode].enableCompression, enableLogging = ServerModeFeatureMap[mode].enableLogging, enableAssetUrlPatching = ServerModeFeatureMap[mode].enableAssetUrlPatching, enableRootPublicFiles = ServerModeFeatureMap[mode].enableRootPublicFiles } = options;
	if (mode === "development" && !vite) throw new Error("Vite dev server instance is required for development mode");
	if ((mode === "preview" || mode === "production") && !build) throw new Error("React Router server build is required for preview/production mode");
	const bundleId = process.env.BUNDLE_ID ?? DEFAULT_BUNDLE_ID;
	const app = express();
	app.disable("x-powered-by");
	app.set("trust proxy", true);
	if (isOtelEnabled()) app.use(createOtelExpressMiddleware());
	app.get(HEALTH_ENDPOINT_PATH, createHealthCheckHandler({
		projectDirectory,
		bundleId
	}));
	if (enableLogging) app.use(createLoggingMiddleware());
	if (enableCompression && !streaming) app.use(createCompressionMiddleware());
	if (enableStaticServing && build) {
		const bundlePath = getBundlePath(bundleId);
		app.use(bundlePath, createStaticMiddleware(bundleId, projectDirectory));
	}
	let registry = null;
	if (mode === "development") {
		const middlewareRegistryPath = resolve(projectDirectory, RELATIVE_MIDDLEWARE_REGISTRY_SOURCE);
		if (existsSync(middlewareRegistryPath)) registry = await importTypescript(middlewareRegistryPath, { projectDirectory });
	} else {
		const possiblePaths = RELATIVE_MIDDLEWARE_REGISTRY_BUILT_PATHS.map((p) => resolve(projectDirectory, p));
		let builtRegistryPath = null;
		for (const path$2 of possiblePaths) if (existsSync(path$2)) {
			builtRegistryPath = path$2;
			break;
		}
		if (builtRegistryPath) registry = await import(pathToFileURL(builtRegistryPath).href);
	}
	if (registry?.customMiddlewares && Array.isArray(registry.customMiddlewares)) registry.customMiddlewares.forEach((entry) => {
		app.use(entry.handler);
	});
	if (mode === "development" && vite) app.use(vite.middlewares);
	for (const { path: path$2, handler } of middleware) app.use(path$2, handler);
	const basePath = getBasePath();
	if (enableRootPublicFiles && build) {
		const rootPublicFiles = createRootPublicFilesMiddleware({
			projectDirectory,
			build,
			basePath,
			warnIfMissing: mode === "production"
		});
		if (rootPublicFiles) app.use(rootPublicFiles);
	}
	if (basePath) app.use((req, res, next) => {
		if (req.path.startsWith(`${basePath}/`) || req.path === basePath) return next();
		if (req.path.startsWith("/mobify/")) return next();
		res.redirect(`${basePath}${req.originalUrl}`);
	});
	app.use(createHostHeaderMiddleware());
	app.all("*splat", await createSSRHandler(mode, bundleId, vite, build, enableAssetUrlPatching));
	return app;
}
/**
* Create the SSR request handler based on mode
*/
async function createSSRHandler(mode, bundleId, vite, build, enableAssetUrlPatching) {
	if (mode === "development" && vite) {
		const { isRunnableDevEnvironment } = await import("vite");
		return async (req, res, next) => {
			try {
				const ssrEnvironment = vite.environments.ssr;
				if (!isRunnableDevEnvironment(ssrEnvironment)) {
					next(/* @__PURE__ */ new Error("SSR environment is not runnable. Please ensure:\n  1. \"@salesforce/storefront-next-dev\" plugin is added to vite.config.ts\n  2. React Router config uses the Storefront Next preset"));
					return;
				}
				await createRequestHandler({
					build: await ssrEnvironment.runner.import("virtual:react-router/server-build"),
					mode: process.env.NODE_ENV
				})(req, res, next);
			} catch (error) {
				vite.ssrFixStacktrace(error);
				next(error);
			}
		};
	} else if (build) {
		let patchedBuild = build;
		if (enableAssetUrlPatching) patchedBuild = patchReactRouterBuild(build, bundleId);
		const sourceMapsEnabled = process.env.NODE_OPTIONS?.includes("--enable-source-maps");
		const requestHandlerMode = mode === "production" ? "production" : sourceMapsEnabled ? "development" : process.env.NODE_ENV;
		return createRequestHandler({
			build: patchedBuild,
			mode: requestHandlerMode
		});
	} else throw new Error("Invalid server configuration: no vite or build provided");
}

//#endregion
//#region src/server/index.ts
/**
* Load the configured base path before local dev/preview imports the application.
* @env MRT_ENV_BASE_PATH Optional base-path override, e.g. `/storefront`; populated from runtime config when configured.
*/
async function initBasePathEnv(projectDirectory) {
	const runtimeConfig = await loadRuntimeConfig(projectDirectory);
	if (runtimeConfig?.ssrParameters?.envBasePath) process.env.MRT_ENV_BASE_PATH = String(runtimeConfig.ssrParameters.envBasePath);
}
/** Check the integrations, then create the server. */
async function createServer({ integrations = [],...options }) {
	validateIntegrations(integrations, { env: process.env });
	return createPlatformServer(options);
}

//#endregion
export { initBasePathEnv as n, createServer as t };