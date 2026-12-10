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
import { type AuditResult, type Guidance, guidanceFor } from '../types';
import { findings as findingsOf } from './audit';
import type { Tone } from './tone';

// The launch verdict is finalize's guidance, which it derives from the known
// findings: a critical finding blocks launch, a high or medium one needs a fix.
// Rules the audit could not verify are listed beside it and never change it.
export interface Verdict {
    label: string;
    tone: Tone;
    icon: 'error' | 'warning' | 'success';
}

export const VERDICTS: Record<Guidance, Verdict> = {
    'no-go': { label: 'Not ready to launch', tone: 'critical', icon: 'error' },
    'go-with-fixes': { label: 'Launch with fixes', tone: 'high', icon: 'warning' },
    go: { label: 'Ready to launch', tone: 'pass', icon: 'success' },
};

export const FIX_SEVERITIES = new Set(['critical', 'high', 'medium']);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One plain sentence that explains the verdict from the counts behind it. */
export function reasonFor(critical: number, toFix: number): string {
    if (critical) return `${plural(critical, 'critical finding blocks', 'critical findings block')} launch.`;
    if (toFix) return `${plural(toFix, 'finding', 'findings')} to fix before launch; nothing blocks launch.`;
    return 'No findings need a fix before launch.';
}

/**
 * The verdict for a result and the counts behind it. Results written before guidance was derived may carry no summary
 * or a retired value, so the verdict falls back to the findings.
 */
export function verdictOf(result: AuditResult): { verdict: Verdict; critical: number; toFix: number } {
    const found = findingsOf(result);
    return {
        verdict: VERDICTS[result.summary?.guidance as Guidance] ?? VERDICTS[guidanceFor(result.evaluations)],
        critical: found.filter((item) => item.severity === 'critical').length,
        toFix: found.filter((item) => FIX_SEVERITIES.has(item.severity ?? 'info')).length,
    };
}
