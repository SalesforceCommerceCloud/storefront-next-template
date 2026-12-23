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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readEffectTypes } from './generate-effect-types';

const HEADER = '/** header */\n';
const HANDLERS = 'src/graphql/handlers.ts';
const OUTPUT = 'src/graphql/generated/effect-types.ts';

let root: string;

function put(path: string, text: string) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
}

/** Renders the types of `effectHandlers` exported by `src/graphql/handlers.ts`. */
const render = async (source: string, options: { output?: string; handlers?: string; tsconfig?: string } = {}) => {
    put(HANDLERS, source);
    const { text } = await readEffectTypes({
        root,
        handlers: { module: options.handlers ?? HANDLERS, export: 'effectHandlers' },
        file: options.output ?? OUTPUT,
        header: HEADER,
        tsconfig: options.tsconfig,
    });
    return text;
};

/** The text of the types read with the given options. */
const textOf = async (input: Parameters<typeof readEffectTypes>[0]) => (await readEffectTypes(input)).text;

/** The text after the header, imports and local declarations included. */
const body = (text: string) => text.slice(HEADER.length).trim();

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'effect-types-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the effect types text', () => {
    describe('the interface', () => {
        it('lists every handler with the type of its payload, and void for a handler without one', async () => {
            const text = await render(`
                import type { Basket } from '@/scapi';
                import type { Auth } from '@/auth';
                import { destroy } from '@/unused';
                export const effectHandlers = {
                    basket: (context, basket: Basket) => destroy(context, basket),
                    basketCleared: (context) => destroy(context),
                    auth: (context, response: Auth) => destroy(context, response),
                };
            `);
            expect(body(text)).toBe(
                [
                    "import type { Auth } from '@/auth';",
                    "import type { Basket } from '@/scapi';",
                    '',
                    'export interface GraphqlEffects {',
                    '    basket: Basket;',
                    '    basketCleared: void;',
                    '    auth: Auth;',
                    '}',
                ].join('\n')
            );
        });

        it('starts with the given header', async () => {
            const text = await render(`export const effectHandlers = { a: (context, a: string) => undefined };`);
            expect(text.startsWith(HEADER)).toBe(true);
        });

        it('produces the same text on every run', async () => {
            const source = `
                import type { B } from 'b';
                import type { A } from 'a';
                export const effectHandlers = { x: (c, p: A) => undefined, y: (c, p: B) => undefined };
            `;
            expect(await render(source)).toBe(await render(source));
        });

        it('is an empty interface for no handlers', async () => {
            const text = await render(`export const effectHandlers = {};`);
            expect(body(text)).toBe('export interface GraphqlEffects {\n}');
        });

        it('keeps quoted handler names', async () => {
            const text = await render(
                `export const effectHandlers = { 'basket-updated': (c, p: string) => undefined };`
            );
            expect(text).toContain(`    'basket-updated': string;`);
        });

        it('carries the doc comment of a handler to its member', async () => {
            const text = await render(`
                export const effectHandlers = {
                    /**
                     * The basket after a change.
                     * @example a basket
                     */
                    basket: (c, p: string) => undefined,
                };
            `);
            expect(body(text)).toBe(
                [
                    'export interface GraphqlEffects {',
                    '    /**',
                    '     * The basket after a change.',
                    '     * @example a basket',
                    '     */',
                    '    basket: string;',
                    '}',
                ].join('\n')
            );
        });
    });

    describe('the handlers declaration', () => {
        it.each([
            ['satisfies', `export const effectHandlers = { a: (c, p: string) => undefined } satisfies Handlers;`],
            ['as const', `export const effectHandlers = { a: (c, p: string) => undefined } as const;`],
            ['parentheses', `export const effectHandlers = ({ a: (c, p: string) => undefined });`],
            ['a type assertion', `export const effectHandlers = <Handlers>{ a: (c, p: string) => undefined };`],
            [
                'several wrappers',
                `export const effectHandlers = ({ a: (c, p: string) => undefined } as const) satisfies Handlers;`,
            ],
        ])('reads through %s', async (_name, declaration) => {
            const text = await render(`type Handlers = unknown;\n${declaration}`);
            expect(text).toContain('    a: string;');
        });

        it('finds a declaration that is not exported', async () => {
            const text = await render(`const effectHandlers = { a: (c, p: string) => undefined };`);
            expect(text).toContain('    a: string;');
        });

        it('follows a re-export of the declaration', async () => {
            put('src/graphql/real.ts', `export const effectHandlers = { a: (c, p: string) => undefined };`);
            put('src/graphql/barrel.ts', `export { effectHandlers } from './real';`);
            const text = await textOf({
                root,
                handlers: { module: 'src/graphql/barrel.ts', export: 'effectHandlers' },
                file: OUTPUT,
                header: HEADER,
            });
            expect(text).toContain('    a: string;');
        });

        it('follows an export under another name and an export star', async () => {
            put('src/graphql/real.ts', `export const renamed = { a: (c, p: string) => undefined };`);
            put('src/graphql/star.ts', `export * from './real';`);
            put('src/graphql/barrel.ts', `export { renamed as effectHandlers } from './star';`);
            const text = await textOf({
                root,
                handlers: { module: 'src/graphql/barrel.ts', export: 'effectHandlers' },
                file: OUTPUT,
                header: HEADER,
            });
            expect(text).toContain('    a: string;');
        });

        it('follows an import of the declaration', async () => {
            put('src/graphql/real.ts', `export const effectHandlers = { a: (c, p: string) => undefined };`);
            const text = await render(`import { effectHandlers } from './real';\nexport { effectHandlers };`);
            expect(text).toContain('    a: string;');
        });

        it('reports a declaration that is not found, with the module', async () => {
            await expect(render(`export const other = {};`)).rejects.toThrow(
                /effectHandlers is not declared in src\/graphql\/handlers\.ts/
            );
        });

        it('reports a module that does not exist', async () => {
            await expect(render('', { handlers: 'src/graphql/missing.ts' })).rejects.toThrow(
                /src\/graphql\/missing\.ts does not exist/
            );
        });

        it('reports a declaration that is not an object literal', async () => {
            await expect(render(`export const effectHandlers = createHandlers();`)).rejects.toThrow(
                /effectHandlers must be an object literal/
            );
            await expect(render(`export function effectHandlers() {}`)).rejects.toThrow(
                /effectHandlers must be an object literal/
            );
        });

        it('reports a re-export cycle instead of looping', async () => {
            put('src/graphql/a.ts', `export { effectHandlers } from './b';`);
            put('src/graphql/b.ts', `export { effectHandlers } from './a';`);
            await expect(
                textOf({
                    root,
                    handlers: { module: 'src/graphql/a.ts', export: 'effectHandlers' },
                    file: OUTPUT,
                    header: HEADER,
                })
            ).rejects.toThrow(/effectHandlers is not declared in src\/graphql\/a\.ts/);
        });
    });

    describe('the handler forms', () => {
        it('reads arrow functions, function expressions, async functions and methods', async () => {
            const text = await render(`
                export const effectHandlers = {
                    arrow: (c, p: string) => undefined,
                    expression: function (c, p: number) {},
                    asyncArrow: async (c, p: boolean) => {},
                    method(c, p: bigint) {},
                    asyncMethod: async function named(c, p: symbol) {},
                    parenthesized: ((c, p: null) => undefined),
                    asserted: ((c, p: undefined) => undefined) as unknown,
                };
            `);
            expect(text).toContain('    arrow: string;');
            expect(text).toContain('    expression: number;');
            expect(text).toContain('    asyncArrow: boolean;');
            expect(text).toContain('    method: bigint;');
            expect(text).toContain('    asyncMethod: symbol;');
            expect(text).toContain('    parenthesized: null;');
            expect(text).toContain('    asserted: undefined;');
        });

        it('reads a handler that is a function declared in the same module', async () => {
            const text = await render(`
                function onBasket(context, basket: string) {}
                const onAuth = (context, auth: number) => undefined;
                const onClear = function (context) {};
                export const effectHandlers = { basket: onBasket, auth: onAuth, clear: onClear };
            `);
            expect(text).toContain('    basket: string;');
            expect(text).toContain('    auth: number;');
            expect(text).toContain('    clear: void;');
        });

        it('reads a shorthand property', async () => {
            const text = await render(`
                function basket(context, payload: string) {}
                export const effectHandlers = { basket };
            `);
            expect(text).toContain('    basket: string;');
        });

        it('reads a handler imported from another module, with the imports of that module', async () => {
            put(
                'src/graphql/handlers/basket.ts',
                `
                import type { Basket } from '../shapes';
                export function onBasket(context, basket: Basket) {}
            `
            );
            put('src/graphql/shapes.ts', `export interface Basket {}`);
            const text = await render(`
                import { onBasket } from './handlers/basket';
                export const effectHandlers = { basket: onBasket };
            `);
            expect(body(text)).toBe(
                [
                    "import type { Basket } from '../shapes';",
                    '',
                    'export interface GraphqlEffects {',
                    '    basket: Basket;',
                    '}',
                ].join('\n')
            );
        });

        it('follows an imported handler through a renamed import and a barrel', async () => {
            put('src/graphql/handlers/basket.ts', `export const onBasket = (context, basket: string) => undefined;`);
            put('src/graphql/handlers/index.ts', `export { onBasket as handleBasket } from './basket';`);
            const text = await render(`
                import { handleBasket as basket } from './handlers/index';
                export const effectHandlers = { basket };
            `);
            expect(text).toContain('    basket: string;');
        });

        it.each([
            ['an arrow function', 'export default (context, basket: string) => undefined;'],
            ['a function declaration', 'export default function onBasket(context, basket: string) {}'],
            ['an anonymous function declaration', 'export default function (context, basket: string) {}'],
            ['a named function', 'const onBasket = (context, basket: string) => undefined;\nexport default onBasket;'],
            [
                'an export clause',
                'const onBasket = (context, basket: string) => undefined;\nexport { onBasket as default };',
            ],
        ])('reads a handler imported as the default export, written as %s', async (_form, source) => {
            put('src/graphql/handlers/basket.ts', source);
            const text = await render(`
                import basket from './handlers/basket';
                export const effectHandlers = { basket };
            `);
            expect(text).toContain('    basket: string;');
        });

        it('follows a default export through a barrel', async () => {
            put('src/graphql/handlers/basket.ts', `export default (context, basket: string) => undefined;`);
            put('src/graphql/handlers/index.ts', `export { default as handleBasket } from './basket';`);
            put('src/graphql/handlers/again.ts', `export { default } from './basket';`);
            const text = await render(`
                import { handleBasket as basket } from './handlers/index';
                import cleared from './handlers/again';
                export const effectHandlers = { basket, cleared };
            `);
            expect(text).toContain('    basket: string;');
            expect(text).toContain('    cleared: string;');
        });

        it('does not follow a default export through `export *`', async () => {
            put('src/graphql/handlers/basket.ts', `export default (context, basket: string) => undefined;`);
            put('src/graphql/handlers/index.ts', `export * from './basket';`);
            await expect(
                render(`
                    import basket from './handlers/index';
                    export const effectHandlers = { basket };
                `)
            ).rejects.toThrow('Effect "basket": the handler is not a function');
        });

        it('rejects a default export that is not a function', async () => {
            put('src/graphql/handlers/basket.ts', `export default 42;`);
            await expect(
                render(`
                    import basket from './handlers/basket';
                    export const effectHandlers = { basket };
                `)
            ).rejects.toThrow('Effect "basket": the handler is not a function');
        });

        it('reads the second parameter of a destructuring handler', async () => {
            const text = await render(`
                export const effectHandlers = {
                    basket: ({ routerContext }, { id }: { id: string }) => undefined,
                };
            `);
            expect(text).toContain('    basket: { id: string };');
        });

        it('is void for a handler that declares no payload and for a payload typed void', async () => {
            const text = await render(`
                export const effectHandlers = {
                    none: () => undefined,
                    contextOnly: (context) => undefined,
                    explicit: (context, payload: void) => undefined,
                };
            `);
            expect(text).toContain('    none: void;');
            expect(text).toContain('    contextOnly: void;');
            expect(text).toContain('    explicit: void;');
        });

        it('adds undefined to an optional payload', async () => {
            const text = await render(`
                export const effectHandlers = {
                    question: (context, payload?: string) => undefined,
                    initialized: (context, payload: string = 'x') => undefined,
                    callback: (context, payload?: () => void) => undefined,
                    union: (context, payload?: 'a' | 'b') => undefined,
                };
            `);
            expect(text).toContain('    question: string | undefined;');
            expect(text).toContain('    initialized: string | undefined;');
            expect(text).toContain('    callback: (() => void) | undefined;');
            expect(text).toContain(`    union: 'a' | 'b' | undefined;`);
        });

        it('parenthesizes an optional constructor or conditional payload, so undefined joins the whole type', async () => {
            const text = await render(`
                export const effectHandlers = {
                    constructed: (context, payload?: new () => Date) => undefined,
                    conditional: (context, payload?: string extends string ? 'a' : 'b') => undefined,
                };
            `);
            expect(text).toContain('    constructed: (new () => Date) | undefined;');
            expect(text).toContain(`    conditional: (string extends string ? 'a' : 'b') | undefined;`);
        });

        it.each([
            [
                'an unannotated payload',
                `a: (context, payload) => undefined`,
                /Effect "a": the payload parameter needs a type annotation/,
            ],
            [
                'a rest parameter',
                `a: (context, ...payloads: string[]) => undefined`,
                /Effect "a": the payload must not be a rest parameter/,
            ],
            ['a spread', `...other`, /spread entries cannot be read/],
            ['a value that is no function', `a: 1`, /Effect "a": the handler is not a function/],
            ['a call', `a: wrap((c, p: string) => undefined)`, /Effect "a": the handler is not a function/],
            ['a getter', `get a() { return 1; }`, /Effect "a": the handler is not a function/],
            ['a computed name', `[name]: (c, p: string) => undefined`, /computed names cannot be read/],
        ])('rejects %s', async (_name, entry, message) => {
            await expect(
                render(`const name = 'a'; const other = {}; export const effectHandlers = { ${entry} };`)
            ).rejects.toThrow(message);
        });

        it('rejects a payload that uses a type parameter of its handler', async () => {
            await expect(render(`export const effectHandlers = { a: <T>(c, p: T) => undefined };`)).rejects.toThrow(
                /the payload uses the type parameter T of its handler/
            );
        });

        it('rejects a handler that names something that is not a function', async () => {
            await expect(render(`const basket = 1; export const effectHandlers = { basket };`)).rejects.toThrow(
                /Effect "basket": the handler is not a function/
            );
        });

        it('rejects a handler that names a function that is not found', async () => {
            await expect(render(`export const effectHandlers = { basket };`)).rejects.toThrow(
                /Effect "basket": the handler is not a function/
            );
        });
    });

    describe('imports', () => {
        it('writes aliased, default and namespace imports as type imports', async () => {
            const text = await render(`
                import type { Basket as ScapiBasket } from '@/scapi';
                import Money from '@/money';
                import * as shapes from '@/shapes';
                export const effectHandlers = {
                    a: (c, p: ScapiBasket) => undefined,
                    b: (c, p: Money) => undefined,
                    c: (c, p: shapes.Auth.Response) => undefined,
                };
            `);
            expect(body(text)).toBe(
                [
                    "import type Money from '@/money';",
                    "import type { Basket as ScapiBasket } from '@/scapi';",
                    "import type * as shapes from '@/shapes';",
                    '',
                    'export interface GraphqlEffects {',
                    '    a: ScapiBasket;',
                    '    b: Money;',
                    '    c: shapes.Auth.Response;',
                    '}',
                ].join('\n')
            );
        });

        it('imports a name once and merges the names of a module into one statement', async () => {
            const text = await render(`
                import type { A, B, C } from 'lib';
                export const effectHandlers = {
                    x: (c, p: A) => undefined,
                    y: (c, p: A | B) => undefined,
                    z: (c, p: Record<string, C>) => undefined,
                };
            `);
            expect(text.match(/^import /gm)).toHaveLength(1);
            expect(text).toContain("import type { A, B, C } from 'lib';");
        });

        it('imports the root of a namespaced name, a type query and a heritage name', async () => {
            const text = await render(`
                import type { ShopperBasketsV2 } from '@/scapi';
                import { settings } from '@/settings';
                export const effectHandlers = {
                    a: (c, p: ShopperBasketsV2.schemas['Basket']) => undefined,
                    b: (c, p: typeof settings) => undefined,
                    c: (c, p: typeof settings.nested) => undefined,
                };
            `);
            expect(text).toContain("import type { ShopperBasketsV2 } from '@/scapi';");
            expect(text).toContain("import type { settings } from '@/settings';");
            expect(text).toContain("    a: ShopperBasketsV2.schemas['Basket'];");
            expect(text).toContain('    b: typeof settings;');
            expect(text).toContain('    c: typeof settings.nested;');
        });

        it('rewrites relative specifiers to be relative to the generated file', async () => {
            put('src/graphql/shapes.ts', `export interface Basket {}`);
            const text = await render(
                `
                import type { Basket } from './shapes';
                import type { Other } from '../other';
                export const effectHandlers = { a: (c, p: Basket) => undefined, b: (c, p: Other) => undefined };
            `,
                { output: 'src/graphql/generated/effect-types.ts' }
            );
            expect(text).toContain("import type { Basket } from '../shapes';");
            expect(text).toContain("import type { Other } from '../../other';");
        });

        it('writes a specifier as ./ when the shapes sit next to the generated file', async () => {
            const text = await render(
                `
                import type { Basket } from './shapes';
                export const effectHandlers = { a: (c, p: Basket) => undefined };
            `,
                { output: 'src/graphql/effect-types.ts' }
            );
            expect(text).toContain("import type { Basket } from './shapes';");
        });

        it('keeps an extension that the specifier carries', async () => {
            const text = await render(
                `
                import type { Basket } from './shapes.js';
                export const effectHandlers = { a: (c, p: Basket) => undefined };
            `,
                { output: 'src/other/effect-types.ts' }
            );
            expect(text).toContain("import type { Basket } from '../graphql/shapes.js';");
        });

        it('rewrites the specifier of an inline import type', async () => {
            const text = await render(
                `
                export const effectHandlers = {
                    a: (c, p: import('./shapes').Basket) => undefined,
                    b: (c, p: import("@/scapi").Basket) => undefined,
                    c: (c, p: import('lib').Namespace.Type<string>) => undefined,
                };
            `,
                { output: 'src/graphql/generated/effect-types.ts' }
            );
            expect(text).toContain("    a: import('../shapes').Basket;");
            expect(text).toContain('    b: import("@/scapi").Basket;');
            expect(text).toContain("    c: import('lib').Namespace.Type<string>;");
        });

        it('does not import a name the payload types do not use', async () => {
            const text = await render(`
                import type { Used, Unused } from 'lib';
                import { runtime } from 'runtime';
                export const effectHandlers = { a: (c, p: Used) => runtime(c, p) };
            `);
            expect(text).toContain("import type { Used } from 'lib';");
            expect(text).not.toContain('Unused');
            expect(text).not.toContain('runtime');
        });

        it('rejects two different things under one name', async () => {
            put(
                'src/graphql/other.ts',
                `import type { Basket } from 'second';\nexport const onOther = (c, p: Basket) => undefined;`
            );
            await expect(
                render(`
                    import type { Basket } from 'first';
                    import { onOther } from './other';
                    export const effectHandlers = { a: (c, p: Basket) => undefined, b: onOther };
                `)
            ).rejects.toThrow(/Basket is used for two different types: .*first.* and .*second/);
        });

        it('rejects one name imported from the same module in two ways', async () => {
            put(
                'src/graphql/other.ts',
                `import Basket from 'shared';\nexport const onOther = (c, p: Basket) => undefined;`
            );
            await expect(
                render(`
                    import type { Basket } from 'shared';
                    import { onOther } from './other';
                    export const effectHandlers = { a: (c, p: Basket) => undefined, b: onOther };
                `)
            ).rejects.toThrow(/Basket is used for two different types/);
        });

        it('accepts the same name from the same module found through two files', async () => {
            put(
                'src/graphql/other.ts',
                `import type { Basket } from 'first';\nexport const onOther = (c, p: Basket) => undefined;`
            );
            const text = await render(`
                import type { Basket } from 'first';
                import { onOther } from './other';
                export const effectHandlers = { a: (c, p: Basket) => undefined, b: onOther };
            `);
            expect(text.match(/^import /gm)).toHaveLength(1);
        });

        it('resolves the module of a handler through the paths of the tsconfig', async () => {
            put('tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/*'] } } }));
            put(
                'src/graphql/handlers/basket.ts',
                `import type { Basket } from '../shapes';\nexport const onBasket = (c, p: Basket) => undefined;`
            );
            put('src/graphql/shapes.ts', `export interface Basket {}`);
            const text = await render(
                `
                import { onBasket } from '@/graphql/handlers/basket';
                export const effectHandlers = { basket: onBasket };
            `,
                { tsconfig: 'tsconfig.json' }
            );
            expect(text).toContain("import type { Basket } from '../shapes';");
        });

        it('resolves a path alias with several fallbacks in order', async () => {
            put(
                'tsconfig.json',
                JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/override/*', './src/*'] } } })
            );
            put('src/graphql/handlers/basket.ts', `export const onBasket = (c, p: string) => undefined;`);
            const text = await render(
                `
                import { onBasket } from '@/graphql/handlers/basket';
                export const effectHandlers = { basket: onBasket };
            `,
                { tsconfig: 'tsconfig.json' }
            );
            expect(text).toContain('    basket: string;');
        });

        it('reports a handler module that cannot be resolved', async () => {
            await expect(
                render(`
                    import { onBasket } from '@/graphql/missing';
                    export const effectHandlers = { basket: onBasket };
                `)
            ).rejects.toThrow(/Effect "basket": cannot resolve "@\/graphql\/missing" from src\/graphql\/handlers\.ts/);
        });

        it('reports a tsconfig that does not exist', async () => {
            await expect(render(`export const effectHandlers = {};`, { tsconfig: 'missing.json' })).rejects.toThrow(
                /tsconfig missing\.json does not exist/
            );
        });
    });

    describe('local declarations', () => {
        it('copies a type alias and an interface that a payload uses', async () => {
            const text = await render(`
                import type { Basket } from '@/scapi';
                type Reason = 'expired' | 'replaced';
                interface Notice { reason: Reason; basket: Basket }
                export const effectHandlers = { notice: (c, p: Notice) => undefined };
            `);
            expect(body(text)).toBe(
                [
                    "import type { Basket } from '@/scapi';",
                    '',
                    "type Reason = 'expired' | 'replaced';",
                    '',
                    'interface Notice { reason: Reason; basket: Basket }',
                    '',
                    'export interface GraphqlEffects {',
                    '    notice: Notice;',
                    '}',
                ].join('\n')
            );
        });

        it('keeps the export keyword of a declaration that has it', async () => {
            const text = await render(`
                export type Reason = 'a';
                export const effectHandlers = { notice: (c, p: Reason) => undefined };
            `);
            expect(text).toContain("export type Reason = 'a';");
        });

        it('copies every declaration of a merged interface', async () => {
            const text = await render(`
                interface Notice { a: string }
                interface Notice { b: number }
                export const effectHandlers = { notice: (c, p: Notice) => undefined };
            `);
            expect(text).toContain('interface Notice { a: string }');
            expect(text).toContain('interface Notice { b: number }');
        });

        it('copies a declaration once, however often it is used', async () => {
            const text = await render(`
                type Id = string;
                export const effectHandlers = { a: (c, p: Id) => undefined, b: (c, p: Id[]) => undefined };
            `);
            expect(text.match(/type Id = string;/g)).toHaveLength(1);
        });

        it('copies declarations that refer to each other', async () => {
            const text = await render(`
                type Node = { children: Tree[] };
                type Tree = { root: Node };
                export const effectHandlers = { a: (c, p: Tree) => undefined };
            `);
            expect(text).toContain('type Tree = { root: Node };');
            expect(text).toContain('type Node = { children: Tree[] };');
        });

        it('copies a declaration of another module with the imports of that module', async () => {
            put(
                'src/graphql/handlers/basket.ts',
                `
                import type { Basket } from '../shapes';
                type Local = { basket: Basket };
                export const onBasket = (c, p: Local) => undefined;
            `
            );
            const text = await render(`
                import { onBasket } from './handlers/basket';
                export const effectHandlers = { basket: onBasket };
            `);
            expect(text).toContain("import type { Basket } from '../shapes';");
            expect(text).toContain('type Local = { basket: Basket };');
        });

        it('does not treat the type parameters of a declaration as names to find', async () => {
            const text = await render(`
                type Box<T> = { value: T; list: Array<T> };
                type Mapped<K extends string> = { [P in K]: P };
                type Unwrap<T> = T extends Promise<infer U> ? U : never;
                type Fn = <R>(value: R) => R;
                interface Holder<T = string> { method<M>(value: T, other: M): M }
                export const effectHandlers = {
                    box: (c, p: Box<string>) => undefined,
                    mapped: (c, p: Mapped<'a'>) => undefined,
                    unwrap: (c, p: Unwrap<Promise<string>>) => undefined,
                    fn: (c, p: Fn) => undefined,
                    holder: (c, p: Holder) => undefined,
                };
            `);
            expect(text).toContain('type Box<T> = { value: T; list: Array<T> };');
            expect(text).not.toMatch(/^type (T|K|P|U|R|M) /m);
            expect(text).toContain('type Mapped<K extends string> = { [P in K]: P };');
        });

        it('lets a type parameter hide an import of the same name', async () => {
            const text = await render(`
                import type { T } from 'lib';
                type Box<T> = { value: T };
                export const effectHandlers = { box: (c, p: Box<string>) => undefined };
            `);
            expect(text).not.toContain("from 'lib'");
        });

        it('leaves global types alone', async () => {
            const text = await render(`
                type Id = string;
                export const effectHandlers = {
                    a: (c, p: Pick<{ id: Id; name: string }, 'id'>) => undefined,
                    b: (c, p: Record<string, readonly Id[]>) => undefined,
                    c: (c, p: Partial<Date>) => undefined,
                };
            `);
            expect(text).toContain("    a: Pick<{ id: Id; name: string }, 'id'>;");
            expect(text).toContain('    b: Record<string, readonly Id[]>;');
            expect(text).toContain('    c: Partial<Date>;');
        });

        it.each([
            ['an enum', `enum Mode { A }`, 'Mode', /Mode is an enum/],
            ['a class', `class Mode {}`, 'Mode', /Mode is a class/],
        ])('rejects %s, which is a value and cannot be copied', async (_name, declaration, name, message) => {
            await expect(
                render(`${declaration}\nexport const effectHandlers = { a: (c, p: ${name}) => undefined };`)
            ).rejects.toThrow(message);
        });

        it('rejects a type query of a value declared in the module', async () => {
            await expect(
                render(`
                    const settings = { a: 1 };
                    export const effectHandlers = { a: (c, p: typeof settings) => undefined };
                `)
            ).rejects.toThrow(
                /typeof settings refers to a value declared in src\/graphql\/handlers\.ts; import it from a module/
            );
        });

        it('rejects a payload that refers to the generated type itself', async () => {
            await expect(
                render(`
                    import type { GraphqlEffects } from './generated/effect-types';
                    export const effectHandlers = { a: (c, p: GraphqlEffects['b']) => undefined, b: (c, p: string) => undefined };
                `)
            ).rejects.toThrow(/GraphqlEffects is the type this file generates/);
        });

        it('rejects a local declaration under the name of the generated type', async () => {
            await expect(
                render(`
                    type GraphqlEffects = string;
                    export const effectHandlers = { a: (c, p: GraphqlEffects) => undefined };
                `)
            ).rejects.toThrow(/GraphqlEffects is the type this file generates/);
        });
    });

    describe('declarations that need a closer look', () => {
        it('does not look for the names that infer declares', async () => {
            const text = await render(`
                type Item<T> = T extends (infer U)[] ? U : never;
                export const effectHandlers = { a: (c, p: Item<string[]>) => undefined };
            `);
            expect(text).toContain('type Item<T> = T extends (infer U)[] ? U : never;');
            expect(text).toContain('    a: Item<string[]>;');
        });

        it('imports what a local interface extends, qualified or not', async () => {
            const text = await render(`
                import type { Base } from 'base';
                import type * as ns from 'other';
                interface Derived extends Base, ns.Extra {}
                export const effectHandlers = { a: (c, p: Derived) => undefined };
            `);
            expect(text).toContain("import type { Base } from 'base';");
            expect(text).toContain("import type * as ns from 'other';");
            expect(text).toContain('interface Derived extends Base, ns.Extra {}');
        });

        it('rewrites every inline import type of one payload', async () => {
            put('src/shapes/a.ts', 'export type A = string;');
            put('src/shapes/b.ts', 'export type B = number;');
            const text = await render(`
                export const effectHandlers = {
                    a: (c, p: import('../shapes/a').A | import('../shapes/b').B) => undefined,
                };
            `);
            expect(text).toContain("a: import('../../shapes/a').A | import('../../shapes/b').B;");
        });

        it('carries the doc comment of a copied declaration', async () => {
            const text = await render(`
                /** A line. */
                type Line = { id: string };
                export const effectHandlers = { a: (c, p: Line) => undefined };
            `);
            expect(text).toContain('/** A line. */\ntype Line = { id: string };');
        });

        it.each([
            ['a function', 'function settings() {}'],
            ['a class', 'class settings {}'],
            ['an enum', 'enum settings { A }'],
        ])('rejects a type query of %s declared in the module', async (_name, declaration) => {
            await expect(
                render(`
                    ${declaration}
                    export const effectHandlers = { a: (c, p: typeof settings) => undefined };
                `)
            ).rejects.toThrow(/typeof settings refers to a value declared in/);
        });

        it('leaves a type query of a global alone', async () => {
            const text = await render(`export const effectHandlers = { a: (c, p: typeof Math) => undefined };`);
            expect(text).toContain('    a: typeof Math;');
        });
    });

    describe('barrels', () => {
        it('skips the exports that do not lead to the declaration', async () => {
            put('src/graphql/other.ts', 'export const unrelated = 1;');
            put('src/graphql/real.ts', `export const effectHandlers = { a: (c, p: string) => undefined };`);
            put(
                'src/graphql/barrel.ts',
                [
                    'const local = 1;',
                    'export { local };',
                    "export { unrelated } from './other';",
                    "export * as ns from './other';",
                    "export * from './other';",
                    "export * from './real';",
                ].join('\n')
            );
            const text = await render('', { handlers: 'src/graphql/barrel.ts' });
            expect(text).toContain('    a: string;');
        });

        it('reports a module in the exports that cannot be resolved, without an effect name', async () => {
            put('src/graphql/barrel.ts', "export * from './nowhere';");
            await expect(render('', { handlers: 'src/graphql/barrel.ts' })).rejects.toThrow(
                /^cannot resolve "\.\/nowhere" from src\/graphql\/barrel\.ts/
            );
        });
    });
});

describe('readEffectTypes', () => {
    it('lists the files it read: the handlers module and every module a handler came from, not modules it merely imports types from', async () => {
        put(
            'src/graphql/handlers/basket.ts',
            `import type { Basket } from '../shapes';\nexport const onBasket = (c, basket: Basket) => undefined;`
        );
        put('src/graphql/shapes.ts', `export interface Basket {}`);
        put('src/graphql/unrelated.ts', `export const unused = 1;`);
        put(
            HANDLERS,
            `import { onBasket } from './handlers/basket';\nexport const effectHandlers = { basket: onBasket };`
        );
        const { text, files } = await readEffectTypes({
            root,
            handlers: { module: HANDLERS, export: 'effectHandlers' },
            file: OUTPUT,
            header: HEADER,
        });
        expect(text).toContain('    basket: Basket;');
        expect(files.sort()).toEqual(
            [HANDLERS, 'src/graphql/handlers/basket.ts'].map((file) => join(root, file)).sort()
        );
    });
});
