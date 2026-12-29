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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchScapiRaw, type ScapiConfig } from './scapi-fetch';

describe('fetchScapiRaw', () => {
    const scapi: ScapiConfig = {
        orgId: 'f_ecom_zzzz_s01',
        shortCode: 'abcd1234',
        baseUrl: 'https://abcd1234.api.commercecloud.salesforce.com',
        slasClientId: 'client-abc',
    };

    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        fetchMock = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('constructs URL from baseUrl + path', async () => {
        await fetchScapiRaw(scapi, '/product/shopper-products/v1/organizations/org/products');

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe(
            'https://abcd1234.api.commercecloud.salesforce.com/product/shopper-products/v1/organizations/org/products'
        );
    });

    it('keeps the URL well-formed for a leading-slash path', async () => {
        await fetchScapiRaw(scapi, '/foo/bar');
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://abcd1234.api.commercecloud.salesforce.com/foo/bar');
    });

    it('normalizes a path that is missing a leading slash', async () => {
        await fetchScapiRaw(scapi, 'foo/bar');
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://abcd1234.api.commercecloud.salesforce.com/foo/bar');
    });

    it('defaults method to GET when none is provided', async () => {
        await fetchScapiRaw(scapi, '/foo');
        const [, init] = fetchMock.mock.calls[0];
        expect(init.method).toBe('GET');
    });

    it('passes the requested method through', async () => {
        await fetchScapiRaw(scapi, '/foo', { method: 'POST' });
        const [, init] = fetchMock.mock.calls[0];
        expect(init.method).toBe('POST');
    });

    it("always sets the host header to baseUrl's host", async () => {
        await fetchScapiRaw(scapi, '/foo');
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers.host).toBe('abcd1234.api.commercecloud.salesforce.com');
    });

    it('attaches Authorization header when accessToken is provided', async () => {
        await fetchScapiRaw(scapi, '/foo', { accessToken: 'tok-123' });
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers.Authorization).toBe('Bearer tok-123');
    });

    it('omits Authorization header when accessToken is null', async () => {
        await fetchScapiRaw(scapi, '/foo', { accessToken: null });
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers.Authorization).toBeUndefined();
    });

    it('omits Authorization header when accessToken is missing', async () => {
        await fetchScapiRaw(scapi, '/foo');
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers.Authorization).toBeUndefined();
    });

    it('forwards caller-provided headers', async () => {
        await fetchScapiRaw(scapi, '/foo', {
            headers: { 'content-type': 'application/json', 'x-correlation-id': 'cid-1' },
        });
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers['content-type']).toBe('application/json');
        expect(init.headers['x-correlation-id']).toBe('cid-1');
    });

    it("overwrites caller-provided host header with baseUrl's host", async () => {
        await fetchScapiRaw(scapi, '/foo', { headers: { host: 'evil.example.com' } });
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers.host).toBe('abcd1234.api.commercecloud.salesforce.com');
    });

    it('passes body through to fetch', async () => {
        const body = JSON.stringify({ hello: 'world' });
        await fetchScapiRaw(scapi, '/foo', { method: 'POST', body });
        const [, init] = fetchMock.mock.calls[0];
        expect(init.body).toBe(body);
    });

    it('passes the signal through to fetch', async () => {
        const controller = new AbortController();
        await fetchScapiRaw(scapi, '/foo', { signal: controller.signal });
        const [, init] = fetchMock.mock.calls[0];
        expect(init.signal).toBe(controller.signal);
    });

    it('returns the Response from the underlying fetch', async () => {
        const expected = new Response('payload', { status: 201 });
        fetchMock.mockResolvedValue(expected);
        const result = await fetchScapiRaw(scapi, '/foo');
        expect(result).toBe(expected);
    });
});
