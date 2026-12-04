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
import { describe, expect, it } from 'vitest';
import { analyzeCalls, matchesModule, mayUsePlaceholders, moduleAddresses } from './analyze-calls';

const MODULE = '@/graphql/generated/in-process/gql';
const analyze = (code: string, file = 'src/page.ts', declared = MODULE) => analyzeCalls(code, file, declared);
const texts = (code: string, file?: string, declared?: string) =>
    analyze(code, file, declared).map((call) => call.text);

describe('moduleAddresses', () => {
    it('lists none for an omitted address, one for a string and every entry of an array', () => {
        expect(moduleAddresses(undefined)).toEqual([]);
        expect(moduleAddresses('@/gql')).toEqual(['@/gql']);
        expect(moduleAddresses(['@/gql', './src/gql'])).toEqual(['@/gql', './src/gql']);
    });
});

describe('matchesModule', () => {
    it('matches an exact specifier verbatim', () => {
        expect(matchesModule(MODULE, 'src/a.ts', MODULE)).toBe(true);
        expect(matchesModule(`${MODULE}.ts`, 'src/a.ts', MODULE)).toBe(false);
        expect(matchesModule('./gql', 'src/a.ts', MODULE)).toBe(false);
    });

    it('resolves a ./ address against the project root and relative imports lexically', () => {
        const declared = './src/graphql/generated/in-process/gql';
        expect(matchesModule('./graphql/generated/in-process/gql', 'src/a.ts', declared)).toBe(true);
        expect(matchesModule('../graphql/generated/in-process/gql.js', 'src/routes/a.ts', declared)).toBe(true);
        expect(matchesModule('./other', 'src/a.ts', declared)).toBe(false);
        expect(matchesModule('src/graphql/generated/in-process/gql', 'src/a.ts', declared)).toBe(false);
        expect(matchesModule('.\\graphql\\generated\\in-process\\gql', 'src\\a.ts', declared)).toBe(true);
    });
});

describe('mayUsePlaceholders', () => {
    it('is true for imports of the module in either quote style, across comments', () => {
        expect(mayUsePlaceholders(`import { gql } from '${MODULE}';`, 'src/a.ts', MODULE)).toBe(true);
        expect(mayUsePlaceholders(`import { gql } from "${MODULE}";`, 'src/a.ts', MODULE)).toBe(true);
        expect(mayUsePlaceholders(`import { gql } from /* x */ // y\n '${MODULE}';`, 'src/a.ts', MODULE)).toBe(true);
    });

    it('is false without an import of the module', () => {
        expect(mayUsePlaceholders('const gql = 1;', 'src/a.ts', MODULE)).toBe(false);
        expect(mayUsePlaceholders(`import { x } from 'other';`, 'src/a.ts', MODULE)).toBe(false);
    });

    it('keeps a specifier with an escape because its cooked value is unknown', () => {
        expect(mayUsePlaceholders(`import { gql } from '@/graphql\\u002Fx';`, 'src/a.ts', MODULE)).toBe(true);
    });

    it('resolves relative imports for a ./ address', () => {
        expect(mayUsePlaceholders(`import { gql } from './gql';`, 'src/g/a.ts', './src/g/gql')).toBe(true);
        expect(mayUsePlaceholders(`import { gql } from './gql';`, 'src/h/a.ts', './src/g/gql')).toBe(false);
    });
});

describe('analyzeCalls', () => {
    it('returns the text of gql and graphql calls in source order', () => {
        const code = `import { gql, graphql } from '${MODULE}';
            const a = gql('query A { a }');
            const b = graphql("query B { b }");`;
        const calls = analyze(code);
        expect(calls.map((call) => call.text)).toEqual(['query A { a }', 'query B { b }']);
        expect(calls[0]?.node.loc?.start.line).toBe(2);
        expect(calls.map((call) => call.name)).toEqual(['gql', 'graphql']);
        expect(calls[0]?.binding.identifier.name).toBe('gql');
    });

    it('reports the line the literal starts on, which differs from the call line when the argument wraps', () => {
        const code = `import { gql } from '${MODULE}';\nconst a = gql(\n    /* note */\n    (\n        \`query A {\n a }\`\n    ) as const\n);\nconst b = gql('query B { b }');`;
        const calls = analyze(code);
        expect(calls.map((call) => call.node.loc?.start.line)).toEqual([2, 9]);
        expect(calls.map((call) => call.textLine)).toEqual([5, 9]);
    });

    it('accepts renamed imports, string-literal import names and relative addresses', () => {
        expect(texts(`import { gql as q } from '${MODULE}'; q('query A { a }');`)).toEqual(['query A { a }']);
        expect(texts(`import { 'gql' as q } from '${MODULE}'; q('query A { a }');`)).toEqual(['query A { a }']);
        expect(texts(`import { gql } from '../gql.js'; gql('query A { a }');`, 'src/routes/a.ts', './src/gql')).toEqual(
            ['query A { a }']
        );
    });

    it('accepts an expression-free template literal', () => {
        expect(texts(`import { gql } from '${MODULE}'; gql(\`query A {\n a }\`);`)).toEqual(['query A {\n a }']);
    });

    it.each([
        "gql('query A { a }' as const)",
        "gql('query A { a }' satisfies string)",
        "gql(<string>'query A { a }')",
        "gql('query A { a }'!)",
        "gql((('query A { a }')))",
        "(gql as typeof gql)('query A { a }')",
        "(gql)('query A { a }')",
    ])('looks through assertions and parentheses: %s', (call) => {
        expect(texts(`import { gql } from '${MODULE}'; ${call};`)).toEqual(['query A { a }']);
    });

    it('parses TSX with JSX and decorators', () => {
        const code = `import { gql } from '${MODULE}';
            @dec class A { m(@dec x: string) { return <div>{gql('query A { a }')}</div>; } }`;
        expect(texts(code, 'src/a.tsx')).toEqual(['query A { a }']);
    });

    it.each([
        ["import { gql } from 'other'; gql('query A { a }');", 'another module'],
        [`import { x as gql } from '${MODULE}'; gql('query A { a }');`, 'a different exported name'],
        [`import { other } from '${MODULE}'; other('query A { a }');`, 'another export'],
        [`import type { gql } from '${MODULE}'; gql('query A { a }');`, 'a type-only declaration'],
        [`import * as ns from '${MODULE}'; ns.gql('query A { a }');`, 'a namespace import'],
        [`import gql from '${MODULE}'; gql('query A { a }');`, 'a default import'],
        [`import { gql } from '${MODULE}'; { const gql = (s: string) => s; gql('query A { a }'); }`, 'a shadowed name'],
        ["gql('query A { a }');", 'an undeclared global'],
        [`import { gql } from '${MODULE}'; const f = gql; f('query A { a }');`, 'a local alias'],
        [`import { gql } from '${MODULE}'; foo.gql('query A { a }'); (0, f)('x');`, 'a member call'],
    ])('does not recognize %s (%s)', (code) => {
        expect(analyze(code)).toEqual([]);
    });

    it('ignores a per-specifier type import', () => {
        expect(analyze(`import { type gql } from '${MODULE}'; gql('query A { a }');`)).toEqual([]);
    });

    it.each([
        ['no argument', 'gql()'],
        ['two arguments', "gql('query A { a }', 1)"],
        ['an identifier', 'gql(source)'],
        ['a template with an expression', 'gql(`query ${name} { a }`)'],
        ['a concatenation', "gql('query A' + ' { a }')"],
        ['a number', 'gql(1)'],
        ['a spread', 'gql(...args)'],
    ])('rejects %s with file:line:col', (_, call) => {
        expect(() => analyze(`import { gql } from '${MODULE}';\n  const a = ${call};`, 'src/routes/page.ts')).toThrow(
            /^src\/routes\/page\.ts:2:13: gql\(\) needs exactly one string literal/
        );
    });

    it('names the alias that was called in the diagnostic', () => {
        expect(() => analyze(`import { graphql as q } from '${MODULE}'; q();`)).toThrow(/: graphql\(\) needs/);
    });

    it('rejects a reassigned placeholder import', () => {
        const code = `import { gql } from '${MODULE}';\ngql = other;\ngql('query A { a }');`;
        expect(() => analyze(code)).toThrow(/^src\/page\.ts:3:1: gql import is reassigned/);
    });

    it('does not reject a reassigned unrelated import', () => {
        expect(analyze(`import { gql } from 'other'; gql = other; gql('query A { a }');`)).toEqual([]);
    });

    it('throws a SyntaxError for unparsable source', () => {
        expect(() => analyze(`import { gql } from '${MODULE}'; const = ;`)).toThrow(SyntaxError);
    });
});
