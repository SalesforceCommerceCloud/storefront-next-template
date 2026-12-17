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
import { Suspense, use, type ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Await } from 'react-router';
import { isSettledLoaderData, peekResolved, resolvedPromise, settleLoaderData } from './settle';

afterEach(cleanup);

describe('resolvedPromise', () => {
    it('is a promise that React use() and React Router <Await> read synchronously', async () => {
        const promise = resolvedPromise({ x: 1 }) as Promise<{ x: number }> & Record<string, unknown>;
        expect(promise).toBeInstanceOf(Promise);
        expect(promise.status).toBe('fulfilled');
        expect(promise.value).toEqual({ x: 1 });
        expect(promise._tracked).toBe(true);
        expect(promise._data).toEqual({ x: 1 });
        await expect(promise).resolves.toEqual({ x: 1 });
    });

    it('stays redefinable, so a router that tracks promises itself cannot throw on it', () => {
        const promise = resolvedPromise(1);
        for (const field of ['status', 'value', '_tracked', '_data']) {
            expect(() => Object.defineProperty(promise, field, { value: 1, configurable: true })).not.toThrow();
        }
    });

    // The fields are only a contract with React / React Router: render through the real consumers, so an upgrade
    // that stops honoring them fails here instead of showing skeletons on Back.
    const renderInSuspense = (child: ReactNode) => render(<Suspense fallback={<p>loading</p>}>{child}</Suspense>);

    it('renders through <Await> in the first frame, without showing the fallback', () => {
        renderInSuspense(<Await resolve={resolvedPromise('ready')}>{(value) => <p>{value}</p>}</Await>);
        expect(screen.getByText('ready')).toBeTruthy();
        expect(screen.queryByText('loading')).toBeNull();
    });

    it('renders through use() in the first frame, without showing the fallback', () => {
        const promise = resolvedPromise('ready');
        const Reader = () => <p>{use(promise)}</p>;
        renderInSuspense(<Reader />);
        expect(screen.getByText('ready')).toBeTruthy();
        expect(screen.queryByText('loading')).toBeNull();
    });
});

describe('peekResolved', () => {
    it('returns the value of a resolved promise without waiting', () => {
        expect(peekResolved(resolvedPromise({ a: 1 }))).toEqual({ value: { a: 1 } });
    });

    it('returns a falsy value wrapped, so it differs from "not settled"', () => {
        expect(peekResolved(resolvedPromise(0))).toEqual({ value: 0 });
    });

    it('returns undefined for a pending or foreign promise', () => {
        expect(peekResolved(new Promise<number>(() => {}))).toBeUndefined();
        expect(peekResolved(Promise.resolve(1))).toBeUndefined();
    });
});

describe('settleLoaderData', () => {
    const input = () => ({ plain: 'GBP', nothing: undefined, a: Promise.resolve({ n: 1 }), b: Promise.resolve([2]) });

    it('replaces every promise with a pre-resolved one and keeps plain fields', async () => {
        const settled = await settleLoaderData(input());
        const a = settled?.a as unknown as Record<string, unknown>;
        expect(a.status).toBe('fulfilled');
        expect(a.value).toEqual({ n: 1 });
        await expect(settled?.b).resolves.toEqual([2]);
        expect(settled?.plain).toBe('GBP');
        expect(settled?.nothing).toBeUndefined();
    });

    it('marks its output as settled, and only that', async () => {
        const original = input();
        const settled = await settleLoaderData(original);
        expect(isSettledLoaderData(settled as object)).toBe(true);
        expect(isSettledLoaderData(original)).toBe(false);
    });

    it('does not mutate the input', async () => {
        const original = input();
        const promise = original.a;
        await settleLoaderData(original);
        expect(original.a).toBe(promise);
        expect((original.a as unknown as Record<string, unknown>).status).toBeUndefined();
    });

    it('returns null when a promise rejects, so incomplete data is never cached', async () => {
        const rejected = Promise.reject(new Error('boom'));
        rejected.catch(() => undefined);
        expect(await settleLoaderData({ ...input(), rejected })).toBeNull();
    });

    it('lets the caller reshape the copy using the resolved values, before it is sealed', async () => {
        const settled = await settleLoaderData(input(), (copy, resolved) => {
            copy.sum = (resolved.b as number[])[0] + (resolved.a as { n: number }).n;
        });
        expect((settled as Record<string, unknown>).sum).toBe(3);
        expect(isSettledLoaderData(settled as object)).toBe(true);
    });

    it('returns null when the reshaping throws', async () => {
        expect(
            await settleLoaderData(input(), () => {
                throw new Error('bad shape');
            })
        ).toBeNull();
    });
});
