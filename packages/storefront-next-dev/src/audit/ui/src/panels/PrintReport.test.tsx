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
 *
 * @vitest-environment jsdom
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../__fixtures__/audit-result.json';
import type { AuditResult, Recommendation } from '../types';
import type { Evaluation } from '../lib/audit';
import { clampLines, printDate, printTitle } from '../lib/print';
import { PrintApp, PrintReport } from './PrintReport';

const result = fixture as unknown as AuditResult;
// The stored guidance would win over the evaluations, so it is dropped here.
const withEvaluations = (evaluations: Evaluation[]): AuditResult => ({ ...result, summary: undefined, evaluations });

describe('PrintReport', () => {
    it('lays out every section of a finished report', () => {
        render(<PrintReport result={result} />);
        const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
        expect(headings).toEqual([
            'Launch readiness',
            'Performance by page',
            'Results by category',
            'Findings3',
            'Additional observations1',
            'Coverage gaps1',
            'About this report',
        ]);
    });

    it('shows every finding in full, grouped under its category', () => {
        const { container } = render(<PrintReport result={result} />);
        const cards = [...container.querySelectorAll('article.audit-print-finding')];
        const findings = result.evaluations.filter((item) => item.disposition === 'finding');
        for (const item of findings) {
            const card = cards.find((element) => element.textContent?.includes(item.ruleId)) as HTMLElement;
            expect(card, item.ruleId).toBeTruthy();
            expect(within(card).getByText(item.title)).toBeTruthy();
            if (item.remediation) expect(card.textContent).toContain('Recommended fix');
        }
        const groups = [...container.querySelectorAll('.audit-print-group__title')].map(
            (title) => title.firstChild?.textContent
        );
        expect(groups).toEqual(['Performance', 'Accessibility']);
    });

    it('has nothing interactive and embeds no reports', () => {
        const { container } = render(<PrintReport result={result} />);
        expect(container.querySelectorAll('button, select, input, iframe, a[href]')).toHaveLength(0);
    });

    it('lists manual-review rules and passed checks when there are any', () => {
        const base = result.evaluations[0] as Evaluation;
        render(
            <PrintReport
                result={withEvaluations([
                    {
                        ...base,
                        ruleId: 'performance/a',
                        title: 'Rule A',
                        disposition: 'not-verified',
                        summary: 'No login.',
                    },
                    { ...base, ruleId: 'performance/b', title: 'Rule B', disposition: 'pass', summary: 'Fine.' },
                    {
                        ...base,
                        ruleId: 'performance/c',
                        title: 'Rule C',
                        disposition: 'not-applicable',
                        summary: 'None.',
                    },
                ])}
            />
        );
        expect(screen.getByRole('heading', { name: /Needs manual review/ })).toBeTruthy();
        expect(screen.getByText('No login.')).toBeTruthy();
        expect(screen.getByRole('heading', { name: /Passed checks/ })).toBeTruthy();
        expect(screen.getByText('Rule B')).toBeTruthy();
        expect(screen.getByText('Rule C')).toBeTruthy();
        expect(screen.getByText('The audit confirmed no findings.')).toBeTruthy();
        expect(screen.getByText('Ready to launch')).toBeTruthy();
    });

    it('takes the verdict from the result, or derives it from the findings', () => {
        render(<PrintReport result={{ ...result, summary: undefined }} />);
        expect(screen.getByText('Launch with fixes')).toBeTruthy();
    });
});

describe('PrintReport structured details', () => {
    it("prints the waterfall's calls to review and the bundle recommendations", () => {
        const waterfall = result.evaluations.find((item) => item.waterfall);
        const recommendation: Recommendation = {
            pages: ['pdp'],
            title: 'Load the PDP carousels when they near the viewport',
            change: 'lazy-component',
            trigger: 'visible',
            target: 'src/components/product-recommendations/index.tsx',
            how: 'Replace the static import with `lazy()`.',
            files: [{ file: 'src/routes/_app.p.$.tsx', line: 34 }],
            savings: [{ page: 'pdp', bytes: 20480, upTo: true }],
        } as Recommendation;
        const bundle = {
            ...(waterfall as Evaluation),
            ruleId: 'performance/reduce-javascript-on-load',
            title: 'Too much JavaScript on load',
            waterfall: undefined,
            recommendations: [recommendation],
        };
        render(<PrintReport result={withEvaluations([waterfall as Evaluation, bundle])} />);

        expect(screen.getAllByText('Calls to review').length).toBeGreaterThan(0);
        expect(screen.getByText('Recommendations')).toBeTruthy();
        expect(screen.getByText('Load the PDP carousels when they near the viewport')).toBeTruthy();
        expect(screen.getByText(/Saves up to 20(\.0)? KB up front on/)).toBeTruthy();
        expect(screen.getByText('src/routes/_app.p.$.tsx:34')).toBeTruthy();
    });
});

describe('print helpers', () => {
    it("titles the document after the audited site's host, else the project", () => {
        const home = result.pages.find((page) => page.label === 'home') ?? result.pages[0];
        expect(printTitle(result)).toBe(`${new URL(home?.url ?? '').host} — Pre-Launch Site Audit`);
        expect(printTitle({ ...result, pages: [] })).toBe(`${result.project.name} — Pre-Launch Site Audit`);
        expect(printTitle({ ...result, pages: [], project: {} })).toBe('Storefront — Pre-Launch Site Audit');
    });

    it('writes dates out in UTC and leaves anything unparseable alone', () => {
        expect(printDate('2026-10-14T10:26:00.000Z')).toBe('October 14, 2026 at 10:26 AM UTC');
        expect(printDate('not a date')).toBe('not a date');
    });

    it('cuts long evidence and says how much was left out', () => {
        expect(clampLines('a\nb', 2)).toBe('a\nb');
        expect(clampLines('a\nb\nc\nd', 2)).toBe('a\nb\n… 2 more lines');
        expect(clampLines('a\nb\nc', 2)).toBe('a\nb\n… 1 more line');
    });
});

describe('PrintApp', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        document.documentElement.removeAttribute('data-print-state');
        document.documentElement.removeAttribute('data-print-error');
    });

    it('tells the printer at once when the result is unavailable', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(() => Promise.resolve(new Response('', { status: 404 })))
        );
        render(<PrintApp />);
        await waitFor(() => expect(document.documentElement.getAttribute('data-print-state')).toBe('error'));
        expect(document.documentElement.getAttribute('data-print-error')).toBe(
            'the audit result is unavailable (HTTP 404)'
        );
    });

    it('tells the printer at once when the file is not an audit result', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(() => Promise.resolve(Response.json(null)))
        );
        render(<PrintApp />);
        await waitFor(() => expect(document.documentElement.getAttribute('data-print-state')).toBe('error'));
        expect(document.documentElement.getAttribute('data-print-error')).toBe('the file is not a site audit result');
    });

    it('tells the printer at once when the result cannot be rendered', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        // The right top-level shape, but a finding with none of its fields.
        const broken = { run: {}, project: {}, pages: [], evaluations: [{ disposition: 'finding', severity: 'high' }] };
        vi.stubGlobal(
            'fetch',
            vi.fn(() => Promise.resolve(Response.json(broken)))
        );
        render(<PrintApp />);
        await waitFor(() => expect(document.documentElement.getAttribute('data-print-state')).toBe('error'));
        expect(document.documentElement.getAttribute('data-print-error')).toMatch(/^the report failed to render: /);
    });
});
