import { defineConfig } from 'tsdown';

/**
 * Build configurations for @salesforce/storefront-next-runtime:
 * design - design layer module with component registry and React components
 * scapi - SCAPI client module with type-safe API clients
 */
export default defineConfig([
    // design module entry
    {
        entry: {
            design: 'src/design/index.ts',
            'design-preload': 'src/design/preload/index.ts',
            'design-messaging': 'src/design/messaging-api/index.ts',
            'design-react': 'src/design/react/index.ts',
            'design-react-preload': 'src/design/react/preload.tsx',
            'design-data': 'src/design/data/index.ts',
            // Minimal entry point for checking whether we are in design mode
            // Won't bring in the rest of the design layer dependencies.
            'design-mode': 'src/design/react/core/modeDetection.ts',
            'design-react-core': 'src/design/react/core/index.ts',
            config: 'src/config/index.ts',
            'config-load': 'src/config/load-config.ts',
            'config-integrations': 'src/config/integrations.ts',
            'auth-session-expiry': 'src/auth/session-expiry.ts',
            assets: 'src/assets/index.ts',
            env: 'src/env/index.ts',
            // Pure, dependency-free cookie `Domain` validator. Its own tiny entry so the templates'
            // client bundle (dw_attribution) can import it without pulling in site-context.
            'cookie-domain': 'src/cookie-domain.ts',
            events: 'src/events/index.ts',
            logger: 'src/logger.ts',
            'data-store': 'src/data-store/index.ts',
            'site-context': 'src/site-context/index.ts',
            // Extension registry: effective on/off states (`enabled`/`defaultOn`) and the registry reader. Server-only.
            extensions: 'src/extensions/index.ts',
            routing: 'src/routing/index.ts',
            'routing-compiled-routes': 'src/routing/compiled-routes.ts',
            'routing-app-wrapper': 'src/routing/app-wrapper.tsx',
            workspace: 'src/workspace/index.ts',
            i18n: 'src/i18n/index.ts',
            runtime: 'src/runtime/runtime.ts',
            cloudflare: 'src/cloudflare/index.ts',
            graphql: 'src/graphql/index.ts',
            // Dependency-free schema assertions the build tooling shares with the engine.
            'graphql-assert': 'src/graphql/assert.ts',
            security: 'src/security/index.ts',
            'share-preview': 'src/share-preview/index.ts',
            otel: 'src/otel/index.ts',
        },
        platform: 'neutral',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist',
        clean: true,
        external: ['node:fs', 'node:fs/promises', 'node:path', 'node:url', 'node:crypto', 'jiti', 'graphql', '@graphql-tools/schema', '@graphql-tools/utils'],
        alias: {
            '@/*': 'src/*',
        },
        hash: false,
    },
    // i18n client entry (browser-only — includes i18next-browser-languagedetector)
    {
        entry: {
            'i18n-client': 'src/i18n/client.ts',
        },
        platform: 'browser',
        format: ['esm'],
        dts: true,
        outDir: 'dist',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // security/react entry (browser-safe — React Context only, no node:crypto/zod)
    {
        entry: {
            'security-react': 'src/security/react.ts',
        },
        platform: 'browser',
        format: ['esm'],
        dts: true,
        outDir: 'dist',
        clean: false,
        external: [/node_modules/],
        hash: false,
    },
    // scapi module entry
    {
        entry: {
            scapi: 'src/scapi-client/index.ts',
            'scapi-inventory': 'src/scapi-client/inventory-stock.ts',
        },
        platform: 'neutral',
        target: 'node24',
        format: ['esm'],
        dts: true,
        outDir: 'dist',
        clean: true,
        minify: true,
        noExternal: ['openapi-fetch'],
        hash: false,
    },
]);
