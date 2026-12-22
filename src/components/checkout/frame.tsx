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
import type { PropsWithChildren } from 'react';

/** Passive checkout layout; controllers own all data, actions and feature enrollment. */
export function CheckoutColumns({ children }: PropsWithChildren) {
    return <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">{children}</div>;
}

export function CheckoutMain({ children }: PropsWithChildren) {
    return (
        <div className="space-y-6 md:order-2 lg:order-1 lg:col-span-2 [&_[data-slot=card-header].border-b]:pb-4">
            {children}
        </div>
    );
}

export function CheckoutSidebar({ children }: PropsWithChildren) {
    return (
        <div
            className="hidden md:block md:order-1 lg:order-2 lg:col-span-1"
            data-testid="checkout-order-summary-sidebar">
            {children}
        </div>
    );
}

export function CheckoutActions({ children }: PropsWithChildren) {
    return (
        <div className="flex flex-col items-end gap-4 w-full md:order-3 lg:order-3 lg:col-start-1 lg:col-span-2 lg:-mt-4">
            {children}
        </div>
    );
}
