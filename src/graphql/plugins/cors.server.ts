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
/** The Yoga CORS setup: which browser origins may read responses. */
import type { Plugin } from 'graphql-yoga';
import { BEARER_CONTEXT_HEADERS } from '@/lib/api-clients.server';
import { assertExactOrigins } from './origins.server';

/** Whether a `Vary` value already keys caches by `Origin`: a listed field name (case-insensitive) or `*`. */
const variesOnOrigin = (vary: string | null) =>
    (vary ?? '').split(',').some((field) => ['origin', '*'].includes(field.trim().toLowerCase()));

/** Caches must key CORS responses by `Origin`, listed or not. */
const varyOnOrigin: Plugin = {
    onResponse({ response }) {
        if (!variesOnOrigin(response.headers.get('vary'))) response.headers.append('vary', 'Origin');
    },
};

/**
 * Cross-origin browser access for the origins in `allowedOrigins`: exact origins (no wildcard) that may read responses.
 * Each is echoed back with `Vary: Origin`. Credentials are never allowed: cross-origin clients authenticate with a
 * bearer token. Use `policy` as Yoga's `cors` and `plugins` among its plugins. With no origins `policy` is `false`
 * (no CORS headers) and `plugins` is empty.
 *
 * @throws when `allowedOrigins` contains `*`
 */
export function createCors({ allowedOrigins }: { allowedOrigins: readonly string[] }): {
    policy:
        | false
        | ((
              request: Request
          ) => false | { origin: string[]; credentials: false; methods: string[]; allowedHeaders: string[] });
    plugins: Plugin[];
} {
    assertExactOrigins('createCors', allowedOrigins);
    if (allowedOrigins.length === 0) return { policy: false, plugins: [] };
    return {
        policy: (request) => {
            const origin = request.headers.get('origin');
            if (!origin || !allowedOrigins.includes(origin)) return false;
            return {
                origin: [origin],
                credentials: false,
                methods: ['GET', 'POST', 'OPTIONS'],
                allowedHeaders: ['content-type', 'accept', 'authorization', ...BEARER_CONTEXT_HEADERS],
            };
        },
        plugins: [varyOnOrigin],
    };
}
