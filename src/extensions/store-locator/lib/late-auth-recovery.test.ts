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
import {
    STORE_RECOVER_COOKIE,
    getLateAuthRecoveryPhase,
    getStoreRecoverCookieName,
    startLateAuthRecovery,
} from './late-auth-recovery';

describe('late auth recovery', () => {
    it('namespaces the flag cookie name by site', () => {
        expect(getStoreRecoverCookieName('SiteA')).toBe(`${STORE_RECOVER_COOKIE}_SiteA`);
        expect(getStoreRecoverCookieName('SiteA')).not.toBe(getStoreRecoverCookieName('SiteB'));
    });

    it('retries once with the site-suffixed flag cookie set, clears it, and ends terminal', async () => {
        let cookieDuringRetry = '';
        const ran = await startLateAuthRecovery(() => {
            cookieDuringRetry = document.cookie;
            expect(getLateAuthRecoveryPhase()).toBe('recovering');
            return Promise.resolve();
        }, 'SiteA');
        expect(ran).toBe(true);
        expect(cookieDuringRetry).toContain(`${getStoreRecoverCookieName('SiteA')}=1`);
        // The flag is not visible to another site's name, nor under the legacy unsuffixed name.
        expect(cookieDuringRetry).not.toContain(`${getStoreRecoverCookieName('SiteB')}=`);
        expect(cookieDuringRetry).not.toMatch(new RegExp(`(^|; )${STORE_RECOVER_COOKIE}=`));
        expect(document.cookie).not.toContain(STORE_RECOVER_COOKIE);
        expect(getLateAuthRecoveryPhase()).toBe('failed');
        expect(await startLateAuthRecovery(() => Promise.resolve(), 'SiteA')).toBe(false);
    });

    it('spends the single retry for the whole page session, whichever site asks next', async () => {
        vi.resetModules();
        const fresh = await import('./late-auth-recovery');
        expect(await fresh.startLateAuthRecovery(() => Promise.resolve(), 'SiteA')).toBe(true);
        const revalidate = vi.fn(() => Promise.resolve());
        // The state is module-level, not per-site: it resets only on a full page load, which is what the site switcher does.
        expect(await fresh.startLateAuthRecovery(revalidate, 'SiteB')).toBe(false);
        expect(revalidate).not.toHaveBeenCalled();
        expect(document.cookie).not.toContain(fresh.STORE_RECOVER_COOKIE);
    });

    it('spends the single retry when revalidate throws', async () => {
        vi.resetModules();
        const fresh = await import('./late-auth-recovery');
        await expect(fresh.startLateAuthRecovery(() => Promise.reject(new Error('offline')), 'SiteA')).rejects.toThrow(
            'offline'
        );
        expect(fresh.getLateAuthRecoveryPhase()).toBe('failed');
        expect(document.cookie).not.toContain(fresh.STORE_RECOVER_COOKIE);
        expect(await fresh.startLateAuthRecovery(() => Promise.resolve(), 'SiteA')).toBe(false);
    });
});
