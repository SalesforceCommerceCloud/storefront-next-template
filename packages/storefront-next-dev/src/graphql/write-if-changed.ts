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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Whether writing `text` to `file` would change it; `normalize` is applied to both texts, as in {@link writeFileIfChanged}. */
export function fileWouldChange(file: string, text: string, normalize: (text: string) => string = (t) => t): boolean {
    return !existsSync(file) || normalize(readFileSync(file, 'utf8')) !== normalize(text);
}

/**
 * Writes `text` to `file`, creating its directory, unless the file already has the same content.
 * An identical file stays as it is: rewriting it would make a file watcher report a change and sync again.
 * @param normalize - Applied to both texts before they are compared, so differences it hides (line endings, a header
 * year) do not count as a change. The text is written as given.
 * @returns Whether the file was written.
 */
export function writeFileIfChanged(
    file: string,
    text: string,
    normalize: (text: string) => string = (t) => t
): boolean {
    if (!fileWouldChange(file, text, normalize)) return false;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return true;
}
