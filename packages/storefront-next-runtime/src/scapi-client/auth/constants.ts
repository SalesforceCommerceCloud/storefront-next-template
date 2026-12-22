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

export const TOKEN_VERSION = 'v1';
export const SIGNATURE_CONTEXT = 'sfnext:usid';
export const USID_RENEWAL_WINDOW_MS = 60_000;
export const MAX_COOKIE_VALUE_LENGTH = 1_024;
export const FORM_URLENCODED_HEADER = { 'Content-Type': 'application/x-www-form-urlencoded' } as const;
export const CLIENT_CONTEXT_HINT = 'client_context';
export const CLIENT_CONTEXT_REFRESH_WINDOW_MS = 60_000;
export const CLIENT_CONTEXT_REFRESH_RETRY_BASE_MS = 1_000;
export const CLIENT_CONTEXT_REFRESH_RETRY_MAX_MS = 30_000;
