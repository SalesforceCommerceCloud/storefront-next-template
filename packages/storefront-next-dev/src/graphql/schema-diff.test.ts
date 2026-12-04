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
import {
    ContractSchemaError,
    exceptionKey,
    hasInspector,
    isInspectorMissing,
    reconcileSchema,
    type SchemaException,
} from './schema-diff';

const CONTRACT = `type Query {
  ping: Boolean
  legacy: String
  other: String
}
`;

const withoutLegacy = `type Query {
  ping: Boolean
  other: String
}
`;

const approve = (exceptions: SchemaException[]): SchemaException[] =>
    exceptions.map((exception) => ({ ...exception, approved: true }));

describe('reconcileSchema', () => {
    it('accepts a first schema when there is no contract yet', async () => {
        const result = await reconcileSchema({ contractSdl: undefined, nextSdl: CONTRACT, exceptions: [] });
        expect(result).toMatchObject({ action: 'accept', changes: [], blocking: [], exceptions: [] });
    });

    it('accepts an identical schema', async () => {
        const result = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: CONTRACT, exceptions: [] });
        expect(result).toMatchObject({ action: 'accept', changes: [], blocking: [], exceptions: [] });
    });

    it('accepts non-breaking changes without an exception and reports them', async () => {
        const next = CONTRACT.replace('other: String', 'other: String\n  added: Int');
        const result = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: next, exceptions: [] });
        expect(result.action).toBe('accept');
        expect(result.blocking).toEqual([]);
        expect(result.changes.map((change) => change.level)).toEqual(['NON_BREAKING']);
    });

    it('blocks a breaking change and writes an unapproved stub for it', async () => {
        const result = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: [] });
        expect(result.action).toBe('blocked');
        expect(result.blocking).toHaveLength(1);
        expect(result.blocking[0]).toMatchObject({ type: 'FIELD_REMOVED', level: 'BREAKING' });
        expect(result.exceptions).toEqual([
            {
                type: 'FIELD_REMOVED',
                path: result.blocking[0].path,
                message: result.blocking[0].message,
                approved: false,
            },
        ]);
    });

    it('keeps blocking while the stub is unapproved', async () => {
        const first = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: [] });
        const again = await reconcileSchema({
            contractSdl: CONTRACT,
            nextSdl: withoutLegacy,
            exceptions: first.exceptions,
        });
        expect(again.action).toBe('blocked');
        expect(again.exceptions).toEqual(first.exceptions);
    });

    it('accepts once every breaking change is approved and consumes the approvals', async () => {
        const first = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: [] });
        const result = await reconcileSchema({
            contractSdl: CONTRACT,
            nextSdl: withoutLegacy,
            exceptions: approve(first.exceptions),
        });
        expect(result.action).toBe('accept');
        expect(result.blocking).toEqual([]);
        expect(result.exceptions).toEqual([]);
        expect(result.changes.map((change) => change.level)).toEqual(['BREAKING']);
    });

    it('keeps an approval while another breaking change is still open', async () => {
        const next = `type Query {\n  ping: Int\n  other: String\n}\n`;
        const first = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: next, exceptions: [] });
        expect(first.exceptions).toHaveLength(2);
        const removed = first.exceptions.find((exception) => exception.type === 'FIELD_REMOVED') as SchemaException;
        const retyped = first.exceptions.find((exception) => exception.type !== 'FIELD_REMOVED') as SchemaException;
        const result = await reconcileSchema({
            contractSdl: CONTRACT,
            nextSdl: next,
            exceptions: [{ ...removed, approved: true }, retyped],
        });
        expect(result.action).toBe('blocked');
        expect(result.blocking).toHaveLength(1);
        expect(result.exceptions).toEqual([{ ...removed, approved: true }, retyped]);
    });

    it('does not let an approval cover a different change at the same place', async () => {
        const first = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: [] });
        const stale = approve(first.exceptions).map((exception) => ({ ...exception, message: 'something else' }));
        const result = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: stale });
        expect(result.action).toBe('blocked');
        expect(result.exceptions.map(exceptionKey)).toEqual(first.exceptions.map(exceptionKey));
        expect(result.exceptions[0].approved).toBe(false);
    });

    it('does not let an approval cover the same change at another place', async () => {
        const first = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: [] });
        const moved = approve(first.exceptions).map((exception) => ({ ...exception, path: 'Query.other' }));
        const result = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: moved });
        expect(result.action).toBe('blocked');
        expect(result.blocking.map((change) => change.path)).toEqual(['Query.legacy']);
    });

    it('drops entries for changes that no longer exist, when blocked and when accepted', async () => {
        const gone: SchemaException = { type: 'FIELD_REMOVED', path: 'Query.gone', message: 'gone', approved: true };
        const blocked = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: [gone] });
        expect(blocked.exceptions.map((exception) => exception.path)).not.toContain('Query.gone');
        const accepted = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: CONTRACT, exceptions: [gone] });
        expect(accepted.exceptions).toEqual([]);
    });

    it('keeps the optional reason of an approved entry', async () => {
        const first = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: [] });
        const open = first.exceptions.map((exception) => ({ ...exception, reason: 'clients migrated' }));
        const result = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: withoutLegacy, exceptions: open });
        expect(result.exceptions).toEqual(open);
    });

    it('names a change that has no schema coordinate with an empty path', async () => {
        const renamedRoot = 'schema { query: Root }\ntype Root { ping: Boolean legacy: String other: String }\n';
        const result = await reconcileSchema({ contractSdl: CONTRACT, nextSdl: renamedRoot, exceptions: [] });
        expect(result.exceptions.find((exception) => exception.type === 'SCHEMA_QUERY_TYPE_CHANGED')).toMatchObject({
            path: '',
            approved: false,
        });
    });

    it('blocks the removal of a type as breaking, although the deprecation rule of the inspector would downgrade it', async () => {
        const withType = `${CONTRACT}type Gone implements Node { id: ID }\ninterface Node { id: ID }\ntype Kept implements Node { id: ID }\n`;
        const withoutType = `${CONTRACT}interface Node { id: ID }\ntype Kept implements Node { id: ID }\n`;
        const result = await reconcileSchema({ contractSdl: withType, nextSdl: withoutType, exceptions: [] });
        expect(result.action).toBe('blocked');
        expect(result.blocking.map((change) => [change.type, change.level, change.path])).toEqual([
            ['TYPE_REMOVED', 'BREAKING', 'Gone'],
        ]);
    });

    it('reports the removal of an already deprecated field as dangerous, not blocking', async () => {
        const deprecated = CONTRACT.replace('legacy: String', 'legacy: String @deprecated(reason: "use other")');
        const result = await reconcileSchema({ contractSdl: deprecated, nextSdl: withoutLegacy, exceptions: [] });
        expect(result.action).toBe('accept');
        expect(result.blocking).toEqual([]);
        expect(result.changes.map((change) => change.level)).toEqual(['DANGEROUS']);
    });
});

describe('reconcileSchema with an SDL that is not a valid schema', () => {
    it.each([
        ['does not parse', 'type Query {'],
        ['parses but declares a type twice', 'type Query { a: Int }\ntype Query { b: Int }'],
    ])('reports a contract that %s as a ContractSchemaError with the original message', async (_name, contractSdl) => {
        const failure = await reconcileSchema({ contractSdl, nextSdl: CONTRACT, exceptions: [] }).catch(
            (error: unknown) => error
        );
        expect(failure).toBeInstanceOf(ContractSchemaError);
        expect((failure as Error).message).toBe(((failure as Error).cause as Error).message);
    });

    it('does not blame the contract for a next schema that is not valid', async () => {
        const failure = await reconcileSchema({
            contractSdl: CONTRACT,
            nextSdl: 'type Query {',
            exceptions: [],
        }).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(ContractSchemaError);
    });
});

describe('hasInspector', () => {
    it('is true while the inspector is installed', async () => {
        expect(await hasInspector()).toBe(true);
    });

    it('is false when the import reports the inspector as not installed', async () => {
        const missing = Object.assign(
            new Error("Cannot find package '@graphql-inspector/core' imported from /p/x.js"),
            {
                code: 'ERR_MODULE_NOT_FOUND',
            }
        );
        expect(await hasInspector(() => Promise.reject(missing))).toBe(false);
    });

    it('throws, instead of switching the gate off, when the inspector is installed but fails to load', async () => {
        await expect(hasInspector(() => Promise.reject(new SyntaxError('Unexpected token')))).rejects.toThrow(
            'Unexpected token'
        );
    });
});

describe('isInspectorMissing', () => {
    const notFound = (message: string, code = 'ERR_MODULE_NOT_FOUND') => Object.assign(new Error(message), { code });

    it('is true when Node cannot find the inspector package', () => {
        expect(
            isInspectorMissing(notFound("Cannot find package '@graphql-inspector/core' imported from /p/x.js"))
        ).toBe(true);
    });

    it('is false when a dependency of the inspector is the missing package', () => {
        expect(isInspectorMissing(notFound("Cannot find package 'dset' imported from /p/inspector.js"))).toBe(false);
    });

    it('is false for another error code, a plain error and a thrown string', () => {
        expect(
            isInspectorMissing(
                notFound("Cannot find package '@graphql-inspector/core' imported from /p/x.js", 'EACCES')
            )
        ).toBe(false);
        expect(isInspectorMissing(new SyntaxError('Unexpected token'))).toBe(false);
        expect(isInspectorMissing('boom')).toBe(false);
    });
});
