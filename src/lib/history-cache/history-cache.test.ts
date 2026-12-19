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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearHistoryCaches, createHistoryCache } from './history-cache';

const TTL = 1000;
const MAX = 3;
// Stands for whatever the app derives its context from (cookies, a store, ...); tests change it between calls.
let context = 'guest';
const cache = createHistoryCache<string>({ ttlMs: TTL, maxEntries: MAX, context: () => context });

describe('history cache', () => {
    beforeEach(() => {
        cache.clear();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        context = 'guest';
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('reads back what was written for the same history key and URL', () => {
        cache.write('k1', '/c/a?x=1', { v: 1 });
        expect(cache.read('k1', '/c/a?x=1')).toEqual({ v: 1 });
    });

    it('misses for a different history key or URL', () => {
        cache.write('k1', '/c/a', { v: 1 });
        expect(cache.read('k2', '/c/a')).toBeNull();
        expect(cache.read('k1', '/c/b')).toBeNull();
    });

    it('expires entries after the TTL and evicts them', () => {
        cache.write('k1', '/c/a', { v: 1 });
        vi.advanceTimersByTime(TTL + 1);
        expect(cache.read('k1', '/c/a')).toBeNull();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        expect(cache.read('k1', '/c/a')).toBeNull();
    });

    it('still serves an entry exactly at the TTL', () => {
        cache.write('k1', '/c', { v: 1 });
        vi.advanceTimersByTime(TTL);
        expect(cache.read('k1', '/c')).toEqual({ v: 1 });
    });

    it('rejects entries written under a different context (e.g. changed in another tab)', () => {
        cache.write('k1', '/c/a', { v: 1 });
        context = 'registered';
        expect(cache.read('k1', '/c/a')).toBeNull();
    });

    it('holds several entries at once, each under its own history key, even for the same URL', () => {
        cache.write('k1', '/c/a', { v: 1 });
        cache.write('k2', '/c/b', { v: 2 });
        cache.write('k3', '/c/a', { v: 3 });
        expect(cache.read('k1', '/c/a')).toEqual({ v: 1 });
        expect(cache.read('k2', '/c/b')).toEqual({ v: 2 });
        expect(cache.read('k3', '/c/a')).toEqual({ v: 3 });
    });

    it('keeps only the most recently written entries', () => {
        for (let i = 0; i <= MAX; i++) cache.write(`k${i}`, '/c', { i });
        expect(cache.read('k0', '/c')).toBeNull();
        expect(cache.read(`k${MAX}`, '/c')).not.toBeNull();
    });

    it('refreshes the recency of an entry that is rewritten', () => {
        for (let i = 0; i < MAX; i++) cache.write(`k${i}`, '/c', { i });
        cache.write('k0', '/c', { i: 'again' });
        cache.write('extra', '/c', {});
        expect(cache.read('k1', '/c')).toBeNull();
        expect(cache.read('k0', '/c')).toEqual({ i: 'again' });
    });

    it('clear drops everything; writes with a ticket opened before it are discarded', () => {
        const before = cache.openWrite();
        cache.write('k1', '/c', { v: 1 });
        cache.clear();
        expect(cache.read('k1', '/c')).toBeNull();
        cache.write('k1', '/c', { v: 2 }, before);
        expect(cache.read('k1', '/c')).toBeNull();
        cache.write('k1', '/c', { v: 3 }, cache.openWrite());
        expect(cache.read('k1', '/c')).toEqual({ v: 3 });
    });

    it('is inert on the server', () => {
        const source = { v: 1 };
        cache.write('k1', '/c', source);
        vi.stubGlobal('window', undefined);
        expect(cache.carry('k1', 'k2', '/c', source)).toBe(false);
        cache.write('k3', '/c', { v: 3 });
        expect(cache.read('k1', '/c')).toBeNull();
        // A module is shared by all requests on the server: nothing may have been carried or stored.
        vi.unstubAllGlobals();
        expect(cache.read('k2', '/c')).toBeNull();
        expect(cache.read('k3', '/c')).toBeNull();
        expect(cache.read('k1', '/c')).toEqual({ v: 1 });
    });

    describe('write ticket', () => {
        it('is refused once the context changed since it was opened', () => {
            const ticket = cache.openWrite();
            context = 'registered';
            cache.write('k1', '/c', { v: 1 }, ticket);
            expect(cache.read('k1', '/c')).toBeNull();
        });

        it('is refused once it is older than the TTL, and still accepted exactly at it', () => {
            const ticket = cache.openWrite();
            vi.advanceTimersByTime(TTL);
            cache.write('k1', '/c', { v: 1 }, ticket);
            expect(cache.read('k1', '/c')).toEqual({ v: 1 });
            vi.advanceTimersByTime(1);
            cache.write('k2', '/c', { v: 2 }, ticket);
            expect(cache.read('k2', '/c')).toBeNull();
        });

        it('makes the entry age from when the ticket was opened, not from the write', () => {
            const ticket = cache.openWrite();
            vi.advanceTimersByTime(TTL - 100);
            cache.write('k1', '/c', { v: 1 }, ticket);
            vi.advanceTimersByTime(101);
            expect(cache.read('k1', '/c')).toBeNull();
        });

        it('is the same for the same loader data, however often it is asked for', () => {
            const loaderData = {};
            const ticket = cache.ticketFor(loaderData);
            vi.advanceTimersByTime(100);
            expect(cache.ticketFor(loaderData)).toBe(ticket);
            expect(cache.ticketFor({})).not.toBe(ticket);
        });

        it('has no context snapshot on the server', () => {
            vi.stubGlobal('window', undefined);
            expect(cache.openWrite().context).toBe('');
        });
    });

    describe('carry', () => {
        it('moves an entry to a new history key and URL, keeping its age, and reports it', () => {
            const source = { v: 1 };
            cache.write('k1', '/c/a', source);
            vi.advanceTimersByTime(TTL - 100);
            expect(cache.carry('k1', 'k2', '/c/a?panel=open', source)).toBe(true);
            expect(cache.read('k2', '/c/a?panel=open')).toEqual({ v: 1 });
            vi.advanceTimersByTime(101);
            expect(cache.read('k2', '/c/a?panel=open')).toBeNull();
        });

        it('keeps the source entry, so Back to the original history entry still hits', () => {
            const source = { v: 1 };
            cache.write('k1', '/c/a', source);
            cache.carry('k1', 'k2', '/c/a?panel=open', source);
            expect(cache.read('k1', '/c/a')).toEqual({ v: 1 });
            expect(cache.read('k2', '/c/a?panel=open')).toEqual({ v: 1 });
        });

        it('moves instead of copies when the source entry was replaced', () => {
            const source = { v: 1 };
            cache.write('k1', '/c', source);
            expect(cache.carry('k1', 'k2', '/c?p=1', source)).toBe(true);
            expect(cache.carry('k2', 'k3', '/c?p=2', source, false)).toBe(true);
            expect(cache.read('k2', '/c?p=1')).toBeNull();
            expect(cache.read('k3', '/c?p=2')).toEqual({ v: 1 });
        });

        it('does not carry a missing entry', () => {
            expect(cache.carry('missing', 'k2', '/c', {})).toBe(false);
            expect(cache.read('k2', '/c')).toBeNull();
        });

        it('does not carry an entry written for other loader data (the page was revalidated meanwhile)', () => {
            cache.write('k1', '/c', { v: 1 });
            expect(cache.carry('k1', 'k2', '/c?p=1', { v: 2 })).toBe(false);
            expect(cache.read('k2', '/c?p=1')).toBeNull();
            expect(cache.read('k1', '/c')).toEqual({ v: 1 });
        });

        it('carries an entry written from a settled copy of the loader data, by either object', () => {
            const unsettled = { u: 1 };
            const settled = { s: 1 };
            cache.write('k1', '/c', settled, cache.openWrite(), unsettled);
            expect(cache.carry('k1', 'k2', '/c?p=1', unsettled)).toBe(true);
            expect(cache.carry('k1', 'k3', '/c?p=2', settled)).toBe(true);
        });

        it('does not carry an entry that went stale, and drops it', () => {
            const source = { v: 1 };
            cache.write('k1', '/c', source);
            vi.advanceTimersByTime(TTL + 1);
            expect(cache.carry('k1', 'k2', '/c?p=1', source)).toBe(false);
            expect(cache.read('k1', '/c')).toBeNull();
            expect(cache.read('k2', '/c?p=1')).toBeNull();
        });

        it('does not carry an entry whose context changed', () => {
            const source = { v: 1 };
            cache.write('k1', '/c', source);
            context = 'registered';
            expect(cache.carry('k1', 'k2', '/c', source)).toBe(false);
            expect(cache.read('k2', '/c')).toBeNull();
        });

        it('evicts the oldest entry when a carry exceeds the cap', () => {
            const sources = Array.from({ length: MAX }, (_, i) => ({ i }));
            sources.forEach((source, i) => cache.write(`k${i}`, '/c', source));
            cache.carry(`k${MAX - 1}`, 'new', '/c?p=1', sources.at(-1) as object);
            expect(cache.read('k0', '/c')).toBeNull();
            expect(cache.read('new', '/c?p=1')).not.toBeNull();
        });
    });

    describe('attachment', () => {
        it('is stored with the entry and read back for the same key and validity token', () => {
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'extra');
            expect(cache.readAttachment('k1', 'v1')).toBe('extra');
            expect(cache.read('k1', '/c/a')).toEqual({ v: 1 });
        });

        it('is dropped when there is no entry to belong to', () => {
            cache.writeAttachment('k1', 'v1', 'extra');
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        it('misses for an unknown key or a different validity token, and forgets the mismatching one', () => {
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'extra');
            expect(cache.readAttachment('k2', 'v1')).toBeNull();
            expect(cache.readAttachment('k1', 'other')).toBeNull();
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        it('is removed by writing null', () => {
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'extra');
            cache.writeAttachment('k1', 'v1', null);
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        it('expires after the TTL without extending it when it is written again', () => {
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'one');
            vi.advanceTimersByTime(TTL - 100);
            cache.writeAttachment('k1', 'v1', 'two');
            vi.advanceTimersByTime(101);
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        it('starts a fresh age when the validity token changes', () => {
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'one');
            vi.advanceTimersByTime(TTL - 100);
            cache.writeAttachment('k1', 'v2', 'two');
            vi.advanceTimersByTime(200);
            expect(cache.readAttachment('k1', 'v2')).toBe('two');
        });

        it('is rejected after a context change since it was first written', () => {
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'one');
            context = 'registered';
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        it('keeps the context of its first write when written again after a context change', () => {
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'one');
            context = 'registered';
            cache.writeAttachment('k1', 'v1', 'two');
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        it('survives a rewrite of the entry for the same URL, but not for a different one', () => {
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'one');
            cache.write('k1', '/c/a', { v: 2 });
            expect(cache.readAttachment('k1', 'v1')).toBe('one');
            cache.write('k1', '/c/b', { v: 3 });
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        it('travels with a carried entry, as one unit', () => {
            const source = { v: 1 };
            cache.write('k1', '/c/a', source);
            cache.writeAttachment('k1', 'v1', 'one');
            cache.carry('k1', 'k2', '/c/a?panel=open', source);
            expect(cache.readAttachment('k2', 'v1')).toBe('one');
            expect(cache.read('k2', '/c/a?panel=open')).toEqual({ v: 1 });
        });

        it('is kept per entry, and leaves with the entry that gets evicted', () => {
            cache.write('k0', '/c/a', { v: 0 });
            cache.writeAttachment('k0', 'v0', 'zero');
            cache.write('k1', '/c/b', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'one');
            for (let i = 2; i <= MAX; i++) cache.write(`k${i}`, '/c/x', { i });
            expect(cache.readAttachment('k0', 'v0')).toBeNull();
            expect(cache.read('k0', '/c/a')).toBeNull();
            expect(cache.readAttachment('k1', 'v1')).toBe('one');
        });

        it('is discarded when written with a ticket from before the cache was cleared', () => {
            cache.write('k1', '/c/a', { v: 1 });
            const before = cache.openWrite();
            cache.clear();
            cache.write('k1', '/c/a', { v: 1 });
            cache.writeAttachment('k1', 'v1', 'one', before);
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        it('is inert on the server', () => {
            cache.write('k1', '/c/a', { v: 1 });
            vi.stubGlobal('window', undefined);
            cache.writeAttachment('k1', 'v1', 'one');
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
            vi.unstubAllGlobals();
            expect(cache.readAttachment('k1', 'v1')).toBeNull();
        });

        describe('saved before its entry is written', () => {
            it('is not readable yet, and joins the entry once that is written', () => {
                cache.writeAttachment('k1', 'v1', 'early');
                expect(cache.readAttachment('k1', 'v1')).toBeNull();
                cache.write('k1', '/c/a', { v: 1 });
                expect(cache.readAttachment('k1', 'v1')).toBe('early');
            });

            it('keeps the latest save, and a null save withdraws it', () => {
                cache.writeAttachment('k1', 'v1', 'one');
                cache.writeAttachment('k1', 'v1', 'two');
                cache.write('k1', '/c/a', { v: 1 });
                expect(cache.readAttachment('k1', 'v1')).toBe('two');

                cache.writeAttachment('k2', 'v1', 'one');
                cache.writeAttachment('k2', 'v1', null);
                cache.write('k2', '/c/a', { v: 1 });
                expect(cache.readAttachment('k2', 'v1')).toBeNull();
            });

            it('only joins the entry of its own history key, and only once', () => {
                cache.writeAttachment('k1', 'v1', 'early');
                cache.write('k2', '/c/a', { v: 1 });
                expect(cache.readAttachment('k2', 'v1')).toBeNull();
                cache.write('k1', '/c/a', { v: 1 });
                cache.writeAttachment('k1', 'v1', null);
                cache.write('k1', '/c/a', { v: 2 });
                expect(cache.readAttachment('k1', 'v1')).toBeNull();
            });

            it('is discarded by a clear, also when its ticket was opened before it', () => {
                cache.writeAttachment('k1', 'v1', 'early');
                cache.clear();
                cache.write('k1', '/c/a', { v: 1 });
                expect(cache.readAttachment('k1', 'v1')).toBeNull();

                const before = cache.openWrite();
                cache.clear();
                cache.writeAttachment('k2', 'v1', 'stale', before);
                cache.write('k2', '/c/a', { v: 1 });
                expect(cache.readAttachment('k2', 'v1')).toBeNull();
            });

            it('is not applied when its ticket expired before the entry was written', () => {
                cache.writeAttachment('k1', 'v1', 'early');
                vi.advanceTimersByTime(TTL + 1);
                cache.write('k1', '/c/a', { v: 1 });
                expect(cache.readAttachment('k1', 'v1')).toBeNull();
            });

            it('is rejected when the context changed since it was saved', () => {
                cache.writeAttachment('k1', 'v1', 'early');
                context = 'registered';
                cache.write('k1', '/c/a', { v: 1 }, cache.openWrite());
                expect(cache.readAttachment('k1', 'v1')).toBeNull();
            });

            it('is kept for as many history entries as the cache holds, the oldest dropped first', () => {
                for (let i = 0; i <= MAX; i++) cache.writeAttachment(`k${i}`, 'v', `early${i}`);
                cache.write('k0', '/c/a', { v: 0 });
                cache.write(`k${MAX}`, '/c/a', { v: MAX });
                expect(cache.readAttachment('k0', 'v')).toBeNull();
                expect(cache.readAttachment(`k${MAX}`, 'v')).toBe(`early${MAX}`);
            });

            it('is not kept on the server', () => {
                vi.stubGlobal('window', undefined);
                cache.writeAttachment('k1', 'v1', 'early');
                vi.unstubAllGlobals();
                cache.write('k1', '/c/a', { v: 1 });
                expect(cache.readAttachment('k1', 'v1')).toBeNull();
            });
        });
    });
});

describe('clearHistoryCaches', () => {
    it('clears every cache and invalidates the write tickets of each', () => {
        const first = createHistoryCache({ ttlMs: TTL, maxEntries: MAX, context: () => '' });
        const second = createHistoryCache({ ttlMs: TTL, maxEntries: MAX, context: () => '' });
        const ticket = second.openWrite();
        first.write('k1', '/c', { v: 1 });
        second.write('k1', '/c', { v: 2 });
        clearHistoryCaches();
        expect(first.read('k1', '/c')).toBeNull();
        expect(second.read('k1', '/c')).toBeNull();
        second.write('k1', '/c', { v: 3 }, ticket);
        expect(second.read('k1', '/c')).toBeNull();
    });
});
