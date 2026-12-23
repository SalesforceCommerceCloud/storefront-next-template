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
 * The header names are the wire contract between two separately deployed projects: renaming one on a single side
 * breaks the executor request without a build error.
 */
import { describe, expect, test } from 'vitest';
import { EXECUTOR_GUEST_SESSION_HEADER } from './headers.server';

describe('executor headers', () => {
    test('carry a client-context-token guest session in x-sfnext-graphql-guest-session', () => {
        expect(EXECUTOR_GUEST_SESSION_HEADER).toBe('x-sfnext-graphql-guest-session');
    });
});
