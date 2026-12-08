import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';

const require = createRequire(import.meta.url);

export default defineConfig({
    resolve: {
        // Node loads `graphql` as CommonJS for the externalized Codegen packages, while Vite resolves the sources under
        // test to its ES module build. Codegen's core rejects a schema built by the other instance, so both use one.
        alias: [{ find: /^graphql$/, replacement: require.resolve('graphql') }],
    },
    test: {
        environment: 'node',
        globals: true,
        coverage: {
            include: ['src/**/*.{ts,tsx}'],
            exclude: [
                'src/**/*.test.{ts,tsx}',
                'src/**/*.spec.{ts,tsx}',
                'src/**/*config.d.ts',
                // Exclude the hybrid proxy plugin — its configureServer middleware requires
                // a running Vite server and is not unit-testable. Helper functions
                // (shouldSkipProxy, rewriteCookieForLocalhost) are tested in hybridProxy.test.ts.
                'src/plugins/hybridProxy.ts',
                // Exclude CLI/deployment files that don't have Vitest tests
                'src/bundle.ts',
                'src/cloud-api.ts',
                'src/config.ts',
                'src/utils.ts',
                'src/types.ts',
                'src/cli.ts',
                // `default-entry.ts` imports `virtual:react-router/server-build` —
                // a virtual module provided only by the customer's Vite RR plugin
                // graph. It cannot be resolved outside Vite, so the file isn't
                // unit-testable in isolation. Coverage is enforced on the
                // factory it composes (`createCloudflareWorker`).
                'src/runtimes/cloudflare/worker/default-entry.ts',
                'dist/**',
                'node_modules/**',
            ],
            thresholds: {
                lines: 90,
                functions: 90,
                branches: 88,
                statements: 90,
                // GraphQL tooling: fully covered, matching files are excluded from the global thresholds above.
                'src/graphql/**': { statements: 100, branches: 100, functions: 100, lines: 100 },
                'src/plugins/graphqlOperations.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
                'src/plugins/graphqlOperationsLoader.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
            },
        },
        include: ['src/**/*.test.{ts,tsx}', 'src/**/*.spec.{ts,tsx}'],
        exclude: ['**/node_modules/**', '**/dist/**'],
    },
});
