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
import { describe, it, expect, vi } from 'vitest';
import { createTieredPromise, type TieredLauncher } from './tiered-promise';

// Build a launcher spy that records its args and resolves to `value`.
// Avoids `async () =>` (no awaited expression) so the lint rule about
// async-without-await doesn't flag the helper — Promise.resolve gives
// the same behavior.
function makeLauncher<T>(value: T): TieredLauncher<T> & ReturnType<typeof vi.fn> {
    return vi.fn(() => Promise.resolve(value)) as unknown as TieredLauncher<T> & ReturnType<typeof vi.fn>;
}

describe('TieredPromise — default tier path', () => {
    it('await launches with tier=undefined (no overrides)', async () => {
        const launcher = makeLauncher('result');
        const tp = createTieredPromise(launcher);
        const result = await tp;
        expect(result).toBe('result');
        expect(launcher).toHaveBeenCalledOnce();
        expect(launcher).toHaveBeenCalledWith(undefined);
    });
});

describe('TieredPromise — shared / regional', () => {
    it('.shared() launches with tier=shared and no overrides', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).shared();
        expect(launcher).toHaveBeenCalledWith('shared', undefined);
    });

    it('.shared({ freshMs, staleMs }) launches with overrides', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).shared({ freshMs: 60_000, staleMs: 600_000 });
        expect(launcher).toHaveBeenCalledWith('shared', { freshMs: 60_000, staleMs: 600_000 });
    });

    it('.regional aliases .shared (same behavior)', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).regional({ freshMs: 1000 });
        expect(launcher).toHaveBeenCalledWith('shared', { freshMs: 1000 });
    });
});

describe('TieredPromise — segment / group', () => {
    it('.segment() launches with tier=segment, no overrides', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).segment();
        expect(launcher).toHaveBeenCalledWith('segment', undefined);
    });

    it('.segment({ freshMs }) passes overrides — no caller-supplied group id exists', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).segment({ freshMs: 30_000 });
        expect(launcher).toHaveBeenCalledWith('segment', { freshMs: 30_000 });
    });

    it('.segment({ freshMs, staleMs }) passes everything', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).segment({ freshMs: 30_000, staleMs: 300_000 });
        expect(launcher).toHaveBeenCalledWith('segment', { freshMs: 30_000, staleMs: 300_000 });
    });

    it('.group aliases .segment', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).group({ freshMs: 1000 });
        expect(launcher).toHaveBeenCalledWith('segment', { freshMs: 1000 });
    });
});

describe('TieredPromise — session / privateCache', () => {
    it('.session() launches with tier=session, no overrides', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).session();
        expect(launcher).toHaveBeenCalledWith('session', undefined);
    });

    it('.session({ freshMs }) passes overrides', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).session({ freshMs: 1000 });
        expect(launcher).toHaveBeenCalledWith('session', { freshMs: 1000 });
    });

    it('.privateCache aliases .session', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).privateCache();
        expect(launcher).toHaveBeenCalledWith('session', undefined);
    });
});

describe('TieredPromise — realtime / nocache', () => {
    it('.realtime() launches with tier=realtime', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).realtime();
        expect(launcher).toHaveBeenCalledWith('realtime', undefined);
    });

    it('.nocache aliases .realtime', async () => {
        const launcher = makeLauncher('ok');
        await createTieredPromise(launcher).nocache();
        expect(launcher).toHaveBeenCalledWith('realtime', undefined);
    });
});

describe('TieredPromise — single-shot contract', () => {
    it('await after a tier method returns the same resolved value (no re-launch)', async () => {
        const launcher = makeLauncher('ok');
        const tp = createTieredPromise(launcher);
        const a = await tp.shared();
        const b = await tp; // re-await — should not re-launch
        expect(a).toBe('ok');
        expect(b).toBe('ok');
        expect(launcher).toHaveBeenCalledOnce();
    });

    it('calling a second tier method after the first throws', async () => {
        const launcher = makeLauncher('ok');
        const tp = createTieredPromise(launcher);
        await tp.shared();
        expect(() => tp.realtime()).toThrow(/tier already set/);
    });

    it('calling a tier method after await throws', async () => {
        const launcher = makeLauncher('ok');
        const tp = createTieredPromise(launcher);
        await tp;
        expect(() => tp.shared()).toThrow(/tier already set/);
    });

    it('calling the same tier method twice throws (not a no-op)', async () => {
        const launcher = makeLauncher('ok');
        const tp = createTieredPromise(launcher);
        await tp.shared();
        expect(() => tp.shared()).toThrow(/tier already set/);
    });

    it('throw message names the chosen tier when reporting the conflict', async () => {
        const launcher = makeLauncher('ok');
        const tp = createTieredPromise(launcher);
        await tp.segment({ freshMs: 30_000 });
        expect(() => tp.realtime()).toThrow(/"segment"/);
    });
});

describe('TieredPromise — Promise surface', () => {
    it('.catch() launches with default tier and forwards rejections', async () => {
        const err = new Error('boom');
        const launcher = vi.fn(() => Promise.reject(err)) as unknown as TieredLauncher<string> &
            ReturnType<typeof vi.fn>;
        const tp = createTieredPromise(launcher);
        const caught = await tp.catch((e) => e);
        expect(caught).toBe(err);
        expect(launcher).toHaveBeenCalledOnce();
    });

    it('.finally() launches with default tier and runs after settle', async () => {
        const launcher = makeLauncher('ok');
        let ran = false;
        await createTieredPromise(launcher).finally(() => {
            ran = true;
        });
        expect(ran).toBe(true);
        expect(launcher).toHaveBeenCalledWith(undefined);
    });

    it('Symbol.toStringTag returns "Promise"', () => {
        const tp = createTieredPromise(makeLauncher('x'));
        expect(Object.prototype.toString.call(tp)).toBe('[object Promise]');
    });
});
