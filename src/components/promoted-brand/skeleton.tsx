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
import { useTranslation } from 'react-i18next';
import { Skeleton } from '@/components/ui/skeleton';

export default function PromotedBrandSkeleton() {
    const { t } = useTranslation('home');
    return (
        <div
            role="status"
            aria-label={t('promotedBrand.loadingLabel')}
            className="col-span-full mb-2 overflow-hidden rounded-ui border-ui border-border animate-pulse [--ui-border-width:1px] [--ui-radius:1rem]">
            <div className="flex flex-col lg:flex-row">
                {/* Creative image placeholder */}
                <Skeleton className="aspect-[41/26] [--ui-radius:0px] lg:w-[45%] lg:shrink-0" />
                {/* Product row placeholder */}
                <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex flex-col gap-1">
                            <Skeleton className="h-6 w-32" />
                            <Skeleton className="h-4 w-20" />
                        </div>
                        <Skeleton className="h-4 w-16" />
                    </div>
                    <div className="flex gap-2">
                        {Array.from({ length: 4 }, (_, i) => (
                            <div key={i} className="w-40 shrink-0">
                                <Skeleton className="aspect-square w-full" />
                                <Skeleton className="mt-2 h-3 w-3/4" />
                                <Skeleton className="mt-1 h-4 w-16" />
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
