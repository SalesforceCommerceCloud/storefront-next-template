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
import { isValidCodeChallenge, isValidCodeVerifier, s256Challenge, verifyS256 } from './pkce.server';

// RFC 7636 appendix B
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

describe('pkce', () => {
    it('computes the RFC 7636 S256 challenge', async () => {
        await expect(s256Challenge(VERIFIER)).resolves.toBe(CHALLENGE);
    });

    it('verifies a matching pair and refuses any other', async () => {
        await expect(verifyS256(VERIFIER, CHALLENGE)).resolves.toBe(true);
        await expect(verifyS256(`${VERIFIER}x`, CHALLENGE)).resolves.toBe(false);
        await expect(verifyS256(VERIFIER, `${CHALLENGE.slice(1)}A`)).resolves.toBe(false);
    });

    it('does not accept plain: the challenge must not equal the verifier', async () => {
        await expect(verifyS256(VERIFIER, VERIFIER)).resolves.toBe(false);
    });

    it('checks lengths and characters', () => {
        expect(isValidCodeVerifier('a'.repeat(42))).toBe(false);
        expect(isValidCodeVerifier('a'.repeat(43))).toBe(true);
        expect(isValidCodeVerifier('a'.repeat(128))).toBe(true);
        expect(isValidCodeVerifier('a'.repeat(129))).toBe(false);
        expect(isValidCodeVerifier(`${'a'.repeat(42)}!`)).toBe(false);
        expect(isValidCodeChallenge(CHALLENGE)).toBe(true);
        expect(isValidCodeChallenge(`${CHALLENGE}=`)).toBe(false);
        expect(isValidCodeChallenge('short')).toBe(false);
    });
});
