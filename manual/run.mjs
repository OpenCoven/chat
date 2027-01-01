import { execFileSync } from 'node:child_process';

const run = (file, ...args) => execFileSync(file, args, { stdio: 'inherit' });
run(process.execPath, 'node_modules/typescript/bin/tsc', '-p', 'manual');
run(process.execPath, '.artifacts/manual/js/build.js');
if (process.argv.includes('--test')) run(process.execPath, 'manual/check.mjs');
if (process.argv.includes('--links')) run(process.execPath, 'manual/links.mjs');
if (process.argv.includes('--serve')) {
  const { server } = await import('./serve.mjs');
  server.listen(4380, '127.0.0.1', () => console.log('http://127.0.0.1:4380/'));
}
if (process.argv.includes('--stage')) await import('./stage.mjs');
