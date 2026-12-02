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
import { Home, Search, ShoppingCart, User } from 'lucide-react';
import type { TabBarItem } from './types';

const DEFAULT_ITEMS: TabBarItem[] = [
    { id: 'home', label: 'Home', to: '/', icon: <Home className="size-5" /> },
    { id: 'search', label: 'Search', to: '/search', icon: <Search className="size-5" /> },
    { id: 'cart', label: 'Cart', to: '/cart', icon: <ShoppingCart className="size-5" />, showCartCount: true },
    { id: 'account', label: 'Account', to: '/account', icon: <User className="size-5" /> },
];

export default DEFAULT_ITEMS;
