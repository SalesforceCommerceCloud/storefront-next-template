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
import { RouterContextProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { authStorageContext, scapiAuthenticationContext } from '@/middlewares/auth.utils';
import {
    authenticateBearer,
    authErrorResponse,
    bearerContextHeaders,
    errorResponse,
    notFoundResponse,
} from './endpoint-auth.server';

const token = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const exp = Math.floor(Date.now() / 1000) + 600;
const sub = 'cc-slas::zzrf_001::scid:client::usid:the-usid';
const isb = 'uido:slas::upn:Guest::uidn:Guest User::gcid:guest-id::chid:site';
const logger = () => ({ warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() });

describe('responses', () => {
    it('answers JSON errors that are never cached', async () => {
        const response = errorResponse(418, 'teapot');

        expect(response.status).toBe(418);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(response.headers.get('Content-Type')).toBe('application/json');
        expect(await response.json()).toEqual({ error: 'teapot' });
    });

    it('answers 404 not_found and 401 with the auth error', async () => {
        expect(notFoundResponse().status).toBe(404);
        const response = authErrorResponse('token_expired');
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'token_expired' });
    });
});

describe('bearerContextHeaders', () => {
    it('takes the context headers a client sent and nothing else', () => {
        const request = new Request('https://x.test/', {
            headers: { sfdc_usid: 'u', sfdc_dw_dnt: '1', 'x-other': 'no' },
        });

        expect(bearerContextHeaders(request)).toEqual({ sfdc_usid: 'u', sfdc_dw_dnt: '1' });
    });
});

describe('authenticateBearer', () => {
    const request = new Request('https://x.test/', { headers: { sfdc_usid: 'ctx-usid' } });

    it('publishes the token as the credential of the request and returns null', () => {
        const context = new RouterContextProvider();
        const accessToken = token({ exp, sub, isb });

        const result = authenticateBearer(context, request, accessToken, logger() as never, {
            action: 'graphql-request',
            target: '/api/graphql',
        });

        expect(result).toBeNull();
        expect(context.get(authStorageContext).get('accessToken')).toBe(accessToken);
        expect(context.get(scapiAuthenticationContext)).toEqual({
            type: 'bearer',
            token: accessToken,
            contextHeaders: { sfdc_usid: 'ctx-usid' },
        });
    });

    it('answers 401 invalid_token and audits it for a token that is not usable', async () => {
        const log = logger();

        const result = authenticateBearer(new RouterContextProvider(), request, 'nope', log as never, {
            action: 'executor-request',
            target: '/api/graphql-remote',
        });

        expect(result?.status).toBe(401);
        expect(await result?.json()).toEqual({ error: 'invalid_token' });
        expect(log.warn).toHaveBeenCalledWith(
            'Auth audit',
            expect.objectContaining({
                action: 'executor-request',
                target: '/api/graphql-remote',
                reason: 'invalid-token',
            })
        );
    });

    it('answers 401 token_expired without an audit entry', async () => {
        const log = logger();

        const result = authenticateBearer(
            new RouterContextProvider(),
            request,
            token({ exp: exp - 1200, sub, isb }),
            log as never,
            { action: 'graphql-request', target: '/api/graphql' }
        );

        expect(await result?.json()).toEqual({ error: 'token_expired' });
        expect(log.warn).not.toHaveBeenCalled();
        expect(log.debug).toHaveBeenCalled();
    });
});
