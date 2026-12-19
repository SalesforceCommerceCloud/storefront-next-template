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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import type { Route } from './+types/robots[.txt]';

const ALLOW_ALL = 'User-agent: *\nAllow: /\n';
const DENY_ALL = 'User-agent: *\nDisallow: /\n';

/**
 * Serve `/robots.txt` from `app.robots.allowCrawlers`.
 *
 * A bundle is promoted across Managed Runtime environments, so a static `public/robots.txt`
 * cannot differ between production and staging. Set `PUBLIC__app__robots__allowCrawlers=false`
 * on every non-production environment to return a deny-all policy there.
 *
 * To serve a richer policy (sitemap links, per-path rules), edit the bodies above. To let another
 * system own the file, delete this route and route `/robots.txt` to that system at the CDN.
 */
export function loader({ context }: Route.LoaderArgs) {
    const allowCrawlers = getConfig(context).robots?.allowCrawlers ?? true;
    return new Response(allowCrawlers ? ALLOW_ALL : DENY_ALL, {
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            // Short edge TTL so flipping the flag takes effect quickly after a deploy.
            'Cache-Control': 'public, max-age=300, s-maxage=300',
        },
    });
}
