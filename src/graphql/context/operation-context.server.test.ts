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
/** Operation context tests: services, credential stripping and signal composition. */
import { describe, expect, test, vi } from 'vitest';
import { createOperationContext } from './operation-context.server';

const services = { tag: 'svc' };
const build = () => services;

describe('createOperationContext', () => {
    test('merges the services with a credential-free request and a signal', () => {
        const page = new AbortController();
        const request = new Request('http://localhost/p?x=1', {
            method: 'POST',
            headers: {
                Cookie: 'sid=1',
                Authorization: 'Bearer x',
                'X-Sfnext-Graphql-Executor-Secret': 'secret',
                'X-Sfnext-Graphql-Guest-Session': 'signed-usid',
                'X-Keep': 'yes',
            },
            body: 'payload',
            signal: page.signal,
        });

        const context = createOperationContext(request, build);

        expect(context.tag).toBe('svc');
        expect(context.request.url).toBe('http://localhost/p?x=1');
        expect(context.request.method).toBe('POST');
        expect(context.request.headers.get('cookie')).toBeNull();
        expect(context.request.headers.get('authorization')).toBeNull();
        expect(context.request.headers.get('x-sfnext-graphql-guest-session')).toBeNull();
        expect(context.request.headers.get('x-keep')).toBe('yes');
        expect(context.request.body).toBeNull();
        expect(context.request.signal.aborted).toBe(false);
        page.abort();
        expect(context.signal.aborted).toBe(true);
        expect(context.request.signal.aborted).toBe(true);
    });

    test('hands the signal and the original request to createServices', () => {
        const createServices = vi.fn(build);
        const request = new Request('http://localhost/', { headers: { authorization: 'Bearer abc' } });

        const context = createOperationContext(request, createServices);

        expect(createServices).toHaveBeenCalledWith({ request, signal: context.signal });
        expect(request.headers.get('authorization')).toBe('Bearer abc');
        expect(context.request.headers.get('authorization')).toBeNull();
    });

    test('aborts the signal with the page request', () => {
        const controller = new AbortController();
        const context = createOperationContext(new Request('http://localhost/', { signal: controller.signal }), build);

        controller.abort(new Error('gone'));

        expect(context.signal.aborted).toBe(true);
        expect((context.signal.reason as Error).message).toBe('gone');
    });

    test('abort ends the signal handed to the services and the stripped request', () => {
        const createServices = vi.fn(({ signal }: { signal: AbortSignal }) => ({ servicesSignal: signal }));
        const context = createOperationContext(new Request('http://localhost/'), createServices);

        expect(context.servicesSignal.aborted).toBe(false);
        context.abort(new Error('operation over'));

        expect(context.servicesSignal.aborted).toBe(true);
        expect(context.signal.aborted).toBe(true);
        expect(context.request.signal.aborted).toBe(true);
        expect((context.servicesSignal.reason as Error).message).toBe('operation over');
    });

    test('abort does not abort the incoming request', () => {
        const request = new Request('http://localhost/');

        createOperationContext(request, build).abort();

        expect(request.signal.aborted).toBe(false);
    });
});
