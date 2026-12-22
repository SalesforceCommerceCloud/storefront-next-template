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

interface ContactFieldsProps {
    firstName?: ReactNode;
    lastName?: ReactNode;
    email: ReactNode;
    /** Caller-enrolled verification or feedback, immediately after email. */
    afterEmail?: ReactNode;
    phoneCountryCode?: ReactNode;
    phone?: ReactNode;
    nameRowClassName?: string;
}

/** Passive layout. Callers supply labeled controls, validation, and any optional capabilities. */
export function CheckoutContactFields({
    firstName,
    lastName,
    email,
    afterEmail,
    phoneCountryCode,
    phone,
    nameRowClassName = 'grid grid-cols-2 gap-2 mb-4 items-start',
}: ContactFieldsProps) {
    return (
        <>
            {(firstName || lastName) && (
                <div className={nameRowClassName}>
                    {firstName}
                    {lastName}
                </div>
            )}
            {email}
            {afterEmail}
            {phone && (
                <div className="flex items-start gap-2">
                    {phoneCountryCode}
                    {phone}
                </div>
            )}
        </>
    );
}

interface AddressFieldsProps {
    firstName?: ReactNode;
    lastName?: ReactNode;
    street: ReactNode;
    addressLine2?: ReactNode;
    city: ReactNode;
    region: ReactNode;
    postalCode: ReactNode;
    country: ReactNode;
    phoneCountryCode?: ReactNode;
    phone?: ReactNode;
    className?: string;
    rowClassName?: string;
    streetClassName?: string;
    postalRowClassName?: string;
}

/** Backend-independent address layout; autocomplete, country options, and form state remain caller-owned. */
export function CheckoutAddressFields({
    firstName,
    lastName,
    street,
    addressLine2,
    city,
    region,
    postalCode,
    country,
    phoneCountryCode,
    phone,
    className,
    rowClassName = 'grid grid-cols-2 gap-2 mb-4 items-start',
    streetClassName = 'mb-4',
    postalRowClassName = `grid grid-cols-2 gap-2 items-start ${phone ? 'mb-4' : ''}`,
}: AddressFieldsProps) {
    return (
        <div className={className}>
            {(firstName || lastName) && (
                <div className={rowClassName}>
                    {firstName}
                    {lastName}
                </div>
            )}
            <div className={streetClassName}>{street}</div>
            {addressLine2 && <div className={streetClassName}>{addressLine2}</div>}
            <div className={rowClassName}>
                {city}
                {region}
            </div>
            <div className={postalRowClassName}>
                {postalCode}
                {country}
            </div>
            {phone && (
                <div className="flex items-start gap-2">
                    {phoneCountryCode}
                    {phone}
                </div>
            )}
        </div>
    );
}
