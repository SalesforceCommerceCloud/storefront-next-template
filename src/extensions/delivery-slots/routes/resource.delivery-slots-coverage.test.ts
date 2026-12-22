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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { loader } from './resource.delivery-slots-coverage';
const { getTerritories, getWorkTypes } = vi.hoisted(() => ({ getTerritories: vi.fn(), getWorkTypes: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ getConfig: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: () => ({ customerId: 'shopper' }) }));
vi.mock('@/lib/origin', () => ({ isSameOrigin: () => true }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => ({ warn: vi.fn(), error: vi.fn() }) }));
vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: () => ({ shopperStores: { getStores: () => Promise.resolve({ data: { data: [] } }) } }),
}));
vi.mock('@/lib/scheduler/scheduler.server', () => ({
    resolveSchedulerCoreConfig: () => ({ enabled: true }),
    getServiceTerritories: getTerritories,
    getWorkTypeGroupsForTerritory: getWorkTypes,
}));
const context = { get: () => undefined } as never;
const run = (query: string) =>
    loader({
        request: new Request(`http://localhost/resource/delivery-slots-coverage?${query}`),
        context,
        params: {},
    } as never);
describe('delivery coverage selected-store scoping', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getConfig).mockReturnValue({ deliverySlots: { enabled: true } } as never);
        getTerritories.mockResolvedValue({
            success: true,
            territories: [{ id: 'a', sfId: 'core-a', externalId: 'store-a', name: 'A', coveragePostalCodes: '02116' }],
        });
        getWorkTypes.mockResolvedValue([
            { workTypeId: 'type-a', name: 'A window', workTypeGroupId: 'group-a', shippingMethodId: 'collect' },
        ]);
    });
    it('does not return another store’s work types when the selected store is missing', async () => {
        const result = await run('mode=collect&storeId=store-b&shippingMethodId=collect');
        expect(result.data.success).toBe(true);
        expect(result.data.workTypes).toEqual([]);
        expect(getWorkTypes).not.toHaveBeenCalled();
    });
    it('resolves work types for an explicit store even without a method id', async () => {
        const result = await run('mode=collect&storeId=store-a');
        expect(result.data.workTypes).toHaveLength(1);
        expect(getWorkTypes).toHaveBeenCalledWith(expect.anything(), 'core-a', expect.anything());
    });
    it('reports upstream failures rather than pretending that no stores exist', async () => {
        getTerritories.mockResolvedValue({ success: false, territories: [] });
        const result = await run('mode=collect');
        expect(result.data.success).toBe(false);
    });
});
