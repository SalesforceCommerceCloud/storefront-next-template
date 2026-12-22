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
import { describe, expect, it, vi } from 'vitest';
import { createSessionKey } from './session-key';
import { createUsidHelpers, getIdentitySigningKey } from './utils';

describe('createSessionKey', () => {
    it('is stable per shopper and changes with the USID, site or secret', async () => {
        const key = await createSessionKey('shopper-a', 'site-a', 'secret');
        expect(key).toBe('XFEZcOtdlNJxN2JN79hyVuQt6-uc3mdon2wQiWH3eDs');
        expect(key).toBe(await createSessionKey('shopper-a', 'site-a', 'secret'));
        expect(key).not.toContain('shopper-a');
        expect(key).not.toBe(await createSessionKey('shopper-b', 'site-a', 'secret'));
        expect(key).not.toBe(await createSessionKey('shopper-a', 'site-b', 'secret'));
        expect(key).not.toBe(await createSessionKey('shopper-a', 'site-a', 'other'));
    });
    it('rejects browser execution before accessing cryptography', async () => {
        vi.stubGlobal('process', undefined);
        try {
            await expect(createSessionKey('shopper', 'site', 'secret')).rejects.toThrow('server');
            expect(() => getIdentitySigningKey('secret')).toThrow('server');
            await expect(
                createUsidHelpers({ clientSecret: 'secret', siteId: 'site' }).create({ lifetimeSeconds: 60 })
            ).rejects.toThrow('server');
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
