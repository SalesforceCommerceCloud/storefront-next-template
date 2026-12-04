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
import { createContext } from 'react-router';

export type Maintenance = {
    set: <T>(req: Request, promise: Promise<T>) => Promise<T>;
    gate: (req: Request) => boolean;
    /** Records that the first SCAPI response of the request reported maintenance. */
    detect: () => void;
    /**
     * Whether `detect` was called. `promise` carries the same signal only until that first response arrives; this
     * stays, for the code that reads it after the route has finished.
     */
    readonly detected: boolean;
    readonly size: number;
    readonly promise: Promise<boolean>;
};

/**
 * Creates a new maintenance context object.
 */
export function createMaintenance(): Maintenance {
    const requests = new Map<Request, Promise<unknown>>();

    let isLocked = false;
    let detected = false;

    const obj = {
        set: <T = unknown>(req: Request, promise: Promise<T>): Promise<T> => {
            !isLocked && requests.set(req, promise);
            return promise;
        },
        gate: (req: Request): boolean => {
            if (!requests.has(req)) {
                return false;
            }
            if (!isLocked) {
                isLocked = true;
                requests.clear();
                return true;
            }
            return false;
        },
        detect: (): void => {
            detected = true;
        },
    };

    Object.defineProperty(obj, 'detected', { get: () => detected });
    Object.defineProperty(obj, 'size', { get: () => requests.size });
    Object.defineProperty(obj, 'promise', {
        get: () => {
            if (isLocked || requests.size === 0) {
                return Promise.resolve(false);
            }
            return Promise.race(requests.values()).then(
                (): boolean => {
                    isLocked = true;
                    requests.clear();
                    return true;
                },
                (reason?: unknown) => {
                    isLocked = true;
                    requests.clear();
                    throw reason;
                }
            );
        },
    });

    return obj as Maintenance;
}

/**
 * Context key for the maintenance data.
 */
export const maintenanceContext = createContext<Maintenance>();

/**
 * Builds the response for an API client whose request met maintenance; `null` for every other request. The guard of the
 * API endpoints sets it. The maintenance middleware answers those clients with it instead of redirecting, since they
 * cannot follow a redirect to a page.
 */
export const maintenanceResponseContext = createContext<(() => Response) | null>(null);
