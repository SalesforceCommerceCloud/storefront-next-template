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
import { afterEach, describe, expect, it } from 'vitest';
import { createCookieContext } from './cookie-context';

const set = (cookie: string) => {
    document.cookie = `${cookie}; path=/`;
};
const clear = (name: string) => {
    document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
};

describe('createCookieContext', () => {
    afterEach(() => ['auth_site', 'auth', 'currency_x', 'basket_site', 'other.a', 'otherxa'].forEach(clear));

    it('snapshots the cookies whose names start with one of the prefixes, in document order', () => {
        set('auth_site=guest');
        set('currency_x=GBP');
        set('basket_site=3');
        expect(createCookieContext(['auth', 'currency'])()).toBe('auth_site=guest|currency_x=GBP');
    });

    it('changes when a listed cookie is added, changed or removed, and not for other cookies', () => {
        const read = createCookieContext(['auth']);
        const initial = read();
        set('basket_site=1');
        expect(read()).toBe(initial);
        set('auth_site=guest');
        const guest = read();
        expect(guest).not.toBe(initial);
        set('auth_site=registered');
        expect(read()).not.toBe(guest);
        clear('auth_site');
        expect(read()).toBe(initial);
    });

    it('matches names exactly at the start (a longer name that merely contains the prefix is not a match)', () => {
        set('xauth=1');
        expect(createCookieContext(['auth'])()).toBe('');
        clear('xauth');
    });

    it('escapes regular-expression characters in the prefixes', () => {
        set('other.a=1');
        set('otherxa=2');
        expect(createCookieContext(['other.a'])()).toBe('other.a=1');
    });

    it('is empty without prefixes', () => {
        set('auth=1');
        expect(createCookieContext([])()).toBe('');
    });
});
