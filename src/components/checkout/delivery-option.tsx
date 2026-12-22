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

interface CheckoutDeliveryOptionProps {
    controlId: string;
    name: string;
    description?: ReactNode;
    /** A labeled native or design-system radio; the caller owns its value and selection. */
    control: ReactNode;
    /** Already-formatted authoritative fee, optionally including caller-owned promotion presentation. */
    price: ReactNode;
}

/** Passive delivery card shared by checkout controllers, without shipping-method or basket inference. */
export default function CheckoutDeliveryOption({
    controlId,
    name,
    description,
    control,
    price,
}: CheckoutDeliveryOptionProps) {
    return (
        <label
            htmlFor={controlId}
            className="group flex cursor-pointer flex-col gap-1 rounded-ui border border-border-subtle p-4 transition-all duration-200 has-[[data-state=checked]]:border-foreground has-[:checked]:border-foreground">
            {description && <span className="sr-only">{name}</span>}
            <div className="flex items-center gap-2">
                {control}
                <span className="flex flex-1 items-center gap-2">
                    <span className="flex-1 text-sm font-medium leading-none">{description || name}</span>
                    {!description && <span className="sr-only"> —</span>}
                    <span className="flex shrink-0 items-center gap-1.5">{price}</span>
                </span>
            </div>
            {description && (
                <span className="pl-6 text-sm text-foreground" aria-hidden>
                    {name}
                </span>
            )}
        </label>
    );
}
