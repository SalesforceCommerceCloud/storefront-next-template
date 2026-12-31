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
import type { RouterContextProvider } from 'react-router';
import type { AppConfig } from '@/types/config';
import { getAppOrigin } from '@/lib/origin';
import { getLogger } from '@/lib/logger.server';
import { fetchCimdClient } from '@/extensions/graphql-transport-http/lib/oauth/cimd.server';

export interface OAuthClient {
    clientId: string;
    name: string;
    redirectUris: string[];
    kind: 'app' | 'agent';
    /** Whether `http` loopback redirect URIs are allowed (desktop/CLI clients). Always on for agents. */
    allowLoopback?: boolean;
}

export interface OAuthSettings {
    enabled: boolean;
    guestAttemptTtlSeconds?: number;
    fallbackCodeTtlSeconds: number;
    clients: OAuthClient[];
    cimd: { enabled: boolean; allowedHosts: string[] };
    /** Private-use schemes must equal one of these or start with one followed by a dot. */
    schemePrefixes: string[];
}

const DEFAULT_CIMD_HOSTS = ['chatgpt.com', 'claude.ai'];

const DEFAULT_FALLBACK_TTL_SECONDS = 60;
const MAX_FALLBACK_TTL_SECONDS = 300;
const DEFAULT_GUEST_ATTEMPT_TTL_SECONDS = 600;
const MAX_GUEST_ATTEMPT_TTL_SECONDS = 900;

const LOOPBACK_HOSTNAMES = ['127.0.0.1', '[::1]', 'localhost'];

/** `shop.example.com` becomes `com.example.shop` (RFC 8252 §7.1: a reversed domain the operator controls). */
export function reverseHost(origin: string): string | undefined {
    try {
        const { hostname } = new URL(origin);
        if (!hostname.includes('.') || /^[\d.]+$/.test(hostname) || hostname.includes(':')) return undefined;
        return hostname.toLowerCase().split('.').reverse().join('.');
    } catch {
        return undefined;
    }
}

/**
 * Whether a redirect URI is one the registry accepts at all: absolute, no fragment, no credentials, and
 * - `https`, or
 * - `http` on a loopback host, only when `allowLoopback` (RFC 8252 §7.3), or
 * - a private-use scheme that equals one of `schemePrefixes` or extends one with `.` (RFC 8252 §7.1), so
 *   `com.example.shop.app` passes for the prefix `com.example.shop` and `com.anonymous.app` does not.
 */
export function isAcceptableRedirectUri(
    value: string,
    { schemePrefixes = [], allowLoopback = false }: { schemePrefixes?: readonly string[]; allowLoopback?: boolean } = {}
): boolean {
    let url: URL;
    try {
        url = new URL(value.replace(CALLBACK_PLACEHOLDER, 'placeholder'));
    } catch {
        return false;
    }
    if (url.hash || url.username || url.password || value.includes('#')) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol === 'http:') return allowLoopback && LOOPBACK_HOSTNAMES.includes(url.hostname);
    const scheme = url.protocol.slice(0, -1);
    if (value.slice(0, value.indexOf(':')) !== scheme) return false;
    // Only a positive Vite development signal enables the explicitly registered sample scheme.
    if (scheme === 'sfcc') return import.meta.env?.SFNEXT_DEV_SERVER === true && schemePrefixes.includes('sfcc');
    return schemePrefixes.some(
        (prefix) => prefix.includes('.') && (scheme === prefix || scheme.startsWith(`${prefix}.`))
    );
}

/** Configured prefixes, else the reversed storefront host. Empty (no custom schemes) when neither is available. */
function resolveSchemePrefixes(configured: string[] | undefined, context: Readonly<RouterContextProvider>): string[] {
    const explicit = (configured ?? []).map((prefix) => prefix.trim().toLowerCase()).filter(Boolean);
    if (explicit.length > 0) return explicit;
    try {
        const derived = reverseHost(getAppOrigin(context));
        return derived ? [derived] : [];
    } catch {
        return [];
    }
}

/** Reads `security.oauth`. Disabled when unset, unreadable, or when no client is registered. */
export function getOAuthSettings(context: Readonly<RouterContextProvider>): OAuthSettings {
    const disabled: OAuthSettings = {
        enabled: false,
        guestAttemptTtlSeconds: DEFAULT_GUEST_ATTEMPT_TTL_SECONDS,
        fallbackCodeTtlSeconds: DEFAULT_FALLBACK_TTL_SECONDS,
        clients: [],
        cimd: { enabled: false, allowedHosts: [] },
        schemePrefixes: [],
    };
    let configured: NonNullable<AppConfig['security']>['oauth'];
    try {
        configured = getConfig<AppConfig>(context).security?.oauth;
    } catch {
        return disabled;
    }
    if (!configured?.enabled) return disabled;
    const schemePrefixes = resolveSchemePrefixes(configured.schemePrefixes, context);
    const clients = (configured.clients ?? [])
        .filter((client) => client.clientId && client.redirectUris?.length)
        .map((client) => {
            const kind = client.kind ?? 'app';
            const allowLoopback = kind === 'agent' || client.allowLoopback === true;
            const redirectUris = client.redirectUris.filter((uri) =>
                isAcceptableRedirectUri(uri, { schemePrefixes, allowLoopback })
            );
            if (redirectUris.length !== client.redirectUris.length) {
                getLogger(context).warn(
                    'OAuth: configured redirect URI rejected; check the callback scheme and allowed prefixes',
                    {
                        clientId: client.clientId,
                    }
                );
            }
            return {
                clientId: client.clientId,
                name: client.name || client.clientId,
                redirectUris,
                kind,
                allowLoopback,
            };
        })
        .filter((client) => client.redirectUris.length > 0);
    const ttl = configured.fallbackCodeTtlSeconds;
    const cimd = {
        enabled: configured.cimd?.enabled === true,
        allowedHosts: (configured.cimd?.allowedHosts ?? DEFAULT_CIMD_HOSTS).map((host) => host.toLowerCase()),
    };
    return {
        // With CIMD on, agents need no registry entry.
        enabled: clients.length > 0 || cimd.enabled,
        cimd,
        guestAttemptTtlSeconds:
            typeof configured.guestAttemptTtlSeconds === 'number' && configured.guestAttemptTtlSeconds > 0
                ? Math.min(Math.floor(configured.guestAttemptTtlSeconds), MAX_GUEST_ATTEMPT_TTL_SECONDS)
                : DEFAULT_GUEST_ATTEMPT_TTL_SECONDS,
        schemePrefixes,
        fallbackCodeTtlSeconds:
            typeof ttl === 'number' && ttl > 0
                ? Math.min(Math.floor(ttl), MAX_FALLBACK_TTL_SECONDS)
                : DEFAULT_FALLBACK_TTL_SECONDS,
        clients,
    };
}

export const findClient = (clients: readonly OAuthClient[], clientId: string): OAuthClient | undefined =>
    clients.find((client) => client.clientId === clientId);

/**
 * The client a `client_id` names: a registered one, or, with CIMD on, the one its metadata document describes.
 * Registered clients win, so a document can never shadow a registry entry.
 */
export async function resolveClient(settings: OAuthSettings, clientId: string): Promise<OAuthClient | undefined> {
    const registered = findClient(settings.clients, clientId);
    if (registered || !settings.cimd.enabled) return registered;
    const document = await fetchCimdClient(clientId, settings.cimd.allowedHosts);
    if (!document) return undefined;
    const redirectUris = document.redirectUris.filter((uri) =>
        isAcceptableRedirectUri(uri, { schemePrefixes: settings.schemePrefixes, allowLoopback: true })
    );
    return redirectUris.length > 0 ? { ...document, redirectUris, kind: 'agent', allowLoopback: true } : undefined;
}

const CALLBACK_PLACEHOLDER = '{callback_id}';
const CALLBACK_SEGMENT = '[A-Za-z0-9_-]{1,128}';

/**
 * Whether a redirect URI is one the client registered. Exact string match, with two carefully bounded exceptions:
 * - an `app` client that registered an `http` loopback URI accepts any port there (RFC 8252 §7.3: a native app picks a
 *   free port at run time); scheme, host, path and query still match exactly;
 * - an `agent` client may register one `{callback_id}` as a whole path segment (`https://chatgpt.com/connector/oauth/{callback_id}`,
 *   where the connector's callback id varies per connection); it matches one segment of `[A-Za-z0-9_-]`, never a
 *   slash, and only on `https`.
 * No prefix, case folding, trailing-slash or other wildcard tolerance.
 */
export function isRegisteredRedirectUri(client: OAuthClient, redirectUri: string): boolean {
    if (client.redirectUris.includes(redirectUri)) return true;
    let candidate: URL;
    try {
        candidate = new URL(redirectUri);
    } catch {
        return false;
    }
    if (candidate.hash || candidate.username || candidate.password) return false;
    return client.redirectUris.some((registered) => {
        if (client.kind === 'app') return matchesLoopback(registered, candidate, redirectUri);
        return matchesCallbackPlaceholder(registered, candidate);
    });
}

function matchesLoopback(registered: string, candidate: URL, raw: string): boolean {
    let base: URL;
    try {
        base = new URL(registered);
    } catch {
        return false;
    }
    if (base.protocol !== 'http:' || candidate.protocol !== 'http:') return false;
    if (!LOOPBACK_HOSTNAMES.includes(base.hostname) || base.port) return false;
    if (candidate.hostname !== base.hostname) return false;
    // The raw URI must not smuggle anything the parsed one hides (backslashes, tabs).
    if (/[\\\s]/.test(raw)) return false;
    return candidate.pathname === base.pathname && candidate.search === base.search;
}

function matchesCallbackPlaceholder(registered: string, candidate: URL): boolean {
    if (!registered.includes(CALLBACK_PLACEHOLDER) || candidate.protocol !== 'https:') return false;
    const [before, after, ...rest] = registered.split(CALLBACK_PLACEHOLDER);
    if (
        rest.length > 0 ||
        !before.endsWith('/') ||
        (after !== '' && !after.startsWith('/') && !after.startsWith('?'))
    ) {
        return false;
    }
    const escape = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^${escape(before)}${CALLBACK_SEGMENT}${escape(after)}$`).test(candidate.toString());
}
