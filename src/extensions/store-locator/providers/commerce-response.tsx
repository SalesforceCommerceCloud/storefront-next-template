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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { useEffect, useRef, type ReactElement } from 'react';
import { useStoreCommerceState, useStoreQualificationPending } from '@/extensions/store-locator/providers/context';
import { useSelectedStoreSource } from '@/extensions/store-locator/providers/store-locator';
import { reportStaleCommerceResponse } from '@/extensions/store-locator/lib/stale-response';

/** Presentation fencing only. Readiness, retry and operation recovery remain with their owners. */
export function useCommerceResponseCurrent(contextRevision: string | undefined, source?: object) {
    const state = useStoreCommerceState();
    const selectionSource = useSelectedStoreSource();
    const pending = useStoreQualificationPending(state?.wholeBasketSwitchEnabled === true);
    // A new root source predicts the identity generation that its parent commits in a layout
    // effect. Bind new loader data to that source, so the valid auth response is not stranded
    // in the previous identity's generation before the parent's layout effect runs.
    const generation = selectionSource?.generation ?? state?.generation;
    const scope = selectionSource?.scope ?? state?.identityScope;
    const captured = useRef({ source, generation, scope });
    if (captured.current.source !== source) captured.current = { source, generation, scope };
    const stale =
        !!(state?.contextRevision && contextRevision !== state.contextRevision) ||
        captured.current.generation !== state?.generation ||
        captured.current.scope !== state?.identityScope;
    useEffect(() => {
        if (stale) reportStaleCommerceResponse('loader', 'revision-mismatch');
    }, [stale, contextRevision]);
    return !pending && !stale;
}

/** Preserve route state while hiding obsolete critical and deferred commercial output. */
export function withCommerceResponse<P extends { loaderData: { contextRevision?: string } }>(
    Component: (props: P) => ReactElement,
    fallback: ReactElement
) {
    return function CommerceRoute(props: P) {
        const current = useCommerceResponseCurrent(props.loaderData.contextRevision, props.loaderData);
        return (
            <>
                <div hidden={!current} inert={!current || undefined} className={current ? 'contents' : 'hidden'}>
                    <Component {...props} />
                </div>
                {!current && fallback}
            </>
        );
    };
}
