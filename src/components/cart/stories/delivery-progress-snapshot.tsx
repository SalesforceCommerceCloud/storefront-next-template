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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { composeStories } from '@storybook/react-vite';
import { cleanup, render } from '@testing-library/react';
import * as stories from './delivery-progress.stories';

const composed = composeStories(stories);
beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-06-05T09:00:00Z'));
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});
describe('delivery-progress stories', () => {
    for (const [name, Story] of Object.entries(composed)) {
        if (Story.parameters?.snapshot === false) continue;
        test(`${name} renders and matches snapshot`, () => {
            const { container } = render(<Story />);
            expect(container.firstChild).toMatchSnapshot();
        });
    }
});
