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
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExtensionRegistryFiles, readExtensionRegistry, readExtensionRegistrySync } from './read-registry';

describe('readExtensionRegistry', () => {
    let directory: string;

    beforeEach(async () => {
        // Under Vitest the reader reads every extension as enabled; the tests below read the real states.
        vi.stubEnv('VITEST', '');
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ext-registry-'));
    });
    afterEach(async () => {
        vi.unstubAllEnvs();
        await fs.rm(directory, { recursive: true, force: true });
    });

    const write = (content: unknown) =>
        fs.writeFile(
            path.join(directory, 'config.json'),
            typeof content === 'string' ? content : JSON.stringify(content)
        );

    it('returns undefined when the directory has no registry', async () => {
        expect(await readExtensionRegistry(directory)).toBeUndefined();
        expect(await readExtensionRegistry(path.join(directory, 'missing'))).toBeUndefined();
    });

    it('returns undefined when the extensions directory is a file', async () => {
        const file = path.join(directory, 'not-a-directory');
        await fs.writeFile(file, '');
        expect(await readExtensionRegistry(file)).toBeUndefined();
        expect(readExtensionRegistrySync(file)).toBeUndefined();
    });

    it('returns the registry with its states and required field', async () => {
        const registry = {
            required: 1,
            extensions: { A: { folder: 'a', defaultOn: false }, B: { folder: 'b', enabled: true } },
        };
        await write(registry);
        expect(await readExtensionRegistry(directory)).toEqual(registry);
    });

    it('treats a registry without extensions as empty', async () => {
        await write({});
        expect(await readExtensionRegistry(directory)).toEqual({ extensions: {} });
    });

    it.each([
        ['is not JSON', '{', /Invalid .*config\.json/],
        ['is not an object', '[]', /must contain a JSON object/],
        ['has non-object extensions', { extensions: [] }, /`extensions` must be an object/],
        ['has a non-object entry', { extensions: { A: 1 } }, /`extensions.A` must be an object/],
        [
            'has a non-boolean enabled',
            { extensions: { A: { enabled: 'false' } } },
            /`extensions.A.enabled` must be a boolean/,
        ],
        [
            'has a non-boolean defaultOn',
            { extensions: { A: { defaultOn: 0 } } },
            /`extensions.A.defaultOn` must be a boolean/,
        ],
        [
            'has a folder that is a path',
            { extensions: { A: { folder: 'a/b' } } },
            /`extensions.A.folder` must be the name of a single folder/,
        ],
        [
            'has an empty folder',
            { extensions: { A: { folder: '' } } },
            /`extensions.A.folder` must be the name of a single folder/,
        ],
        [
            'has a folder with a backslash',
            { extensions: { A: { folder: 'a\\b' } } },
            /`extensions.A.folder` must be the name of a single folder/,
        ],
        [
            'has a folder that climbs up',
            { extensions: { A: { folder: '..' } } },
            /`extensions.A.folder` must be the name of a single folder/,
        ],
        [
            'has a folder that is the current directory',
            { extensions: { A: { folder: '.' } } },
            /`extensions.A.folder` must be the name of a single folder/,
        ],
        [
            'has dependencies that are a string',
            { extensions: { A: { dependencies: 'B' } } },
            /`extensions.A.dependencies` must be an array of extension keys/,
        ],
        [
            'has dependencies that are not iterable',
            { extensions: { A: { dependencies: 3 } } },
            /`extensions.A.dependencies` must be an array of extension keys/,
        ],
        [
            'has a dependency that is not a string',
            { extensions: { A: { dependencies: ['B', 4] } } },
            /`extensions.A.dependencies` must be an array of extension keys/,
        ],
        [
            'has a folder that is not a string',
            { extensions: { A: { folder: 7 } } },
            /`extensions.A.folder` must be the name of a single folder/,
        ],
        [
            'has a required that is a string',
            { required: 'A', extensions: {} },
            /`required` must be a number or an array/,
        ],
        ['has a required that is null', { required: null, extensions: {} }, /`required` must be a number or an array/],
        [
            'has a required list with a non-string key',
            { required: [1], extensions: {} },
            /`required` must be a number or an array/,
        ],
    ])('throws, naming the file, when the registry %s', async (_name, content, message) => {
        await write(content);
        await expect(readExtensionRegistry(directory)).rejects.toThrow(message);
        await expect(readExtensionRegistry(directory)).rejects.toThrow(path.join(directory, 'config.json'));
    });

    it('throws, naming the file, when the registry cannot be read', async () => {
        await fs.mkdir(path.join(directory, 'config.json'));
        await expect(readExtensionRegistry(directory)).rejects.toThrow(/Failed to read .*config\.json/);
    });

    describe('readExtensionRegistrySync', () => {
        it('returns undefined when the directory has no registry', () => {
            expect(readExtensionRegistrySync(directory)).toBeUndefined();
        });

        it('returns what the async reader returns', async () => {
            await write({ required: 1, extensions: { A: { folder: 'a', enabled: false } } });
            expect(readExtensionRegistrySync(directory)).toEqual(await readExtensionRegistry(directory));
        });

        it('throws, naming the file, for an invalid registry', async () => {
            await write({ extensions: { A: { enabled: 'no' } } });
            expect(() => readExtensionRegistrySync(directory)).toThrow(/`extensions.A.enabled` must be a boolean/);
        });

        it('throws, naming the file, when the registry cannot be read', async () => {
            await fs.mkdir(path.join(directory, 'config.json'));
            expect(() => readExtensionRegistrySync(directory)).toThrow(/Failed to read .*config\.json/);
        });
    });
    describe('in the monorepo source tree', () => {
        // `src/verticals` next to `src/extensions` holds the overlays of every vertical. The registry is enforced like
        // that of a flat project; the vertical named by `VERTICAL` patches the flags of the entries, as the mirror does.
        let extensions: string;
        let verticals: string;
        const canonical = {
            extensions: {
                A: { folder: 'a', defaultOn: false },
                B: { folder: 'b', enabled: false, defaultOn: false },
                C: { folder: 'c' },
            },
        };

        const writeVerticalRegistry = async (vertical: string, content: unknown) => {
            await fs.mkdir(path.join(verticals, vertical, 'extensions'), { recursive: true });
            await fs.writeFile(path.join(verticals, vertical, 'extensions', 'config.json'), JSON.stringify(content));
        };

        beforeEach(async () => {
            vi.stubEnv('VERTICAL', '');
            extensions = path.join(directory, 'src', 'extensions');
            verticals = path.join(directory, 'src', 'verticals');
            await fs.mkdir(extensions, { recursive: true });
            await fs.mkdir(verticals);
            await fs.writeFile(path.join(extensions, 'config.json'), JSON.stringify(canonical));
        });
        afterEach(() => {
            vi.unstubAllEnvs();
        });

        it('reads the canonical registry when no vertical is active', async () => {
            expect(await readExtensionRegistry(extensions)).toEqual(canonical);
            expect(readExtensionRegistrySync(extensions)).toEqual(canonical);
        });

        it('names the canonical registry file alone when no vertical is active', () => {
            expect(getExtensionRegistryFiles(extensions)).toEqual([path.join(extensions, 'config.json')]);
        });

        it('names the registry file of the active vertical too, before the vertical has one', () => {
            vi.stubEnv('VERTICAL', 'grocery');
            expect(getExtensionRegistryFiles(extensions)).toEqual([
                path.join(extensions, 'config.json'),
                path.join(verticals, 'grocery', 'extensions', 'config.json'),
            ]);
        });

        it('reads the canonical registry when the active vertical has no registry of its own', async () => {
            vi.stubEnv('VERTICAL', 'fashion');
            expect(await readExtensionRegistry(extensions)).toEqual(canonical);
            expect(readExtensionRegistrySync(extensions)).toEqual(canonical);
        });

        it('applies the flags of the active vertical and keeps the rest of each entry', async () => {
            vi.stubEnv('VERTICAL', 'grocery');
            await writeVerticalRegistry('grocery', {
                extensions: { A: { defaultOn: true }, B: { enabled: true, defaultOn: true } },
            });
            const expected = {
                extensions: {
                    A: { folder: 'a', defaultOn: true },
                    B: { folder: 'b', enabled: true, defaultOn: true },
                    C: { folder: 'c' },
                },
            };
            expect(await readExtensionRegistry(extensions)).toEqual(expected);
            expect(readExtensionRegistrySync(extensions)).toEqual(expected);
        });

        it('ignores the registry of a vertical that is not active', async () => {
            vi.stubEnv('VERTICAL', 'fashion');
            await writeVerticalRegistry('grocery', { extensions: { A: { enabled: true } } });
            expect(await readExtensionRegistry(extensions)).toEqual(canonical);
        });

        it('takes only the flags of a vertical registry, and only for extensions the registry has', async () => {
            vi.stubEnv('VERTICAL', 'minimal');
            await writeVerticalRegistry('minimal', {
                required: 1,
                extensions: { A: { folder: 'elsewhere', name: 'Renamed', enabled: true }, Z: { enabled: true } },
            });
            expect(await readExtensionRegistry(extensions)).toEqual({
                extensions: { ...canonical.extensions, A: { folder: 'a', defaultOn: false, enabled: true } },
            });
        });

        it('throws, naming the file, for a vertical registry that cannot be parsed', async () => {
            vi.stubEnv('VERTICAL', 'grocery');
            await fs.mkdir(path.join(verticals, 'grocery', 'extensions'), { recursive: true });
            await fs.writeFile(path.join(verticals, 'grocery', 'extensions', 'config.json'), '{');
            await expect(readExtensionRegistry(extensions)).rejects.toThrow(/Invalid .*grocery.*config\.json/s);
            expect(() => readExtensionRegistrySync(extensions)).toThrow(/Invalid .*grocery.*config\.json/s);
        });

        it('throws, naming the file, for a vertical registry that cannot be read', async () => {
            vi.stubEnv('VERTICAL', 'grocery');
            await fs.mkdir(path.join(verticals, 'grocery', 'extensions', 'config.json'), { recursive: true });
            await expect(readExtensionRegistry(extensions)).rejects.toThrow(/Failed to read .*grocery.*config\.json/s);
            expect(() => readExtensionRegistrySync(extensions)).toThrow(/Failed to read .*grocery.*config\.json/s);
        });

        it('throws for a vertical flag that is not a boolean', async () => {
            vi.stubEnv('VERTICAL', 'grocery');
            await writeVerticalRegistry('grocery', { extensions: { A: { enabled: 'yes' } } });
            await expect(readExtensionRegistry(extensions)).rejects.toThrow(/`extensions.A.enabled` must be a boolean/);
        });

        it('does not look for verticals next to a project without a verticals directory', async () => {
            await fs.rm(verticals, { recursive: true });
            vi.stubEnv('VERTICAL', 'grocery');
            expect(await readExtensionRegistry(extensions)).toEqual(canonical);
        });
    });

    describe('in a Vitest run', () => {
        const registry = {
            required: 1,
            extensions: {
                A: { folder: 'a', enabled: false },
                B: { folder: 'b', defaultOn: false },
                C: { folder: 'c', dependencies: ['A'] },
            },
        };

        it('reads every extension as enabled, and leaves the rest of the registry as it is', async () => {
            vi.stubEnv('VITEST', 'true');
            await write(registry);
            const expected = {
                required: 1,
                extensions: {
                    A: { folder: 'a', enabled: true },
                    B: { folder: 'b', defaultOn: false, enabled: true },
                    C: { folder: 'c', dependencies: ['A'], enabled: true },
                },
            };
            expect(await readExtensionRegistry(directory)).toEqual(expected);
            expect(readExtensionRegistrySync(directory)).toEqual(expected);
        });

        it('reads the states as they are outside a Vitest run', async () => {
            vi.stubEnv('VITEST', '');
            await write(registry);
            expect(await readExtensionRegistry(directory)).toEqual(registry);
        });
    });
});
