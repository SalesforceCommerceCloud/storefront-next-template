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
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import { localeFallback as localeFallbackPlugins } from './locale-fallback';
import { build, createServer, normalizePath } from 'vite';

import type { Config } from '@/types/config';
import { loadConfig } from '@salesforce/storefront-next-runtime/config/load-config';
vi.mock('@salesforce/storefront-next-runtime/config/load-config', () => ({ loadConfig: vi.fn() }));

const localeFallback = (...args: Parameters<typeof localeFallbackPlugins>) => localeFallbackPlugins(...args)[0];

const temporary: string[] = [];
afterEach(() => {
    for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(extension = false) {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'labels-')));
    temporary.push(root);
    writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({ name: 'locale-label-fixture', private: true, type: 'module' })
    );
    const locales = join(root, extension ? 'src/extensions/bopis/locales' : 'src/locales');
    for (const language of ['en-GB', 'fr-FR']) mkdirSync(join(locales, language), { recursive: true });
    const fallback = join(locales, 'en-GB/translations.json');
    const target = join(locales, 'fr-FR/translations.json');
    writeFileSync(
        fallback,
        JSON.stringify({
            checkout: { title: 'Checkout', pay: 'Pay' },
            array: [1],
            nullable: 'Default',
            empty: 'Default',
        })
    );
    writeFileSync(target, JSON.stringify({ checkout: { title: 'Paiement' }, array: [], nullable: null, empty: '' }));
    return { fallback, target };
}
function transform(plugin: ReturnType<typeof localeFallback>, code: string, id: string) {
    const watch = vi.fn();
    const hook = plugin.transform as (...args: unknown[]) => { code: string } | null;
    return {
        result: hook.call(
            {
                addWatchFile: watch,
                error: (message: string) => {
                    throw new Error(message);
                },
            },
            code,
            id
        ),
        watch,
    };
}

describe('bundled locale labels', () => {
    it.each([
        false,
        true,
    ])('fills core/extension missing labels without changing source JSON (extension=%s)', (extension) => {
        const { fallback, target } = fixture(extension);
        const source = readFileSync(target, 'utf8');
        const { result, watch } = transform(localeFallback({ language: 'en-GB' }), source, target);
        expect(JSON.parse(result?.code ?? 'null')).toEqual({
            checkout: { title: 'Paiement', pay: 'Pay' },
            array: [],
            nullable: null,
            empty: '',
        });
        expect(readFileSync(target, 'utf8')).toBe(source);
        expect(watch).toHaveBeenCalledWith(normalizePath(fallback));
    });
    it('reads a changed fallback language from merchant configuration', async () => {
        const { fallback, target } = fixture();
        vi.mocked(loadConfig).mockResolvedValue({ app: { i18n: { fallbackLng: 'fr-FR' } } } as never);
        writeFileSync(target, JSON.stringify({ label: 'Configured fallback' }));
        const plugin = localeFallback();
        await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: 'build' });
        expect(transform(plugin, '{}', target).result).toBeNull();
        expect(JSON.parse(transform(plugin, '{}', fallback).result?.code ?? 'null')).toEqual({
            label: 'Configured fallback',
        });
    });
    it.each([
        { fallbackLng: ['en-GB', 'en-US'] },
        { fallbackLng: { default: ['en-GB'] } },
        { fallbackLng: '' },
        { fallbackLng: false },
    ])('rejects unsupported fallback configuration: $fallbackLng', async ({ fallbackLng }) => {
        vi.mocked(loadConfig).mockResolvedValue({ app: { i18n: { fallbackLng } } } as never);
        const plugin = localeFallback();
        await expect(
            (plugin.configResolved as (config: unknown) => Promise<void>)({ command: 'build' })
        ).rejects.toThrow('app.i18n.fallbackLng must be a non-empty locale string');
    });
    it.each([
        { language: 'fr-FR', label: 'Articles' },
        { language: 'de-DE', label: 'Artikel' },
        { language: 'ja-JP', label: '商品' },
    ])('preserves $language base labels when i18next looks up plural counts', async ({ language, label }) => {
        const { target, fallback } = fixture();
        writeFileSync(
            fallback,
            JSON.stringify({
                orders: {
                    items_zero: 'No items',
                    items_one: 'Item',
                    items_other: 'Items',
                    position_ordinal_one: '{{count}}st',
                    position_ordinal_other: '{{count}}th',
                },
            })
        );
        const source = JSON.stringify({ orders: { items: label, position: label } });
        const result = transform(localeFallback({ language: 'en-GB' }), source, target).result;
        const labels = JSON.parse(result?.code ?? 'null');
        const instance = i18next.createInstance();
        await instance.init({ lng: language, fallbackLng: false, resources: { [language]: { translation: labels } } });
        for (const count of [0, 1, 2, 5]) {
            expect(instance.t('orders.items', { count })).toBe(label);
            expect(instance.t('orders.position', { count, ordinal: true })).toBe(label);
        }
        expect(labels.orders).toEqual({ items: label, position: label });
    });
    it('fills missing plural forms while preserving existing localized forms', () => {
        const { target, fallback } = fixture();
        writeFileSync(
            fallback,
            JSON.stringify({ orders: { items_one: 'Item', items_other: 'Items', newItems_other: 'New items' } })
        );
        const result = transform(
            localeFallback({ language: 'en-GB' }),
            JSON.stringify({ orders: { items_one: 'Article' } }),
            target
        ).result;
        expect(JSON.parse(result?.code ?? 'null')).toEqual({
            orders: { items_one: 'Article', items_other: 'Items', newItems_other: 'New items' },
        });
    });
    it('leaves raw imports and fallback files alone', () => {
        const { fallback, target } = fixture();
        const plugin = localeFallback({ language: 'en-GB' });
        expect(transform(plugin, '{}', `${target}?raw`).result).toBeNull();
        expect(transform(plugin, '{}', fallback).result).toBeNull();
    });
    it('does not mask missing translations in unit/completeness tests', () => {
        const apply = localeFallback({ language: 'en-GB' }).apply as (
            config: unknown,
            env: { mode: string }
        ) => boolean;
        expect(apply({}, { mode: 'test' })).toBe(false);
        expect(apply({}, { mode: 'production' })).toBe(true);
        expect(apply({}, { mode: 'development' })).toBe(true);
    });
    it('invalidates dependent target modules when fallback labels change', () => {
        const { fallback, target } = fixture();
        const plugin = localeFallback({ language: 'en-GB' });
        transform(plugin, '{}', target);
        const module = { id: target };
        const invalidateModule = vi.fn();
        const hook = plugin.handleHotUpdate as (...args: unknown[]) => unknown;
        expect(
            hook({
                file: normalizePath(fallback),
                modules: [],
                server: { moduleGraph: { getModulesByFile: () => new Set([module]), invalidateModule } },
            })
        ).toEqual([module]);
        expect(invalidateModule).toHaveBeenCalledWith(module);
    });
    it('keeps explicit prototype-like JSON keys as data', () => {
        const { target } = fixture();
        const { result } = transform(localeFallback({ language: 'en-GB' }), '{"__proto__":{"label":"safe"}}', target);
        expect(Object.hasOwn(JSON.parse(result?.code ?? 'null'), '__proto__')).toBe(true);
        expect(({} as Record<string, unknown>).label).toBeUndefined();
    });
    it('bundles filled namespaces without escaped JSON while preserving named exports and prototype-like keys', async () => {
        const { target, fallback } = fixture();
        const fallbackLabels = JSON.parse(readFileSync(fallback, 'utf8')) as Record<string, unknown>;
        fallbackLabels.sharedNamespace = { label: 'shared label '.repeat(500) };
        writeFileSync(fallback, JSON.stringify(fallbackLabels));
        const targetLabels = JSON.parse(
            '{"checkout":{"title":"Paiement"},"payload":{"__proto__":{"label":"data"},"constructor":"value"}}'
        ) as Record<string, unknown>;
        targetLabels.large = 'x'.repeat(12000);
        targetLabels.largeCopy = targetLabels.large;
        targetLabels.array = [];
        targetLabels.nullable = null;
        targetLabels.empty = '';
        targetLabels.$localeLabels = 'label binding';
        writeFileSync(target, JSON.stringify(targetLabels));
        const result = await build({
            configFile: false,
            root: dirname(dirname(dirname(dirname(target)))),
            logLevel: 'silent',
            plugins: localeFallbackPlugins({ language: 'en-GB' }),
            build: { write: false, lib: { entry: target, formats: ['es'] }, minify: true },
        });
        const output = Array.isArray(result) ? result[0] : result;
        if (!('output' in output)) throw new Error('Expected an in-memory build');
        const chunk = output.output.find((entry) => entry.type === 'chunk');
        if (chunk?.type !== 'chunk') throw new Error('Expected a locale module');
        expect(chunk.code).not.toContain('JSON.parse(');
        expect(chunk.code.match(/x{12000}/g)).toHaveLength(1);
        const labels = await import(
            /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`
        );
        expect(labels.default.checkout).toEqual({ title: 'Paiement', pay: 'Pay' });
        expect(labels.default.sharedNamespace).toEqual(fallbackLabels.sharedNamespace);
        expect(labels.checkout).toBe(labels.default.checkout);
        expect(Object.hasOwn(labels.default.payload, '__proto__')).toBe(true);
        expect(labels.default.payload.__proto__).toEqual({ label: 'data' });
        expect(labels.default.payload.constructor).toBe('value');
        expect(labels.default.large).toBe(targetLabels.large);
        expect(labels.default.largeCopy).toBe(targetLabels.large);
        expect(labels.default.array).toEqual([]);
        expect(labels.default.nullable).toBeNull();
        expect(labels.default.empty).toBe('');
        expect(labels.$localeLabels).toBe('label binding');
    });
    it.each([
        30, 300,
    ])('shares a missing nested namespace of size %i while preserving existing labels', async (repeats) => {
        const { target, fallback } = fixture();
        const sharedLabel = 'shared-namespace-label-'.repeat(repeats);
        writeFileSync(fallback, JSON.stringify({ checkout: { title: 'Checkout', missing: { label: sharedLabel } } }));
        const second = join(dirname(dirname(target)), 'de-DE/translations.json');
        mkdirSync(dirname(second));
        writeFileSync(second, JSON.stringify({ checkout: { title: 'Bezahlen' } }));
        const result = await build({
            configFile: false,
            logLevel: 'silent',
            plugins: localeFallbackPlugins({ language: 'en-GB' }),
            build: { write: false, lib: { entry: { first: target, second }, formats: ['es'] }, minify: true },
        });
        const output = Array.isArray(result) ? result[0] : result;
        if (!('output' in output)) throw new Error('Expected an in-memory build');
        const chunks = output.output.filter((entry) => entry.type === 'chunk');
        const shared = chunks.find((entry) => !entry.isEntry && entry.code.includes(sharedLabel));
        expect(shared).toBeDefined();
        expect(chunks.filter((entry) => entry.code.includes(sharedLabel))).toHaveLength(1);
        expect(
            chunks.filter((entry) => entry.isEntry).every((entry) => entry.imports.includes(shared?.fileName ?? ''))
        ).toBe(true);
        const outputDir = join(dirname(dirname(dirname(dirname(target)))), 'built-labels');
        mkdirSync(outputDir, { recursive: true });
        for (const chunk of chunks) writeFileSync(join(outputDir, chunk.fileName), chunk.code);
        for (const [entryName, title] of [
            ['first', 'Paiement'],
            ['second', 'Bezahlen'],
        ] as const) {
            const entry = chunks.find((chunk) => chunk.isEntry && chunk.name === entryName);
            if (!entry) throw new Error(`Missing locale entry ${entryName}`);
            const labels = JSON.parse(
                execFileSync(
                    process.execPath,
                    [
                        '--input-type=module',
                        '-e',
                        'const labels = await import(process.argv[1]); process.stdout.write(JSON.stringify(labels.default.checkout));',
                        pathToFileURL(join(outputDir, entry.fileName)).href,
                    ],
                    { encoding: 'utf8' }
                )
            );
            expect(labels).toEqual({ title, missing: { label: sharedLabel } });
        }
    });
    it('shares only the largest smaller missing namespace per locale', async () => {
        const { target, fallback } = fixture();
        const small = 'Small fallback label '.repeat(30);
        const large = 'Large fallback label '.repeat(40);
        writeFileSync(
            fallback,
            JSON.stringify({ checkout: { title: 'Checkout', small: { small }, large: { large } } })
        );
        const second = join(dirname(dirname(target)), 'de-DE/translations.json');
        mkdirSync(dirname(second));
        writeFileSync(second, JSON.stringify({ checkout: { title: 'Bezahlen' } }));
        const result = await build({
            configFile: false,
            logLevel: 'silent',
            plugins: localeFallbackPlugins({ language: 'en-GB' }),
            build: { write: false, lib: { entry: { first: target, second }, formats: ['es'] }, minify: true },
        });
        const output = Array.isArray(result) ? result[0] : result;
        if (!('output' in output)) throw new Error('Expected an in-memory build');
        const chunks = output.output.filter((entry) => entry.type === 'chunk');
        const shared = chunks.filter((entry) => !entry.isEntry);
        expect(shared).toHaveLength(1);
        expect(shared[0].code).toContain(large);
        expect(shared[0].code).not.toContain(small);
        expect(chunks.filter((entry) => entry.isEntry).every((entry) => entry.code.includes(small))).toBe(true);
    });
    it.each([
        'null',
        '{}',
    ])('emits the validated namespace snapshot if fallback JSON becomes %s after transform', async (changedSource) => {
        const { target, fallback } = fixture();
        const missing = { label: 'Validated fallback '.repeat(200) };
        writeFileSync(fallback, JSON.stringify({ checkout: { missing } }));
        const result = await build({
            configFile: false,
            logLevel: 'silent',
            plugins: [
                ...localeFallbackPlugins({ language: 'en-GB' }),
                {
                    name: 'change-fallback-after-transform',
                    enforce: 'post',
                    transform(_code, id) {
                        if (normalizePath(id) === normalizePath(target)) writeFileSync(fallback, changedSource);
                    },
                },
            ],
            build: { write: false, lib: { entry: target, formats: ['es'] }, minify: true },
        });
        const output = Array.isArray(result) ? result[0] : result;
        if (!('output' in output)) throw new Error('Expected an in-memory build');
        const chunk = output.output.find((entry) => entry.type === 'chunk');
        if (chunk?.type !== 'chunk') throw new Error('Expected a locale module');
        const labels = await import(
            /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`
        );
        expect(readFileSync(fallback, 'utf8')).toBe(changedSource);
        expect(labels.default.checkout).toEqual({ title: 'Paiement', missing });
    });
    it('loads and refreshes nested fallback labels through development SSR and browser modules', async () => {
        const { target, fallback } = fixture();
        const missing = { label: 'Development fallback '.repeat(300) };
        writeFileSync(fallback, JSON.stringify({ checkout: { missing } }));
        const projectRoot = normalizePath(dirname(dirname(dirname(dirname(target)))));
        const server = await createServer({
            configFile: false,
            root: projectRoot,
            mode: 'development',
            logLevel: 'silent',
            plugins: localeFallbackPlugins({ language: 'en-GB' }),
            appType: 'custom',
            server: { middlewareMode: true, ws: false, watch: null, fs: { allow: [projectRoot] } },
            optimizeDeps: { noDiscovery: true },
        });
        try {
            const labels = await server.ssrLoadModule('/src/locales/fr-FR/translations.json');
            expect(labels.default.checkout).toEqual({ title: 'Paiement', missing });
            const browser = await server.transformRequest('/src/locales/fr-FR/translations.json');
            expect(browser?.code).not.toContain('import ');
            writeFileSync(fallback, JSON.stringify({ checkout: { missing: { label: 'Updated fallback' } } }));
            server.watcher.emit('change', fallback);
            await vi.waitFor(
                async () => {
                    const refreshed = await server.ssrLoadModule('/src/locales/fr-FR/translations.json');
                    expect(refreshed.default.checkout).toEqual({
                        title: 'Paiement',
                        missing: { label: 'Updated fallback' },
                    });
                },
                { timeout: 3000 }
            );
            const refreshedBrowser = await server.transformRequest('/src/locales/fr-FR/translations.json');
            expect(refreshedBrowser?.code).toContain('Updated fallback');
        } catch (error) {
            throw new Error(
                `Locale fixture exists=${existsSync(target)}; root=${server.config.root}; allow=${JSON.stringify(server.config.server.fs.allow)}; platform=${process.platform}`,
                { cause: error }
            );
        } finally {
            await server.close();
        }
    });
    it('uses the configured label language in the storefront build', async () => {
        const { loadConfig: loadProjectConfig } = await vi.importActual<
            typeof import('@salesforce/storefront-next-runtime/config/load-config')
        >('@salesforce/storefront-next-runtime/config/load-config');
        const config = await loadProjectConfig<Config>();
        expect(config.app.i18n.fallbackLng).toBe('en-GB');
        expect(readFileSync(join(process.cwd(), 'vite.config.ts'), 'utf8')).toContain('localeFallback()');
    });
});
