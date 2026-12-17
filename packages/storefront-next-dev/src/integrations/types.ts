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
import type { ConfigEnv, UserConfig } from 'vite';

/** What an integration hook can read. */
export interface IntegrationContext {
    env: NodeJS.ProcessEnv;
    /**
     * The `app` section of `config.server.ts`, when the host loaded it (dev, preview, Cloudflare dev).
     * Absent on Managed Runtime, where only the environment is available at startup.
     */
    app?: unknown;
}

/**
 * Something the SDK host sets up for an app, selected by id in `runtime.integrations`.
 * The host calls every hook of every enabled integration and never branches on a specific one.
 * All hooks are optional.
 */
export interface PlatformIntegration {
    id: string;
    /** Fail fast at startup when the integration is misconfigured. Throws with a fix-it message. */
    validate?(context: IntegrationContext): void;
    /** Label/value lines for the startup banner. */
    serverInfo?(context: IntegrationContext): Array<[label: string, value: string]>;
    /** Vite config the integration contributes. May set env defaults for the app. */
    configureVite?(config: UserConfig, env: ConfigEnv): UserConfig | void;
    /**
     * Environment variables that make {@link configureVite} do anything. When none of any integration's variables
     * is set, the host skips loading `config.server.ts` in Vite's config hook, keeping ordinary dev and build
     * startup free of that cost. Omit to always run.
     */
    configureViteWhen?: readonly string[];
}
