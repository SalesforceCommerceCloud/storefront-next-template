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
import { type ReactElement, useCallback } from 'react';

// Hooks
import { useQuantityPicker } from '@/hooks/use-quantity-picker';

// Utils
import { cn } from '@/lib/utils';
import { getNextQuantity } from '@/lib/product/quantity';
import { MAX_LINE_QUANTITY } from '@/lib/product/quantity-limit';
import { useTranslation } from 'react-i18next';

// Constants

interface QuantityPickerProps {
    /** Current quantity value as string */
    value: string;
    /** Callback when quantity changes */
    onChange: (stringValue: string, numberValue: number) => void;
    /** Callback when input loses focus */
    onBlur?: (event: React.FocusEvent<HTMLInputElement>) => void;
    /** Minimum quantity allowed */
    min?: number;
    /** Maximum quantity allowed (for bonus products, etc.) */
    max?: number;
    /** Native quantity increment. */
    step?: number;
    /** Keep this input aligned with an authoritative basket response, including while focused. */
    syncExternalValue?: boolean;
    /** Product name for accessibility */
    productName?: string;
    /** Whether the picker is disabled */
    disabled?: boolean;
    /** Additional class names for the container */
    className?: string;
    /** ID for the input element to enable label linkage */
    id?: string;
    /** ID of element describing this input */
    'aria-describedby'?: string;
}

/**
 * QuantityPicker - A shadcn/ui implementation based on Chakra UI's NumberInput
 *
 * This component provides a mobile-first quantity selector with:
 * - Increment/decrement buttons
 * - Direct input field
 * - Keyboard navigation support
 * - Accessibility features
 * - Focus management
 * - Auto-correction of invalid values on blur (when no custom onBlur handler is provided)
 */
export default function QuantityPicker({
    value,
    onChange,
    onBlur,
    min = 0,
    max,
    step = 1,
    syncExternalValue = false,
    productName,
    disabled = false,
    className,
    id,
    'aria-describedby': ariaDescribedby,
}: QuantityPickerProps): ReactElement {
    const { t: tQuantity } = useTranslation('quantitySelector');
    const { t: tCommon } = useTranslation('common');

    const {
        inputValue,
        inputRef,
        isDecrementDisabled,
        isIncrementDisabled,
        handleIncrement,
        handleDecrement,
        handleInputChange,
        handleInputFocus,
        handleInputBlur,
        handleKeyDown,
    } = useQuantityPicker({
        value,
        onChange,
        onBlur,
        min,
        max,
        step,
        syncExternalValue,
    });

    // Keyboard focus management: a boundary button disables itself once the value reaches its
    // limit. A disabled control cannot hold focus, so focus would fall to the document body.
    // Move focus to the input before the button disables so keyboard users keep a logical focus
    // position (WCAG 2.4.3). The conditions below mirror the hook's disable predicates applied to
    // the value the click produces: decrement disables at the native minimum, increment at the valid maximum.
    const handleDecrementClick = useCallback(() => {
        const currentValue = Number(value) || 0;
        const nextValue = getNextQuantity(currentValue, { min, step, max: max ?? MAX_LINE_QUANTITY }, -1);
        if (nextValue <= Math.max(min, step) && nextValue !== currentValue) {
            inputRef.current?.focus();
        }
        handleDecrement();
    }, [value, min, max, step, handleDecrement, inputRef]);

    const handleIncrementClick = useCallback(() => {
        const currentValue = Number(value) || 0;
        if (max != null && getNextQuantity(currentValue, { min, step, max }, 1) >= max && currentValue < max) {
            inputRef.current?.focus();
        }
        handleIncrement();
    }, [value, min, max, step, handleIncrement, inputRef]);

    return (
        <div
            role="group"
            aria-label={tQuantity('quantityForProduct', { productName: productName || tCommon('product') })}
            className={cn('inline-flex items-center border border-input rounded-ui overflow-hidden', className)}>
            {/* Decrement Button */}
            <button
                onClick={handleDecrementClick}
                disabled={disabled || isDecrementDisabled}
                className="px-2.5 py-1.5 text-base font-semibold leading-normal text-foreground hover:bg-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] disabled:opacity-50 disabled:cursor-not-allowed"
                aria-label={tQuantity('decreaseQuantityForProduct', { productName: productName || tCommon('product') })}
                data-testid="quantity-decrement">
                −
            </button>

            {/* Input Field */}
            <input
                ref={inputRef}
                id={id}
                type="number"
                min={min}
                max={max}
                step={step}
                inputMode={Number.isInteger(step) && Number.isInteger(min) ? 'numeric' : 'decimal'}
                value={inputValue}
                onChange={handleInputChange}
                onFocus={handleInputFocus}
                onBlur={handleInputBlur}
                onKeyDown={handleKeyDown}
                disabled={disabled}
                className={cn(
                    'w-9 min-w-[2ch] text-center text-sm font-semibold leading-normal text-foreground border-0 bg-transparent focus-visible:outline-2 focus-visible:outline-offset-[-2px] disabled:opacity-50 disabled:cursor-not-allowed',
                    '[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none'
                )}
                aria-label={id ? undefined : tQuantity('quantity')}
                aria-describedby={ariaDescribedby}
            />

            {/* Increment Button */}
            <button
                onClick={handleIncrementClick}
                disabled={disabled || isIncrementDisabled}
                className="px-2.5 py-1.5 text-base font-semibold leading-normal text-foreground hover:bg-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] disabled:opacity-50 disabled:cursor-not-allowed"
                aria-label={tQuantity('increaseQuantityForProduct', { productName: productName || tCommon('product') })}
                data-testid="quantity-increment">
                +
            </button>
        </div>
    );
}
