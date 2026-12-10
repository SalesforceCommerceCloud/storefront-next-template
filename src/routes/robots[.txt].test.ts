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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import config from '../../config.server';
import { loader } from './robots[.txt]';

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));

const callLoader = (robots?: { allowCrawlers: boolean }) => {
    vi.mocked(getConfig).mockReturnValue({ robots } as never);
    return loader({ context: {} } as never);
};

describe('robots.txt resource route', () => {
    beforeEach(() => vi.clearAllMocks());

    it('allows crawlers by default', async () => {
        const response = callLoader();

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
        expect(response.headers.get('Cache-Control')).toBe('public, max-age=300, s-maxage=300');
        await expect(response.text()).resolves.toBe('User-agent: *\nAllow: /\n');
    });

    it('allows crawlers when allowCrawlers is true', async () => {
        await expect(callLoader({ allowCrawlers: true }).text()).resolves.toBe('User-agent: *\nAllow: /\n');
    });

    it('denies all crawlers when allowCrawlers is false', async () => {
        await expect(callLoader({ allowCrawlers: false }).text()).resolves.toBe('User-agent: *\nDisallow: /\n');
    });

    it('stays outside the site and locale URL prefix', () => {
        expect(config.app.url?.excludeRoutes).toContain('/robots.txt');
    });

    it('defaults allowCrawlers to true in the shipped config', () => {
        expect(config.app.robots?.allowCrawlers).toBe(true);
    });
});
