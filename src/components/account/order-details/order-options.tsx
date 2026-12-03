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
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import type { ShopperOrders, ShopperProducts } from '@/scapi';

/** Display the saved choice, including when a catalog option has since changed or disappeared. */
export function OrderOptions({
    item,
    product,
}: {
    item: ShopperOrders.schemas['ProductItem'];
    product?: ShopperProducts.schemas['Product'];
}) {
    const { t } = useTranslation('account');
    if (!item.optionItems?.length) return null;
    return (
        <dl className="text-sm text-muted-foreground grid grid-cols-[auto_1fr] gap-x-1">
            {item.optionItems.map((option, index) => (
                <Fragment key={option.itemId ?? String(index)}>
                    <dt>
                        {product?.options?.find((current) => current.id === option.optionId)?.name ??
                            t('groceryOrders.option')}
                        :
                    </dt>
                    <dd>{option.itemText || option.optionValueId || '—'}</dd>
                </Fragment>
            ))}
        </dl>
    );
}
