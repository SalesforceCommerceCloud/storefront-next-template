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
import { readFile } from 'node:fs/promises';
import { DEFAULT_INTEGRATIONS } from '@salesforce/storefront-next-runtime/config/integrations';

/** Startup metadata the build writes to `server/platform-config.json`. */
export interface PlatformConfig {
    /** Ids of the integrations the build was made with. */
    integrations: string[];
}

/** Read build-owned startup metadata. Artifacts from SDKs that didn't write it get the default integrations. */
export async function loadPlatformConfig(file: URL): Promise<PlatformConfig> {
    let content: string;
    try {
        content = await readFile(file, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { integrations: [...DEFAULT_INTEGRATIONS] };
        throw error;
    }
    const parsed: unknown = JSON.parse(content);
    const integrations = (parsed as { integrations?: unknown } | null)?.integrations;
    if (!Array.isArray(integrations) || integrations.some((id) => typeof id !== 'string')) {
        throw new Error('Invalid platform startup metadata: integrations must be a list of ids');
    }
    return { integrations: integrations as string[] };
}
