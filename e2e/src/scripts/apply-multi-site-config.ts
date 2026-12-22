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
 * Patches config.server.ts with a multi-site URL preset before building.
 *
 * Used by the nightly multi-site E2E workflow to test different URL strategies.
 * Each preset defines a different `url` block and optional detection config
 * overrides that are written into config.server.ts before `pnpm build`.
 *
 * Usage: tsx apply-multi-site-config.ts <preset-name>
 *
 * @example
 *   tsx apply-multi-site-config.ts prefix-locale-only
 *   tsx apply-multi-site-config.ts search-all
 *   tsx apply-multi-site-config.ts no-site-locale
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const TEMPLATE_APP_PATH = resolve(__dirname, '../../../');
const BASE_CONFIG_PATH = resolve(TEMPLATE_APP_PATH, 'config.server.base.ts');
const CONFIG_PATH = existsSync(BASE_CONFIG_PATH) ? BASE_CONFIG_PATH : resolve(TEMPLATE_APP_PATH, 'config.server.ts');
const CONFIG_FILE_NAME = basename(CONFIG_PATH);

// ─── Types ──────────────────────────────────────────────────────────────────

interface UrlConfig {
    prefix?: string;
    search?: string;
}

interface DetectionConfig {
    order: string[];
    lookupFromPathIndex?: number;
}

interface Preset {
    url: UrlConfig;
    siteDetectionConfig?: DetectionConfig;
    localeDetectionConfig?: DetectionConfig;
}

// ─── Presets ─────────────────────────────────────────────────────────────────

const PRESETS: Record<string, Preset> = {
    // Case 1: /:siteId/:localeId/...  →  /global/en-GB/p/123
    'prefix-site-locale': {
        url: { prefix: '/:siteId/:localeId' },
    },

    // Case 2: /:localeId/...  →  /en-GB/p/123
    'prefix-locale-only': {
        url: { prefix: '/:localeId' },
        siteDetectionConfig: { order: ['querystring', 'cookie', 'header'] },
        localeDetectionConfig: { order: ['path', 'querystring', 'cookie', 'header'], lookupFromPathIndex: 0 },
    },

    // Case 3: /:siteId/...?lng=:localeId  →  /global/p/123?lng=en-GB
    'prefix-site-search-locale': {
        url: { prefix: '/:siteId', search: '?lng=:localeId' },
        localeDetectionConfig: { order: ['querystring', 'cookie', 'header'] },
    },

    // Case 4: /...?site=:siteId&lng=:localeId  →  /p/123?site=global&lng=en-GB
    'search-all': {
        url: { search: '?site=:siteId&lng=:localeId' },
        siteDetectionConfig: { order: ['querystring', 'cookie', 'header'] },
        localeDetectionConfig: { order: ['querystring', 'cookie', 'header'] },
    },

    // Case 5: /...?lng=:localeId  →  /p/123?lng=en-GB
    'search-locale-only': {
        url: { search: '?lng=:localeId' },
        siteDetectionConfig: { order: ['querystring', 'cookie', 'header'] },
        localeDetectionConfig: { order: ['querystring', 'cookie', 'header'] },
    },

    // Case 6: /...  →  /p/123
    'no-site-locale': {
        url: {},
        siteDetectionConfig: { order: ['cookie', 'header'] },
        localeDetectionConfig: { order: ['cookie', 'header'] },
    },
};

// ─── Serializers ─────────────────────────────────────────────────────────────

/**
 * Updates the URL strategy while retaining the existing route exclusions.
 */
function patchUrlBlock(block: string, url: UrlConfig): string {
    const withoutStrategy = block.replace(/^ {16}(prefix|search):[^\n]*\n/gm, '');
    const strategy = [
        url.prefix && `                prefix: '${url.prefix}',`,
        url.search && `                search: '${url.search}',`,
    ]
        .filter(Boolean)
        .join('\n');
    return withoutStrategy.replace(/^( {12}url:\s*\{)\n/m, `$1\n${strategy ? `${strategy}\n` : ''}`);
}

/**
 * Serializes a {@link DetectionConfig} into a TypeScript object literal string
 * (e.g. `siteDetectionConfig: { order: [...] }`) for insertion into config.server.ts.
 */
function serializeDetectionConfig(name: string, config: DetectionConfig): string {
    const indent = '            ';
    const inner = '                ';
    const lines = [`${indent}${name}: {`];
    if (config.order) {
        lines.push(`${inner}order: [${config.order.map((o) => `'${o}'`).join(', ')}],`);
    }
    if (config.lookupFromPathIndex !== undefined) {
        lines.push(`${inner}lookupFromPathIndex: ${config.lookupFromPathIndex},`);
    }
    lines.push(`${indent}},`);
    return lines.join('\n');
}

// ─── Main ────────────────────────────────────────────────────────────────────

const presetName = process.argv[2];
const validNames = Object.keys(PRESETS);

if (!presetName || !PRESETS[presetName]) {
    console.error(`Usage: tsx apply-multi-site-config.ts <preset-name>`);
    console.error(`Available: ${validNames.join(', ')}`);
    process.exit(1);
}

const preset = PRESETS[presetName];

console.log(`\n🔧 Multi-site config patch: ${presetName}`);
console.log(`   URL prefix: ${preset.url.prefix || '(none)'}`);
console.log(`   URL search: ${preset.url.search || '(none)'}`);
console.log(`   Site detection override: ${preset.siteDetectionConfig ? 'yes' : 'no'}`);
console.log(`   Locale detection override: ${preset.localeDetectionConfig ? 'yes' : 'no'}`);

const originalConfig = readFileSync(CONFIG_PATH, 'utf-8');
const newline = originalConfig.includes('\r\n') ? '\r\n' : '\n';
let config = originalConfig.replace(/\r\n/g, '\n');

// 1. Replace the url block
const urlBlockRegex = /^ {12}url:\s*\{\n[\s\S]*?^ {12}\},/m;
if (!urlBlockRegex.test(config)) {
    console.error(`❌ Could not find the url: { ... } block in ${CONFIG_FILE_NAME}`);
    process.exit(1);
}
config = config.replace(urlBlockRegex, (block) => patchUrlBlock(block, preset.url));
console.log(`   ✅ Replaced url block`);

// 2. Strip any existing detection config overrides (idempotency)
const detectionKeyRegex = /\n? {12}(siteDetectionConfig|localeDetectionConfig):\s*\{[^}]+\},/g;
config = config.replace(detectionKeyRegex, '');
console.log(`   ✅ Stripped existing detection config overrides (if any)`);

// 3. Insert detection config overrides after siteAliasMap (if needed)
const detectionBlocks: string[] = [];
if (preset.siteDetectionConfig) {
    detectionBlocks.push(serializeDetectionConfig('siteDetectionConfig', preset.siteDetectionConfig));
}
if (preset.localeDetectionConfig) {
    detectionBlocks.push(serializeDetectionConfig('localeDetectionConfig', preset.localeDetectionConfig));
}

if (detectionBlocks.length > 0) {
    const siteAliasMapRegex = /(siteAliasMap:\s*\{[^}]+\},)/s;
    const match = config.match(siteAliasMapRegex);
    if (!match) {
        console.error(`❌ Could not find siteAliasMap block in ${CONFIG_FILE_NAME}`);
        writeFileSync(CONFIG_PATH, originalConfig, 'utf-8');
        process.exit(1);
    }
    config = config.replace(match[0], `${match[0]}\n${detectionBlocks.join('\n')}`);
    console.log(`   ✅ Inserted detection config overrides`);
}

// 4. Write patched config
writeFileSync(CONFIG_PATH, config.replace(/\n/g, newline), 'utf-8');
console.log(`   ✅ Patched ${CONFIG_FILE_NAME}\n`);

// 5. Sanity check
if (!config.includes('url:') || !config.includes('excludeRoutes') || !config.includes('defineConfig')) {
    console.error('❌ Validation failed — restoring original');
    writeFileSync(CONFIG_PATH, originalConfig, 'utf-8');
    process.exit(1);
}

console.log('✅ Validation passed\n');
