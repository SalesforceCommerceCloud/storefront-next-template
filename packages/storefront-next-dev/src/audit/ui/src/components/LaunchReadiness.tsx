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
import { useState } from 'react';
import type { AuditResult } from '../types';
import { findings as findingsOf } from '../lib/audit';
import { Button, Card, Icon } from '../lib/slds';
import { toneClass } from '../lib/tone';
import { reasonFor, verdictOf } from '../lib/verdict';
import { cn } from '../lib/cn';
import { AiBadge } from './AiBadge';
import { MetricStat } from './MetricStat';

// The collapsed AI summary keeps this many sentences; the rest is one click away.
const SUMMARY_SENTENCES = 2;

const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+(?=[A-Z])/);

export function LaunchReadiness({
    result,
    className,
    onShowManualReview,
}: {
    result: AuditResult;
    className?: string;
    /** Opens All Findings filtered to the rules the audit could not verify. */
    onShowManualReview: () => void;
}) {
    const findings = findingsOf(result);
    const { verdict, critical, toFix } = verdictOf(result);
    const passed = result.evaluations.filter((item) => item.disposition === 'pass').length;
    const unverified = result.evaluations.filter((item) => item.disposition === 'not-verified');

    return (
        <Card
            className={className}
            heading="Launch readiness"
            icon={<Icon category="standard" name="approval" size="small" />}
            bodyClassName="slds-card__body_inner audit-stack">
            <div className={cn('audit-verdict', toneClass(verdict.tone))} role="status">
                <Icon category="utility" name={verdict.icon} size="small" />
                <div>
                    <h2 className="slds-text-heading_medium">{verdict.label}</h2>
                    <p className="slds-text-body_regular">{reasonFor(critical, toFix)}</p>
                </div>
            </div>

            <div className="audit-metric-row">
                <MetricStat
                    label="To fix before launch"
                    value={toFix}
                    detail="critical, high or medium"
                    className="audit-metric-row__item"
                />
                <MetricStat
                    label="Suggestions"
                    value={findings.length - toFix}
                    detail="low or info"
                    className="audit-metric-row__item"
                />
                <MetricStat label="Passed" value={passed} detail="rules met" className="audit-metric-row__item" />
                <MetricStat
                    label="Manual review"
                    value={
                        unverified.length ? (
                            <span className="slds-grid slds-grid_vertical-align-center audit-gap_x-small">
                                <Icon
                                    category="utility"
                                    name="warning"
                                    size="x-small"
                                    assistiveText={{ label: 'Needs attention' }}
                                />
                                {unverified.length}
                            </span>
                        ) : (
                            0
                        )
                    }
                    detail={
                        unverified.length ? (
                            <button
                                type="button"
                                className="slds-button_reset slds-text-link"
                                onClick={onShowManualReview}>
                                View in All Findings
                            </button>
                        ) : (
                            'nothing to review'
                        )
                    }
                    className={cn(
                        'audit-metric-row__item',
                        unverified.length && cn('audit-metric-row__item_attention', toneClass('high'))
                    )}
                />
            </div>

            {result.summary?.narrative || result.summary?.highlights?.length ? (
                <Narrative text={result.summary.narrative} highlights={result.summary.highlights ?? []} />
            ) : null}
        </Card>
    );
}

/**
 * The agent's summary: a headline with highlight bullets under it. Results
 * written before highlights existed carry one long paragraph, collapsed to its
 * opening sentences so the counts above stay the headline.
 */
function Narrative({ text, highlights }: { text: string; highlights: string[] }) {
    const [expanded, setExpanded] = useState(false);
    const sentences = sentencesOf(text);
    const long = !highlights.length && sentences.length > SUMMARY_SENTENCES;
    const shown = expanded || !long ? text : sentences.slice(0, SUMMARY_SENTENCES).join(' ');

    return (
        <section className="slds-media" aria-label="AI summary">
            <div className="slds-media__figure">
                <img src="/einstein.png" alt="" width={360} height={549} draggable={false} className="audit-mascot" />
            </div>
            <div className="slds-media__body">
                <AiBadge>AI summary</AiBadge>
                {shown ? <p className="audit-prose slds-text-title_bold slds-m-top_x-small">{shown}</p> : null}
                {highlights.length ? (
                    <ul className="slds-list_dotted audit-prose slds-m-top_x-small">
                        {highlights.map((item) => (
                            <li key={item} className="slds-m-bottom_xx-small">
                                {item}
                            </li>
                        ))}
                    </ul>
                ) : null}
                {long ? (
                    <Button
                        className="slds-m-top_xx-small"
                        variant="base"
                        label={expanded ? 'Show less' : 'Show full summary'}
                        aria-expanded={expanded}
                        onClick={() => setExpanded(!expanded)}
                    />
                ) : null}
            </div>
        </section>
    );
}
