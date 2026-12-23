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
import fs from 'node:fs';
import path from 'node:path';

/** The extension trimmer handles route files and markers. Only the storefront scan lists routes in plain JS. */
export default function uninstall({ projectDirectory, strict = false }) {
    const root = fs.realpathSync(projectDirectory);
    const file = path.join(root, 'scripts/a11yScanCoverage.js');
    const result = { modified: [], warnings: [] };
    if (!fs.existsSync(file)) return result;
    if (!fs.realpathSync(file).startsWith(root + path.sep)) {
        throw new Error('Session route list resolves outside the project');
    }
    const source = fs.readFileSync(file, 'utf8');
    const next = source.replace(/^[ \t]*'api\.v1\.sessions(?:\.|').*(?:\r?\n|$)/gm, '');
    if (source === next) {
        const warning = 'scripts/a11yScanCoverage.js: no api.v1.sessions route entries found';
        if (strict) throw new Error(warning);
        result.warnings.push(warning);
    } else {
        fs.writeFileSync(file, next);
        result.modified.push(file);
    }
    return result;
}
