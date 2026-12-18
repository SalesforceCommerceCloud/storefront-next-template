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
 * The `extensions.code` values of faults: failures the client cannot fix, because the BFF or the backend behind it is
 * at fault, not the request. Operation logging and tracing treat an operation that ends with one of them as failed (a
 * warning, an error span); every other code of a `GraphQLError` is the client's to fix. Modules that raise such an
 * error take the code from here, so a new one is listed at the place where it is introduced.
 */
import type { ScapiErrorCode } from '@/graphql/scapi/types';

export const FAULT_CODES = {
    /** The operation ran past its deadline (`createOperationDeadline`). */
    DEADLINE_EXCEEDED: 'DEADLINE_EXCEEDED',
    /** The operation made more upstream calls than its limit allows (`createUpstreamCallLimit`). */
    TOO_MANY_UPSTREAM_CALLS: 'TOO_MANY_UPSTREAM_CALLS',
    /** The code Yoga gives an unexpected failure it masks. */
    INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
    /** A field of the schema has no resolver yet. The runtime's schema builder raises it with this literal code. */
    NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
    /** SCAPI throttled the storefront (HTTP 429): the shopper cannot fix that. */
    RATE_LIMITED: 'RATE_LIMITED' satisfies ScapiErrorCode,
    /** The password change went through, but signing the shopper in again failed: SLAS, not the shopper, is at fault. */
    PASSWORD_UPDATED_LOGIN_FAILED: 'PASSWORD_UPDATED_LOGIN_FAILED',
    /** The basket was transferred, but repricing it failed upstream (`transferBasket`): SCAPI, not the shopper, is at fault. */
    BASKET_QUALIFICATION_UNAVAILABLE: 'BASKET_QUALIFICATION_UNAVAILABLE',
} as const;

const FAULT_CODE_VALUES: ReadonlySet<string> = new Set(Object.values(FAULT_CODES));

/** Whether a failure with this `extensions.code` is a fault. */
export function isFaultCode(code: string): boolean {
    return FAULT_CODE_VALUES.has(code);
}
