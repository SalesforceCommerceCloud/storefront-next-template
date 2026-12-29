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

function pluralize(value: number, unit: string): string {
    return value === 1 ? `1 ${unit}` : `${value} ${unit}s`;
}

export function formatTimeRemaining(expiry: number): string {
    const seconds = Math.max(0, expiry - Math.floor(Date.now() / 1000));
    const totalMinutes = Math.floor(seconds / 60);
    const totalHours = Math.floor(totalMinutes / 60);
    const days = Math.floor(totalHours / 24);
    const remainingHours = totalHours % 24;
    const remainingMinutes = totalMinutes % 60;

    if (days >= 1) {
        const parts = [pluralize(days, 'day')];
        if (remainingHours > 0) parts.push(pluralize(remainingHours, 'hour'));
        return parts.join(' and ');
    }
    if (totalHours >= 1) {
        const parts = [pluralize(totalHours, 'hour')];
        if (remainingMinutes > 0) parts.push(pluralize(remainingMinutes, 'minute'));
        return parts.join(' and ');
    }
    if (totalMinutes >= 1) return pluralize(totalMinutes, 'minute');
    return 'less than a minute';
}
