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
import { buildSchema } from 'graphql';
import { describe, expect, it, vi } from 'vitest';
import { generatedHeader, isGeneratedModule } from './generated-header';
import { loadResolverCodegen, renderResolverTypes } from './generate-resolver-types';
import { DEFAULT_SCALAR_TYPES } from './operation-shape';

const schema = buildSchema(`
    scalar JSON
    scalar Money
    enum Color { RED GREEN }
    type Basket { id: ID! total: Money color: Color meta: JSON }
    type Query { basket(id: ID!): Basket }
`);

const header = generatedHeader(2026);

const render = (
    options: {
        contextType?: string;
        mappers?: Record<string, string>;
        enumValues?: Record<string, string>;
        scalars?: Record<string, string>;
    } = {}
) => renderResolverTypes({ schema, scalars: DEFAULT_SCALAR_TYPES, header, ...options });

describe('renderResolverTypes', () => {
    it('starts with the generated-file header', async () => {
        const text = await render();
        expect(text.startsWith(header)).toBe(true);
        expect(isGeneratedModule(text)).toBe(true);
    });

    it('types a resolver map per object type, with arguments, and imports the resolver info', async () => {
        const text = await render();
        expect(text).toContain('export type Resolvers<ContextType = any> = {');
        expect(text).toContain(
            "export type QueryResolvers<ContextType = any, ParentType extends ResolversParentTypes['Query']"
        );
        expect(text).toContain('export type QueryBasketArgs = {');
        expect(text).toContain('import type { GraphQLResolveInfo');
    });

    it('imports and uses the context type', async () => {
        const text = await render({ contextType: '@/graphql/schema.server#GraphqlContext' });
        expect(text).toContain("import type { GraphqlContext } from '@/graphql/schema.server';");
        expect(text).toContain('export type Resolvers<ContextType = GraphqlContext> = {');
    });

    it('uses a mapper as the parent and return type of an object type, with its alias', async () => {
        const text = await render({ mappers: { Basket: '@/scapi#Basket as ScapiBasket' } });
        expect(text).toContain("import type { Basket as ScapiBasket } from '@/scapi';");
        expect(text).toMatch(/Basket: ScapiBasket;/);
    });

    it('maps scalars with the defaults, an entry replacing the default of the same name', async () => {
        const defaults = await render();
        expect(defaults).toContain('JSON: { input: unknown; output: unknown; }');
        expect(defaults).toContain('Money: { input: unknown; output: unknown; }');
        const custom = await render({ scalars: { ...DEFAULT_SCALAR_TYPES, Money: 'number', JSON: 'string' } });
        expect(custom).toContain('JSON: { input: string; output: string; }');
        expect(custom).toContain('Money: { input: number; output: number; }');
    });

    it('types enums as string unions', async () => {
        expect(await render()).toMatch(/export type Color =\s*\| 'RED'\s*\| 'GREEN';/);
    });

    it('types an enum with the type of its internal values, imported with its alias', async () => {
        const text = await render({ enumValues: { Color: '@/scapi#ColorValue as ScapiColor' } });
        expect(text).toContain("import type { ColorValue as ScapiColor } from '@/scapi';");
        expect(text).not.toMatch(/export type Color =/);
        expect(text).toContain('import Color = ScapiColor;');
        expect(text).toContain('export type { Color };');
        expect(text).not.toMatch(/^export \{ Color \};$/m);
    });
});

describe('renderResolverTypes with entries for types the schema lacks', () => {
    it('ignores a mapper and an enum value type the schema does not define', async () => {
        const text = await render({
            mappers: { Basket: '@/scapi#Basket as ScapiBasket', Gone: '@/scapi#Gone as ScapiGone' },
            enumValues: { Color: '@/scapi#ColorValue as ScapiColor', GoneEnum: '@/scapi#GoneValue as ScapiGoneEnum' },
        });
        expect(text).toContain("import type { Basket as ScapiBasket } from '@/scapi';");
        expect(text).toContain("import type { ColorValue as ScapiColor } from '@/scapi';");
        expect(text).not.toMatch(/ScapiGone|GoneValue/);
    });
});

describe('loadResolverCodegen', () => {
    it('loads the packages in order', async () => {
        const load = vi.fn((specifier: string) => Promise.resolve({ codegen: specifier, plugin: specifier }));
        const packages = await loadResolverCodegen(load);
        expect(load.mock.calls.map(([specifier]) => specifier)).toEqual([
            '@graphql-codegen/core',
            '@graphql-codegen/typescript',
            '@graphql-codegen/typescript-resolvers',
        ]);
        expect(packages.codegen).toBe('@graphql-codegen/core');
    });

    it('names the missing package and the install command', async () => {
        const missing = Object.assign(new Error('not found'), { code: 'ERR_MODULE_NOT_FOUND' });
        const load = (specifier: string) =>
            specifier.endsWith('typescript-resolvers') ? Promise.reject(missing) : Promise.resolve({});
        await expect(loadResolverCodegen(load)).rejects.toThrow(
            /"@graphql-codegen\/typescript-resolvers" is not installed\. Install the plugins: pnpm add -D @graphql-codegen\/core @graphql-codegen\/typescript @graphql-codegen\/typescript-resolvers/
        );
    });

    it('rethrows any other load failure', async () => {
        const failure = new Error('syntax error in module');
        await expect(loadResolverCodegen(() => Promise.reject(failure))).rejects.toBe(failure);
    });
});
