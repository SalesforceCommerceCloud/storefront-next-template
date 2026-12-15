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
import type { CimulateConversationStorageKeys, CimulateIdentitySnapshot } from './cimulate-conversation';
import type { CimulateStorefrontContext } from './cimulate.utils';

/** Same-document notification after context metadata has been successfully updated. */
export const CIMULATE_CONTEXT_OBSERVED_EVENT = 'cimulate:context-observed';

/** Non-secret lifecycle metadata for this deployment in this browser tab. */
export interface CimulateContextSession {
    version: 1;
    context: CimulateStorefrontContext;
    revision: number;
    conversation?: { id: string; shopperKey?: string };
    retiredConversationId?: string;
}

export function buildCimulateContextKey({ siteId, localeId, currency }: CimulateStorefrontContext): string {
    return JSON.stringify([siteId, localeId, currency]);
}

/** A shopper's subject is independent of the storefront context. */
export function buildCimulateShopperKey(identity?: CimulateIdentitySnapshot): string | undefined {
    if (!identity) return undefined;
    const subject = identity.userType === 'registered' ? identity.customerId : identity.usid;
    return isNonBlankString(subject) ? JSON.stringify([identity.userType, subject]) : undefined;
}

function metadataKey(keys: CimulateConversationStorageKeys): string {
    return `${keys.conversationIdKey}_context_session`;
}

function isNonBlankString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
    return Object.keys(value).every((key) => keys.includes(key));
}

function isContextSession(value: unknown): value is CimulateContextSession {
    if (
        !isRecord(value) ||
        !hasOnlyKeys(value, ['version', 'context', 'revision', 'conversation', 'retiredConversationId'])
    ) {
        return false;
    }
    if (value.version !== 1 || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0) return false;
    const context = value.context;
    if (
        !isRecord(context) ||
        !hasOnlyKeys(context, ['siteId', 'localeId', 'currency']) ||
        !isNonBlankString(context.siteId) ||
        !isNonBlankString(context.localeId) ||
        !isNonBlankString(context.currency)
    ) {
        return false;
    }
    if (value.conversation !== undefined) {
        const conversation = value.conversation;
        if (
            !isRecord(conversation) ||
            !hasOnlyKeys(conversation, ['id', 'shopperKey']) ||
            !isNonBlankString(conversation.id) ||
            (conversation.shopperKey !== undefined && !isNonBlankString(conversation.shopperKey))
        ) {
            return false;
        }
    }
    return value.retiredConversationId === undefined || isNonBlankString(value.retiredConversationId);
}

/** Invalid metadata is unknown; storage access failures propagate so callers can fail closed. */
export function readCimulateContextSession(keys: CimulateConversationStorageKeys): CimulateContextSession | undefined {
    if (typeof window === 'undefined') return undefined;
    const raw = window.sessionStorage.getItem(metadataKey(keys));
    if (raw === null) return undefined;
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return undefined;
    }
    return isContextSession(value) ? value : undefined;
}

function saveContextSession(keys: CimulateConversationStorageKeys, session: CimulateContextSession): void {
    // Write only our declared metadata fields, never SDK storage, credentials, or tokens.
    window.sessionStorage.setItem(metadataKey(keys), JSON.stringify(session));
}

/** Observe navigation even when the deferred widget has never been loaded or opened. */
export function observeCimulateContextSession(
    keys: CimulateConversationStorageKeys,
    context: CimulateStorefrontContext
): CimulateContextSession {
    const previous = readCimulateContextSession(keys);
    if (previous && buildCimulateContextKey(previous.context) === buildCimulateContextKey(context)) return previous;

    const retiredConversationId = previous?.conversation?.id ?? previous?.retiredConversationId;
    const next: CimulateContextSession = {
        version: 1,
        context: { siteId: context.siteId, localeId: context.localeId, currency: context.currency },
        revision: previous ? previous.revision + 1 : 0,
        ...(retiredConversationId && { retiredConversationId }),
    };
    saveContextSession(keys, next);
    window.dispatchEvent(
        new CustomEvent(CIMULATE_CONTEXT_OBSERVED_EVENT, {
            detail: { conversationIdKey: keys.conversationIdKey },
        })
    );
    return next;
}

/** Ignore callbacks belonging to a context that has since been superseded, including A → B → A. */
export function rememberCimulateContextConversation(
    keys: CimulateConversationStorageKeys,
    expectedSession: CimulateContextSession,
    conversationId: string,
    shopperKey?: string
): boolean {
    const current = readCimulateContextSession(keys);
    if (
        !current ||
        !isNonBlankString(conversationId) ||
        conversationId === current.retiredConversationId ||
        current.revision !== expectedSession.revision ||
        buildCimulateContextKey(current.context) !== buildCimulateContextKey(expectedSession.context)
    ) {
        return false;
    }
    saveContextSession(keys, {
        ...current,
        conversation: { id: conversationId, ...(isNonBlankString(shopperKey) && { shopperKey }) },
    });
    return true;
}
