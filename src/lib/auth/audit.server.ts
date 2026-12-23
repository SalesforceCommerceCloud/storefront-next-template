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
import type { Logger } from '@/lib/logger';

interface AuthAuditEvent {
    action: string;
    target: string;
    /** A role established by the caller, or anonymous when the role is unknown. */
    actor: 'anonymous' | 'guest' | 'registered-shopper';
    outcome: 'success' | 'failure' | 'denied';
    status?: number;
    reason?: string;
}

/** Warn keeps all audit outcomes visible at the default production log level. */
export function logAuthAudit(logger: Logger, event: AuthAuditEvent): void {
    // Select fields explicitly so extra properties such as credentials cannot enter the log.
    const { action, target, actor, outcome, status, reason } = event;
    logger.warn('Auth audit', {
        category: 'auth-audit',
        action,
        target,
        actor,
        outcome,
        timestamp: new Date().toISOString(),
        ...(status !== undefined && { status }),
        ...(reason !== undefined && { reason }),
    });
}
