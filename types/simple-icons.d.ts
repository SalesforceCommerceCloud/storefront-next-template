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

// The package ships per-icon .d.ts files but not the .d.mts files required for its .mjs exports.
declare module '@icons-pack/react-simple-icons/icons/*.mjs' {
    import type { IconType } from '@icons-pack/react-simple-icons';
    const Icon: IconType;
    export default Icon;
}
