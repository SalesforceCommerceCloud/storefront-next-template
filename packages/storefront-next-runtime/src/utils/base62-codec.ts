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

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Encode bytes using ECOM's Base62 representation, which differs from ordinary radix-62. */
export function encodeBase62(bytes: Uint8Array): string {
    if (bytes.length === 0 || bytes.length > 45) throw new Error('Base62 input must contain 1 to 45 bytes');
    const values = [...Buffer.from(bytes).toString('base64').replace(/=+$/, '')].map((char) => BASE64.indexOf(char));
    const missing = Array.from({ length: 64 }, (_, index) => index).filter((index) => !values.includes(index));
    const [first, second] = missing;
    return (
        ALPHABET[first] +
        ALPHABET[second] +
        values.map((value) => ALPHABET[value - (value > first ? 1 : 0) - (value > second ? 1 : 0)]).join('')
    );
}

/** Decode a value encoded by ECOM's Base62 codec. */
export function decodeBase62(value: string): Uint8Array {
    const first = ALPHABET.indexOf(value[0] ?? '');
    const second = ALPHABET.indexOf(value[1] ?? '');
    if (value.length < 4 || first < 0 || second <= first) throw new Error('Invalid Base62 value');
    const encoded = [...value.slice(2)]
        .map((char) => {
            let index = ALPHABET.indexOf(char);
            if (index < 0) throw new Error('Invalid Base62 value');
            if (index >= first) index++;
            if (index >= second) index++;
            return BASE64[index];
        })
        .join('');
    return Uint8Array.from(Buffer.from(encoded, 'base64'));
}
