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
import type { LoaderFunctionArgs } from 'react-router';
import { getOAuthSettings } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import { oauthError, oauthHeaders } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';

// Only same-origin code sees the fragment. Remove it before form submission and never copy it into a URL.
const SCRIPT = `(() => {
  const fragment = location.hash.slice(1);
  history.replaceState(null, '', location.pathname + location.search);
  const values = new URLSearchParams(fragment).getAll('guest_context');
  if (values.length !== 1 || !values[0]) { document.body.textContent = 'Unable to prepare sign-in.'; return; }
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = location.pathname + location.search;
  const input = document.createElement('input');
  input.type = 'hidden'; input.name = 'guest_context'; input.value = values[0];
  form.appendChild(input); document.body.appendChild(form); form.submit();
})();`;

/** Same-origin external script so the bootstrap works with the default CSP. */
export function loader({ context }: LoaderFunctionArgs): Response {
    if (!getOAuthSettings(context).enabled) return oauthError('invalid_request', 'OAuth is not enabled', 404);
    return new Response(SCRIPT, {
        headers: oauthHeaders({
            'Content-Type': 'application/javascript; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
        }),
    });
}
