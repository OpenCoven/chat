#!/usr/bin/env node
// `corepack pnpm app:dev`: runs `tauri dev`, after checking that the dev
// server's port is free. Without the check a taken port surfaced as a Vite
// stack trace followed by Tauri's "beforeDevCommand terminated", which said
// nothing about what to do. See scripts/dev-port.mjs for OPENCOVEN_CHAT_DEV_PORT.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  devPort,
  portInUseMessage,
  portIsFree,
  suggestDevPort,
  tauriDevArgs,
} from './dev-port.mjs';

let port;
try {
  port = devPort();
  if (port === 4190) {
    console.warn(
      'OPENCOVEN_CHAT_DEV_PORT=4190 is blocked by WebKit. Choose another port or unset OPENCOVEN_CHAT_DEV_PORT to use 4173.',
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}

try {
  if (!(await portIsFree(port))) {
    console.error(portInUseMessage(port, process.platform, await suggestDevPort(port)));
    process.exit(1);
  }
} catch (error) {
  const hint =
    error.code === 'EMFILE' || error.code === 'ENFILE'
      ? 'Check the open file limit and close unused processes before retrying.'
      : 'Check whether this process can listen on the loopback address.';
  console.error(`Cannot check 127.0.0.1:${port} (${error.code ?? 'listener error'}). ${hint}`);
  process.exit(1);
}

// Invoke the same local entry point on every platform. In particular, the
// inline JSON and user arguments must reach Tauri without cmd.exe parsing them.
let cli;
try {
  cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
} catch {
  console.error(
    'Cannot find the Tauri CLI. Run corepack pnpm install:clean in the Chat checkout and try again.',
  );
  process.exit(1);
}
const child = spawn(process.execPath, [cli, ...tauriDevArgs(port, process.argv.slice(2))], {
  stdio: 'inherit',
  cwd: new URL('../', import.meta.url),
});
child.once('error', (error) => {
  console.error(`Could not start Tauri (${error.code ?? 'process error'}).`);
  process.exitCode = 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 1);
  }
});
