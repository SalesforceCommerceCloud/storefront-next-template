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
import { Component, type ReactNode, useEffect, useState } from 'react';
import {
    type AuditResult,
    type Evidence,
    type Recommendation,
    SEVERITIES,
    type Severity,
    type Waterfall,
} from '../types';
import {
    categoryId,
    categoryTitle,
    evidencePages,
    evidenceSource,
    findings as findingsOf,
    formatEvidence,
    type Evaluation,
    type Observation,
    type Page,
} from '../lib/audit';
import {
    CORE_METRICS,
    METRIC_TARGETS,
    METRIC_WARN_TARGETS,
    PAGE_NAMES,
    metric,
    metricState,
    scoreOf,
} from '../lib/playhouse';
import { forRun } from '../lib/run';
import { Icon } from '../lib/slds';
import { stateTone, toneClass, type Tone } from '../lib/tone';
import { withCode } from '../lib/text';
import { cn } from '../lib/cn';
import { reasonFor, verdictOf } from '../lib/verdict';
import { CHANGE_LABEL, TRIGGER_LABEL } from '../lib/recommendations';
import { callouts, sourceOf, suggestionOf } from '../lib/waterfall';
import { formatBytes } from '../lib/format';
import { clampLines, isAuditResult, printDate, printTitle, siteHost } from '../lib/print';
import { ScoreRing } from '../components/ScoreRing';
import { SeverityBadge } from '../components/SeverityBadge';

/*
 * The print view: the whole report laid out as one document for `sfnext audit export` and the dashboard's Export
 * PDF button, which print it with Chromium. Nothing here is interactive — no tabs, filters, popovers or embedded
 * reports — and every finding is shown in full.
 *
 * It tells the printer when it is done through attributes on <html> (names match export.ts):
 * data-print-state="ready", or "error" with the reason in data-print-error.
 */
const STATE_ATTRIBUTE = 'data-print-state';
const ERROR_ATTRIBUTE = 'data-print-error';

const failPrint = (message: string) => {
    const root = document.documentElement;
    root.setAttribute(ERROR_ATTRIBUTE, message);
    root.setAttribute(STATE_ATTRIBUTE, 'error');
};

/** A result the report can't render (not an audit result, or a shape it doesn't know) fails the print at once. */
class PrintBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    override componentDidCatch(error: unknown) {
        failPrint(`the report failed to render: ${error instanceof Error ? error.message : String(error)}`);
    }
    override render() {
        return this.state.failed ? null : this.props.children;
    }
}

const capitalize = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);
const pageName = (label: string): string => PAGE_NAMES[label] ?? label;

/** Loads the run's result, renders it, and signals the printer once fonts and layout have settled. */
export function PrintApp() {
    const [result, setResult] = useState<AuditResult | null>(null);

    useEffect(() => {
        let active = true;
        const fail = (message: string) => active && failPrint(message);
        void (async () => {
            try {
                const response = await fetch(forRun('/api/audit'));
                if (!response.ok) return fail(`the audit result is unavailable (HTTP ${response.status})`);
                const loaded: unknown = await response.json();
                if (!isAuditResult(loaded)) return fail('the file is not a site audit result');
                if (active) setResult(loaded);
            } catch (caught) {
                fail(caught instanceof Error ? caught.message : String(caught));
            }
        })();
        return () => {
            active = false;
        };
    }, []);

    return result ? (
        <PrintBoundary>
            <PrintReport result={result} />
            <PrintReady result={result} />
        </PrintBoundary>
    ) : null;
}

/** Mounts only once the report has rendered, so a render failure is never reported as ready. */
function PrintReady({ result }: { result: AuditResult }) {
    useEffect(() => {
        document.title = printTitle(result);
        let active = true;
        void document.fonts.ready.then(() =>
            requestAnimationFrame(() => {
                if (active) document.documentElement.setAttribute(STATE_ATTRIBUTE, 'ready');
            })
        );
        return () => {
            active = false;
        };
    }, [result]);
    return null;
}

export function PrintReport({ result }: { result: AuditResult }) {
    const findings = findingsOf(result);
    const unverified = result.evaluations.filter((item) => item.disposition === 'not-verified');
    const passed = result.evaluations.filter((item) => item.disposition === 'pass');
    const notApplicable = result.evaluations.filter((item) => item.disposition === 'not-applicable');
    const gaps = result.coverage.filter((entry) => entry.status !== 'covered');

    return (
        <div className="audit-print">
            <Cover result={result} />
            <ExecutiveSummary result={result} findings={findings} unverified={unverified} passed={passed} />
            {result.pages.length ? <PagesAudited result={result} /> : null}
            <CategorySummary result={result} />
            <FindingsSection result={result} findings={findings} />
            {result.observations.length ? <Observations result={result} observations={result.observations} /> : null}
            {unverified.length ? <ManualReview result={result} items={unverified} /> : null}
            {gaps.length ? <CoverageGaps result={result} gaps={gaps} /> : null}
            {passed.length || notApplicable.length ? (
                <PassedChecks result={result} passed={passed} notApplicable={notApplicable} />
            ) : null}
            <AboutReport result={result} />
        </div>
    );
}

// ── Cover ────────────────────────────────────────────────────────────────────

function Cover({ result }: { result: AuditResult }) {
    const site = siteHost(result);
    return (
        <header className="audit-print-cover">
            <div className="audit-print-cover__brand">
                <Icon category="standard" name="dashboard" size="small" assistiveText={{ label: '' }} />
                <span>Storefront Next · Site Audit</span>
            </div>
            <p className="audit-print-cover__eyebrow">Pre-Launch Site Audit Report</p>
            <h1 className="audit-print-cover__title">{result.project.name ?? 'Storefront'}</h1>
            {site ? <p className="audit-print-cover__site">{site}</p> : null}
            <dl className="audit-print-cover__meta">
                <div>
                    <dt>Generated</dt>
                    <dd>{printDate(result.run.generatedAt)}</dd>
                </div>
                <div>
                    <dt>Pages measured</dt>
                    <dd>
                        {result.pages.length ? result.pages.map((page) => pageName(page.label)).join(', ') : 'None'}
                    </dd>
                </div>
                <div>
                    <dt>Run</dt>
                    <dd className="audit-print-mono">{result.run.id}</dd>
                </div>
                <div>
                    <dt>Tool version</dt>
                    <dd>storefront-next-dev v{result.run.toolVersion}</dd>
                </div>
            </dl>
        </header>
    );
}

// ── Executive summary ────────────────────────────────────────────────────────

function ExecutiveSummary({
    result,
    findings,
    unverified,
    passed,
}: {
    result: AuditResult;
    findings: Evaluation[];
    unverified: Evaluation[];
    passed: Evaluation[];
}) {
    const { verdict, critical, toFix } = verdictOf(result);
    const countOf = (severity: Severity) => findings.filter((item) => item.severity === severity).length;
    const narrative = result.summary?.narrative;
    const highlights = result.summary?.highlights ?? [];

    return (
        <section className="audit-print-section" aria-labelledby="print-summary">
            <SectionHeading id="print-summary" icon="approval">
                Launch readiness
            </SectionHeading>
            <div className={cn('audit-print-verdict', toneClass(verdict.tone))}>
                <Icon category="utility" name={verdict.icon} size="small" />
                <div>
                    <div className="audit-print-verdict__label">{verdict.label}</div>
                    <div className="audit-print-verdict__reason">{reasonFor(critical, toFix)}</div>
                </div>
            </div>

            <div className="audit-print-tiles">
                {(['critical', 'high', 'medium', 'low'] as const).map((severity) => (
                    <div key={severity} className={cn('audit-print-tile', toneClass(severity))}>
                        <div className="audit-print-tile__value">{countOf(severity)}</div>
                        <div className="audit-print-tile__label">{capitalize(severity)}</div>
                    </div>
                ))}
                <div className={cn('audit-print-tile', toneClass('pass'))}>
                    <div className="audit-print-tile__value">{passed.length}</div>
                    <div className="audit-print-tile__label">Passed</div>
                </div>
                <div className={cn('audit-print-tile', toneClass(unverified.length ? 'high' : 'info'))}>
                    <div className="audit-print-tile__value">{unverified.length}</div>
                    <div className="audit-print-tile__label">Manual review</div>
                </div>
            </div>

            {narrative || highlights.length ? (
                <div className="audit-print-summary">
                    <div className="audit-print-summary__heading">
                        <h3 className="audit-print-h3">Summary</h3>
                        <AiNote />
                    </div>
                    {narrative ? <p className="audit-print-lead">{withCode(narrative)}</p> : null}
                    {highlights.length ? (
                        <ul className="audit-print-bullets">
                            {highlights.map((item) => (
                                <li key={item}>{withCode(item)}</li>
                            ))}
                        </ul>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
}

function AiNote() {
    return (
        <span className="audit-print-ai">
            <Icon category="utility" name="sparkles" size="xx-small" assistiveText={{ label: '' }} />
            AI analysis
        </span>
    );
}

// ── Pages audited ────────────────────────────────────────────────────────────

function PagesAudited({ result }: { result: AuditResult }) {
    return (
        <section className="audit-print-section audit-print-keep" aria-labelledby="print-pages">
            <SectionHeading id="print-pages" icon="metrics">
                Performance by page
            </SectionHeading>
            <p className="audit-print-note">
                Lighthouse performance score and Core Web Vitals measured on a mobile device with a cold cache. Targets:
                LCP ≤ {METRIC_TARGETS.LCP}, TBT ≤ {METRIC_TARGETS.TBT}, CLS ≤ {METRIC_TARGETS.CLS}, TTFB ≤{' '}
                {METRIC_TARGETS.TTFB}.
            </p>
            <table className="audit-print-table">
                <thead>
                    <tr>
                        <th scope="col">Page</th>
                        <th scope="col" className="audit-print-table__num">
                            Score
                        </th>
                        {CORE_METRICS.map((label) => (
                            <th key={label} scope="col" className="audit-print-table__num">
                                {label}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {result.pages.map((page) => (
                        <PageRow key={page.label} page={page} />
                    ))}
                </tbody>
            </table>
            <MetricLegend />
        </section>
    );
}

function PageRow({ page }: { page: Page }) {
    return (
        <tr>
            <th scope="row">
                <div className="audit-print-strong">{pageName(page.label)}</div>
                <div className="audit-print-url">{page.url}</div>
            </th>
            <td className="audit-print-table__num">
                <ScoreRing score={scoreOf(page)} />
            </td>
            {CORE_METRICS.map((label) => {
                const state = metricState(page, label);
                return (
                    <td key={label} className="audit-print-table__num">
                        <span className={cn('audit-print-metric', state && toneClass(stateTone(state)))}>
                            {metric(page, label)?.display ?? '—'}
                        </span>
                    </td>
                );
            })}
        </tr>
    );
}

function MetricLegend() {
    const bands: Array<{ tone: Tone; label: string }> = [
        { tone: 'pass', label: 'Within target' },
        { tone: 'high', label: 'Over target' },
        { tone: 'critical', label: 'Blocks launch' },
    ];
    return (
        <ul className="audit-print-legend">
            {bands.map((band) => (
                <li key={band.label} className={toneClass(band.tone)}>
                    <span className="audit-print-legend__swatch" />
                    {band.label}
                </li>
            ))}
        </ul>
    );
}

// ── Category summary ─────────────────────────────────────────────────────────

const SUMMARY_SEVERITIES = SEVERITIES.filter((severity) => severity !== 'info');

function CategorySummary({ result }: { result: AuditResult }) {
    const rows = result.catalog.categories.map((category) => {
        const items = result.evaluations.filter((item) => categoryId(item) === category.id);
        const findings = items.filter((item) => item.disposition === 'finding');
        return {
            category,
            counts: SUMMARY_SEVERITIES.map((severity) => ({
                severity,
                count: findings.filter((item) => item.severity === severity).length,
            })),
            passed: items.filter((item) => item.disposition === 'pass').length,
            unverified: items.filter((item) => item.disposition === 'not-verified').length,
            rules: items.length,
        };
    });

    return (
        <section className="audit-print-section audit-print-keep" aria-labelledby="print-categories">
            <SectionHeading id="print-categories" icon="report">
                Results by category
            </SectionHeading>
            <table className="audit-print-table">
                <thead>
                    <tr>
                        <th scope="col">Category</th>
                        {SUMMARY_SEVERITIES.map((severity) => (
                            <th key={severity} scope="col" className="audit-print-table__num">
                                {capitalize(severity)}
                            </th>
                        ))}
                        <th scope="col" className="audit-print-table__num">
                            Passed
                        </th>
                        <th scope="col" className="audit-print-table__num">
                            Manual review
                        </th>
                        <th scope="col" className="audit-print-table__num">
                            Rules
                        </th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.category.id}>
                            <th scope="row" className="audit-print-strong">
                                {row.category.title}
                            </th>
                            {row.counts.map(({ severity, count }) => (
                                <td key={severity} className="audit-print-table__num">
                                    <Count value={count} tone={severity} />
                                </td>
                            ))}
                            <td className="audit-print-table__num">
                                <Count value={row.passed} tone="pass" />
                            </td>
                            <td className="audit-print-table__num">
                                <Count value={row.unverified} tone="high" />
                            </td>
                            <td className="audit-print-table__num audit-print-muted">{row.rules}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

/** A count, toned only when it's non-zero so the eye lands on what matters. */
function Count({ value, tone }: { value: number; tone: Tone }) {
    return value ? (
        <span className={cn('audit-print-count', toneClass(tone))}>{value}</span>
    ) : (
        <span className="audit-print-muted">0</span>
    );
}

// ── Findings ─────────────────────────────────────────────────────────────────

function FindingsSection({ result, findings }: { result: AuditResult; findings: Evaluation[] }) {
    const groups = result.catalog.categories
        .map((category) => ({ category, items: findings.filter((item) => categoryId(item) === category.id) }))
        .filter((group) => group.items.length);

    return (
        <section className="audit-print-section audit-print-break" aria-labelledby="print-findings">
            <SectionHeading id="print-findings" icon="task" count={findings.length}>
                Findings
            </SectionHeading>
            {groups.length ? (
                <p className="audit-print-note">
                    Ordered by severity within each category. Critical findings block launch; high and medium findings
                    should be fixed before launch; low and info findings are suggestions.
                </p>
            ) : (
                <p className="audit-print-lead">The audit confirmed no findings.</p>
            )}
            {groups.map((group, index) => (
                <div key={group.category.id} className="audit-print-group">
                    <h3 className={cn('audit-print-group__title', index > 0 && 'audit-print-group__title_spaced')}>
                        {group.category.title}
                        <span className="audit-print-group__count">
                            {group.items.length} {group.items.length === 1 ? 'finding' : 'findings'}
                        </span>
                    </h3>
                    {group.items.map((item) => (
                        <FindingCard key={item.ruleId} item={item} />
                    ))}
                </div>
            ))}
        </section>
    );
}

function methodLabel(item: Evaluation): string {
    return item.method === 'script' ? 'Measured, deterministic' : 'AI-evaluated';
}

function pagesLabel(evidence: readonly Evidence[]): string {
    const pages = evidencePages(evidence);
    return pages.length ? pages.map(pageName).join(', ') : 'Site-wide';
}

function FindingCard({ item }: { item: Evaluation }) {
    const severity = (item.severity ?? 'info') as Severity;
    return (
        <article className={cn('audit-print-finding', toneClass(severity))}>
            <header className="audit-print-finding__header">
                <SeverityBadge severity={severity}>{severity}</SeverityBadge>
                <h4 className="audit-print-finding__title">{item.title}</h4>
            </header>
            {/* The category is the group heading above the card. */}
            <dl className="audit-print-facts">
                <div>
                    <dt>Pages</dt>
                    <dd>{pagesLabel(item.evidence)}</dd>
                </div>
                <div>
                    <dt>Method</dt>
                    <dd>{methodLabel(item)}</dd>
                </div>
                <div>
                    <dt>Rule</dt>
                    <dd className="audit-print-mono">{item.ruleId}</dd>
                </div>
            </dl>
            {item.description ? (
                <Field label="What this checks">
                    <p>{withCode(item.description)}</p>
                </Field>
            ) : null}
            <Field label="Result">
                <p>{withCode(item.summary)}</p>
            </Field>
            {item.evidence.length ? (
                <Field label="Evidence">
                    <PrintEvidence items={item.evidence} />
                </Field>
            ) : null}
            {item.waterfall?.pages.length ? (
                <Field label="Calls to review">
                    <PrintWaterfall waterfall={item.waterfall} />
                </Field>
            ) : null}
            {item.recommendations?.length ? (
                <Field label="Recommendations">
                    <PrintRecommendations items={item.recommendations} />
                </Field>
            ) : null}
            {item.remediation ? (
                <div className="audit-print-fix">
                    <div className="audit-print-fix__label">
                        <Icon category="utility" name="settings" size="xx-small" assistiveText={{ label: '' }} />
                        Recommended fix
                    </div>
                    <p>{withCode(item.remediation)}</p>
                </div>
            ) : null}
        </article>
    );
}

/** The traced server calls the dashboard lists under its waterfall chart: chained calls and calls with a suggestion. */
function PrintWaterfall({ waterfall }: { waterfall: Waterfall }) {
    return (
        <div className="audit-print-stack">
            {waterfall.pages.map((page) => {
                const listed = callouts(page.steps);
                const labelOf = (id: string): string => page.steps.find((step) => step.id === id)?.label ?? id;
                return (
                    <div key={page.page}>
                        <div className="audit-print-strong">{pageName(page.page)}</div>
                        {listed.length ? (
                            <ol className="audit-print-items">
                                {listed.map((step) => (
                                    <li key={step.id}>
                                        <div>
                                            <span className="audit-print-strong">{suggestionOf(step)}</span>
                                            <span className="audit-print-muted"> · </span>
                                            <span className="audit-print-mono">{step.label}</span>
                                        </div>
                                        {step.note ? <p>{withCode(step.note)}</p> : null}
                                        <div className="audit-print-note">
                                            <span className="audit-print-mono">{sourceOf(step)}</span>
                                            {step.after.length
                                                ? ` · waits on ${step.after.map(labelOf).join(', ')}`
                                                : null}
                                        </div>
                                    </li>
                                ))}
                            </ol>
                        ) : (
                            <p className="audit-print-muted">No chained calls hold back the page shell.</p>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

/** The AI's bundle recommendations, with the savings finalize measured on the local build. */
function PrintRecommendations({ items }: { items: readonly Recommendation[] }) {
    return (
        <ol className="audit-print-items">
            {items.map((item) => (
                <li key={`${item.change}\n${item.target}`}>
                    <div className="audit-print-strong">{item.title}</div>
                    <div className="audit-print-note">
                        {CHANGE_LABEL[item.change]}
                        {item.trigger ? ` ${TRIGGER_LABEL[item.trigger]}` : null}
                        {' · '}
                        <span className="audit-print-mono">{item.target}</span>
                    </div>
                    <p>{withCode(item.how)}</p>
                    {item.savings?.length ? (
                        <div className="audit-print-note">
                            Saves{' '}
                            {item.savings
                                .map(
                                    (saving) =>
                                        `${saving.upTo ? 'up to ' : ''}${formatBytes(saving.bytes)} up front on ${pageName(saving.page)}`
                                )
                                .join('; ')}
                        </div>
                    ) : null}
                    {item.files.length ? (
                        <div className="audit-print-mono">
                            {item.files.map((file) => `${file.file}${file.line ? `:${file.line}` : ''}`).join(', ')}
                        </div>
                    ) : null}
                </li>
            ))}
        </ol>
    );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="audit-print-field">
            <div className="audit-print-field__label">{label}</div>
            <div className="audit-print-field__body">{children}</div>
        </div>
    );
}

function PrintEvidence({ items }: { items: readonly Evidence[] }) {
    // The same item cited twice (e.g. once per form factor) is shown once, as on the dashboard.
    const shown = new Map(items.map((item) => [`${evidenceSource(item)}\n${formatEvidence(item)}`, item]));
    return (
        <ul className="audit-print-evidence">
            {[...shown].map(([key, item]) => {
                // Source evidence names its file in the label already; show only the excerpt below it.
                const body =
                    item.type === 'source' ? (item.excerpt ?? '') : item.type === 'manual' ? '' : formatEvidence(item);
                return (
                    <li key={key}>
                        <div
                            className={cn(
                                'audit-print-evidence__source',
                                item.type === 'source' && 'audit-print-mono',
                                item.type === 'manual' && 'audit-print-evidence__source_prose'
                            )}>
                            {item.type === 'manual' ? item.description : evidenceSource(item)}
                        </div>
                        {item.type === 'manual' && item.location ? (
                            <div className="audit-print-muted">{pageName(item.location)}</div>
                        ) : null}
                        {body ? <pre className="audit-print-code">{clampLines(body)}</pre> : null}
                    </li>
                );
            })}
        </ul>
    );
}

// ── Observations, manual review, coverage, passed checks ─────────────────────

function Observations({ result, observations }: { result: AuditResult; observations: Observation[] }) {
    return (
        <section className="audit-print-section" aria-labelledby="print-observations">
            <SectionHeading id="print-observations" icon="feed" count={observations.length}>
                Additional observations
            </SectionHeading>
            <p className="audit-print-note">
                Issues noticed outside the rule catalog. They don&apos;t affect launch readiness.
            </p>
            {observations.map((item) => (
                <article key={item.title} className={cn('audit-print-finding', toneClass('info'))}>
                    <header className="audit-print-finding__header">
                        <SeverityBadge severity="info">observation</SeverityBadge>
                        <h4 className="audit-print-finding__title">{item.title}</h4>
                    </header>
                    <dl className="audit-print-facts">
                        <div>
                            <dt>Category</dt>
                            <dd>{item.category ? categoryTitle(result, item.category) : 'Cross-category'}</dd>
                        </div>
                        <div>
                            <dt>Pages</dt>
                            <dd>{pagesLabel(item.evidence)}</dd>
                        </div>
                    </dl>
                    <Field label="Observation">
                        <p>{withCode(item.summary)}</p>
                    </Field>
                    {item.evidence.length ? (
                        <Field label="Evidence">
                            <PrintEvidence items={item.evidence} />
                        </Field>
                    ) : null}
                </article>
            ))}
        </section>
    );
}

function ManualReview({ result, items }: { result: AuditResult; items: Evaluation[] }) {
    return (
        <section className="audit-print-section" aria-labelledby="print-manual">
            <SectionHeading id="print-manual" icon="question_feed" count={items.length}>
                Needs manual review
            </SectionHeading>
            <p className="audit-print-note">
                Rules the audit could not verify from the evidence it collected. Review each one before launch; they
                don&apos;t change the launch guidance.
            </p>
            <table className="audit-print-table audit-print-table_wrap">
                <thead>
                    <tr>
                        <th scope="col" className="audit-print-table__rule">
                            Rule
                        </th>
                        <th scope="col">Why it wasn&apos;t verified</th>
                    </tr>
                </thead>
                <tbody>
                    {items.map((item) => (
                        <tr key={item.ruleId}>
                            <th scope="row">
                                <div className="audit-print-strong">{item.title}</div>
                                <div className="audit-print-muted">{categoryTitle(result, categoryId(item))}</div>
                            </th>
                            <td>{withCode(item.summary)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

const COVERAGE_TONE: Record<string, Tone> = { partial: 'high', missing: 'critical', covered: 'pass' };

function CoverageGaps({ result, gaps }: { result: AuditResult; gaps: AuditResult['coverage'] }) {
    const scopeOf = (entry: AuditResult['coverage'][number]): string =>
        entry.page
            ? pageName(entry.page)
            : entry.category
              ? categoryTitle(result, entry.category)
              : (entry.ruleId ?? 'Audit');
    return (
        <section className="audit-print-section audit-print-keep" aria-labelledby="print-coverage">
            <SectionHeading id="print-coverage" icon="incident" count={gaps.length}>
                Coverage gaps
            </SectionHeading>
            <p className="audit-print-note">Parts of the storefront the audit measured only partly, or not at all.</p>
            <table className="audit-print-table audit-print-table_wrap">
                <thead>
                    <tr>
                        <th scope="col" className="audit-print-table__rule">
                            Scope
                        </th>
                        <th scope="col" className="audit-print-table__status">
                            Status
                        </th>
                        <th scope="col">Note</th>
                    </tr>
                </thead>
                <tbody>
                    {gaps.map((entry) => (
                        <tr key={`${scopeOf(entry)}:${entry.note}`}>
                            <th scope="row" className="audit-print-strong">
                                {scopeOf(entry)}
                            </th>
                            <td>
                                <SeverityBadge severity={COVERAGE_TONE[entry.status] ?? 'info'}>
                                    {entry.status}
                                </SeverityBadge>
                            </td>
                            <td>{withCode(entry.note)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

function PassedChecks({
    result,
    passed,
    notApplicable,
}: {
    result: AuditResult;
    passed: Evaluation[];
    notApplicable: Evaluation[];
}) {
    const rows = [
        ...passed.map((item) => ({ item, outcome: 'pass' as const })),
        ...notApplicable.map((item) => ({ item, outcome: 'n/a' as const })),
    ];
    return (
        <section className="audit-print-section audit-print-break" aria-labelledby="print-passed">
            <SectionHeading id="print-passed" icon="approval" count={passed.length}>
                Passed checks
            </SectionHeading>
            <table className="audit-print-table audit-print-table_wrap">
                <thead>
                    <tr>
                        <th scope="col" className="audit-print-table__status">
                            Result
                        </th>
                        <th scope="col">Rule</th>
                        <th scope="col" className="audit-print-table__meta">
                            Category
                        </th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map(({ item, outcome }) => (
                        <tr key={item.ruleId}>
                            <td>
                                <SeverityBadge severity={outcome === 'pass' ? 'pass' : 'info'}>{outcome}</SeverityBadge>
                            </td>
                            <th scope="row">
                                <div className="audit-print-strong">{item.title}</div>
                                <div className="audit-print-muted">{withCode(item.summary)}</div>
                            </th>
                            <td>
                                <div>{categoryTitle(result, categoryId(item))}</div>
                                <div className="audit-print-muted">{methodLabel(item)}</div>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

// ── About ────────────────────────────────────────────────────────────────────

function AboutReport({ result }: { result: AuditResult }) {
    const playhouse = result.pages[0]?.playhouse;
    return (
        <section className="audit-print-section audit-print-keep" aria-labelledby="print-about">
            <SectionHeading id="print-about" icon="knowledge">
                About this report
            </SectionHeading>
            <div className="audit-print-about">
                <div>
                    <h3 className="audit-print-h3">How it was measured</h3>
                    <p>
                        Each page was loaded on the live storefront by Playhouse
                        {playhouse ? ` v${playhouse.version}` : ''}
                        {playhouse ? `, using Lighthouse ${playhouse.lighthouseVersion},` : ''} on an emulated mobile
                        device with a cold cache. Rules marked <em>Measured, deterministic</em> were decided by code
                        from that data; rules marked <em>AI-evaluated</em> were judged by an AI agent against the
                        rule&apos;s written policy and the cited evidence. Verify AI-evaluated results before acting on
                        them.
                    </p>
                    <h3 className="audit-print-h3">Launch guidance</h3>
                    <p>
                        Any critical finding means <strong>not ready to launch</strong>; any high or medium finding
                        means <strong>launch with fixes</strong>; otherwise the storefront is{' '}
                        <strong>ready to launch</strong>. Rules that need manual review and coverage gaps don&apos;t
                        change the guidance.
                    </p>
                </div>
                <div>
                    <h3 className="audit-print-h3">Performance budgets</h3>
                    <table className="audit-print-table audit-print-table_compact">
                        <thead>
                            <tr>
                                <th scope="col">Metric</th>
                                <th scope="col" className="audit-print-table__num">
                                    Within target
                                </th>
                                <th scope="col" className="audit-print-table__num">
                                    Blocks launch
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {CORE_METRICS.map((label) => (
                                <tr key={label}>
                                    <th scope="row" className="audit-print-strong">
                                        {label}
                                    </th>
                                    <td className="audit-print-table__num">≤ {METRIC_TARGETS[label]}</td>
                                    <td className="audit-print-table__num">&gt; {METRIC_WARN_TARGETS[label]}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </section>
    );
}

// ── Shared ───────────────────────────────────────────────────────────────────

function SectionHeading({
    id,
    icon,
    count,
    children,
}: {
    id: string;
    icon: string;
    count?: number;
    children: React.ReactNode;
}) {
    return (
        <h2 id={id} className="audit-print-h2">
            <Icon category="standard" name={icon} size="small" assistiveText={{ label: '' }} />
            <span>{children}</span>
            {count === undefined ? null : <span className="audit-print-h2__count">{count}</span>}
        </h2>
    );
}
