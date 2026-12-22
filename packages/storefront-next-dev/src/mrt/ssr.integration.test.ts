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
import { describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
import { writeReadableStreamToWritable } from '@react-router/node';
import type { APIGatewayProxyEvent, APIGatewayProxyResult, Context } from 'aws-lambda';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHandler, invokeHandler } from './ssr';
import { createServer } from '../server/index';

vi.mock('../server/index', () => ({ createServer: vi.fn() }));
vi.mock('../server/platform-config', () => ({ loadPlatformConfig: vi.fn().mockResolvedValue({ integrations: [] }) }));

const event = (path: string): APIGatewayProxyEvent => ({
    resource: path,
    path,
    httpMethod: 'GET',
    headers: { host: 'localhost' },
    multiValueHeaders: { host: ['localhost'] },
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    pathParameters: null,
    stageVariables: null,
    requestContext: {
        httpMethod: 'GET',
        path,
        stage: '$default',
        accountId: 'local',
        apiId: 'local',
        authorizer: {},
        protocol: 'HTTP/1.1',
        requestId: 'local',
        requestTimeEpoch: 0,
        resourceId: 'local',
        resourcePath: path,
        identity: {
            sourceIp: '127.0.0.1',
            accessKey: null,
            accountId: null,
            apiKey: null,
            apiKeyId: null,
            caller: null,
            clientCert: null,
            cognitoAuthenticationProvider: null,
            cognitoAuthenticationType: null,
            cognitoIdentityId: null,
            cognitoIdentityPoolId: null,
            principalOrgId: null,
            user: null,
            userAgent: null,
            userArn: null,
        },
    },
    body: null,
    isBase64Encoded: false,
});

async function invoke(app: Express, path: string): Promise<APIGatewayProxyResult> {
    vi.mocked(createServer).mockResolvedValue(app);
    const handler = await createHandler(vi.fn());
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Buffered handler callback did not complete')), 1_000);
        invokeHandler(Promise.resolve(handler), event(path), {} as Context, (error, response) => {
            clearTimeout(timeout);
            if (error) reject(error instanceof Error ? error : new Error(String(error)));
            else resolve(response as APIGatewayProxyResult);
        });
    });
}

describe('buffered MRT adapter with the React Router stream writer', () => {
    it('completes multiple delayed chunks, including one larger than the response high-water mark', async () => {
        const app = express();
        const first = 'a'.repeat(100_000);
        app.get('/stream', async (_req, res) => {
            res.status(201);
            res.setHeader('content-type', 'text/plain');
            res.setHeader('set-cookie', ['first=1; HttpOnly', 'second=2; HttpOnly']);
            await writeReadableStreamToWritable(
                new ReadableStream({
                    async start(controller) {
                        controller.enqueue(new TextEncoder().encode(first));
                        await new Promise((resolve) => setTimeout(resolve, 20));
                        controller.enqueue(new TextEncoder().encode('last chunk'));
                        controller.close();
                    },
                }),
                res
            );
        });

        const response = await invoke(app, '/stream');
        expect(response.statusCode).toBe(201);
        expect(response.body).toBe(`${first}last chunk`);
        expect(response.multiValueHeaders?.['set-cookie']).toEqual(['first=1; HttpOnly', 'second=2; HttpOnly']);
    });

    it('retains compressed binary response bytes and headers', async () => {
        const app = express();
        app.get('/compressed', async (_req, res) => {
            res.setHeader('content-type', 'text/plain');
            res.setHeader('content-encoding', 'gzip');
            await writeReadableStreamToWritable(
                new ReadableStream({
                    start(controller) {
                        controller.enqueue(gzipSync('compressed checkout'));
                        controller.close();
                    },
                }),
                res
            );
        });

        const response = await invoke(app, '/compressed');
        expect(response.isBase64Encoded).toBe(true);
        expect(response.multiValueHeaders?.['content-encoding']).toEqual(['gzip']);
        expect(gunzipSync(Buffer.from(response.body, 'base64')).toString()).toBe('compressed checkout');
    });

    it('completes a bodyless response without adding a body', async () => {
        const app = express();
        app.get('/empty', (_req, res) => res.status(204).end());
        const response = await invoke(app, '/empty');
        expect(response.statusCode).toBe(204);
        expect(response.body).toBe('');
    });
});
