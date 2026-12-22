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

/** Public fixture asset served through the storefront SDK endpoint. No payment/order success is supplied here. */
export const paymentSdk = `
window.SFPayments = class {
    checkout(metadata, methodSet, config, request, mount) {
        const label = document.createElement('label');
        label.textContent = 'Mock card outcome';
        const input = document.createElement('input');
        input.setAttribute('aria-label', 'Mock card outcome');
        input.value = 'success';
        label.append(input);
        mount.append(label);
        setTimeout(() => {
            mount.dispatchEvent(new Event('load'));
            mount.dispatchEvent(new CustomEvent('sfppaymentmethodsrendered', { detail: { rendered: ['card'] } }));
        }, 0);
        return {
            paymentElement: mount,
            confirm: async (createIntent) => {
                const intent = await createIntent();
                return window.__mockProviderConfirm(intent.id, input.value);
            },
            destroy: () => label.remove(),
        };
    }
};`;
