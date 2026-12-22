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
/**
 * Compares the schema the project builds with the accepted schema contract and decides what may become the contract.
 * A breaking change becomes the contract only when an exception that names it is approved; accepting consumes the
 * exceptions, so an approval can never wave through a later change.
 *
 * `@graphql-inspector/core` is an optional peer dependency and loads on demand; `graphql` is the project's own.
 */
import type { CriticalityLevel } from '@graphql-inspector/core';

/** The inspector's criticality levels: `BREAKING`, `DANGEROUS` or `NON_BREAKING`. */
export type ChangeLevel = `${CriticalityLevel}`;

/** One difference between two schemas. */
export interface SchemaChange {
    /** The inspector's change type, for example `FIELD_REMOVED`. */
    type: string;
    level: ChangeLevel;
    /** Schema coordinate the change applies to, for example `Query.legacy`; empty when the change has none. */
    path: string;
    message: string;
}

/** A breaking change someone accepts. It covers exactly the change with the same `type`, `path` and `message`. */
export interface SchemaException extends Pick<SchemaChange, 'type' | 'path' | 'message'> {
    /** Only `true` covers a change; a stub the build writes is `false` until a person approves it. */
    approved: boolean;
    reason?: string;
}

export interface SchemaReconciliation {
    /** `accept`: the next schema may become the contract. `blocked`: it must not, `blocking` names why. */
    action: 'accept' | 'blocked';
    /** Every difference, any level. */
    changes: SchemaChange[];
    /** Breaking changes without an approved exception. */
    blocking: SchemaChange[];
    /** The exceptions to keep: empty after `accept`; after `blocked` one entry per breaking change, none stale. */
    exceptions: SchemaException[];
}

/** The accepted schema is not a valid schema: it does not parse, or it parses but fails SDL validation. */
export class ContractSchemaError extends Error {
    constructor(cause: Error) {
        super(cause.message, { cause });
        this.name = 'ContractSchemaError';
    }
}

/** The identity of a change, which is what an exception has to match. */
export function exceptionKey(change: Pick<SchemaChange, 'type' | 'path' | 'message'>): string {
    return JSON.stringify([change.type, change.path, change.message]);
}

/** Whether `error` is Node saying that `@graphql-inspector/core` itself, not one of its dependencies, is not installed. */
export function isInspectorMissing(error: unknown): boolean {
    const { code, message } = error as { code?: unknown; message?: unknown };
    return code === 'ERR_MODULE_NOT_FOUND' && /Cannot find package '@graphql-inspector\/core'/.test(String(message));
}

/**
 * Whether the optional `@graphql-inspector/core` is installed; without it the schema contract is not checked.
 * @param load - Imports the package; replaced in tests.
 * @throws {Error} When the package is installed but cannot be loaded, so a broken install does not switch the check off.
 */
export async function hasInspector(
    load: () => Promise<unknown> = () => import('@graphql-inspector/core')
): Promise<boolean> {
    try {
        await load();
        return true;
    } catch (error) {
        if (isInspectorMissing(error)) return false;
        throw error;
    }
}

/**
 * Every difference between two SDL texts, with the removal of an already deprecated field, enum value or input field
 * reported as `DANGEROUS`. The inspector's rule for that also downgrades every removed type, which is why a removed type
 * is reported as `BREAKING` here: a client can still select it, for example in a fragment on an interface member.
 */
export async function diffSdl(contractSdl: string, nextSdl: string): Promise<SchemaChange[]> {
    const [{ diff, DiffRule }, { buildSchema }] = await Promise.all([
        import('@graphql-inspector/core'),
        import('graphql'),
    ]);
    let contract: ReturnType<typeof buildSchema>;
    try {
        contract = buildSchema(contractSdl);
    } catch (error) {
        throw new ContractSchemaError(error as Error);
    }
    const changes = await diff(contract, buildSchema(nextSdl), [DiffRule.suppressRemovalOfDeprecatedField]);
    return changes.map((change) => ({
        type: String(change.type),
        level: change.type === 'TYPE_REMOVED' ? 'BREAKING' : change.criticality.level,
        path: change.path ?? '',
        message: change.message,
    }));
}

/**
 * Decides whether the next schema may replace the contract.
 * @param options.contractSdl - The accepted schema, or `undefined` when there is none yet (the next schema is accepted).
 * @param options.nextSdl - The schema the project builds now.
 * @param options.exceptions - The exceptions read from the exceptions file.
 * @throws {ContractSchemaError} When the contract SDL is not a valid schema.
 * @throws {Error} When `@graphql-inspector/core` is not installed or the next SDL text is not a valid schema.
 */
export async function reconcileSchema(options: {
    contractSdl: string | undefined;
    nextSdl: string;
    exceptions: readonly SchemaException[];
}): Promise<SchemaReconciliation> {
    const { contractSdl, nextSdl, exceptions } = options;
    if (contractSdl === undefined) return { action: 'accept', changes: [], blocking: [], exceptions: [] };
    const changes = await diffSdl(contractSdl, nextSdl);
    const approved = new Set(exceptions.filter((exception) => exception.approved).map(exceptionKey));
    const blocking = changes.filter((change) => change.level === 'BREAKING' && !approved.has(exceptionKey(change)));
    if (blocking.length === 0) return { action: 'accept', changes, blocking, exceptions: [] };
    const known = new Map(exceptions.map((exception) => [exceptionKey(exception), exception]));
    const kept = new Map<string, SchemaException>();
    for (const change of changes.filter((candidate) => candidate.level === 'BREAKING')) {
        const key = exceptionKey(change);
        kept.set(
            key,
            known.get(key) ?? { type: change.type, path: change.path, message: change.message, approved: false }
        );
    }
    return { action: 'blocked', changes, blocking, exceptions: [...kept.values()] };
}
