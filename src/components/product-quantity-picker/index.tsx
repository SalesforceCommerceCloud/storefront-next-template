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

// React
import { type ReactElement, useCallback, useState, useId, useEffect } from 'react';

// Components
import QuantityPicker from '@/components/quantity-picker/quantity-picker';
import { Typography } from '@/components/typography';
import { Label } from '@/components/ui/label';

// Utils
import { cn } from '@/lib/utils';
import { getQuantityRules, isValidQuantity, type ProductQuantityRules } from '@/lib/product/quantity';
import { useTranslation } from 'react-i18next';

interface ProductQuantityPickerProps {
    /** Native minimum and increment from the selected product. */
    product?: ProductQuantityRules;
    /** Current quantity value as string */
    value: string;
    /** Callback when quantity changes */
    onChange: (quantity: number) => void;
    /** Custom className for styling */
    className?: string;
    /** Stock level for displaying stock message */
    stockLevel?: number;
    /** Whether the product is out of stock */
    isOutOfStock?: boolean;
    /** Product name for inventory messages */
    productName?: string;
    /** Whether the picker is disabled */
    disabled?: boolean;
    /** Whether this is a bundle product */
    isBundle?: boolean;
    /** Maximum quantity allowed (for bonus products, etc.) */
    maxQuantity?: number;
    /**
     * Visually hide the "Quantity" label (kept for screen readers via `sr-only`) and let the picker
     * fill its container height. Used in compact layouts where the picker sits inline with the
     * Add-to-Cart button and the label would be redundant. Default false.
     */
    hideLabel?: boolean;
}

/**
 * Product-specific quantity picker wrapper
 *
 * This component wraps the base QuantityPicker with product-specific logic:
 * - No API integration (simple state management)
 * - Stock level warnings and validation
 * - Product context for error messages
 * - Optimized for product page usage
 */
export default function ProductQuantityPicker({
    value,
    onChange,
    className,
    stockLevel,
    isOutOfStock,
    productName,
    disabled = false,
    isBundle = false,
    maxQuantity,
    hideLabel = false,
    product,
}: ProductQuantityPickerProps): ReactElement {
    const [quantity, setQuantity] = useState<string>(value);
    const { t: tQuantity } = useTranslation('quantitySelector');
    const { t: tProduct } = useTranslation('product');
    const { t: tCommon } = useTranslation('common');
    const quantityId = `quantity-${useId()}`;
    const rules = getQuantityRules(product, maxQuantity);
    useEffect(() => setQuantity(value), [value]);

    // Preserve the editable input while the picker applies native minimum and step rules.
    const handleQuantityChange = useCallback(
        (stringValue: string, numberValue: number) => {
            if (numberValue >= 0) {
                onChange(numberValue);
                setQuantity(stringValue);
            }
        },
        [onChange]
    );

    // Generate inventory message based on stock status
    const getInventoryMessage = () => {
        // Priority 1: Out of stock message
        if (isOutOfStock) {
            return tProduct('outOfStock', { productName: productName || tCommon('product') });
        }

        // Priority 2: Check if stockLevel < quantity
        const currentQuantity = Number(quantity) || 0;
        if (currentQuantity > 0 && !isValidQuantity(currentQuantity, rules) && currentQuantity <= rules.max) {
            return tQuantity('invalidQuantity', {
                defaultValue: 'Choose an amount of {{min}} or more in increments of {{step}}.',
                min: rules.min,
                step: rules.step,
            });
        }
        if (stockLevel !== undefined && stockLevel > 0 && stockLevel < currentQuantity) {
            if (isBundle) {
                return tQuantity('onlyLeftForProduct', {
                    stockLevel: stockLevel.toString(),
                    productName: productName || tCommon('product'),
                });
            } else {
                return tQuantity('onlyLeft', { stockLevel: stockLevel.toString() });
            }
        }

        return null;
    };

    const inventoryMessage = getInventoryMessage();
    const inventoryMessageId = `${quantityId}-inventory-msg`;

    return (
        <div className={cn(hideLabel ? 'flex flex-col' : 'space-y-2', className)}>
            <Label
                htmlFor={quantityId}
                className={cn(
                    'text-base font-semibold leading-6 text-card-foreground',
                    // Keep the label for AT (association via htmlFor) but hide it visually in compact layouts.
                    hideLabel && 'sr-only'
                )}>
                {tQuantity('quantity')}
            </Label>
            <QuantityPicker
                id={quantityId}
                value={quantity}
                min={rules.min}
                step={rules.step}
                max={rules.max}
                onChange={handleQuantityChange}
                productName={productName}
                disabled={disabled}
                aria-describedby={inventoryMessage ? inventoryMessageId : undefined}
                // Fill the row height so it lines up with the Add-to-Cart button in the inline layout.
                className={cn(hideLabel && 'flex-1')}
            />
            {/* Inventory message.
                The live region stays mounted and empty when there is no message, so a screen
                reader observes the empty→filled transition and announces the warning when the
                requested quantity crosses the stock threshold. A region that only mounts once
                it already holds text is silent. Matches the InventoryMessage pattern.
                The id is the aria-describedby target for the picker input above. */}
            <div id={inventoryMessageId} role="status" aria-live="polite" aria-atomic="true">
                {inventoryMessage && (
                    <Typography variant="small" className="text-destructive font-medium">
                        {inventoryMessage}
                    </Typography>
                )}
            </div>
        </div>
    );
}
