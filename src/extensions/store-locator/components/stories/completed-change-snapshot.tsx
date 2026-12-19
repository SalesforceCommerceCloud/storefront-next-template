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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { describe, expect, it } from 'vitest';
import { composeStories } from '@storybook/react-vite';
import { render } from '@testing-library/react';
import * as stories from './completed-change.stories';

const { UnitedKingdom, France, CompleteChange, ReviewRequiredUnitedKingdom, ReviewRequiredFrance } = composeStories(stories);
describe('completed change publication fixtures', () => {
    it.each([['UnitedKingdom', UnitedKingdom], ['France', France], ['ReviewRequiredUnitedKingdom', ReviewRequiredUnitedKingdom], ['ReviewRequiredFrance', ReviewRequiredFrance]] as const)('%s', (_name, Story) => {
        const { container } = render(<Story />);
        expect(container).toMatchSnapshot();
    });
    it('runs the completion interaction', async () => { await CompleteChange.run(); });
});
