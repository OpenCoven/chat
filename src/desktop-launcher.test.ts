// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

const checkout = resolve(import.meta.dirname, '..');

function launch(port: number) {
  // Run in a separate process so the fakes cannot affect other tests or start Tauri.
  const script = `
    import childProcess from 'node:child_process';
    import { EventEmitter } from 'node:events';
    import { syncBuiltinESMExports } from 'node:module';
    import { Server } from 'node:net';
    Server.prototype.listen = function (_options, ready) {
      this.close = done => done();
      ready();
      return this;
    };
    childProcess.spawn = (_exe, args, options) => {
      const cwd = childProcess.execFileSync(process.execPath, ['-p', 'process.cwd()'], {
        cwd: options.cwd,
        encoding: 'utf8',
      }).trim();
      console.log(JSON.stringify({ cwd, args }));
      return new EventEmitter();
    };
    syncBuiltinESMExports();
    await import(${JSON.stringify(pathToFileURL(resolve(checkout, 'scripts/app-dev.mjs')).href)});
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: resolve(checkout, '..'),
    encoding: 'utf8',
    env: { ...process.env, OPENCOVEN_CHAT_DEV_PORT: String(port) },
    timeout: 10_000,
  });
  expect(result.status, result.stderr).toBe(0);
  return { ...JSON.parse(result.stdout), stderr: result.stderr };
}

it('starts Tauri in the checkout owning the launcher even when invoked from outside', () => {
  expect(launch(4180).cwd).toBe(checkout);
});

it('explains an explicit WebKit-restricted port without overriding the requested URL', () => {
  const result = launch(4190);
  expect(result.stderr).toMatch(/OPENCOVEN_CHAT_DEV_PORT=4190.*WebKit.*4173/);
  expect(result.args.join(' ')).toContain('http://127.0.0.1:4190/');
  expect(launch(4189).stderr).not.toContain('WebKit');
});
