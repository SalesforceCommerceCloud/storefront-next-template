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
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Caller supplies already-formatted authoritative amounts and the appropriate total label. */
export default function CheckoutSummaryLine({
    label,
    amount,
    total = false,
}: {
    label: ReactNode;
    amount: ReactNode;
    total?: boolean;
}) {
    return (
        <>
            <dt className={cn(total && 'font-bold')}>{label}</dt>
            <dd className={cn('justify-self-end', total && 'font-bold')}>{amount}</dd>
        </>
    );
}
