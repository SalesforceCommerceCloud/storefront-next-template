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
import { afterEach, describe, expect, it } from 'vitest';
import { composeStories } from '@storybook/react-vite';
import { cleanup, render } from '@testing-library/react';
import { StoryTestWrapper } from '../../../../.storybook/test-wrapper';
import * as stories from './base-cart-content.stories';

const composed = composeStories(stories);

// React's allocation counter can change without changing the rendered controls.
// Keep distinct IDs and their references paired, as in the product-view snapshots.
function normalizeReactIds(element: Element): Element {
    const clone = element.cloneNode(true) as Element;
    const ids = new Map<string, string>();
    for (const node of [clone, ...clone.querySelectorAll('*')]) {
        for (const attribute of node.getAttributeNames()) {
            const value = node.getAttribute(attribute);
            if (value) {
                node.setAttribute(attribute, value.replace(/_r_[a-z0-9]+_/g, (id) => {
                    if (!ids.has(id)) ids.set(id, `__react-id-${ids.size}__`);
                    return ids.get(id)!;
                }));
            }
        }
    }
    return clone;
}

afterEach(cleanup);
describe('retained canonical CartContent', () => {
    for (const [name, Story] of Object.entries(composed)) {
        it(`${name} renders the actual implementation and its interaction before snapshotting`, async () => {
            const { container } = render(<StoryTestWrapper><Story /></StoryTestWrapper>);
            await Story.play({ canvasElement: container });
            expect(container.querySelector('[data-testid="sf-cart-empty"], [data-testid="sf-cart-container"]')).toBeInTheDocument();
            expect(normalizeReactIds(container.firstElementChild!)).toMatchSnapshot();
        });
    }
});
