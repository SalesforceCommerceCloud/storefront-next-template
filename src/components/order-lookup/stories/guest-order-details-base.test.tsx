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
import { composeStories } from '@storybook/react-vite';
import { render } from '@testing-library/react';
import { describe, it } from 'vitest';
import { StoryTestWrapper } from '../../../../.storybook/test-wrapper';
import meta, { Default, MinimalFields } from './guest-order-details-base.stories';
const stories = { default: meta, Default, MinimalFields };

describe('Guest order details base stories', () => {
    for (const [name, Story] of Object.entries(composeStories(stories))) {
        it(name, async () => {
            const { container } = render(
                <StoryTestWrapper>
                    <Story />
                </StoryTestWrapper>
            );
            await Story.play?.({ canvasElement: container });
        });
    }
});
