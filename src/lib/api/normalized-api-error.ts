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
import { ApiError } from '@/scapi';
import { getErrorMessage } from '@/lib/utils';

/** Returns the HTTP authorization status from an API error or its cause. */
export function getHttpAuthErrorStatus(error: unknown): 401 | 403 | undefined {
    const cause = error instanceof Error && error.cause ? error.cause : error;
    if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
        return cause.status;
    }
    return undefined;
}

/**
 * Normalized error for API call failures.
 *
 * Wraps any error (ApiError, Error, unknown) into a consistent shape:
 * - `.message` — human-readable, extracted via `getErrorMessage()`
 * - `.status` — HTTP status from ApiError, or `undefined` for non-API errors
 * - `.cause` — the original error, preserved for advanced consumers (Sentry, DataDog, etc.)
 */
/** Mirrors `CONTEXT_DEGRADED_CODE`; duplicated so this client-safe module does not import a `.server` file. */
const DEGRADED_CONTEXT_CODE = 'CONTEXT_DEGRADED';

const isDegradedContextError = (error: unknown): boolean =>
    error instanceof Error && (error as { code?: unknown }).code === DEGRADED_CONTEXT_CODE;

export class NormalizedApiError extends Error {
    readonly status: number | undefined;
    /** Set when the failure is the degraded-context guard, so callers can tell it from an upstream failure. */
    readonly code: string | undefined;

    constructor(error: unknown) {
        super(getErrorMessage(error), { cause: error });
        this.name = 'NormalizedApiError';
        const degraded = isDegradedContextError(error);
        this.status = error instanceof ApiError ? error.status : degraded ? 503 : undefined;
        this.code = degraded ? DEGRADED_CONTEXT_CODE : undefined;
    }
}
