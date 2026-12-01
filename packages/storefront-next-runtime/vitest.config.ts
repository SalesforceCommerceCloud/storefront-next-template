import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            // `cloudflare:workers` is a Cloudflare-runtime virtual specifier that
            // Vite's import-analysis pass can't resolve in plain Node. Alias
            // to a tiny stub so any `import { DurableObject } from
            // 'cloudflare:workers'` (e.g. `ScapiCache`) loads under Vitest.
            'cloudflare:workers': fileURLToPath(new URL('./src/cloudflare/test-stubs/cloudflare-workers-module.ts', import.meta.url)),
        },
    },
    test: {
        environment: 'happy-dom',
        coverage: {
            thresholds: {
                statements: 89,
                branches: 82,
                functions: 87,
                lines: 89,
            },
            include: ['src/**/*.{ts,tsx}'],
            exclude: [
                'src/**/*.test.{ts,tsx}',
                'src/**/*.spec.{ts,tsx}',
                // Exclude CLI/deployment files that don't have Vitest tests
                'dist/**',
                'node_modules/**',
                'src/scapi-client/generated/**',
                // Exclude type-safety tests (they don't execute runtime code)
                'src/**/*-safety.test.{ts,tsx}',
                // Design specific test utilities
                'src/design/test/**',
                // Ignore coverage of public export files in design
                'src/design/**/index.ts',
                // Type only files
                'src/design/**/*{-,.}types.ts',
                // Test-only stubs (e.g. cloudflare:workers alias target)
                'src/**/test-stubs/**',
            ],
            reporters: ['text', 'lcov', 'json-summary'],
        },
        // Vitest tests - exclude Jest test files
        include: [
            'src/**/*.test.{ts,tsx}',
            'src/**/*.spec.{ts,tsx}',
            // Build/CI scripts aren't published, but their pure logic is unit-tested.
            'scripts/**/*.test.{ts,tsx}',
        ],
        exclude: ['**/node_modules/**', '**/dist/**'],
    },
});
