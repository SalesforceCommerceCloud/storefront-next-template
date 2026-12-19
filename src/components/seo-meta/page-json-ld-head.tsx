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
import { useMatches, useRouteError } from 'react-router';
import { isJsonLdDocument, serializeJsonLdDocument, type PageSeoData } from '@/lib/seo/page-meta-tags';

// Keep script emission here so the root does not import the shared product/category component.
function renderDocument(id: string, data: unknown, nonce?: string) {
    if (!isJsonLdDocument(data)) return null;
    try {
        return (
            <script key={id} id={id} type="application/ld+json" nonce={nonce}>
                {serializeJsonLdDocument(data)}
            </script>
        );
    } catch {
        return null;
    }
}

/** Render resolved merchant documents in Layout's head, with the request's CSP nonce. */
export function PageJsonLdHead({ nonce }: { nonce?: string }) {
    const matches = useMatches();
    const error = useRouteError();
    if (error) return null;

    let pageSeo: PageSeoData | undefined;
    for (const match of [...matches].reverse()) {
        const data = match.loaderData as { pageSeo?: PageSeoData } | undefined;
        if (data?.pageSeo) {
            pageSeo = data.pageSeo;
            break;
        }
    }
    return (
        <>
            {pageSeo?.productSchema && renderDocument('product-schema', pageSeo.productSchema, nonce)}
            {pageSeo?.jsonLd.map((document) =>
                renderDocument(`page-meta-${encodeURIComponent(document.id)}`, document.data, nonce)
            )}
        </>
    );
}
