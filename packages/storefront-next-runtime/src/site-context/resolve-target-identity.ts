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
import type { Url } from '../config/types';
import type { DetectionConfig, Locale, Site } from './types';
import { extractPrefixParamValues } from './build-url';
import { resolveSiteDetectionConfig, resolveLocaleDetectionConfig } from './configs';
import { getSiteFromIdOrAlias } from './site-detection';
import { getLocaleFromIdOrAlias } from './locale-detection';

/** Semantic URL, catalog and current-context inputs for pure destination identity selection. */
export type ResolveTargetIdentityInput = {
    /** Application-relative pathname without a deployment basename. */
    pathname: string;
    /** Destination query string, optionally starting with `?`; a fragment is ignored. */
    search: string;
    urlConfig?: Url;
    sites: Site[];
    siteAliasMap?: Record<string, string>;
    localeAliasMap?: Record<string, string>;
    siteDetectionConfig?: DetectionConfig;
    localeDetectionConfig?: DetectionConfig;
    /** Resolved request identity used only when the destination supplies no valid override. */
    current: { site: Site; locale: Pick<Locale, 'id'> };
};

/** Read only identity keys declared by both URL configuration and detection configuration. */
function extractConfiguredQueryIdentity(
    { search, urlConfig }: ResolveTargetIdentityInput,
    siteDetection: Required<DetectionConfig>,
    localeDetection: Required<DetectionConfig>
): Record<string, string> {
    const identity: Record<string, string> = {};
    const query = new URLSearchParams(search.split('#', 1)[0]);
    for (const [key, value] of new URLSearchParams(urlConfig?.search)) {
        if (
            (value === ':siteId' && key === siteDetection.lookupQuerystring) ||
            (value === ':localeId' && key === localeDetection.lookupQuerystring)
        ) {
            const reference = query.get(key);
            if (reference) identity[value.slice(1)] = reference;
        }
    }
    return identity;
}

/** Recognize known pathname identity independently of the winning destination identity. */
function hasConfiguredPathPrefix(explicit: Record<string, string>, selectedSite: Site, sites: Site[]): boolean {
    const pathnameSite = getSiteFromIdOrAlias(explicit.siteId ?? null, sites);
    const validSite = !explicit.siteId || Boolean(pathnameSite);
    const sitesForLocalePrefix = explicit.siteId ? [pathnameSite, selectedSite] : [selectedSite, ...sites];
    const validLocale =
        !explicit.localeId ||
        sitesForLocalePrefix.some((site) => site && getLocaleFromIdOrAlias(explicit.localeId, site.supportedLocales));
    // Full prefixes accept the source or selected site's locale; locale-only prefixes accept
    // any configured site's locale. Unknown segments remain part of the application path.
    return Boolean(validSite && validLocale && (explicit.siteId || explicit.localeId));
}

/**
 * Select destination identity in configured detection order, returning overrides only.
 * Only pathname and allowlisted query identity participate; cookies/headers are represented by
 * `current`. Path-prefix recognition is independent of the winning identity, so a valid source
 * prefix remains recognized when query-first detection selects another site with different locales.
 * Alias maps supplement catalog aliases. This pure helper does not validate redirect safety,
 * remove deployment basenames, or build URLs.
 */
export function resolveTargetIdentity(input: ResolveTargetIdentityInput): {
    params: Record<string, string>;
    hasExplicitPrefix: boolean;
} {
    const { pathname, urlConfig, current, siteAliasMap, localeAliasMap } = input;
    const withAliases = (site: Site): Site => ({
        ...site,
        alias: siteAliasMap?.[site.id] ?? site.alias,
        supportedLocales: site.supportedLocales.map((locale) => ({
            ...locale,
            alias: localeAliasMap?.[locale.id] ?? locale.alias,
        })),
    });
    const sites = input.sites.map(withAliases);
    const currentSite = sites.find((site) => site.id === current.site.id) ?? withAliases(current.site);
    const explicit = extractPrefixParamValues({ pathname, prefix: urlConfig?.prefix ?? '' });
    const siteDetection = resolveSiteDetectionConfig(input.siteDetectionConfig);
    const localeDetection = resolveLocaleDetectionConfig(input.localeDetectionConfig);
    const sources: Record<string, Record<string, string>> = {
        path: explicit,
        querystring: extractConfiguredQueryIdentity(input, siteDetection, localeDetection),
    };
    const siteCandidates = siteDetection.order.map((method) => {
        const reference = sources[method]?.siteId;
        const site = getSiteFromIdOrAlias(reference ?? null, sites);
        return { method, reference, site };
    });
    const siteForPrefix =
        siteCandidates.find((candidate) => candidate.reference && candidate.site)?.site ?? currentSite;
    const hasExplicitPrefix = hasConfiguredPathPrefix(explicit, siteForPrefix, sites);
    if (!hasExplicitPrefix) sources.path = {};
    const destinationSite = siteCandidates.find(
        (candidate) => candidate.reference && candidate.site && (candidate.method !== 'path' || hasExplicitPrefix)
    );
    const selectedSite = destinationSite?.site ?? currentSite;
    const destinationLocale = localeDetection.order
        .map((method) => sources[method]?.localeId)
        .find((reference) => reference && getLocaleFromIdOrAlias(reference, selectedSite.supportedLocales));
    const params: Record<string, string> = {};
    if (destinationSite?.reference) params.siteId = destinationSite.reference;
    if (destinationLocale) {
        params.localeId = destinationLocale;
    } else if (destinationSite?.reference) {
        const fallbackLocale =
            selectedSite.supportedLocales.find((locale) => locale.id === current.locale.id)?.id ??
            selectedSite.defaultLocale;
        params.localeId = localeAliasMap?.[fallbackLocale] ?? fallbackLocale;
    }
    return { hasExplicitPrefix, params };
}
