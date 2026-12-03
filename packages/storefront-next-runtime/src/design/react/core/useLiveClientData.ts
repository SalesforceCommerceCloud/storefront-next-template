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
import { useMemo } from 'react';
import type { ShopperExperience } from '@/scapi-client';
import { collectClientComponentData } from '../../registry';
import { useRegistry } from './PageDesignerProvider';
import { useDesignContext } from './DesignContext';
import { useDesignCapabilities } from './useDesignCapabilities';

// Collects client-loader component data for the live page's target region.
// Called unconditionally at the top level of `Region` (like `useDesignContext`)
// so the hook count stays stable across component/page modes — the caller merges
// the result onto the resolved page's own component data.
export function useLiveClientData({ regionId, isRoot }: { regionId: string; isRoot: boolean }): {
    page: ShopperExperience.schemas['Page'] | null;
    data: Record<string, Promise<unknown>> | null;
} {
    const registry = useRegistry();
    const designContext = useDesignContext();
    const designCapabilities = useDesignCapabilities();

    const page =
        designCapabilities.liveCanvas === 'supported' && isRoot
            ? (designContext?.pageDesignerConfig?.page ?? null)
            : null;
    const locale = designContext?.pageDesignerConfig?.locale;

    const data = useMemo(() => {
        if (!page || !registry) return undefined;

        const region = page.regions?.find((r) => r.id === regionId);
        if (!region) return undefined;

        const componentData: Record<string, Promise<unknown>> = {};

        collectClientComponentData({ registry, locale }, [region], componentData);

        return componentData;
    }, [page, regionId, locale, registry]);

    return useMemo(
        () => ({
            page,
            data: data ?? null,
        }),
        [data, page]
    );
}
