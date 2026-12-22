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
/** Default budget for optional resolved page metadata. */
export const DEFAULT_PAGE_META_TAGS_TIMEOUT_MS = 1500;
type MetadataDeadline = {
    expiresAt: number;
    controller: AbortController;
    users: number;
    timer?: ReturnType<typeof setTimeout>;
};
const deadlines = new WeakMap<object, MetadataDeadline>();

function expire(deadline: MetadataDeadline) {
    clearTimeout(deadline.timer);
    deadline.timer = undefined;
    // Abort dispatch is synchronous: transports initiate cancellation before fallback observers resume.
    if (!deadline.controller.signal.aborted)
        deadline.controller.abort(new DOMException('Metadata deadline expired', 'TimeoutError'));
}

/** Start one request-scoped enrichment budget, shared by mapped and primary calls. */
export function startPageMetaTagsDeadline(context: object, configured?: number): MetadataDeadline {
    let deadline = deadlines.get(context);
    if (!deadline) {
        deadline = {
            expiresAt: Date.now() + getPageMetaTagsTimeoutMs(configured),
            controller: new AbortController(),
            users: 0,
        };
        deadlines.set(context, deadline);
    }
    return deadline;
}

/** Remaining enrichment time; direct transport users retain the configured per-call budget. */
export function getPageMetaTagsRemainingMs(context: object, configured?: number): number {
    const deadline = deadlines.get(context);
    if (!deadline) return getPageMetaTagsTimeoutMs(configured);
    const remaining = Math.max(0, deadline.expiresAt - Date.now());
    if (remaining === 0) expire(deadline);
    return remaining;
}

/** Own the shared timer while an enrichment scope or SDK operation is active; never restart its budget. */
export function acquirePageMetaTagsDeadline(context: object, configured?: number) {
    const deadline = startPageMetaTagsDeadline(context, configured);
    deadline.users++;
    const remaining = getPageMetaTagsRemainingMs(context);
    if (!deadline.controller.signal.aborted && deadline.timer === undefined)
        deadline.timer = setTimeout(() => expire(deadline), remaining);
    let released = false;
    return {
        signal: deadline.controller.signal,
        release() {
            if (released) return;
            released = true;
            if (--deadline.users === 0) {
                clearTimeout(deadline.timer);
                deadline.timer = undefined;
            }
        },
    };
}

/** Only optional metadata transports subscribe; authentication and other commerce calls keep their own signals. */
export function getPageMetaTagsSignal(context: object): AbortSignal | undefined {
    const deadline = deadlines.get(context);
    return deadline && (deadline.users > 0 || deadline.controller.signal.aborted)
        ? deadline.controller.signal
        : undefined;
}

/** Match only the five documented Shopper SEO PMT scope operations. */
export function isPageMetaTagsRequest(url: string): boolean {
    try {
        return /^\/site\/shopper-seo\/v1\/organizations\/[^/]+\/page-meta-tags\/(home|product_detail|product_listing|content_detail|content_listing)$/.test(
            new URL(url).pathname
        );
    } catch {
        return false;
    }
}

export function getPageMetaTagsTimeoutMs(configured?: number): number {
    return typeof configured === 'number' && Number.isSafeInteger(configured) && configured > 0
        ? configured
        : DEFAULT_PAGE_META_TAGS_TIMEOUT_MS;
}
