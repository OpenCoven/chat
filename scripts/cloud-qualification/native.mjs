// macOS only. Never load these helpers in the shipped application.
import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const read = (path) => readFileSync(path, 'utf8');
const tool = (name, ...args) =>
  execFileSync(name, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export function profile(dir) {
  const home = join(dir, 'home'),
    bin = join(home, '.local/bin');
  const cli = realpathSync(tool('which', 'coven'));
  const version = read(join(process.env.HOME, '.coven/engine/current')).trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Expected an installed pinned engine');
  const engine = join(home, '.coven/engine', version);
  for (const path of [bin, engine]) mkdirSync(path, { recursive: true });
  const executable = cli.endsWith('.js')
    ? resolve(dirname(cli), '../node_modules/@opencoven/cli-macos/bin/coven')
    : cli;
  copyFileSync(executable, `${bin}/coven`);
  copyFileSync(
    join(process.env.HOME, '.coven/engine', version, 'coven-code'),
    `${engine}/coven-code`,
  );
  writeFileSync(`${home}/.coven/engine/current`, version);
  const env = {
    HOME: home,
    CFFIXED_USER_HOME: home,
    COVEN_HOME: `${home}/.coven`,
    COVEN_CODE_HOME: `${home}/.coven-code`,
    PATH: `${bin}:/usr/bin:/bin`,
    ANTHROPIC_API_KEY: 'sk-ant-screen-fixture',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
  };
  execFileSync(`${bin}/coven`, ['familiars', 'create', '--json', '--', 'Finch'], {
    env,
    cwd: home,
    stdio: 'ignore',
  });
  return { env, cwd: home, stdio: 'ignore' };
}

export function certificates(dir) {
  const openssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  const key = ['-newkey', 'rsa:2048', '-nodes'];
  openssl(
    'req',
    '-new',
    '-x509',
    ...key,
    '-days',
    '1',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
    '-subj',
    '/CN=Temporary rehearsal CA',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
  );
  openssl('req', '-new', ...key, '-keyout', 'key.pem', '-out', 'request', '-subj', '/CN=localhost');
  writeFileSync(
    join(dir, 'extensions'),
    'subjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n',
  );
  openssl(
    'x509',
    '-req',
    '-in',
    'request',
    '-days',
    '1',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-extfile',
    'extensions',
    '-out',
    'cert.pem',
  );
}

// Copy the current app including tracked worktree edits. Fail on source drift,
// with no feature flag or alternate trust root in a shipping build.
export async function build({ dir, service, origin, seconds }) {
  for (const name of tool(
    'git',
    'ls-files',
    '-z',
    'src-tauri',
    'vendor/glib-0.18.5',
    'runtime-compatibility.json',
  )
    .split('\0')
    .filter(Boolean)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(name, path);
  }
  const native = join(dir, 'src-tauri');
  function patch(name, match, replacement) {
    const path = join(native, name);
    const source = read(path),
      next = source.replace(match, replacement);
    if (source === next) throw Error('Recheck native QA adapter');
    writeFileSync(path, next);
  }
  function update(name, edit) {
    const path = join(native, name);
    const data = JSON.parse(read(path));
    edit(data);
    writeFileSync(path, JSON.stringify(data));
  }
  update('tauri.conf.json', (config) => {
    config.identifier = service;
    config.productName = 'Chat Rehearsal';
    config.app.windows[0].title = 'Chat Rehearsal · Automated desktop test';
    delete config.build.devUrl;
    config.plugins.updater.endpoints = [`${origin}/no-updates`];
  });
  update('capabilities/default.json', (config) => config.permissions.push('allow-qa-step'));
  patch(
    'src/keyring.rs',
    'const SERVICE: &str = "ai.opencoven.chat";',
    `const SERVICE: &str = "${service}";`,
  );
  patch(
    'src/screen_relay/peers/cli.rs',
    /const CLIENTS: &\[&str\] = &\[\n[^;]+;/,
    'const CLIENTS: &[&str] = &[];',
  );
  patch('src/lib.rs', '.invoke_handler(tauri::generate_handler![', '$&qa_step,');
  patch('build.rs', 'const NATIVE_COMMANDS: &[&str] = &[', '$&"qa_step",');
  writeFileSync(
    join(native, 'src/lib.rs'),
    `\n${read('scripts/cloud-qualification/bridge.rs.in')}`,
    { flag: 'a' },
  );
  patch(
    'src/link_opener.rs',
    /check_address\(&address\)\?;[\s\S]*?\n}/,
    'check_address(&address)?;\n tauri::async_runtime::spawn_blocking(move || crate::exchange(serde_json::json!({"browser":address}))).await.map_err(|_|"handoff")??;\n Ok(())\n}',
  );
  const serviceFile = 'src/screen_relay/cloud/service.rs';
  for (const endpoint of ['authorize', 'authenticate', 'sessions/logout']) {
    patch(
      endpoint === 'authorize' ? 'src/screen_relay/cloud/login.rs' : serviceFile,
      `https://api.workos.com/user_management/${endpoint}`,
      `${origin}/user_management/${endpoint}`,
    );
  }
  const pin =
    '.tls_certs_only([reqwest::Certificate::from_pem(include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"),"/../ca.pem"))).unwrap()])';
  patch(serviceFile, 'Client::builder()', `$&${pin}`);
  patch('src/screen_relay.rs', 'reqwest::Client::builder()', `$&${pin}`);
  const dist = join(dir, 'dist');
  // Only this isolated build can exercise a view grant with a sending
  // client. Keep the adapter out of app sources and release bundles.
  if (new URL(origin).hostname !== '127.0.0.1') throw Error('Expected local fixture');
  const { build: bundle } = await import('vite');
  let instrumented = false;
  await bundle({
    build: { outDir: dist },
    plugins: [
      {
        name: 'synthetic-viewer-input',
        enforce: 'pre',
        transform(source, id) {
          if (!id.endsWith('/src/vendor/novnc/core/rfb.js')) return;
          const marker = 'this._viewOnly = viewOnly;';
          if (!source.includes(marker)) throw Error('Recheck synthetic client');
          instrumented = true;
          return source.replace(
            marker,
            `${marker} if (this._canvas) this._canvas.qaView = (mode) => { this.viewOnly = mode; };`,
          );
        },
      },
    ],
  });
  if (!instrumented) throw Error('Missing synthetic client');
  patch('../dist/index.html', '</body>', '<script type="module" src="/probe.js"></script></body>');
  writeFileSync(
    join(dist, 'probe.js'),
    `const durationMs = ${seconds * 1000};\n${read('scripts/cloud-qualification/probe.js')}`,
  );
  const target = join(dir, 'target');
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    CARGO_TARGET_DIR: target,
    QA_PIPE: join(dir, 'ipc'),
    OPENCOVEN_SCREEN_WORKOS_CLIENT_ID: 'client_test',
    OPENCOVEN_SCREEN_GATEWAY: origin,
    OPENCOVEN_SCREEN_ACCOUNT_ORIGIN: origin,
  };
  await run(
    'cargo',
    ['build', '--locked', '--features', 'tauri/custom-protocol', '--bin', 'opencoven-chat'],
    { cwd: native, env, timeout: 1200000 },
  );
  return join(target, 'debug/opencoven-chat');
}
