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
/**
 * Marks a response uncacheable: API responses depend on the shopper's credentials. A `Cache-Control` that already
 * forbids storing is kept. The body is passed through untouched, so event streams keep streaming.
 */
export function noStore(response: Response): Response {
    if (/\bno-store\b/i.test(response.headers.get('Cache-Control') ?? '')) return response;
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Runs the rest of the chain and removes `Set-Cookie` from whatever it answers or throws as a response. */
export async function nextWithoutSetCookie(next: () => Promise<Response>): Promise<Response> {
    let response: Response;
    try {
        response = await next();
    } catch (error) {
        // oxlint-disable-next-line @typescript-eslint/only-throw-error
        if (error instanceof Response) throw withoutSetCookie(error);
        throw error;
    }
    return withoutSetCookie(response);
}

/**
 * The response without `Set-Cookie` headers. The body is passed through untouched, so event streams keep streaming.
 * `Response.redirect()` and `fetch()` responses have immutable headers: those are rebuilt around the same body.
 */
function withoutSetCookie(response: Response): Response {
    if (!response.headers.has('Set-Cookie')) return response;
    try {
        response.headers.delete('Set-Cookie');
        return response;
    } catch {
        const headers = new Headers(response.headers);
        headers.delete('Set-Cookie');
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
}
