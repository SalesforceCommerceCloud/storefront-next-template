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
 * Field instrumentation: wraps every field resolver of a schema in a middleware chain that sees each resolver call with
 * the field's coordinate, its path and nesting depth, its call order within the request and the operation's live handle.
 */
import { defaultFieldResolver, type GraphQLResolveInfo, type GraphQLSchema } from 'graphql';
import { MapperKind, mapSchema } from '@graphql-tools/utils';
import { operationOf } from './operation';
import type { FieldEvent, FieldMiddleware } from './types';

function depthOf(info: GraphQLResolveInfo): number {
    let depth = 0;
    for (let path: GraphQLResolveInfo['path'] | undefined = info.path; path; path = path.prev) {
        if (typeof path.key === 'string') depth += 1;
    }
    return depth;
}

/** Runs `last` inside `middleware`; the first entry is the outermost. */
export function compose<TEvent, TResult>(
    middleware: readonly ((event: TEvent, next: () => TResult) => TResult)[],
    event: TEvent,
    last: () => TResult
): TResult {
    const at = (index: number): TResult => {
        const current = middleware[index];
        return current ? current(event, () => at(index + 1)) : last();
    };
    return at(0);
}

/**
 * Returns `schema` with every field resolver run through `middleware`. `next()` returns the resolver's value as is, so a
 * synchronous resolver stays synchronous. A chain that throws or rejects counts as one error on the operation; a throw
 * fails that field.
 */
export function instrumentSchema<TContext>(
    schema: GraphQLSchema,
    middleware: readonly FieldMiddleware<TContext>[]
): GraphQLSchema {
    return mapSchema(schema, {
        [MapperKind.OBJECT_FIELD]: (config, fieldName, typeName) => {
            const resolve = config.resolve ?? defaultFieldResolver;
            return {
                ...config,
                resolve(source, args, context, info) {
                    const state = operationOf(context as object, info);
                    state.fieldCount += 1;
                    const event: FieldEvent<TContext> = {
                        operation: state.handle,
                        coordinate: `${typeName}.${fieldName}`,
                        path: info.path,
                        depth: depthOf(info),
                        sequence: state.fieldCount,
                        startedAt: performance.now(),
                        args,
                        source,
                        info,
                        context: context as TContext,
                    };
                    return compose(middleware, event, () => resolve(source, args, context, info));
                },
            };
        },
    });
}
