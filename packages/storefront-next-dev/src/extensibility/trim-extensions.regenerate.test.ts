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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import trimExtensions from './trim-extensions';
import type ExtensionConfig from './extension-config';
import { generateCustomClientsFile } from '../scapi/generate-custom-clients';

describe('trimExtensions regenerates generated code from the selection', () => {
    let directory: string;
    const write = (file: string, source: string) => {
        const destination = path.join(directory, file);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, source);
        return destination;
    };
    const extension = (folder: string) => ({
        name: folder,
        description: '',
        folder,
        dependencies: [],
        installationInstructions: '',
        uninstallationInstructions: '',
    });
    const config = {
        extensions: { APPOINTMENTS: extension('appointments') },
    } satisfies typeof ExtensionConfig;

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-trim-regenerate-'));
        write('src/extensions/config.json', JSON.stringify(config));
        write('src/extensions/appointments/locales/en-US/translations.json', '{}');
        write('src/locales/en-US/translations.json', '{}');
    });
    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

    it('retains disabled sources without including their translations when removing another extension', async () => {
        const original = {
            extensions: {
                APPOINTMENTS: { ...config.extensions.APPOINTMENTS, enabled: false },
                STORES: { ...extension('stores'), enabled: true },
                REMOVED: extension('removed'),
            },
        };
        write('src/extensions/config.json', JSON.stringify(original));
        write('src/extensions/stores/locales/en-US/translations.json', '{}');
        write('src/extensions/removed/locales/en-US/translations.json', '{}');

        await trimExtensions(directory, { APPOINTMENTS: true, STORES: true }, original, { preserveEnabled: true });

        const locale = fs.readFileSync(path.join(directory, 'src/extensions/locales/en-US/index.ts'), 'utf8');
        expect(locale).toContain('@/extensions/stores/');
        expect(locale).not.toContain('@/extensions/appointments/');
        expect(locale).not.toContain('@/extensions/removed/');
        expect(fs.existsSync(path.join(directory, 'src/extensions/appointments/locales/en-US/translations.json'))).toBe(
            true
        );
    });

    it.each([true, false])('rebuilds clients and locales without markers (appointments=%s)', async (selected) => {
        const metadata = {
            clientKey: 'appointments',
            basePath: '/appointments',
            supportsLocale: false,
            orgPrefix: true,
            extension: 'APPOINTMENTS',
        };
        write('src/scapi/schemas/appointments-v1.meta.json', JSON.stringify(metadata));
        write('src/scapi/schemas/appointments-v1.yaml', 'openapi: 3.0.0');
        write('src/scapi/generated/appointments-v1.ts', 'export interface paths {}');
        write('src/scapi/generated/appointments-v1.operations.ts', 'export const operations = {};');
        write(
            'src/scapi/schemas/merchant-v1.meta.json',
            JSON.stringify({ ...metadata, clientKey: 'merchant', extension: undefined })
        );
        write('src/scapi/custom-clients.ts', 'stale generated output');

        await trimExtensions(directory, { APPOINTMENTS: selected }, config);

        const registryPath = path.join(directory, 'src/scapi/custom-clients.ts');
        const registry = fs.readFileSync(registryPath, 'utf8');
        expect(registry.includes("key: 'appointments'")).toBe(selected);
        expect(registry).toContain("key: 'merchant'");
        expect(registry).not.toContain('@sfdc-');
        expect(fs.existsSync(path.join(directory, 'src/scapi/generated/appointments-v1.ts'))).toBe(selected);
        expect(fs.existsSync(path.join(directory, 'src/scapi/schemas/appointments-v1.yaml'))).toBe(selected);

        const locale = fs.readFileSync(path.join(directory, 'src/extensions/locales/en-US/index.ts'), 'utf8');
        expect(locale.includes('extAppointments')).toBe(selected);
        expect(locale).not.toContain('@sfdc-');

        // The trimmed project matches what `sfnext scapi` would generate from the remaining schemas.
        generateCustomClientsFile(path.join(directory, 'src/scapi'));
        expect(fs.readFileSync(registryPath, 'utf8').replace(/\s/g, '')).toBe(registry.replace(/\s/g, ''));
    });

    it('creates no SCAPI client registry in a project without one, and keeps a hand-written scapi/index.ts', async () => {
        const shared = write('src/scapi/index.ts', 'export type SharedProduct = { id: string };\n');
        await trimExtensions(directory, {}, config);
        expect(fs.existsSync(path.join(directory, 'src/scapi/custom-clients.ts'))).toBe(false);
        expect(fs.readFileSync(shared, 'utf8')).toBe('export type SharedProduct = { id: string };\n');
    });

    it('does not replace a hand-written scapi/index.ts when it rebuilds the client registry', async () => {
        write(
            'src/scapi/schemas/merchant-v1.meta.json',
            JSON.stringify({ clientKey: 'merchant', basePath: '/merchant', supportsLocale: false, orgPrefix: true })
        );
        write('src/scapi/custom-clients.ts', 'stale generated output');
        const shared = write('src/scapi/index.ts', 'export type SharedProduct = { id: string };\n');
        await trimExtensions(directory, { APPOINTMENTS: true }, config);
        expect(fs.readFileSync(path.join(directory, 'src/scapi/custom-clients.ts'), 'utf8')).toContain(
            "key: 'merchant'"
        );
        expect(fs.readFileSync(shared, 'utf8')).toBe('export type SharedProduct = { id: string };\n');
    });
});
