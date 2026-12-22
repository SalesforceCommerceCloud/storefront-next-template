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
import { MAX_LINE_QUANTITY } from '@/lib/product/quantity-limit';

/** Native product order limits. The maximum is bounded by `MAX_LINE_QUANTITY`. */
export interface QuantityRules {
    min: number;
    step: number;
    max: number;
}

export interface ProductQuantityRules {
    minOrderQuantity?: number;
    stepQuantity?: number;
    unit?: string;
}

const QUANTITY_PRECISION = 12;
const cleanQuantity = (value: number): number => Number(value.toFixed(QUANTITY_PRECISION));
const EPSILON = 1e-8;

export function isWeightUnit(unit?: string): boolean {
    return ['kg', 'g', 'lb', 'oz'].includes(unit?.trim().toLowerCase() ?? '');
}
/** Native sales labels for individually sold pieces, distinct from fixed packs sold ea. */
export function isPieceUnit(unit?: string): boolean {
    return ['piece', 'pieces', 'pc', 'pcs'].includes(unit?.trim().toLowerCase() ?? '');
}
export function isEstimatedUnit(unit?: string): boolean {
    return isWeightUnit(unit) || isPieceUnit(unit);
}

/** Read native order attributes, preserving ordinary products' minimum/step of one. */
export function getQuantityRules(product?: ProductQuantityRules, max = MAX_LINE_QUANTITY): QuantityRules {
    const minimum = product?.minOrderQuantity;
    const step = product?.stepQuantity;
    const nativeMinimum = typeof minimum === 'number' && Number.isFinite(minimum) && minimum > 0 ? minimum : 1;
    const nativeStep = typeof step === 'number' && Number.isFinite(step) && step > 0 ? step : 1;
    // Shopper Baskets accepts quantities from 0.01. Advance along the native grid rather than changing its anchor.
    const firstApiStep = Math.max(0, Math.ceil((0.01 - nativeMinimum) / nativeStep - EPSILON));
    const rules = {
        min: cleanQuantity(nativeMinimum + firstApiStep * nativeStep),
        step: nativeStep,
        max: Number.isFinite(max) ? Math.min(MAX_LINE_QUANTITY, max) : MAX_LINE_QUANTITY,
    };
    if (!isPieceUnit(product?.unit)) return rules;
    // Intersect the native grid with whole counts. Never round a piece fraction into a different native request.
    const counts: number[] = [];
    for (let count = Math.ceil(rules.min); count <= Math.floor(rules.max) && counts.length < 2; count++) {
        if (isValidQuantity(count, rules)) counts.push(count);
    }
    return counts.length
        ? {
              min: counts[0],
              step: counts.length > 1 ? counts[1] - counts[0] : 1,
              max: counts.length > 1 ? rules.max : counts[0],
          }
        : { ...rules, max: 0 };
}

/** Grocery measured purchasing requires explicitly authored native minimum and increment. */
export function getNativeQuantityRules(product?: ProductQuantityRules, max = MAX_LINE_QUANTITY): QuantityRules {
    const minimum = product?.minOrderQuantity;
    const step = product?.stepQuantity;
    if (
        isEstimatedUnit(product?.unit) &&
        (!(typeof minimum === 'number' && Number.isFinite(minimum) && minimum > 0) ||
            !(typeof step === 'number' && Number.isFinite(step) && step > 0))
    ) {
        // A missing measured authoring contract is unavailable, rather than an invented amount.
        return { min: 0, step: 0, max: 0 };
    }
    return getQuantityRules(product, max);
}

/** A quantity is valid at minimum + n × step, not at arbitrary multiples of step. */
export function isValidQuantity(value: number, rules: QuantityRules): boolean {
    if (
        !(rules.min > 0) ||
        !(rules.step > 0) ||
        !Number.isFinite(rules.min) ||
        !Number.isFinite(rules.step) ||
        !Number.isFinite(value) ||
        value <= 0 ||
        value < rules.min - EPSILON ||
        value > rules.max + EPSILON
    ) {
        return false;
    }
    const steps = (value - rules.min) / rules.step;
    return Math.abs(steps - Math.round(steps)) <= EPSILON;
}

/** Bound a quantity to the native grid. For user input, validate before submitting instead of silently changing it. */
export function normalizeQuantity(value: number, rules: QuantityRules): number {
    const bounded = Number.isFinite(value) ? Math.max(rules.min, value) : rules.min;
    const maximumSteps = Math.max(0, Math.floor((rules.max - rules.min) / rules.step + EPSILON));
    const steps = Math.min(maximumSteps, Math.max(0, Math.ceil((bounded - rules.min) / rules.step - EPSILON)));
    return cleanQuantity(rules.min + steps * rules.step);
}

/** Move a control by one native step. Zero is an explicit remove action, never a purchasable amount. */
export function getNextQuantity(value: number, rules: QuantityRules, direction: 1 | -1, allowZero = false): number {
    const current = Number.isFinite(value) ? value : 0;
    if (rules.min < 0 || !Number.isFinite(rules.min) || !(rules.step > 0) || rules.max < rules.min) return current;
    if (direction === -1 && current <= rules.min + EPSILON) {
        return allowZero ? 0 : rules.min;
    }
    if (direction === 1 && current < rules.min - EPSILON) return rules.min;
    const position = (current - rules.min) / rules.step;
    const nextSteps = direction === 1 ? Math.floor(position + EPSILON) + 1 : Math.ceil(position - EPSILON) - 1;
    return normalizeQuantity(cleanQuantity(rules.min + Math.max(0, nextSteps) * rules.step), rules);
}
