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
/** @sfdc-extension-file SFDC_EXT_APPOINTMENT_SCHEDULING */
import type { RouterContextProvider } from 'react-router';
import type { Config } from '@/types/config';
import type { AppointmentSchedulerProvider } from './types';
import { getLogger } from '@/lib/logger.server';
import { createBffAppointmentProvider } from './bff-provider.server';
import { createScapiAppointmentProvider } from './scapi-provider.server';

/**
 * Get the configured appointment scheduler provider.
 *
 * Selects between SCAPI (CAP) and BFF (storefront Node → Core) backends based on
 * `config.features.appointment.provider`.
 *
 * @param config - App configuration
 * @param context - React Router context
 * @returns The provider instance
 */
export function getAppointmentProvider(
    config: Config['app'],
    context: RouterContextProvider | Readonly<RouterContextProvider>
): AppointmentSchedulerProvider {
    const provider = config.features.appointment.provider ?? 'scapi';
    const logger = getLogger(context);
    logger.info('AppointmentScheduler: provider selected', { provider });
    switch (provider) {
        case 'bff':
            return createBffAppointmentProvider(context);
        case 'scapi':
        default:
            return createScapiAppointmentProvider(context);
    }
}
