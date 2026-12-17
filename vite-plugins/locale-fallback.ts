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
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { normalizePath, type Plugin } from 'vite';
import { loadConfig } from '@salesforce/storefront-next-runtime/config/load-config';
import type { Config } from '@/types/config';

type Labels = Record<string, unknown>;
const SHARED_NAMESPACE = 'virtual:storefront-locale-fallback-namespace:';
const isObject = (value: unknown): value is Labels =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** Fill absent labels only. Existing translations, arrays, null and empty strings win. */
function fill(target: Labels, fallback: Labels): Labels {
    return Object.fromEntries(
        [...new Set([...Object.keys(target), ...Object.keys(fallback)])]
            .filter((key) => {
                // i18next prefers plural forms over a translated base label when count is supplied.
                const base = key.replace(/_(?:ordinal_)?(?:zero|one|two|few|many|other)$/, '');
                return Object.hasOwn(target, key) || base === key || !Object.hasOwn(target, base);
            })
            .map((key) => {
                const own = Object.hasOwn(target, key);
                const value = own ? target[key] : fallback[key];
                return [key, own && isObject(value) && isObject(fallback[key]) ? fill(value, fallback[key]) : value];
            })
    );
}

/**
 * Bundle missing labels with the active locale so SSR and hydration use the same label modules.
 * The build reads app.i18n.fallbackLng from config.server.ts; runtime overrides require a rebuild.
 * Source JSON stays unchanged; completeness tests continue to see untranslated keys.
 */
export function localeFallback({ language }: { language?: string } = {}): Plugin[] {
    const filled = new Map<string, { labels: Labels; namespaces: Map<Labels, string> }>();
    const targets = new Map<string, Set<string>>();
    const namespaceSources = new Map<string, { file: string; value: Labels }>();
    let shareNamespaces = false;
    const fallbackPlugin: Plugin = {
        name: 'storefront:locale-fallback',
        enforce: 'pre',
        apply: (_config, { mode }) => mode !== 'test',
        async configResolved(config) {
            // Dev import analysis skips JSON; keep those modules self-contained.
            shareNamespaces = config.command === 'build';
            language ??= (await loadConfig<Config>()).app.i18n.fallbackLng;
            if (typeof language !== 'string' || !language.trim()) {
                throw new Error(
                    'app.i18n.fallbackLng must be a non-empty locale string, for example "en-GB". Arrays and fallback maps are not supported.'
                );
            }
        },
        transform(code, id) {
            if (/[?&](?:raw|url)(?:[=&]|$)/.test(id)) return null;
            const file = normalizePath(id.split('?')[0]);
            filled.delete(file);
            const match = /[\\/]locales[\\/]([^/\\]+)[\\/]translations\.json$/.exec(file);
            if (!language || !match || match[1] === language) return null;
            const fallbackFile = normalizePath(join(dirname(dirname(file)), language, 'translations.json'));
            this.addWatchFile(fallbackFile);
            let source: string;
            try {
                source = readFileSync(fallbackFile, 'utf8');
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
                throw error;
            }
            const fallback: unknown = JSON.parse(source);
            const target: unknown = JSON.parse(code);
            if (!isObject(target) || !isObject(fallback)) this.error('Locale translations must be JSON objects');
            const files = targets.get(fallbackFile) ?? new Set<string>();
            files.add(file);
            targets.set(fallbackFile, files);
            const labels = fill(target, fallback);
            // Share substantial missing namespaces and at most one smaller namespace per locale,
            // balancing repeated fallback bytes against additional requests on a cold load.
            const namespaces = new Map<Labels, string>();
            const sharedSize = 2048;
            let largestSmaller: { value: Labels; path: string[]; size: number } | undefined;
            function share(value: Labels, path: string[]) {
                const namespaceId = `${SHARED_NAMESPACE}${createHash('sha256')
                    .update(JSON.stringify([fallbackFile, path]))
                    .digest('hex')}`;
                namespaceSources.set(namespaceId, { file: fallbackFile, value });
                namespaces.set(value, namespaceId);
            }
            function shareMissing(current: Labels, defaults: Labels, path: string[] = []) {
                for (const [key, value] of Object.entries(defaults)) {
                    const childPath = [...path, key];
                    if (!Object.hasOwn(current, key) && isObject(value)) {
                        const size = JSON.stringify(value).length;
                        if (size >= sharedSize) share(value, childPath);
                        else if (size >= sharedSize / 4 && size > (largestSmaller?.size ?? 0))
                            largestSmaller = { value, path: childPath, size };
                    } else if (Object.hasOwn(current, key) && isObject(current[key]) && isObject(value)) {
                        shareMissing(current[key], value, childPath);
                    }
                }
            }
            if (shareNamespaces) {
                shareMissing(target, fallback);
                if (largestSmaller) share(largestSmaller.value, largestSmaller.path);
            }
            filled.set(file, { labels, namespaces });
            return { code: JSON.stringify(labels), map: null };
        },
        handleHotUpdate({ file, server, modules }) {
            const files = targets.get(normalizePath(file));
            if (!files) return;
            const affected = new Set(modules);
            for (const target of files) {
                for (const module of server.moduleGraph.getModulesByFile(target) ?? []) {
                    server.moduleGraph.invalidateModule(module);
                    affected.add(module);
                }
            }
            return [...affected];
        },
    };
    const bundledModule: Plugin = {
        name: 'storefront:locale-fallback-module',
        enforce: 'post',
        resolveId(id) {
            if (id.startsWith(SHARED_NAMESPACE)) return `\0${id}`;
        },
        load(id) {
            if (!id.startsWith(`\0${SHARED_NAMESPACE}`)) return null;
            const source = namespaceSources.get(id.slice(1));
            if (!source) return null;
            const { file, value } = source;
            this.addWatchFile(file);
            const shared = sharedLabelStrings(value, new Set());
            return `${shared.declarations.join('\n')}\nexport default ${labelsModuleValue(value, shared.aliases)};`;
        },
        apply: (_config, { mode }) => mode !== 'test',
        transform(code, id) {
            if (/[?&](?:raw|url)(?:[=&]|$)/.test(id)) return null;
            const data = filled.get(normalizePath(id.split('?')[0]));
            if (!data) return null;
            const { labels, namespaces } = data;
            const body = this.parse(code).body;
            // Preserve another plugin's module if it added behavior beyond Vite's JSON exports.
            if (body.some((node) => !['ExportNamedDeclaration', 'ExportDefaultDeclaration'].includes(node.type)))
                return null;
            const names = body.flatMap((node) =>
                node.type === 'ExportNamedDeclaration' && node.declaration?.type === 'VariableDeclaration'
                    ? node.declaration.declarations.flatMap((entry) =>
                          entry.id.type === 'Identifier' ? [entry.id.name] : []
                      )
                    : []
            );
            if (names.some((name) => !Object.hasOwn(labels, name))) return null;
            let binding = '$localeLabels';
            while (names.includes(binding)) binding = `$${binding}`;
            // Vite stringifies large namespaces again. Keep literal data and share repeated labels.
            const reserved = new Set([...names, binding]);
            const references = new Map<Labels, string>();
            const imports: string[] = [];
            for (const [value, source] of namespaces) {
                let name = `$fallback${references.size}`;
                while (reserved.has(name)) name = `$${name}`;
                reserved.add(name);
                references.set(value, name);
                imports.push(`import ${name} from ${JSON.stringify(source)};`);
            }
            const shared = sharedLabelStrings(labels, reserved, references);
            return {
                code: `${imports.join('\n')}\n${shared.declarations.join('\n')}\nconst ${binding}=${labelsModuleValue(labels, shared.aliases, references)};\nexport default ${binding};\n${names
                    .map((name) => `export const ${name}=${binding}[${JSON.stringify(name)}];`)
                    .join('\n')}`,
                map: null,
            };
        },
    };
    return [fallbackPlugin, bundledModule];
}

/** JSON object syntax needs a computed key to preserve __proto__ as an own data property. */
function labelsModuleValue(
    value: unknown,
    aliases: Map<string, string>,
    references = new Map<Labels, string>()
): string {
    const reference = isObject(value) ? references.get(value) : undefined;
    if (reference !== undefined) return reference;
    const alias = typeof value === 'string' ? aliases.get(value) : undefined;
    if (alias !== undefined) return alias;
    if (Array.isArray(value)) return `[${value.map((item) => labelsModuleValue(item, aliases, references)).join(',')}]`;
    if (isObject(value))
        return `{${Object.entries(value)
            .map(
                ([key, item]) =>
                    `${key === '__proto__' ? `[${JSON.stringify(key)}]` : JSON.stringify(key)}:${labelsModuleValue(item, aliases, references)}`
            )
            .join(',')}}`;
    return JSON.stringify(value) ?? 'null';
}

/** Share a string only when its declaration is smaller than repeating the encoded value. */
function sharedLabelStrings(labels: unknown, reserved: Set<string>, references = new Map<Labels, string>()) {
    const counts = new Map<string, number>();
    function count(value: unknown) {
        if (isObject(value) && references.has(value)) return;
        if (typeof value === 'string') counts.set(value, (counts.get(value) ?? 0) + 1);
        else if (Array.isArray(value)) value.forEach(count);
        else if (isObject(value)) Object.values(value).forEach(count);
    }
    count(labels);
    const aliases = new Map<string, string>();
    const declarations: string[] = [];
    let index = 0;
    for (const [value, occurrences] of counts) {
        if (occurrences < 2) continue;
        let name: string;
        do name = `$${(index++).toString(36)}`;
        while (reserved.has(name));
        const encoded = JSON.stringify(value);
        if ((occurrences - 1) * encoded.length <= occurrences * name.length + name.length + 8) continue;
        aliases.set(value, name);
        reserved.add(name);
        declarations.push(`const ${name}=${encoded};`);
    }
    return { aliases, declarations };
}
