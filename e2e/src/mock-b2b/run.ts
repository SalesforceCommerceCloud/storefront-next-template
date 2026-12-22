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
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { log } from '../../utils/logger';

async function freePort() {
    const server = createServer();
    await new Promise<void>((done, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', done);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Cannot allocate mock test port');
    await new Promise<void>((done) => server.close(() => done()));
    return address.port;
}

/** Inherit toolchain paths only: the mock runner requires no backend environment or credentials. */
export function mockEnvironment(app: string, port: number): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['PATH', 'HOME', 'TMPDIR', 'VOLTA_HOME', 'PNPM_HOME', 'SystemRoot'])
        if (process.env[key]) env[key] = process.env[key];
    return {
        ...env,
        VERTICAL: 'b2b',
        SFNEXT_CONFIG_ENTRY: 'e2e/src/mock-b2b/config.server.mjs',
        SFNEXT_DATA_STORE_UNAVAILABLE_MODE: 'fallback',
        B2B_COMMERCE_SESSION_SECRET: 'synthetic-mock-session-signing-key',
        B2B_PAYMENT_METHOD_SET: 'mock_checkout',
        PUBLIC__app__commerce__b2b__instanceUrl: 'https://b2b.mock.test',
        PUBLIC__app__commerce__b2b__communityUrl: 'https://b2b.mock.test',
        PUBLIC__app__commerce__b2b__clientId: 'mock-client',
        PUBLIC__app__commerce__b2b__siteId: '0DM000000000001',
        PUBLIC__app__commerce__b2b__webstoreId: '0ZE000000000001',
        PUBLIC__app__commerce__b2b__paymentMethodSetDeveloperName: 'mock_checkout',
        PUBLIC__app__commerce__sitesFromDal: 'false',
        PUBLIC__app__commerce__shopperAgent: '{"enabled":false}',
        PUBLIC__app__cimulateAgent: '{"enabled":false}',
        SFCC_LOG_LEVEL: 'error',
        EXTERNAL_DOMAIN_NAME: `localhost:${port}`,
        SFNEXT_MOCK_APP_PORT: String(port),
        NODE_OPTIONS: `--max-old-space-size=8192 --import=${pathToFileURL(resolve(app, 'e2e/src/mock-b2b/bootstrap.mjs')).href}`,
    };
}

function execute(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
    return new Promise<void>((done, reject) => {
        child.once('error', reject);
        child.once('exit', (code) => (code === 0 ? done() : reject(new Error(`${command} exited with ${code}`))));
    });
}
async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode) return;
    const exited = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(timer);
}

/**
 * Owns a synthetic source or production server and runs both device profiles.
 * @env PLAYWRIGHT_BROWSERS_PATH Optional browser installation path supported by Playwright.
 */
async function main() {
    const { values } = parseArgs({
        options: {
            help: { type: 'boolean' },
            app: { type: 'string' },
            production: { type: 'boolean' },
            'skip-build': { type: 'boolean' },
            device: { type: 'string', default: 'both' },
            grep: { type: 'string' },
        },
    });
    if (values.help) {
        log.raw(
            'pnpm e2e:mock-b2b [--app <storefront-directory>] [--production [--skip-build]] [--device desktop|mobile|both] [--grep <scenario>]\nRuns synthetic v63 checkout saves and payment recovery with no B2B backend.'
        );
        return;
    }
    if (!['desktop', 'mobile', 'both'].includes(values.device ?? '')) throw new Error('Unknown device');
    const app = resolve(values.app ?? '..');
    const e2e = resolve(app, 'e2e');
    const cli = resolve(app, 'node_modules/@salesforce/storefront-next-dev/bin/run.js');
    const port = await freePort();
    const controlPort = await freePort();
    const env = mockEnvironment(app, port);
    if (process.env.PLAYWRIGHT_BROWSERS_PATH) env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH;
    const output = resolve(e2e, 'output/mock-b2b', `${Date.now()}-${values.production ? 'production' : 'source'}`);
    await mkdir(output, { recursive: true });
    if (!values.production) {
        await execute(process.execPath, [cli, 'locales', 'aggregate-extensions'], app, env);
        await execute(process.execPath, [cli, 'config', 'aggregate-extensions'], app, env);
    }
    if (values.production && !values['skip-build']) await execute('pnpm', ['build'], app, env);
    const serverArgs = values.production
        ? [cli, 'preview', '--port', String(port)]
        : [
              resolve(app, 'node_modules/vite/bin/vite.js'),
              '--config',
              'e2e/src/mock-b2b/vite.config.mjs',
              '--port',
              String(port),
          ];
    const server = spawn(process.execPath, serverArgs, {
        cwd: app,
        env: { ...env, SFNEXT_MOCK_CONTROL_PORT: String(controlPort) },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const serverLog: string[] = [];
    server.stdout?.on('data', (value: Buffer) => serverLog.push(value.toString()));
    server.stderr?.on('data', (value: Buffer) => serverLog.push(value.toString()));
    const interrupt = () => {
        void stop(server);
    };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
        const deadline = Date.now() + 90000;
        for (;;) {
            if (server.exitCode !== null) throw new Error(`Mock server exited:\n${serverLog.join('')}`);
            try {
                const response = await fetch(
                    `http://localhost:${port}/${values.production ? 'global/en-GB/checkout' : '@vite/client'}`
                );
                const control = await fetch(`http://127.0.0.1:${controlPort}/report`);
                if (response.ok && control.ok) break;
            } catch {
                /* Wait for owned server startup. */
            }
            if (Date.now() > deadline) throw new Error(`Mock server startup timed out:\n${serverLog.join('')}`);
            await sleep(300);
        }
        // Keep dedicated support definitions separate from the retail profile.
        const testsEnv = {
            ...env,
            NODE_OPTIONS: '--max-old-space-size=8192',
            BASE_URL: `http://localhost:${port}`,
            SITE_ALIAS: 'global',
            LOCALE: 'en-GB',
            SFNEXT_MOCK_CONTROL_PORT: String(controlPort),
            SFNEXT_MOCK_OUTPUT: output,
        };
        const codecept = resolve(e2e, 'node_modules/codeceptjs/bin/codecept.js');
        await execute(
            process.execPath,
            [codecept, 'def', '-c', 'codecept.mock-b2b.conf.cjs', '-o', output],
            e2e,
            testsEnv
        );
        for (const device of values.device === 'both' ? ['desktop', 'mobile'] : [values.device]) {
            log.info(`Mock B2B: ${values.production ? 'production' : 'source'} ${device}`);
            await execute(
                process.execPath,
                [codecept, 'run', '-c', 'codecept.mock-b2b.conf.cjs', ...(values.grep ? ['--grep', values.grep] : [])],
                e2e,
                { ...testsEnv, PLAYWRIGHT_MOBILE: String(device === 'mobile') }
            );
        }
    } finally {
        await stop(server);
        process.removeListener('SIGINT', interrupt);
        process.removeListener('SIGTERM', interrupt);
        await writeFile(resolve(output, 'server.log'), serverLog.join(''));
    }
}
void main().catch((error: unknown) => {
    log.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
