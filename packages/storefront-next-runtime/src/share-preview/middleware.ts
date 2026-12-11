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
import type { MiddlewareFunction, RouterContextProvider } from 'react-router';

export const SHARE_PREVIEW_QUERY_PARAM = 'previewContext';

export interface SharePreviewLogger {
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
}

export interface SharePreviewMiddlewareOptions {
    enabled?: boolean | ((context: Readonly<RouterContextProvider>) => boolean);
    applyPreviewContext: (context: Readonly<RouterContextProvider>, token: string) => Promise<void>;
    getLogger?: (context: Readonly<RouterContextProvider>) => SharePreviewLogger;
}

const fallbackLogger: SharePreviewLogger = {
    // oxlint-disable-next-line no-console
    info: (msg, meta) => console.info(msg, meta),
    // oxlint-disable-next-line no-console
    warn: (msg, meta) => console.warn(msg, meta),
};

export function hasPreviewContext(request: Request): boolean {
    return !!new URL(request.url).searchParams.get(SHARE_PREVIEW_QUERY_PARAM);
}

export function createSharePreviewMiddleware(options: SharePreviewMiddlewareOptions): MiddlewareFunction<Response> {
    return async ({ request, context }, next) => {
        const isEnabled = typeof options.enabled === 'function' ? options.enabled(context) : (options.enabled ?? true);
        if (!isEnabled) {
            return next();
        }

        const url = new URL(request.url);
        const token = url.searchParams.get(SHARE_PREVIEW_QUERY_PARAM);
        if (!token) {
            if (url.searchParams.has(SHARE_PREVIEW_QUERY_PARAM)) {
                url.searchParams.delete(SHARE_PREVIEW_QUERY_PARAM);
                return new Response(null, {
                    status: 302,
                    headers: { Location: url.href },
                });
            }
            return next();
        }

        const logger = options.getLogger?.(context) ?? fallbackLogger;

        try {
            await options.applyPreviewContext(context, token);
            logger.info('SharePreview: applied successfully');
        } catch (error) {
            const normalized =
                error instanceof Error ? { message: error.message, stack: error.stack } : { value: error };
            logger.warn('SharePreview: apply failed, redirecting to strip invalid token', { error: normalized });
        }

        url.searchParams.delete(SHARE_PREVIEW_QUERY_PARAM);
        return new Response(null, {
            status: 302,
            headers: { Location: url.href },
        });
    };
}
