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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregateProjectExtensionLocales } from '../../i18n/aggregate-extension-locales';
import AggregateExtensions from './aggregate-extensions';

vi.mock('../../i18n/aggregate-extension-locales', () => ({ aggregateProjectExtensionLocales: vi.fn() }));

describe('locales aggregate-extensions command', () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it('aggregates the locales of the project directory, passing --silent on', async () => {
        const cmd = new AggregateExtensions([], {} as never);
        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: { 'project-directory': '/some/project', silent: true },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });

        await cmd.run();

        expect(aggregateProjectExtensionLocales).toHaveBeenCalledWith({
            projectDirectory: '/some/project',
            silent: true,
        });
    });
});
