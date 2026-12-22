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
import {describe,it,expect} from 'vitest';
import {render} from '@testing-library/react';
import {createInstance} from 'i18next';
import {I18nextProvider} from 'react-i18next';
import en from '@/extensions/store-locator/locales/en-GB/translations.json';
import fr from '@/extensions/store-locator/locales/fr-FR/translations.json';
import Review from './index';
import {reviewFixture,recipeReviewFixture} from './review.fixture';
describe('Store cart review presentation doubles',()=>{
 it.each(['en-GB','fr-FR'])('%s review and unverified states',async locale=>{
  const i18n=createInstance();await i18n.init({lng:locale,fallbackLng:'en-GB',resources:{'en-GB':{extStoreLocator:en},'fr-FR':{extStoreLocator:fr}}});
  const callbacks={onRetry:()=>{},onRemove:()=>{},onChangeQuantity:()=>{}};
  const assessment=reviewFixture();
  const {container,rerender}=render(<I18nextProvider i18n={i18n}><Review storeName="Store B" assessment={assessment} {...callbacks}/></I18nextProvider>);
  expect(container.firstChild).toMatchSnapshot();
  rerender(<I18nextProvider i18n={i18n}><Review storeName="Store B" assessment={recipeReviewFixture()} {...callbacks}/></I18nextProvider>);
  expect(container.firstChild).toMatchSnapshot('retained native recipe');
  for(const error of ['unverified','stale'] as const){rerender(<I18nextProvider i18n={i18n}><Review storeName="Store B" error={error} {...callbacks}/></I18nextProvider>);expect(container.firstChild).toMatchSnapshot(error);}
 });
});
