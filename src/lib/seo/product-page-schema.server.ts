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
import type { RouterContextProvider } from 'react-router';
import type { ShopperProducts } from '@/scapi';
import { getLogger } from '@/lib/logger.server';
import { deepMerge, generateProductSchema, parseJsonLdMetaTags } from '@/utils/product-schema';
import {
    collectMerchantSchemaTypes,
    suppressGeneratedSchema,
    type JsonLdDocument,
    type PageSeoData,
} from './page-meta-tags';

type Entity = Record<string, unknown>;
type ProductEntity = { node: Entity; base: string | undefined; hasContext: boolean };

function contextBase(context: unknown, base: string | undefined) {
    for (const entry of Array.isArray(context) ? context : [context]) {
        if (!entry || typeof entry !== 'object' || !('@base' in entry)) continue;
        if (entry['@base'] === null) base = undefined;
        else if (typeof entry['@base'] === 'string') base = iri(entry['@base'], base);
    }
    return base;
}

function productEntities(document: JsonLdDocument, pageUrl: string): ProductEntity[] {
    const result: ProductEntity[] = [];
    const visit = (value: unknown, base: string | undefined, hasContext: boolean) => {
        if (Array.isArray(value)) {
            value.forEach((node) => visit(node, base, hasContext));
            return;
        }
        if (!value || typeof value !== 'object') return;
        const node = value as Entity;
        hasContext = hasContext || Object.hasOwn(node, '@context');
        base = contextBase(node['@context'], base);
        const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
        if (
            types.some(
                (type) => typeof type === 'string' && type.replace(/^https?:\/\/schema\.org\//, '') === 'Product'
            )
        )
            result.push({ node, base, hasContext });
        if ('@graph' in node) visit(node['@graph'], base, hasContext);
    };
    visit(document, pageUrl, false);
    return result;
}

function iri(value: unknown, pageUrl: string | undefined): string | undefined {
    if (typeof value !== 'string') return undefined;
    try {
        return new URL(value, pageUrl).href;
    } catch {
        return value;
    }
}

/** Rank identity evidence across all candidates; a fragment ID alone cannot override a conflicting URL/SKU. */
function currentProduct(nodes: ProductEntity[], productId: string, pageUrl: string, legacy: Entity | null) {
    const matches = nodes.map(({ node, base }) => {
        if (legacy && contextBase(legacy['@context'], base) !== base) return { node, rank: -1 };
        const id = iri(node['@id'], base);
        const legacyId = iri(legacy?.['@id'], contextBase(legacy?.['@context'], pageUrl));
        // IDs identify entities independently of their URL, including non-HTTP IRIs such as URNs.
        if (id && legacyId) return { node, rank: id === legacyId ? 4 : -1 };
        const url = iri(node.url, base);
        const skus = [node.sku, node.productID].filter((value) => typeof value === 'string' && value.length > 0);
        if ((url && url.split('#')[0] !== pageUrl.split('#')[0]) || skus.some((sku) => sku !== productId))
            return { node, rank: -1 };
        if (url || skus.length) return { node, rank: 3 };
        if (id) return { node, rank: id.split('#')[0] === pageUrl.split('#')[0] ? 1 : -1 };
        return { node, rank: 0 };
    });
    const bestRank = Math.max(-1, ...matches.map(({ rank }) => rank));
    const best = matches.filter(({ rank }) => rank === bestRank);
    // Multiple equally plausible candidates stay authored; do not depend on graph ordering.
    return bestRank >= 0 && best.length === 1 && (bestRank > 0 || nodes.length === 1) ? best[0].node : undefined;
}

/**
 * Resolve the PDP's single primary Product alongside unrelated merchant entities.
 * The existing legacy parser owns accepted object overrides; arrays remain ignored.
 * Merge into the authored entity so graph contexts, IDs and references stay intact.
 */
export function resolveProductPageSchema(
    context: Readonly<RouterContextProvider>,
    pageSeo: PageSeoData,
    product: ShopperProducts.schemas['Product'],
    pageUrl: string
): PageSeoData {
    try {
        const legacy = parseJsonLdMetaTags(product.pageMetaTags);
        const documents = structuredClone(pageSeo.jsonLd);
        const entities = documents.flatMap((document) => productEntities(document.data, pageUrl));
        const selected = currentProduct(entities, product.id, pageUrl, legacy);
        if (selected) {
            // A merchant Product without an accepted higher-priority override stays verbatim.
            if (!legacy) return pageSeo;
            const generated: Entity = generateProductSchema({ ...product, pageMetaTags: [] }, pageUrl);
            // Embedded entities retain their authored/inherited context rather than gaining a new one.
            if (entities.find((entity) => entity.node === selected)?.hasContext) delete generated['@context'];
            const merged = deepMerge(deepMerge(generated, selected), legacy);
            Object.defineProperties(selected, Object.getOwnPropertyDescriptors(merged));
            return {
                ...pageSeo,
                jsonLd: documents,
                merchantSchemaTypes: collectMerchantSchemaTypes(documents.map((document) => document.data)),
            };
        }
        // Unrelated Products do not own this page's Product. Other schema suppression stays active.
        const productSchema = suppressGeneratedSchema(
            generateProductSchema(product, pageUrl),
            pageSeo.merchantSchemaTypes.filter((type) => type !== 'Product')
        );
        return productSchema ? { ...pageSeo, productSchema } : pageSeo;
    } catch (error) {
        getLogger(context).error('Error generating product schema in loader', { error });
        return pageSeo;
    }
}
