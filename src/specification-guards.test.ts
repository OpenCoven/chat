import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { vi } from 'vitest';

async function previewConfig(port?: string) {
  // The config reads the port once at module evaluation.
  vi.resetModules();
  vi.stubEnv('COVEN_E2E_PORT', port);
  try {
    return (await import('../playwright.config')).default;
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
}

const playwrightConfig = await previewConfig();

type CapabilityFile = {
  $schema?: string;
  permissions: unknown[];
  windows: string[];
};

type PackageManifest = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
};

type ContractCanaryLock = {
  version: number;
  sdk: {
    repository: string;
    revision: string;
    releaseManifest: {
      file: string;
      version: string;
      sha256: string;
    };
    artifacts: Record<
      string,
      {
        packageName: string;
        version: string;
        releaseFile: string;
        vendorFile: string;
        size: number;
        sha256: string;
      }
    >;
  };
  cave: {
    repository: string;
    revision: string;
    artifacts: Record<
      string,
      {
        path: string;
        digestPath: string;
        sha256: string;
      }
    >;
  };
};

const projectRoot = process.cwd();
const companionCommands = [
  'companion_status',
  'companion_enable',
  'companion_disable',
  'companion_forget',
  'companion_set_network',
  'companion_active_run',
];
const covenRuntimeCommands = [
  'coven_runtime_status',
  'coven_runtime_familiars',
  'coven_runtime_sessions',
  'coven_runtime_chat_lifecycle',
  'coven_runtime_read',
  'coven_runtime_recall',
  'coven_runtime_read_attachment',
  'coven_runtime_send',
  'coven_runtime_cancel',
  'coven_runtime_approvals',
  'coven_runtime_allow',
  'coven_runtime_decline',
  'coven_runtime_permission_log',
  'coven_runtime_handoffs',
];
// Missions (#155): one bounded, read-only familiar mission over the CLI's
// `coven missions` commands. The webview names a mission by its id; adoption
// keys stay native. See src-tauri/src/chat_missions.rs.
const missionCommands = [
  'mission_prepare',
  'mission_readable',
  'mission_list',
  'mission_remove',
  'mission_submit',
  'mission_get',
  'mission_cancel',
  'mission_watch',
  'mission_watch_stop',
];
// The screen relay is the one place the webview may name a network
// destination: a WebSocket upgrade the host performs itself, forwarding
// opaque frames for the VNC viewer. See src-tauri/src/screen_relay.rs.
const screenRelayCommands = [
  'coven_screen_connect',
  'coven_screen_send',
  'coven_screen_disconnect',
];
const peerCommands = [
  'coven_screen_devices',
  'coven_screen_saved_devices',
  'coven_screen_credentials',
];
const cloudCommands = [
  'coven_screen_account',
  'coven_screen_sign_in',
  'coven_screen_cancel_sign_in',
  'coven_screen_sign_out',
  'coven_screen_subscription',
];
// First-run setup reads what a new person still needs and runs a fixed set of
// install steps. The webview chooses a step by name; the only text it sends
// to a process is a familiar's name, validated in Rust and passed after `--`.
const setupCommands = ['setup_check', 'setup_run', 'setup_cancel', 'setup_create_familiar'];
// The link review's Open (#505): the host checks one reviewed http(s) address
// and hands it to the system's default handler as one argument, never through
// a shell. See src-tauri/src/link_opener.rs.
const linkOpenerCommands = ['open_reviewed_link'];
// App updates (#356): whether a newer release exists, and "install it and
// restart". The plugin's own commands are not granted; the feed and the
// signing key are fixed in tauri.conf.json, and no argument names either.
const updaterCommands = ['updater_check', 'updater_install'];

function readText(relativePath: string) {
  return readFileSync(resolve(projectRoot, relativePath), 'utf8');
}

function readJson<T>(relativePath: string) {
  return JSON.parse(readText(relativePath)) as T;
}

function workflowJobs(workflow: string) {
  const jobsBlock = workflow.slice(workflow.indexOf('\njobs:'));
  const headers = [...jobsBlock.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)];

  return new Map(
    headers.map((header, index) => {
      const start = header.index ?? 0;
      const end = headers[index + 1]?.index ?? jobsBlock.length;

      return [header[1], jobsBlock.slice(start, end)];
    }),
  );
}

function listRuntimeSourceFiles(relativePath: string): string[] {
  const absolutePath = resolve(projectRoot, relativePath);
  const entries = readdirSync(absolutePath);
  const files: string[] = [];

  for (const entry of entries) {
    const childRelativePath = `${relativePath}/${entry}`;
    const childAbsolutePath = resolve(projectRoot, childRelativePath);
    const stats = statSync(childAbsolutePath);

    if (stats.isDirectory()) {
      files.push(...listRuntimeSourceFiles(childRelativePath));
      continue;
    }

    if (
      !/\.(ts|tsx)$/.test(entry) ||
      /\.test\.(ts|tsx)$/.test(entry) ||
      childRelativePath.endsWith('vite-env.d.ts')
    ) {
      continue;
    }

    files.push(childRelativePath);
  }

  return files.sort();
}

function registeredCommandNames(source: string): string[] {
  const declaration = source.match(
    /pub const REGISTERED_COMMANDS: &\[&str\] = &\[(?<commands>[\s\S]*?)\];/,
  );

  if (!declaration?.groups?.commands) {
    throw new Error('REGISTERED_COMMANDS must remain an explicit command table.');
  }

  return [...declaration.groups.commands.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '');
}

function invokeHandlerCommandNames(source: string): string[] {
  const invocation = source.match(/tauri::generate_handler!\[(?<commands>[\s\S]*?)\]/);

  if (!invocation?.groups?.commands) {
    throw new Error('Tauri commands must remain an explicit invoke handler list.');
  }

  return invocation.groups.commands
    .split(',')
    .map((command) => command.trim())
    .filter((command) => command.length > 0);
}

describe('Phase 1 specification guards', () => {
  it('ignores sibling worktrees from the repository root', () => {
    const output = execFileSync(
      'git',
      ['-C', projectRoot, 'check-ignore', '-v', '.worktrees/spec-gap-probe'],
      { encoding: 'utf8' },
    );

    expect(output).toContain('.gitignore');
    expect(output).toContain('/.worktrees');
  });

  it('uses the same frozen consumer checkout revisions as phase-1 production', () => {
    const canary = readJson<ContractCanaryLock>('contract-canary.lock.json');
    const phase1 = readJson<{ sdk: { revision: string }; cave: { revision: string } }>(
      'phase1-conformance.lock.json',
    );

    expect(canary.sdk.revision).toBe(phase1.sdk.revision);
    expect(canary.cave.revision).toBe(phase1.cave.revision);
  });

  it('tracks reviewed counterpart revisions in repository content', () => {
    const lock = readJson<ContractCanaryLock>('contract-canary.lock.json');

    expect(lock.version).toBe(4);
    expect(lock.sdk.repository).toBe('OpenCoven/sdk');
    expect(lock.cave.repository).toBe('OpenCoven/coven-cave');
    expect(lock.sdk.revision).toBe('cd10a3fa1d9900e0dbcb04bbb2477140854fba1d');
    expect(lock.cave.revision).toBe('ecdcdcf8a75b62bb912ec48215ae20ab0809a181');
    expect(lock.sdk.releaseManifest).toEqual({
      file: 'release-manifest.json',
      version: '0.0.1',
      sha256: '72041bfe9a236d709ea3fe26d32b871f17c7c5183e2991cd0229063ade730cb4',
    });
    expect(lock.sdk.artifacts).toEqual({
      core: {
        packageName: '@opencoven/sdk-core',
        version: '0.0.1',
        releaseFile: 'tarballs/core/opencoven-sdk-core-0.0.1.tgz',
        vendorFile: 'sdk-core-0.0.1.tgz',
        size: 33308,
        sha256: '5f41291d303cf25e5ff4a3c40d0169f025f7e218da8637fc905935524b5e4e2b',
      },
      cave: {
        packageName: '@opencoven/cave-client',
        version: '0.0.1',
        releaseFile: 'tarballs/cave/opencoven-cave-client-0.0.1.tgz',
        vendorFile: 'cave-client-0.0.1.tgz',
        size: 89873,
        sha256: '7389376ebc40ff59d942957339769d4dbdb566e25adef9a9deb372581b39a245',
      },
      coven: {
        packageName: '@opencoven/coven-client',
        version: '0.0.1',
        releaseFile: 'tarballs/coven/opencoven-coven-client-0.0.1.tgz',
        vendorFile: 'coven-client-0.0.1.tgz',
        size: 102172,
        sha256: '4162dd685f78c8703497cba65f68a2f0c28fc640bb7da64b0dc9462c74f357dc',
      },
      sdk: {
        packageName: '@opencoven/sdk',
        version: '0.0.1',
        releaseFile: 'tarballs/sdk/opencoven-sdk-0.0.1.tgz',
        vendorFile: 'sdk-0.0.1.tgz',
        size: 16783,
        sha256: '68b258d21eb61360588c41db528d4b37e4594ddd82dac04cdf6477728161e43a',
      },
    });
    expect(lock.cave.artifacts).toEqual({
      contractFixture: {
        path: 'src/lib/server/client-v1/contract-fixture.json',
        digestPath: 'src/lib/server/client-v1/contract-fixture.sha256',
        sha256: '0c03baea9c21f0985df41eef3c5ae5223497b9081c665b53ddecab36598f5ede',
      },
      hpkeVectors: {
        path: 'src/lib/server/client-v1/hpke-bound-v1-vectors.json',
        digestPath: 'src/lib/server/client-v1/hpke-bound-v1-vectors.sha256',
        sha256: 'f806967291de12175277b6b24ac3c7bba912ae760fd8227fb21b1a4d5f5e6797',
      },
    });
  });

  it('keeps the default Tauri capability least-privileged for native connection commands', () => {
    const capability = JSON.parse(
      readText('src-tauri/capabilities/default.json'),
    ) as CapabilityFile;

    expect(capability.windows).toEqual(['main']);
    // The chat UI invokes the runtime, screen relay, and companion controls. The Cave adapter
    // and identity commands remain registered for their native and conformance
    // coverage, but the webview must not be able to reach them.
    // The window may set its own title and receive native run events; it gets
    // no event emit, other window, webview, or general network permission.
    expect(capability.permissions).toEqual([
      ...companionCommands.map((command) => `allow-${command.replaceAll('_', '-')}`),
      'core:event:allow-listen',
      'core:event:allow-unlisten',
      ...[
        ...covenRuntimeCommands,
        ...missionCommands,
        ...screenRelayCommands,
        ...peerCommands,
        ...cloudCommands,
        ...setupCommands,
        ...linkOpenerCommands,
        ...updaterCommands,
      ].map((command) => `allow-${command.replaceAll('_', '-')}`),
      'core:window:allow-set-title',
    ]);
    for (const command of registeredCommandNames(readText('src-tauri/src/commands.rs'))) {
      expect(capability.permissions).not.toContain(`allow-${command.replaceAll('_', '-')}`);
    }

    for (const permission of capability.permissions) {
      expect(typeof permission).toBe('string');

      if (typeof permission !== 'string') {
        continue;
      }

      expect(permission).not.toMatch(/:default$/);
      expect(permission).not.toMatch(/^(shell|fs|filesystem|opener|http|https|network):/);
    }
  });

  it('feature-gates the headless Phase 1 conformance bridge outside Tauri', () => {
    const manifest = readText('src-tauri/Cargo.toml');
    const library = readText('src-tauri/src/lib.rs');
    const commands = readText('src-tauri/src/commands.rs');
    const capability = readText('src-tauri/capabilities/default.json');
    const controls = [
      'conformance_native_custody_state',
      'conformance_issue_native_custody_cleanup',
      'conformance_cleanup_native_custody',
      'conformance_reset_native_state',
      'conformance_shutdown',
    ];

    expect(manifest).toMatch(/\[features\]\s+phase1-conformance = \[\]/);
    const features = manifest.match(/\[features\]\r?\n([\s\S]*?)(?=\r?\n\[|$)/)?.[1];
    expect(features?.trim().split(/\r?\n/)).toEqual([
      'phase1-conformance = []',
      'companion-fixture = []',
      'desktop-profile = []',
      'mobile-transport = ["dep:coven-mobile-transport", "dep:anyhow", "dep:p256"]',
    ]);
    expect(library).toContain('#[cfg(feature = "desktop-profile")]\nmod desktop_profile;');
    expect(commands).not.toContain('desktop_profile');
    expect(capability).not.toContain('desktop-profile');
    expect(manifest).toContain(
      'name = "mobile-snapshot"\nrequired-features = ["companion-fixture", "mobile-transport"]',
    );
    expect(readText('src-tauri/src/companion/mod.rs')).toContain(
      '#[cfg(feature = "mobile-transport")]\npub mod remote;',
    );
    expect(readText('src-tauri/src/companion/remote/mod.rs')).toContain(
      '#[cfg(feature = "companion-fixture")]\npub mod fixture;',
    );
    expect(manifest).toMatch(
      /name = "companion-fixture"\s+path = "src\/bin\/companion-fixture\.rs"\s+required-features = \["companion-fixture"\]/,
    );
    expect(readText('src-tauri/src/companion/mod.rs')).toContain(
      '#[cfg(any(test, feature = "companion-fixture"))]\npub mod fixture;',
    );
    expect(manifest).toMatch(/\[package\][\s\S]*?default-run = "opencoven-chat"/);
    expect(manifest).toMatch(
      /\[\[bin\]\]\s+name = "phase1-native-rpc"\s+path = "src\/bin\/phase1-native-rpc\.rs"\s+required-features = \["phase1-conformance"\]/,
    );
    expect(library).toContain('#[cfg(feature = "phase1-conformance")]\npub mod conformance;');

    for (const control of controls) {
      expect(commands).not.toContain(control);
      expect(capability).not.toContain(control);
      expect(readText('src-tauri/build.rs')).not.toContain(control);
    }

    const conformance = readText('src-tauri/src/conformance.rs');
    const producer = readText('scripts/phase1-schema-v2-producer.mjs');
    expect(conformance).toContain('"conformance_issue_native_custody_cleanup"');
    expect(conformance).toMatch(
      /"conformance_cleanup_native_custody"[\s\S]*?expect_exact_args\(object, &\["grant"\]\)/,
    );
    expect(producer).toContain("rpc.ok('conformance_issue_native_custody_cleanup'");
    expect(producer).toContain("rpc.ok('conformance_cleanup_native_custody', { grant })");
    expect(producer).toContain('const cleanupInstanceIds = [...nativeInstanceIds].sort();');
    expect(producer).toContain('issued.grant = undefined;');
    expect(producer).toContain('grant = undefined;');
    expect(producer).not.toContain(
      "rpc.ok('conformance_cleanup_native_custody', {\n                instanceIds:",
    );
  });

  it('pins Coven health to an isolated producer-client self probe without fallback trust', () => {
    const manifest = readText('src-tauri/Cargo.toml');
    const covenSource =
      readText('src-tauri/src/coven.rs').split('\n#[cfg(test)]\nmod tests')[0] ?? '';
    const nativeSource = [
      covenSource,
      readText('src-tauri/src/commands.rs'),
      readText('src-tauri/src/lib.rs'),
    ].join('\n');

    expect(manifest).toContain(
      'coven-client = { git = "https://github.com/OpenCoven/coven.git", rev = "721437b84026c042e431b0882dcd14fdb29ac07d" }',
    );
    expect(nativeSource).toContain('DaemonEndpoint::discover');
    expect(nativeSource).toContain('.health()');
    expect(nativeSource).toContain('std::env::current_exe()');
    expect(nativeSource).toContain('COVEN_HEALTH_PROBE_ARGUMENT');
    expect(nativeSource).toContain('Command::new(&request.executable)');
    expect(nativeSource).toContain('.stdin(Stdio::null())');
    expect(nativeSource).toContain('.stdout(Stdio::null())');
    expect(nativeSource).toContain('.stderr(Stdio::null())');
    expect(nativeSource).not.toMatch(
      /\b(?:powershell|pwsh|lsof|netstat|Get-NamedPipe|coven\.sock|\\\\\.\\pipe\\)\b/iu,
    );
    expect(nativeSource).not.toContain('set_hook');
    expect(nativeSource).not.toContain('take_hook');
  });

  it('checks every Rust target for the Windows GNU target in package scripts and CI', () => {
    const packageManifest = readJson<PackageManifest>('package.json');
    const workflow = readText('.github/workflows/ci.yml');
    const rustJob = workflow.match(/\n {2}rust:\n(?<job>[\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/)
      ?.groups?.job;
    if (rustJob === undefined) {
      throw new Error('Rust CI job is missing.');
    }

    expect(packageManifest.scripts?.['cargo:check:windows-gnu']).toBe(
      'cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-gnu --all-targets',
    );
    expect(rustJob).toContain(
      '- run: cargo check --manifest-path src-tauri/Cargo.toml --all-targets',
    );
    expect(rustJob).toContain('- run: rustup target add x86_64-pc-windows-gnu');
    expect(rustJob).toContain('name: Install pinned Windows GNU toolchain');
    expect(rustJob).toContain('HOMEBREW_BOTTLE_DOMAIN: https://ghcr.io/v2/homebrew/core');
    expect(rustJob).toContain('HOMEBREW_NO_INSTALL_FROM_API: "1"');
    expect(rustJob).toContain('cd168d1fdc26f12e4ad64f358ff2dbec61ab7a57');
    expect(rustJob).toContain('mingw-w64 14.0.0_3');
    expect(rustJob).toContain('0d68ab737a8bbc8c63ac6ac7acc0695e2887c1169df9a4423f1180090079b1d5');
    expect(rustJob).toContain("grep -F '2.47.20260726'");
    expect(rustJob).toContain(`formula="\${RUNNER_TEMP}/mingw-w64.rb"`);
    expect(rustJob).toContain(
      `https://raw.githubusercontent.com/Homebrew/homebrew-core/\${core_revision}/Formula/m/mingw-w64.rb`,
    );
    expect(rustJob).toContain('798631311a841e0639469f3f95a5287c8747f7a354e79a47ac39d6bf20eefe34');
    expect(rustJob).toContain(
      `bottle="\${RUNNER_TEMP}/mingw-w64--14.0.0_3.arm64_tahoe.bottle.tar.gz"`,
    );
    expect(rustJob).toContain(
      'https://ghcr.io/v2/homebrew/core/mingw-w64/blobs/sha256:0d68ab737a8bbc8c63ac6ac7acc0695e2887c1169df9a4423f1180090079b1d5',
    );
    expect(rustJob).toContain(`HOMEBREW_DEVELOPER=1 brew install --force-bottle "\${bottle}"`);
    expect(rustJob).not.toMatch(/\bgit\b[^\n]*(?:checkout|reset|switch)\b/u);
    expect(rustJob).not.toMatch(/\bbrew tap\b/u);
    expect(rustJob).not.toContain('brew --repo homebrew/core');
    expect(rustJob).not.toContain('HOMEBREW_INTERNAL_ALLOW_PACKAGES_FROM_PATHS');
    expect(rustJob).not.toContain(`brew install --force-bottle "\${formula}"`);
    expect(rustJob).not.toContain('brew install --force-bottle opencoven/frozen/mingw-w64');
    expect(rustJob).not.toMatch(/run:\s*brew install mingw-w64\s*$/mu);
    expect(rustJob).toContain('existing mingw-w64 installation was not removed');
    expect(rustJob.indexOf('brew uninstall --force mingw-w64')).toBeLessThan(
      rustJob.indexOf('HOMEBREW_DEVELOPER=1 brew install'),
    );
    expect(rustJob).toContain('name: Verify Windows GNU resource compiler');
    expect(rustJob).toContain('run: command -v x86_64-w64-mingw32-windres');
    expect(rustJob).toContain('- run: corepack pnpm cargo:check:windows-gnu');
    expect(rustJob?.indexOf('command -v x86_64-w64-mingw32-windres')).toBeLessThan(
      rustJob?.indexOf('corepack pnpm cargo:check:windows-gnu') ?? -1,
    );
  });

  it('fetches full history for Rust locked-source verification', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const rustJob = workflow.match(/\n {2}rust:\n(?<job>[\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/)
      ?.groups?.job;

    expect(rustJob).toMatch(
      /actions\/checkout@[0-9a-f]{40}[^\n]*\n {8}with:\n {10}fetch-depth: 0/u,
    );
    expect(rustJob).toContain('Windows supervisor source does not match the immutable lock.');
  });

  it('fetches full history for Web locked-harness verification', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const webJob = workflow.match(/\n {2}web:\n(?<job>[\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/)?.groups
      ?.job;

    expect(webJob).toMatch(/actions\/checkout@[0-9a-f]{40}[^\n]*\n {8}with:\n {10}fetch-depth: 0/u);
    expect(webJob).toContain('- run: pnpm test:unit:normal');
  });

  it('fetches the locked harness revision for protected platform evidence', () => {
    const workflow = readText('.github/workflows/client-v1-conformance.yml');

    expect(workflow).toMatch(
      /actions\/checkout@[0-9a-f]{40}\n {8}with:\n {10}fetch-depth: 0\n {10}persist-credentials: false\n {10}ref: \$\{\{ github\.sha \}\}/u,
    );
  });

  it('uses a POSIX shell fixture without exposing Node internal descriptors to status forgery', () => {
    const testSource = readText('src/phase1-conformance.test.ts');
    const start = testSource.indexOf(
      'supervisor status cannot be forged through the legacy environment or target fd3',
    );
    const end = testSource.indexOf(
      'rejects a forged success frame when supervisor group kill fails',
      start,
    );
    const fixture = testSource.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(fixture).toContain("runSupervisedCommandForTest(root, '/bin/sh'");
    expect(fixture).toContain('OPENCOVEN_PHASE1_SUPERVISOR_STATUS_PATH');
    expect(fixture).toContain('>&3');
    expect(fixture).toContain('result: expect.objectContaining({ code: 7 })');
    expect(fixture).toContain('expect(existsSync(legacyStatusPath)).toBe(false)');
    expect(fixture).not.toContain('process.execPath');
    expect(fixture).not.toContain("readlinkSync('/proc/self/fd/3')");
    expect(fixture).not.toContain('writeSync(3');
  });

  it('checks out both authority launchers with immutable LF bytes', () => {
    const launcherPaths = [
      'scripts/phase1-conformance-launcher.sh',
      'scripts/phase1-conformance-launcher.ps1',
    ];
    const attributes = execFileSync('git', ['check-attr', 'text', 'eol', '--', ...launcherPaths], {
      cwd: projectRoot,
      encoding: 'utf8',
    });
    const lock = readJson<{
      harnessAuthority: { files: Array<{ path: string; sha256: string }> };
    }>('phase1-conformance.lock.json');

    for (const path of launcherPaths) {
      expect(attributes).toContain(`${path}: text: set`);
      expect(attributes).toContain(`${path}: eol: lf`);
      const authority = lock.harnessAuthority.files.find((file) => file.path === path);
      expect(authority, `${path} must be bound by harness authority.`).toBeDefined();
      // Binding, not freshness: see the note in the next test.
    }
  });

  it('binds every executable security helper and conformance-only Rust delta', () => {
    const lock = readJson<{
      harnessAuthority: {
        files: Array<{ path: string; sha256: string }>;
        productionDeltas: Array<{ path: string; sha256: string }>;
      };
    }>('phase1-conformance.lock.json');
    const harnessFiles = new Map(lock.harnessAuthority.files.map((entry) => [entry.path, entry]));
    const productionDeltas = new Map(
      lock.harnessAuthority.productionDeltas.map((entry) => [entry.path, entry]),
    );

    // These assert that each helper is bound by harness authority. They do not
    // compare working-tree bytes to the lock's digest, and must not: under the
    // two-PR rule in docs/phase1-conformance.md a content PR changes a governed
    // file and leaves the lock alone, so a working-tree comparison fails every
    // content PR for these four files and makes the supervisor unrepairable
    // (OpenCoven/chat#219). The lock test checks each digest against the
    // authority's own tree, and scripts/phase1-authority-freshness.mjs turns
    // `main` red when shipped bytes leave the authority behind.
    for (const path of [
      'scripts/unix-artifact-handoff.c',
      'scripts/unix-producer-command.sh',
      'scripts/unix-producer-supervisor.sh',
      'scripts/windows-job-supervisor.cs',
    ]) {
      const authority = harnessFiles.get(path);
      expect(authority, `${path} must be bound by harness authority.`).toBeDefined();
    }

    for (const path of [
      'src-tauri/Cargo.lock',
      'src-tauri/src/cave.rs',
      'src-tauri/src/cleanup_grant.rs',
      'src-tauri/src/lib.rs',
    ]) {
      expect(
        productionDeltas.get(path),
        `${path} must be an explicit conformance production delta.`,
      ).toBeDefined();
    }
  });

  it('keeps the frozen Windows supervisor in an isolated bin-only Cargo graph', () => {
    const crateRoot = resolve(projectRoot, 'tools/phase1-process-supervisor');
    const manifest = readText('tools/phase1-process-supervisor/Cargo.toml');
    const metadata = JSON.parse(
      execFileSync('cargo', ['metadata', '--locked', '--no-deps', '--format-version', '1'], {
        cwd: crateRoot,
        encoding: 'utf8',
      }),
    ) as { workspace_root: string; packages: Array<{ name: string }> };
    const workflow = readText('.github/workflows/ci.yml');
    const docs = readText('docs/phase1-conformance.md');
    const lock = readJson<{
      tools: { windowsSupervisor: { artifact: { buildInvocation: string } } };
    }>('phase1-conformance.lock.json');

    expect(manifest).not.toContain('[lib]');
    expect(manifest).not.toContain('opencoven-chat');
    expect(metadata.workspace_root).toBe(crateRoot);
    expect(metadata.packages.map(({ name }) => name)).toEqual(['phase1-process-supervisor']);
    expect(workflow.match(/working-directory: tools\/phase1-process-supervisor/gu)).toHaveLength(3);
    expect(workflow).toContain(
      'SOURCE_DATE_EPOCH=0 cargo build \\\n            --target x86_64-pc-windows-gnu',
    );
    expect(workflow).toContain('cargo metadata \\\n            --locked');
    expect(workflow).toContain('cargo check --locked');
    expect(workflow).toContain('cargo test --locked');
    expect(workflow).toContain('cargo clippy --locked -- -D warnings');
    expect(lock.tools.windowsSupervisor.artifact.buildInvocation).toBe(
      'cd tools/phase1-process-supervisor && SOURCE_DATE_EPOCH=0 cargo build --target x86_64-pc-windows-gnu --release --locked',
    );
    for (const source of [workflow, docs, lock.tools.windowsSupervisor.artifact.buildInvocation]) {
      expect(source).not.toMatch(
        /--manifest-path\s+(?:tools\/phase1-process-supervisor\/)?Cargo\.toml/u,
      );
    }
  }, 60_000);

  it('runs the frozen supervisor behavioral gate on windows-2025', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const testSource = readText('src/phase1-windows-supervisor.test.ts');
    const harnessSource = readText('scripts/phase1-conformance.mjs');
    const job = workflow.match(
      /\n {2}windows-supervisor-behavior:\n(?<job>[\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/,
    )?.groups?.job;

    expect(job).toContain('runs-on: windows-2025');
    expect(job).toContain('needs: [changes, rust]');
    expect(job).toContain('actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093');
    expect(job).toContain('dtolnay/rust-toolchain@4360b52568e2003a75bf9bc1d59f33a8e3fc893c');
    expect(job).toContain('C:\\OpenCoven\\conformance\\phase1-process-supervisor.exe');
    expect(job).toContain('372b3e8b5b860e0759da8fa10ddfb6ec338e26d83616254c816a456ae2e1b7c5');
    expect(job).toContain(
      'corepack pnpm@10.34.0 --ignore-workspace exec vitest run --config vitest.heavy.config.ts src/phase1-windows-supervisor.test.ts',
    );
    expect(testSource).toContain("describe.skipIf(process.platform !== 'win32')");
    expect(testSource).toContain(
      'bootstrapWindowsSupervisor({ windowsSupervisorPath: helperPath })',
    );
    expect(testSource).toContain('function safeRunnerEnvironment()');
    expect(testSource).toContain('normalizeWindowsRealPathForProcess(realpathSync(orderedCom))');
    expect(testSource).toContain("'missing', 'wrong-file', 'wrong-size', 'wrong-digest'");
    expect(testSource).toContain('await settleAbsent(marker)');
    expect(testSource).toContain('expect(liveSeparate.signalCode).toBeNull()');
    expect(testSource).toContain('expect(processIsOpenable(liveSeparate.pid)).toBe(true)');
    expect(testSource).toContain('assertFleetHelperUnchanged()');
    expect(testSource).toContain('expect(readdirSync(owned.path)).toEqual([])');
    expect(testSource).toContain('const helperDirectory = dirname(helperPath)');
    expect(testSource).toContain('linkSync(helperPath, backup)');
    expect(testSource).toContain('expect(dirname(backup)).toBe(helperDirectory)');
    expect(testSource).toContain('expect(existsSync(backup)).toBe(false)');
    expect(testSource).toContain("['rustup', 'git', 'cargo', 'corepack']");
    expect(testSource).toContain("['ambiguous', 'missing', 'path-injection']");
    expect(testSource).toContain(
      "['&', '|', '<', '>', '(', ')', '^', '%', '!', '\"', '\\r', '\\n', '\\0']",
    );
    expect(testSource).toContain("'valid spaced arg'");
    expect(testSource).toContain("['exe', 'com', 'cmd', 'bat']");
    expect(testSource).toContain('ignores malicious PATH-precedence corepack.%s');
    expect(testSource).toContain('Explicit Windows Corepack shim requests are forbidden.');
    expect(workflow).toContain('OPENCOVEN_PHASE1_TEST_KEYCHAIN_ISOLATED: "1"');
    expect(harnessSource).toMatch(
      /export function bootstrapWindowsSupervisor\(options\)[\s\S]*configureWindowsSupervisor\(options, lock\)[\s\S]*export async function runPhase1Conformance[\s\S]*phase1\.stage\.lock\.failed[\s\S]*bootstrapWindowsSupervisor\(options\)/,
    );
  });

  it('runs the real reservation broken-pipe probe only with the isolated macOS keychain', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const nativeRpcTest = readText('src-tauri/tests/phase1_native_rpc.rs');

    expect(workflow).toContain(
      'security default-keychain -d user | sed \'s/^[[:space:]]*"//; s/"$//\'',
    );
    expect(workflow).toContain('OPENCOVEN_PHASE1_TEST_KEYCHAIN_ISOLATED: "1"');
    expect(nativeRpcTest).toContain('#[cfg(target_os = "macos")]');
    expect(nativeRpcTest).toContain(
      'subprocess_prepare_broken_pipe_removes_real_isolated_keychain_marker',
    );
    expect(nativeRpcTest).toContain('ai.opencoven.chat.conformance-cleanup');
    expect(nativeRpcTest).toContain('conformance_delete_native_credential');
  });

  it('allows external execution only through platform supervisor bootstraps', () => {
    const workflow = readText('.github/workflows/ci.yml');
    for (const path of [
      'scripts/phase1-conformance.mjs',
      'scripts/phase1-conformance-lock.mjs',
      'scripts/process-owned-artifact-root.mjs',
    ]) {
      const source = readText(path);
      expect(source).not.toMatch(/\bexecFile(?:Sync)?\b|\bspawnSync\b|\bsystem\b/);
    }
    const harness = readText('scripts/phase1-conformance.mjs');
    expect(harness.match(/\bspawn\(/g)).toHaveLength(2);
    const bootstrap = readText('scripts/supervised-exec.mjs');
    expect(bootstrap).toContain('spawnSync(');
    expect(bootstrap).toContain('phase1-process-supervisor.mjs');
    expect(harness).toContain("from './executable-resolution.mjs'");
    expect(bootstrap).toContain("from './executable-resolution.mjs'");
    const resolution = readText('scripts/executable-resolution.mjs');
    expect(resolution).toContain('quoteWindowsBatchCommand(resolved.path, args)');
    expect(resolution).toContain(
      "throw new Error('Canonical Windows Corepack installation is unavailable.')",
    );
    expect(resolution).toContain('Explicit Windows Corepack shim requests are forbidden.');
    expect(resolution.indexOf("if (requestedBase === 'corepack')")).toBeLessThan(
      resolution.indexOf('const resolved = resolveWindowsCommand(command, environment)'),
    );
    expect(resolution).not.toMatch(/\bexecFile|\bspawn|\bsystem\b/);
    const supervisor = readText('scripts/phase1-process-supervisor.mjs');
    expect(supervisor).toContain('writeSync(3, frame)');
    expect(supervisor).toContain("stdio: ['inherit', 'inherit', 'inherit', 'ignore']");
    expect(harness).not.toContain('OPENCOVEN_PHASE1_SUPERVISOR_STATUS_PATH');
    expect(bootstrap).not.toContain('OPENCOVEN_PHASE1_SUPERVISOR_STATUS_PATH');
    expect(harness).toContain('bootstrapVerifiedRunner(options)');
    expect(harness).toContain('assertExecutingHarnessAuthority(lock)');
    const posixLauncher = readText('scripts/phase1-conformance-launcher.sh');
    const windowsLauncher = readText('scripts/phase1-conformance-launcher.ps1');
    expect(posixLauncher).toContain('exec /usr/bin/env -i');
    expect(posixLauncher).not.toContain('NODE_OPTIONS=');
    expect(windowsLauncher).toContain('$start.Environment.Clear()');
    expect(windowsLauncher).not.toContain("'NODE_OPTIONS'");
    expect(windowsLauncher).toContain('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
    expect(windowsLauncher.indexOf('IsPathFullyQualified($rawHelper)')).toBeLessThan(
      windowsLauncher.indexOf('GetFullPath($rawHelper)'),
    );
    expect(workflow).toContain('88e184d465eaf7bd6ce828dcc81ecadb11b6222f01576c56090060085820e7b2');
    expect(workflow).toContain('99eea6108e59db9a0ac12368787fb6e6456e6af4f8cce09ee96ce117ca3f475e');
  });

  it('keeps the capability schema resolvable from a fresh checkout', () => {
    const capability = readJson<CapabilityFile>('src-tauri/capabilities/default.json');
    const schemaPath = resolve(projectRoot, 'src-tauri/capabilities', capability.$schema ?? '');

    expect(capability.$schema).toBe('../gen/schemas/desktop-schema.json');
    expect(existsSync(schemaPath)).toBe(true);
    expect(readText('.gitignore')).toContain('!src-tauri/gen/schemas/desktop-schema.json');
    expect(
      execFileSync(
        'git',
        [
          '-C',
          projectRoot,
          'check-ignore',
          '-v',
          '--no-index',
          'src-tauri/gen/schemas/desktop-schema.json',
        ],
        {
          encoding: 'utf8',
        },
      ),
    ).toContain('!src-tauri/gen/schemas/desktop-schema.json');
  });

  it('autogenerates permissions only for the reviewed native command boundary', () => {
    const buildScript = readText('src-tauri/build.rs');

    for (const command of [
      'app_identity',
      'app_installation_id',
      'cave_read_discovery',
      'cave_cancel_operation',
      'cave_launch',
      'cave_health',
      'coven_health',
      'cave_pairing_create',
      'cave_pairing_poll',
      'cave_pairing_exchange',
      'cave_reset_pairing',
      'cave_credential_status',
      'cave_forget_credential',
      'cave_list_familiars',
      'cave_list_projects',
      'cave_list_conversations',
      'cave_get_conversation',
      'cave_list_conversation_messages',
      'cave_familiar_contract',
      'cave_familiar_analytics',
    ]) {
      expect(buildScript).toContain(`"${command}"`);
    }
  });

  it('keeps the generated desktop schema aligned with the reviewed command table', () => {
    const schema = readText('src-tauri/gen/schemas/desktop-schema.json');
    const expectedCommands = [
      ...companionCommands,
      ...covenRuntimeCommands,
      ...missionCommands,
      ...screenRelayCommands,
      ...peerCommands,
      ...cloudCommands,
      ...setupCommands,
      ...linkOpenerCommands,
      ...updaterCommands,
      'app_identity',
      'app_installation_id',
      'cave_read_discovery',
      'cave_cancel_operation',
      'cave_launch',
      'cave_health',
      'coven_health',
      'cave_pairing_create',
      'cave_pairing_poll',
      'cave_pairing_exchange',
      'cave_reset_pairing',
      'cave_credential_status',
      'cave_forget_credential',
      'cave_list_familiars',
      'cave_list_projects',
      'cave_list_conversations',
      'cave_get_conversation',
      'cave_list_conversation_messages',
      'cave_familiar_contract',
      'cave_familiar_analytics',
    ];
    const schemaCommands = [...schema.matchAll(/"const": "(?:allow|deny)-([^"]+)"/g)]
      .map((match) => match[1]?.replaceAll('-', '_') ?? '')
      .filter((command) => !command.startsWith('core_'))
      .sort();

    expect(schemaCommands).toEqual([...expectedCommands, ...expectedCommands].sort());
  });

  it('points Tauri devUrl at the production route instead of a demo query', () => {
    const config = readJson<{ build: { devUrl: string } }>('src-tauri/tauri.conf.json');

    expect(config.build.devUrl).toBe('http://127.0.0.1:4173/');
  });

  it('starts every program through the one place that keeps their pipes apart (#1146)', () => {
    // A program that starts while another's pipe is being made can inherit it on macOS.
    // The three files the conformance lock pins are the exception: the app's window
    // calls none of what they start. A program started there could still inherit a pipe.
    const allowed = ['child_env.rs', 'cave.rs', 'conformance.rs', 'coven.rs'];
    const root = resolve('src-tauri/src');
    const direct = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter(
        (file) => file.endsWith('.rs') && !file.endsWith('_tests.rs') && !allowed.includes(file),
      )
      .filter((file) => {
        const source = readFileSync(resolve(root, file), 'utf8').split(/\n *mod tests \{/)[0] ?? '';
        // The lock must be kept in a variable: a bare call lets go of it at once.
        const held = source.replaceAll(
          /let _turn = [\w:]*start_turn\(\);\s*command\.spawn\(\)/g,
          '',
        );
        // `response.status()` and `res.status()` read an answer; they start nothing.
        return /\.(?:spawn|output)\(\)|(?<!\bres(?:ponse)?)\.status\(\)|\bCommand::(?:spawn|output|status)\(|\bio::pipe\(\)/.test(
          held,
        );
      });
    expect(direct).toEqual([]);
  });

  it('registers only narrow non-secret native connection commands', () => {
    const commands = readText('src-tauri/src/commands.rs');
    const lib = readText('src-tauri/src/lib.rs');
    const expected = [
      'app_identity',
      'app_installation_id',
      'cave_read_discovery',
      'cave_cancel_operation',
      'cave_launch',
      'cave_health',
      'coven_health',
      'cave_pairing_create',
      'cave_pairing_poll',
      'cave_pairing_exchange',
      'cave_reset_pairing',
      'cave_credential_status',
      'cave_forget_credential',
      'cave_list_familiars',
      'cave_list_projects',
      'cave_list_conversations',
      'cave_get_conversation',
      'cave_list_conversation_messages',
      'cave_familiar_contract',
      'cave_familiar_analytics',
    ];

    expect(registeredCommandNames(commands)).toEqual(expected);
    expect(invokeHandlerCommandNames(lib)).toEqual([
      ...companionCommands.map((command) => `companion::${command}`),
      ...covenRuntimeCommands.map((command) =>
        command === 'coven_runtime_recall'
          ? 'coven_runtime::recall::coven_runtime_recall'
          : `coven_runtime::${command}`,
      ),
      ...missionCommands.map((command) => `coven_runtime::missions::${command}`),
      ...screenRelayCommands.map((command) => `screen_relay::${command}`),
      ...peerCommands.map((command) => `screen_relay::peers::${command}`),
      ...cloudCommands.map((command) => `screen_relay::cloud::${command}`),
      ...setupCommands.map((command) => `setup::${command}`),
      ...linkOpenerCommands.map((command) => `link_opener::${command}`),
      ...updaterCommands.map((command) => `updater::${command}`),
      ...expected,
    ]);
    const setup = readText('src-tauri/src/setup.rs');
    // Tauri injects the app handle. The caller can only select the local version report.
    expect(setup).toMatch(
      /pub\(crate\)\s+async\s+fn\s+setup_check\(\s*app: tauri::AppHandle,\s*diagnostics_only: Option<bool>,?\s*\)/,
    );
    expect(setup).toMatch(
      /blocking\(move \|\| \{\s*let state = app\.state::<crate::coven_runtime::CovenRuntimeState>\(\);\s*if diagnostics_only == Some\(true\) \{\s*return Ok\(crate::coven_runtime::cli_selection::diagnostics\(&state\)\);\s*\}\s*check\(&state\)/,
    );
    expect(setup).toMatch(
      /"install_coven" => Ok\(Self::InstallCoven\),\s*"install_engine" => Ok\(Self::InstallEngine\),\s*"sign_in_claude" => Ok\(Self::SignInClaude\),\s*"sign_in_chatgpt" => Ok\(Self::SignInChatgpt\),\s*_ => Err/,
    );
    expect(setup).toContain('&["auth", "login", "--claudeai"]');
    expect(setup).toContain('&["codex", "login"]');
    expect(setup).toContain('&["familiars", "create", "--json", "--", &name]');
    expect(setup).toContain('let name = familiar_name(name)?;');
    expect(setup).toContain('&["engine", "install"]');
    // The only address Coven is installed from is the pinned release.
    const install = readText('src-tauri/src/coven_install.rs');
    expect(install).toContain(
      '"https://github.com/OpenCoven/coven/releases/download/v{COVEN_VERSION}/{}"',
    );
    expect(install).toContain('hex(&hasher.finalize()) != release.sha256');

    for (const command of expected) {
      expect(lib).toContain(command);
    }

    expect(commands).not.toMatch(
      /pub\s+(?:async\s+)?fn\s+(?:generic_request|request|fetch|network)/,
    );
    expect(commands).not.toMatch(/(?:token|bearer|authorization|header)/i);
    for (const command of expected.filter(
      (command) =>
        command !== 'app_identity' &&
        command !== 'app_installation_id' &&
        command !== 'cave_read_discovery' &&
        command !== 'cave_cancel_operation' &&
        command !== 'cave_launch' &&
        command !== 'coven_health',
    )) {
      expect(commands).toMatch(
        new RegExp(`pub\\s+(?:async\\s+)?fn\\s+${command}\\s*\\(\\s*handle:\\s*String`),
      );
    }
    expect(commands).toMatch(
      /pub\s+fn\s+cave_cancel_operation\s*\(\s*attempt_id:\s*String,\s*reason:\s*NativeCancelReason/,
    );
    for (const command of expected.filter(
      (command) =>
        command !== 'app_identity' &&
        command !== 'app_installation_id' &&
        command !== 'cave_cancel_operation' &&
        command !== 'cave_launch' &&
        command !== 'cave_reset_pairing',
    )) {
      expect(commands).toMatch(
        new RegExp(
          `pub\\s+(?:async\\s+)?fn\\s+${command}\\s*\\([\\s\\S]{0,240}?operation:\\s*NativeOperationInput`,
        ),
      );
    }
    expect(commands).not.toMatch(/\b(?:origin|endpoint|url):\s*String/);
  });

  it('keeps the screen relay a bounded WebSocket forwarder rather than a request bridge', () => {
    const relay = readText('src-tauri/src/screen_relay.rs');
    for (const command of screenRelayCommands) {
      expect(relay).toMatch(new RegExp(`pub\\(crate\\)\\s+(?:async\\s+)?fn\\s+${command}\\s*\\(`));
    }
    // Only ws/wss targets, refused before any request is built.
    expect(relay).toMatch(/"ws" => "http",\s*"wss" => "https",\s*_ => return Err/);
    // The host adds nothing the webview chose: no header, cookie or
    // credential parameters exist on any command.
    expect(relay).not.toMatch(
      /fn\s+coven_screen_\w+\([^)]*(?:header|cookie|token|bearer|credential)/i,
    );
    // No HTTP response body ever crosses to the webview.
    expect(relay).not.toMatch(/\.(?:text|bytes|json)\(\)/);
    // Bounded in every direction, and at most two screens per window.
    expect(relay).toMatch(/MAX_SESSIONS: usize = 2;/);
    expect(relay).toMatch(/MAX_DOWNSTREAM: usize = 16 \* 1024 \* 1024;/);
    expect(relay).toMatch(/MAX_UPSTREAM: usize = 64 \* 1024;/);
    expect(relay).toMatch(/CONNECT_TIMEOUT: Duration/);
    // Failures never echo the address, which may carry an access token.
    expect(relay).toMatch(/error\.without_url\(\)/);
    expect(relay).toMatch(/redirect\(reqwest::redirect::Policy::none\(\)\)/);
  });

  it('derives native identity name and identifier from tauri.conf.json', () => {
    const buildScript = readText('src-tauri/build.rs');
    const metadata = readText('src-tauri/src/metadata.rs');

    expect(buildScript).toContain('cargo:rerun-if-changed=tauri.conf.json');
    expect(buildScript).toContain('OPENCOVEN_PRODUCT_NAME');
    expect(buildScript).toContain('OPENCOVEN_APP_IDENTIFIER');
    expect(metadata).toContain('env!("OPENCOVEN_PRODUCT_NAME")');
    expect(metadata).toContain('env!("OPENCOVEN_APP_IDENTIFIER")');
  });

  it('uses the selected worktree port for both the fresh server and browser', async () => {
    const config = await previewConfig('4421');
    expect(config.use?.baseURL).toBe('http://127.0.0.1:4421');
    expect(config.webServer).toMatchObject({
      url: 'http://127.0.0.1:4421',
      reuseExistingServer: false,
      command:
        'corepack pnpm build && corepack pnpm exec vite preview --host 127.0.0.1 --port 4421 --strictPort',
    });
  });

  it('pins Playwright to a dedicated fresh preview server', () => {
    const packageManifest = readJson<PackageManifest>('package.json');
    expect(playwrightConfig.use?.baseURL).toBe('http://127.0.0.1:4174');
    expect(playwrightConfig.webServer).toMatchObject({
      url: 'http://127.0.0.1:4174',
      reuseExistingServer: false,
      command:
        'corepack pnpm build && corepack pnpm exec vite preview --host 127.0.0.1 --port 4174 --strictPort',
    });
    expect(playwrightConfig.projects?.map((project) => project.name)).toEqual([
      'chromium',
      'webkit',
    ]);
    expect(packageManifest.scripts?.['install:clean']).toBe(
      'corepack pnpm install --frozen-lockfile',
    );
    expect(packageManifest.scripts?.test).toBe(
      'corepack pnpm@10.34.0 --ignore-workspace test:unit',
    );
    expect(packageManifest.scripts?.preview).toContain('--port 4174');
  });

  it('keeps runtime source free from ad hoc Cave networking primitives', () => {
    const disallowedPatterns = [
      /\bfetch\s*\(/,
      /\bHeaders\b/,
      /\bAuthorization\b/,
      /\bBearer\b/,
      /https?:\/\//,
    ];

    const violations: string[] = [];

    for (const file of listRuntimeSourceFiles('src')) {
      const source = readText(file);

      for (const pattern of disallowedPatterns) {
        if (pattern.test(source)) {
          violations.push(`${file}: ${pattern}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('keeps native credential custody zeroizing, bounded, and cross-session safe', () => {
    const keyring = readText('src-tauri/src/keyring.rs');

    expect(keyring).toContain('Zeroizing');
    expect(keyring).toContain('get_secret');
    expect(keyring).toContain('set_secret');
    expect(keyring).not.toContain('.get_password()');
    expect(keyring).not.toContain('.set_password(');
    expect(keyring).toContain('CREDENTIAL_LOCK_TIMEOUT');
    expect(keyring).toContain('try_lock_exclusive');
    expect(keyring).not.toContain('.lock_exclusive()');
    expect(keyring).toContain('Global\\\\OpenCoven.Chat.');
    expect(keyring).toContain('Local\\\\');
    expect(keyring).toContain('LegacyWindowsMutexApi');
    expect(keyring).toContain('"persistence", "Local"');
    expect(keyring).toContain('SetEntriesInAclW');
    expect(keyring).toContain('GetSecurityInfo');
    expect(keyring).toContain('EqualSid');
    expect(keyring).not.toContain('entry.Trustee.TrusteeType');
    expect(keyring).toContain('STORE_INITIALIZED.get().is_none()');
    expect(keyring).not.toContain('STORE_AVAILABILITY');

    const transport = readText('src-tauri/src/transport.rs');
    const connection = readText('src-tauri/src/connection.rs');
    const hpke = readText('src-tauri/src/hpke_bound.rs');
    expect(transport).toContain('impl Drop for NativePairingCreated');
    expect(transport).toContain('impl Drop for NativePairingExchange');
    expect(transport).toContain('take_secret_string(&mut data, "secret")');
    expect(transport).toContain('take_secret_string(&mut data, "bearer")');
    expect(transport).toContain('let mut body = Zeroizing::new(Vec::new())');
    expect(connection).toContain('impl Drop for PendingPairing');
    expect(hpke).toContain('pub(crate) body: Zeroizing<Vec<u8>>');
    expect(hpke).toContain('let plaintext = Zeroizing::new(');
    expect(hpke).toContain('impl Drop for ResponsePlaintext');
    expect(hpke).toContain('base64url_decode_secret');
    expect(hpke).toContain('OneShotKeyMaterialRng');
    expect(hpke).toContain('response_ikm.zeroize()');
  });

  it('uses only frozen packed SDK artifacts at the browser boundary', () => {
    const packageManifest = readJson<PackageManifest>('package.json');
    const boundary = readText('src/lib/sdk/native-boundary.ts');

    expect(packageManifest.dependencies?.['@opencoven/cave-client']).toMatch(
      /^file:vendor\/opencoven-sdk\/cave-client-0\.0\.1\.tgz$/,
    );
    expect(packageManifest.dependencies?.['@opencoven/sdk-core']).toMatch(
      /^file:vendor\/opencoven-sdk\/sdk-core-0\.0\.1\.tgz$/,
    );
    expect(boundary).toContain("from '@opencoven/cave-client/managed'");
    expect(boundary).toContain("from '@opencoven/sdk-core/browser'");
    expect(boundary).not.toMatch(/(?:workspace:|\.cross-repo|packages\/|src\/)/);
  });

  it('runs the desktop entrypoint in CI with Linux Tauri dependencies', () => {
    // These dependencies moved out of an apt-get in this job and into the
    // image the job runs in. What has to stay true is that they are present
    // before `pnpm app:build` -- not where they came from -- so the guard
    // follows them rather than pinning the mechanism that used to supply them.
    const workflow = readText('.github/workflows/ci.yml');
    const dockerfile = readText('.github/ci-image/Dockerfile');

    expect(workflow).toMatch(/name:\s*Desktop build/);
    expect(workflow).toMatch(/- run: pnpm app:build/);

    for (const dependency of [
      'build-essential',
      'libayatana-appindicator3-dev',
      'libgtk-3-dev',
      'librsvg2-dev',
      'libwebkit2gtk-4.1-dev',
      'libxdo-dev',
      'patchelf',
      'pkg-config',
    ]) {
      expect(dockerfile, `${dependency} must be baked into the CI image`).toContain(dependency);
    }
  });

  it('verifies the maintained GLib source and optimized Linux behavior before acceptance', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const desktop = workflow.slice(workflow.indexOf('\n  desktop:'), workflow.indexOf('\n  rust:'));
    const sourceCheck =
      'node scripts/verify-glib-backport.mjs "$RUNNER_TEMP/glib-0.18.5.crate" --test';

    expect(desktop).toContain(sourceCheck);
    expect(desktop.indexOf(sourceCheck)).toBeLessThan(desktop.indexOf('pnpm app:build'));
    expect(desktop).toContain('--filter-platform x86_64-unknown-linux-gnu');
    expect(desktop).toContain('assert.equal(glib[0].source, null');
    expect(desktop).toContain("realpathSync('vendor/glib-0.18.5/Cargo.toml')");
    expect(desktop).toContain('cargo test --manifest-path src-tauri/Cargo.toml --locked --release');
    expect(desktop).toContain('--features phase1-conformance --lib');
    expect(desktop).toContain('--test coven_health_process_boundary --test phase1_native_rpc');
    expect(readText('src-tauri/Cargo.toml')).toContain(
      '[patch.crates-io]\nglib = { path = "../vendor/glib-0.18.5" }',
    );
  });

  it('installs no system packages while a pull request is waiting on it', () => {
    // Six runs hung on an apt-get that never returned, in two jobs whose only
    // shared property was calling it. Installing the packages ahead of time
    // does not make apt reliable; it moves the unreliability to a workflow
    // where hanging costs nobody a merge.
    //
    // Comments are stripped first: describing the history is the point of
    // those comments, and only what CI executes is under test here.
    const executable = readText('.github/workflows/ci.yml')
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');

    expect(executable, 'CI must not install system packages at job time').not.toContain('apt-get');
  });

  it('pins the CI image by digest so a rebuild cannot change what CI runs', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const images = [...workflow.matchAll(/image: (\S+)/g)].map((match) => match[1]);

    expect(images.length, 'the containerised jobs are missing').toBeGreaterThan(0);

    for (const image of images) {
      // A moving tag would let a weekly rebuild change the compiler, the
      // browser and the system libraries under a green branch, with no commit
      // recording that anything changed.
      expect(image, 'the CI image must be pinned by digest').toMatch(
        /^ghcr\.io\/opencoven\/chat-ci@sha256:[0-9a-f]{64}$/,
      );
    }
  });

  it('builds the CI image from the Playwright version the suite pins', () => {
    // The image carries the browsers, so a bump to @playwright/test that does
    // not rebuild the image leaves the two disagreeing. The suite still runs
    // when they disagree -- it downloads the browser it wants -- which is
    // precisely why the drift needs a guard to be visible at all.
    const dockerfile = readText('.github/ci-image/Dockerfile');
    const packageManifest = readJson<PackageManifest>('package.json');
    const pinned = packageManifest.devDependencies?.['@playwright/test'];

    expect(pinned, '@playwright/test must be pinned').toBeDefined();

    const version = String(pinned).replace(/^\D*/, '');

    expect(dockerfile).toContain(`FROM mcr.microsoft.com/playwright:v${version}-noble`);
  });

  it('bounds every CI job so one stuck step cannot hold a runner all day', () => {
    // GitHub's default is six hours, which is not a timeout but a limit on the
    // damage. Desktop build had no ceiling and sat on a single step for
    // forty-seven minutes before it was killed by hand.
    // A job that calls a reusable workflow cannot carry a ceiling of its own,
    // so the jobs of the workflow it calls must.
    const called: string[] = [];
    for (const file of ['.github/workflows/ci.yml', '.github/workflows/packaged-acceptance.yml']) {
      const jobs = workflowJobs(readText(file));
      expect(jobs.size, `no jobs were found in ${file}`).toBeGreaterThan(0);
      for (const [name, job] of jobs) {
        const uses = /^ {4}uses: \.\/(\.github\/workflows\/[a-z-]+\.yml)$/m.exec(job)?.[1];
        if (uses) {
          called.push(uses);
          continue;
        }
        expect(job, `${file} job ${name} needs a ceiling`).toMatch(/^ {4}timeout-minutes: \d+$/m);
      }
    }
    expect(called).toEqual([
      '.github/workflows/packaged-acceptance.yml',
      '.github/workflows/packaged-acceptance.yml',
    ]);
  });

  it('allows the isolated Phase 1 build and secure cleanup to finish on a cold runner', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const phase1Job = workflow.slice(
      workflow.indexOf('  phase1-conformance:'),
      workflow.indexOf('\n  desktop:'),
    );

    expect(phase1Job).toContain('timeout-minutes: 120');
  });

  it('executes the phase1 native cleanup grant integration suite on Windows', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const windowsRust = workflow.slice(workflow.indexOf('  windows-supervisor-behavior:'));

    expect(windowsRust).toContain(
      'cargo check --manifest-path src-tauri/Cargo.toml --all-targets --all-features',
    );
    expect(windowsRust).toContain('corepack pnpm test:native-e2e');
  });

  it('treats FILE_DELETE_CHILD as an unsafe Windows directory mutation right', () => {
    const cave = readText('src-tauri/src/cave.rs');
    const rights = cave.slice(
      cave.indexOf('    fn writable_file_rights() -> u32 {'),
      cave.indexOf(
        '\n    fn trusted_writer(',
        cave.indexOf('    fn writable_file_rights() -> u32 {'),
      ),
    );

    expect(rights).toContain('| FILE_DELETE_CHILD');
  });

  it('creates Windows cleanup objects with exact-user ownership before publication', () => {
    const cleanupGrant = readText('src-tauri/src/cleanup_grant.rs');
    const nativeRpcTest = readText('src-tauri/tests/phase1_native_rpc.rs');

    for (const required of [
      'ConvertStringSecurityDescriptorToSecurityDescriptorW',
      'O:{sid}D:P(A;OICI;FA;;;{sid})',
      'O:{sid}D:P(A;;FA;;;{sid})',
      'CreateDirectoryW(',
      'CreateFileW(',
      'create_windows_private_test_directory',
      'write_windows_private_test_file',
    ]) {
      expect(cleanupGrant).toContain(required);
    }
    expect(nativeRpcTest).toContain('create_windows_private_test_directory(&path)');
    expect(nativeRpcTest).toContain('write_windows_private_test_file(');
  });

  it('skips the expensive jobs for a branch that changed only prose', () => {
    // A documentation branch spent two twenty-minute E2E timeouts proving
    // nothing about documentation.
    const workflow = readText('.github/workflows/ci.yml');

    expect(workflow).toMatch(/^ {2}changes:$/m);
    expect(workflow).toContain('docs_only: $' + '{{ steps.classify.outputs.docs_only }}');

    const jobs = new Map(workflowJobs(workflow));
    const gatedJobs = [...jobs]
      .filter(([, job]) => job.includes("needs.changes.outputs.docs_only != 'true'"))
      .map(([name]) => name);

    expect(gatedJobs).toEqual([
      'e2e',
      'e2e-shards',
      'phase1-conformance',
      'desktop',
      'packaged-acceptance',
      'packaged-acceptance-windows',
      'rust',
      'windows-profile-residual',
      'windows-supervisor-behavior',
    ]);

    // A job-level skip prevents matrix expansion and omits the required Linux
    // context. Keep the native Unix check enabled even for prose-only changes.
    const unixJob = jobs.get('unix-supervisor') ?? '';
    expect(unixJob).not.toMatch(/^ {4}if:/m);
    expect(unixJob).toContain('run: bash scripts/unix-producer-supervisor.test.sh');

    // Prose is not the only minute worth not spending. macOS bills at ten
    // times the Linux rate and Windows at twice it, so those runners also wait
    // for main -- or for a pull request that asks for them by carrying the
    // `ci:full` label, which any branch touching src-tauri or the supervisors
    // should. `unix-supervisor` keeps linux-x64 on every branch and admits
    // darwin-arm64 under the same gate, so it carries the expression in its
    // matrix rather than in an `if`.
    for (const name of [
      'phase1-conformance',
      'rust',
      'unix-supervisor',
      'windows-supervisor-behavior',
      'windows-profile-residual',
    ]) {
      const job = jobs.get(name) ?? '';
      expect(job).toContain("github.event_name == 'push' && github.ref == 'refs/heads/main'");
      expect(job).toContain("contains(github.event.pull_request.labels.*.name, 'ci:full')");
    }

    // The classification has to fail towards running everything. A wrong guess
    // that way wastes a few minutes; the other way merges untested code.
    expect(workflow).toContain('No usable base commit; treating this as a code change.');
    expect(workflow).toContain('No files changed; treating this as a code change.');
    expect(workflow).toMatch(/\*\) docs_only=false ;;/);
  });

  it('shards E2E across Chromium and four WebKit jobs under one required E2E check', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const jobs = new Map(workflowJobs(workflow));
    const aggregator = jobs.get('e2e') ?? '';
    const shards = jobs.get('e2e-shards') ?? '';

    expect(aggregator).toMatch(/^ {4}name: E2E$/m);
    expect(aggregator).toContain('needs: [changes, e2e-shards]');
    expect(aggregator).toContain("!cancelled() && needs.changes.outputs.docs_only != 'true'");
    expect(aggregator).toContain('SHARDS_RESULT: $' + '{{ needs.e2e-shards.result }}');
    expect(aggregator).toContain('if [ "${SHARDS_RESULT}" != "success" ]; then');

    expect(shards).toContain('fail-fast: false');
    expect(shards).toContain('pnpm exec playwright install "${PLAYWRIGHT_PROJECT}"');
    expect(shards).toContain(
      'pnpm exec playwright test --project="${PLAYWRIGHT_PROJECT}" --shard="${PLAYWRIGHT_SHARD}"',
    );
    const expectedShards: ReadonlyArray<readonly [string, string]> = [
      ['chromium', '1/1'],
      ['webkit', '1/4'],
      ['webkit', '2/4'],
      ['webkit', '3/4'],
      ['webkit', '4/4'],
    ];
    for (const [project, shard] of expectedShards) {
      expect(shards).toMatch(
        new RegExp(`project: ${project}\\n {12}shard: '${shard.replace('/', '\\/')}'`),
      );
    }
  });

  it.each([
    [
      'chat UI, browser suite and prose',
      'src/coven/chat-app.tsx\ne2e/app.spec.ts\nREADME.md',
      'true',
    ],
    ['the unmounted SDK boundary', 'src/lib/sdk/query-adapter.ts', 'true'],
    ['a conformance script', 'scripts/phase1-conformance.mjs', 'false'],
    ['the native backend', 'src-tauri/src/lib.rs', 'false'],
    ['the conformance lock', 'phase1-conformance.lock.json', 'false'],
    ['a heavy suite file', 'src/phase1-conformance.test.ts', 'false'],
    ['a root guard test', 'src/specification-guards.test.ts', 'false'],
    ['this workflow', '.github/workflows/ci.yml', 'false'],
    ['the package manifest', 'package.json', 'false'],
    ['the Vitest setup file', 'src/test/setup.ts', 'false'],
    ['a path nobody has classified', 'somewhere-new/index.ts', 'false'],
    [
      'a UI file alongside a script',
      'src/coven/chat-app.tsx\nscripts/supervised-exec.mjs',
      'false',
    ],
  ])('classifies a diff touching %s for the heavy suites', (_name, files, expected) => {
    // The guard above pins the step condition; this runs the classification
    // itself, so a typo in the allowlist cannot silently skip the suites for a
    // harness-affecting change. The case statement is lifted verbatim from the
    // workflow so the test cannot drift from what CI executes.
    const workflow = readText('.github/workflows/ci.yml');
    const block = workflow.match(/\n {10}product_only=true\n(?<body>[\s\S]*?)\n {10}done <<EOF\n/u)
      ?.groups?.body;
    expect(block).toBeDefined();
    const script = `product_only=true\n${(block ?? '').replaceAll(/^ {10}/gmu, '')}\ndone <<EOF\n${files}\nEOF\necho "$product_only"`;
    expect(execFileSync('bash', ['-c', script], { encoding: 'utf8' }).trim()).toBe(expected);
  });

  it('proposes an image bump only after running the suites inside the new image', () => {
    // The pull request this opens cannot run CI on itself: a GITHUB_TOKEN
    // cannot trigger a workflow, by design. Without the verify job in front of
    // it the bump would be an untested dependency upgrade wearing a green
    // tick, which is worse than no automation at all.
    const workflow = readText('.github/workflows/ci-image.yml');

    expect(workflow).toMatch(/^ {2}verify:$/m);
    expect(workflow).toMatch(/^ {2}propose:$/m);
    expect(workflow).toContain('needs: [build, verify]');
    expect(workflow).toContain(
      'image: ghcr.io/opencoven/chat-ci@$' + '{{ needs.build.outputs.digest }}',
    );
    expect(workflow, 'the new image must run the suites it exists to serve').toContain(
      '- run: pnpm test:e2e',
    );
    expect(workflow).toContain('- run: pnpm app:build');

    // Only from the default branch. A feature branch proposing a digest for a
    // Dockerfile main has never seen would be proposing a build of itself.
    expect(workflow).toContain("github.ref_name == 'main'");
  });

  it('requires a workflow-authorized token for image proposals', () => {
    const workflow = readText('.github/workflows/ci-image.yml');
    const propose = workflow.slice(workflow.indexOf('\n  propose:'));
    expect(propose).toContain('contents: read');
    expect(propose).toContain('GH_TOKEN: $' + '{{ secrets.CI_IMAGE_BUMP_TOKEN }}');
    expect(propose).toContain('persist-credentials: false');
    expect(propose).toContain('Contents, Workflows, and');
    expect(propose).toContain('Pull requests: write');
    expect(propose).not.toContain('|| secrets.GITHUB_TOKEN');
    expect(propose).toContain('node scripts/ci-image-proposal.mjs');
  });

  it('decides the image bump on contents rather than on a layer digest', () => {
    // A layer digest hashes a tar stream carrying file timestamps, so an
    // otherwise identical rebuild produces a new one. Comparing digests would
    // open a pull request every week that changed nothing, until nobody read
    // them and the weekly rebuild stopped meaning anything.
    const workflow = readText('.github/workflows/ci-image.yml');

    expect(workflow).toContain('io.opencoven.base-digest');
    expect(workflow).toMatch(/dpkg-query/);
    expect(workflow).toContain('changed=false');
    expect(workflow).toContain('changed=true');
  });

  it('commits the bump through the API, which is the only way it gets signed', () => {
    // A runner has no signing key, so `git commit` there produces the one
    // unverified commit in the history -- arriving weekly, forever. Commits
    // written through the contents API are signed by GitHub.
    const workflow = readText('.github/workflows/ci-image.yml');
    const proposeBlock = readText('scripts/ci-image-proposal.mjs');
    expect(workflow).toContain('node scripts/ci-image-proposal.mjs');
    expect(proposeBlock).toContain('/contents/.github/workflows/ci.yml');
    expect(proposeBlock).toContain("api('PUT', filePath");

    // Comments stripped, because the comment explaining why `git commit` is
    // not used here necessarily contains the words `git commit`.
    const executable = proposeBlock
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');

    expect(executable, 'a runner cannot sign a commit').not.toMatch(/\bgit commit\b/);
  });

  it('bounds every job in the image workflow too', () => {
    // The image build is where apt-get is still allowed to hang. That is only
    // survivable because the hang ends.
    const workflow = readText('.github/workflows/ci-image.yml');
    const jobsBlock = workflow.slice(workflow.indexOf('\njobs:'));
    const jobNames = [...jobsBlock.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map((match) => match[1]);
    const timeouts = jobsBlock.match(/^ {4}timeout-minutes: \d+$/gm) ?? [];

    expect(jobNames.length, 'no jobs were found').toBeGreaterThan(0);
    expect(timeouts, `every job needs a ceiling: ${jobNames.join(', ')}`).toHaveLength(
      jobNames.length,
    );
  });

  it('runs one workflow per branch rather than racing the push and pull request events', () => {
    // Both triggers fire for a branch with an open pull request. Without a
    // shared concurrency group the two runs raced for the preview server's
    // fixed port and the loser hung indefinitely.
    //
    // The group must key off head_ref with a ref_name fallback: github.ref
    // differs between the two events, so grouping on it would leave the race
    // in place while looking like it had been fixed.
    const workflow = readText('.github/workflows/ci.yml');

    expect(workflow).toContain('concurrency:');
    expect(workflow).toContain(
      '${' + '{ github.workflow }}-${' + '{ github.head_ref || github.ref_name }}',
    );
    // main still verifies every merge to completion.
    expect(workflow).toContain('cancel-in-progress: ${' + "{ github.ref_name != 'main' }}");
  });

  it('cancels superseded Windows supervision without dropping its eligibility gates', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const job = workflow.split('\n  windows-supervisor-behavior:\n')[1];
    expect(job).toBeDefined();
    const condition = job?.match(/\n {4}if: >-\n([\s\S]*?)\n {4}timeout-minutes:/)?.[1];
    expect(condition?.trim()).toBe(
      "!cancelled() && needs.rust.result == 'success'\n" +
        "      && needs.changes.outputs.docs_only != 'true'\n" +
        "      && ((github.event_name == 'push' && github.ref == 'refs/heads/main')\n" +
        "      || contains(github.event.pull_request.labels.*.name, 'ci:full'))",
    );
    // Cancellation must not remove the independent conformance cleanup steps.
    expect(workflow).toContain(
      "if: always() && hashFiles('test-results/phase1-conformance/report.json') != ''",
    );
    expect(workflow).toContain(
      "if: always() && steps.secret-scan.outcome == 'success' && steps.phase1-keychain-cleanup.outcome == 'success'",
    );
    expect(workflow.match(/^ {8}if: always\(\)$/gm)).toHaveLength(2);
  });

  it.each([
    ['labelled PR', 'success', false, false, 'pull_request', 'refs/pull/308/merge', true, true],
    ['failed Rust', 'failure', false, false, 'pull_request', 'refs/pull/308/merge', true, false],
    ['skipped Rust', 'skipped', false, false, 'pull_request', 'refs/pull/308/merge', true, false],
    [
      'cancelled Rust',
      'cancelled',
      false,
      false,
      'pull_request',
      'refs/pull/308/merge',
      true,
      false,
    ],
    ['cancelled PR', 'success', true, false, 'pull_request', 'refs/pull/308/merge', true, false],
    ['docs-only PR', 'success', false, true, 'pull_request', 'refs/pull/308/merge', true, false],
    ['unlabelled PR', 'success', false, false, 'pull_request', 'refs/pull/308/merge', false, false],
    ['main push', 'success', false, false, 'push', 'refs/heads/main', false, true],
    ['main with failed Rust', 'failure', false, false, 'push', 'refs/heads/main', false, false],
    ['cancelled main', 'success', true, false, 'push', 'refs/heads/main', false, false],
    ['feature push', 'success', false, false, 'push', 'refs/heads/feature', false, false],
  ] as const)(
    'evaluates Windows supervision eligibility for %s',
    (_name, rust, cancelled, docsOnly, eventName, ref, full, expected) => {
      const workflow = readText('.github/workflows/ci.yml');
      const job = workflow.split('\n  windows-supervisor-behavior:\n')[1];
      const condition = job?.match(/\n {4}if: >-\n([\s\S]*?)\n {4}timeout-minutes:/)?.[1];
      expect(condition).toBeDefined();
      if (!condition) throw new Error('Missing Windows supervision condition');
      // Evaluate this boolean/string subset, not GitHub cancellation scheduling.
      // The exact-expression guard above prevents unsupported syntax drifting in.
      const expression = condition.replace(
        'github.event.pull_request.labels.*.name',
        'github.event.pull_request.labels.map(label => label.name)',
      );
      const result: unknown = runInNewContext(
        expression,
        {
          always: () => true,
          cancelled: () => cancelled,
          contains: (values: string[], value: string) => values.includes(value),
          needs: { rust: { result: rust }, changes: { outputs: { docs_only: String(docsOnly) } } },
          github: {
            event_name: eventName,
            ref,
            event: { pull_request: { labels: full ? [{ name: 'ci:full' }] : [] } },
          },
        },
        { timeout: 1000 },
      );
      expect(result).toBe(expected);
    },
  );

  it('reads counterpart repositories with a token that does not depend on their visibility', () => {
    // The default GITHUB_TOKEN is scoped to this repository, so it can only
    // read a counterpart that happens to be public. Relying on that has taken
    // this job down repeatedly when a sibling was switched to private.
    //
    // The fallback matters as much as the token: `secrets.X || github.token`
    // keeps the job working exactly as before when the secret is absent, so
    // this can land ahead of the credential rather than in lockstep with it.
    const workflow = readText('.github/workflows/ci.yml');
    const tokenLines = workflow.match(
      /token: \$\{\{ secrets\.CANARY_TOKEN \|\| github\.token \}\}/g,
    );

    expect(tokenLines, 'all cross-repository checkouts need the token').toHaveLength(6);
  });

  it('does not persist checkout credentials into CI worktrees', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const lines = workflow.split('\n');
    const checkoutSteps: string[] = [];

    for (const [index, line] of lines.entries()) {
      if (!line.includes('- uses: actions/checkout@')) {
        continue;
      }

      const stepIndent = line.indexOf('-');
      let end = index + 1;
      while (end < lines.length) {
        const candidate = lines[end] ?? '';
        const trimmed = candidate.trimStart();
        const indent = candidate.length - trimmed.length;

        if (
          trimmed.length > 0 &&
          (indent < stepIndent || (indent === stepIndent && trimmed.startsWith('- ')))
        ) {
          break;
        }
        end += 1;
      }

      checkoutSteps.push(lines.slice(index, end).join('\n'));
    }

    expect(checkoutSteps.length, 'CI must retain checkout steps').toBeGreaterThan(0);
    for (const checkout of checkoutSteps) {
      expect(checkout.match(/persist-credentials/g)).toHaveLength(1);
      expect(checkout).toMatch(/^\s+persist-credentials:\s*false\s*$/m);
    }
  });

  it('proves the packed harness installs with no network access', () => {
    // The offline install is the assertion, and the warm pass exists only so
    // that assertion is about the tarballs rather than about whether a fresh
    // runner's store happened to be seeded.
    //
    // The tempting fix for the CI failure was to drop --offline, which would
    // have gone green and silently stopped checking that the packed packages
    // are self-contained. This guard makes that regression fail here.
    const canaryScript = readText('scripts/contract-canary.mjs');

    expect(canaryScript).toContain("offline ? '--offline' : '--prefer-offline'");
    expect(canaryScript).toContain('installHarnessOfflineAfterWarming');

    const warmIndex = canaryScript.indexOf('isolatedInstallArgs({ offline: false })');
    const offlineIndex = canaryScript.indexOf('isolatedInstallArgs({ offline: true })');

    expect(warmIndex, 'the warm pass is missing').toBeGreaterThan(-1);
    expect(offlineIndex, 'the offline assertion is missing').toBeGreaterThan(-1);
    expect(warmIndex, 'the offline assertion must run after the warm pass').toBeLessThan(
      offlineIndex,
    );
  });

  it('defines a reproducible cross-repository packed-package canary', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const packageManifest = readJson<PackageManifest>('package.json');
    const canaryScript = readText('scripts/contract-canary.mjs');

    expect(packageManifest.scripts?.['test:contract-canary']).toBe(
      'node ./scripts/contract-canary.mjs',
    );
    expect(workflow).toMatch(/name:\s*Contract canary/);
    expect(workflow).toContain(
      "import { readContractCanaryLock } from './scripts/contract-canary.mjs';",
    );
    expect(workflow).toContain('sdk_repository=$' + '{lock.sdk.repository}');
    expect(workflow).toContain(
      'repository: $' + '{{ steps.reviewed-revisions.outputs.sdk_repository }}',
    );
    expect(workflow).toContain('ref: $' + '{{ steps.reviewed-revisions.outputs.sdk_revision }}');
    expect(workflow).toContain('path: .cross-repo/sdk');
    expect(workflow).toContain('cave_repository=$' + '{lock.cave.repository}');
    expect(workflow).toContain(
      'repository: $' + '{{ steps.reviewed-revisions.outputs.cave_repository }}',
    );
    expect(workflow).toContain('ref: $' + '{{ steps.reviewed-revisions.outputs.cave_revision }}');
    expect(workflow).toContain('path: .cross-repo/coven-cave');
    expect(workflow).toMatch(
      /repository: \$\{\{ steps\.reviewed-revisions\.outputs\.cave_repository \}\}[\s\S]*?path: \.cross-repo\/coven-cave[\s\S]*?fetch-depth: 0/,
    );
    expect(workflow).not.toContain('OPENCOVEN_SDK_REVIEWED_REVISION');
    expect(workflow).not.toContain('OPENCOVEN_CAVE_REVIEWED_REVISION');
    expect(workflow).not.toContain('ref: main');
    expect(workflow).toContain('Read reviewed counterpart lock');
    expect(workflow).toContain('Assert checked-out reviewed revisions');
    expect(workflow).toContain('assertCleanContractCanaryCheckouts');
    expect(workflow).toContain('assertContractCanaryCheckoutHeads');
    expect(workflow).toContain('working-directory: .cross-repo/sdk');
    expect(workflow).toContain(
      'pnpm test:contract-canary -- --sdk-root .cross-repo/sdk --cave-root .cross-repo/coven-cave',
    );
    expect(canaryScript).toContain('contract-canary.lock.json');
    expect(canaryScript).toContain('create-release-artifacts.mjs');
    expect(canaryScript).toContain('createConformanceArtifacts');
    expect(canaryScript).toContain('requireConformanceEvidence: false');
    expect(canaryScript).toContain('Generated SDK release manifest');
    expect(canaryScript).toContain('verify-contracts.mjs');
    expect(canaryScript).toContain('parseVerifiedCaveContractFixture');
    expect(canaryScript).toContain('minimumClientVersion');
    expect(canaryScript).toContain('digest mismatch');
    expect(canaryScript).toContain('requires a clean checkout');
    expect(canaryScript).toContain('does not match locked reviewed revision');
  });

  it('pins third-party workflow actions to immutable SHAs', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const uses = [...workflow.matchAll(/uses:\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([^\s#]+)/g)];

    expect(uses.length).toBeGreaterThan(0);

    for (const [, action, ref] of uses) {
      expect(ref, `${action} must be pinned to a full commit SHA.`).toMatch(/^[0-9a-f]{40}$/);
    }

    expect(workflow).toMatch(/actions\/checkout@[0-9a-f]{40}\s+# v4\.4\.0/);
    expect(workflow).toMatch(/pnpm\/action-setup@[0-9a-f]{40}\s+# v4\.4\.0/);
    expect(workflow).toMatch(/actions\/setup-node@[0-9a-f]{40}\s+# v4\.4\.0/);
    expect(workflow).toMatch(/dtolnay\/rust-toolchain@[0-9a-f]{40}\s+# stable/);
  });

  it('defines the packaged Phase 1 real-authority gate and sanitized evidence upload', () => {
    const workflow = readText('.github/workflows/ci.yml');
    const packageManifest = readJson<PackageManifest>('package.json');
    const phase1Job = workflow.match(
      /\n {2}phase1-conformance:\n(?<job>[\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/,
    )?.groups?.job;

    expect(packageManifest.scripts?.['test:phase1-conformance']).toBe(
      'node ./scripts/phase1-conformance.mjs --lock ./phase1-conformance.lock.json --scenario all',
    );
    expect(workflow).toMatch(/^ {2}phase1-conformance:$/m);
    expect(workflow).toMatch(/name:\s*Phase 1 real-authority conformance/);
    expect(workflow).toContain('runs-on: macos-15');
    expect(phase1Job).toMatch(
      /dtolnay\/rust-toolchain@[0-9a-f]{40}[\s\S]*?toolchain: 1\.95\.0[\s\S]*?components: clippy,rustfmt/u,
    );
    expect(readText('scripts/phase1-conformance.mjs')).toContain(
      `resolve(rustupHome, 'toolchains', \`1.95.0-\${triple}\`, 'bin')`,
    );
    expect(workflow).toContain(
      "import { readPhase1ConformanceLock } from './scripts/phase1-conformance-lock.mjs';",
    );
    for (const repository of ['sdk', 'cave', 'coven']) {
      expect(workflow).toContain(
        `repository: \${{ steps.phase1-revisions.outputs.${repository}_repository }}`,
      );
      expect(workflow).toContain(
        `ref: \${{ steps.phase1-revisions.outputs.${repository}_revision }}`,
      );
      expect(workflow).toContain(
        `path: .phase1-counterparts/${repository === 'cave' ? 'coven-cave' : repository}`,
      );
    }
    expect(workflow).toContain(
      'repository: $' + '{{ steps.phase1-revisions.outputs.evidence_repository }}',
    );
    expect(workflow).toContain('ref: $' + '{{ steps.phase1-revisions.outputs.evidence_revision }}');
    expect(workflow).toContain('path: .phase1-counterparts/sdk-evidence');
    expect(workflow).toContain(
      'OPENCOVEN_SDK_EVIDENCE_ROOT: $' + '{{ github.workspace }}/.phase1-counterparts/sdk-evidence',
    );
    expect(workflow).toContain('security create-keychain');
    expect(workflow).toContain('security unlock-keychain');
    expect(workflow).toMatch(/name:\s*Remove isolated Phase 1 keychain[\s\S]*?if:\s*always\(\)/);
    expect(workflow).toContain('id: phase1-keychain-cleanup');
    expect(workflow.indexOf('name: Remove isolated Phase 1 keychain')).toBeLessThan(
      workflow.indexOf('name: Upload sanitized Phase 1 report'),
    );
    expect(workflow).toContain('/bin/sh scripts/phase1-conformance-launcher.sh');
    expect(workflow).toContain('node_path="$(command -v node)"');
    expect(workflow).not.toContain('pnpm test:phase1-conformance');
    expect(workflow).toContain(
      'node ./scripts/phase1-artifact-secret-scan.mjs --artifact-root ./test-results/phase1-conformance',
    );
    expect(readText('scripts/phase1-conformance.mjs')).toContain(
      "'pnpm', ['--ignore-workspace', 'build']",
    );
    expect(readText('scripts/phase1-conformance.mjs')).toContain(
      'NODE_OPTIONS: caveBuildNodeOptions',
    );
    expect(readText('scripts/phase1-conformance.mjs')).toContain(
      'CIRCLE_NODE_TOTAL: caveBuildReportedCpuTotal',
    );
    expect(readText('scripts/phase1-conformance.mjs')).toContain(
      'TMPDIR: dirname(artifactRoot.rootPath)',
    );
    expect(workflow).toContain(
      'uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
    );
    expect(workflow).toContain('path: test-results/phase1-conformance/report.json');
  });

  it('runs Git-heavy Phase 1 Vitest files once in a serial one-worker project', () => {
    const packageManifest = readJson<PackageManifest>('package.json');
    const defaultConfig = readText('vitest.config.ts');
    const heavyConfig = readText('vitest.heavy.config.ts');
    const workflow = readText('.github/workflows/ci.yml');
    expect(packageManifest.scripts?.test).toBe(
      'corepack pnpm@10.34.0 --ignore-workspace test:unit',
    );
    expect(packageManifest.scripts?.['test:unit']).toBe('node ./scripts/test-unit.mjs');
    // Both halves run, in order, and a failure in the first doesn't skip the second.
    const testUnit = readText('scripts/test-unit.mjs');
    expect(testUnit).toContain("const halves = ['test:unit:normal', 'test:unit:heavy'];");
    expect(testUnit).toContain(`corepack pnpm@10.34.0 --ignore-workspace ${'$'}{half}`);
    expect(testUnit).toContain('process.exit(1);');
    expect(packageManifest.scripts?.['test:unit:heavy']).toBe(
      'vitest run --config vitest.heavy.config.ts',
    );
    for (const file of [
      'src/phase1-conformance.test.ts',
      'src/phase1-conformance-lock.test.ts',
      'src/phase1-conformance-artifact-root.test.ts',
      'src/phase1-windows-supervisor.test.ts',
    ]) {
      expect(defaultConfig).toContain(`'${file}'`);
      expect(heavyConfig).toContain(`'${file}'`);
    }
    expect(heavyConfig).toContain('fileParallelism: false');
    expect(heavyConfig).toContain('maxWorkers: 1');
    // The normal suite runs on every branch; the heavy suites run when the
    // harness could have moved and on every push to main. Each runs once.
    expect(workflow.match(/- run: pnpm test:unit:normal/g)).toHaveLength(1);
    expect(workflow.match(/run: pnpm test:unit:heavy/g)).toHaveLength(1);
    expect(workflow).toContain(
      '      - name: Heavy Phase 1 suites\n' +
        "        if: github.event_name == 'push' || needs.changes.outputs.product_only != 'true'\n" +
        '        run: pnpm test:unit:heavy',
    );
    expect(
      workflow.match(/^ {2}web:\n(?<job>[\s\S]*?)(?=\n {2}[a-z][\w-]*:\n)/m)?.groups?.job,
    ).toContain('needs: changes');
  });

  it('documents immutable Phase 1 conformance separately from the Phase 0 canary', () => {
    const readme = readText('README.md');
    const toolchains = readText('docs/developer-toolchains.md');
    const guide = readText('docs/phase1-conformance.md');
    const tracker = readText(
      'docs/superpowers/plans/2026-08-15-opencoven-chat-program-tracking.md',
    );

    for (const document of [readme, toolchains, guide]) {
      expect(document).toContain('phase1-conformance.lock.json');
      expect(document).toContain('phase1-conformance-launcher');
    }
    expect(guide).toContain('phase1-native-rpc');
    expect(guide).toContain('coven_health');
    expect(guide).toContain('coven daemon status');
    expect(guide).toContain('secret scan');
    expect(guide).toContain('darwin-arm64');
    expect(guide).toContain('win32-x64');
    expect(guide).toContain('completed');
    expect(guide).toMatch(
      /VC\.14\.44\.17\.14\.x86\.x64` component version is\s+`18\.9\.12009\.81` on `20260907\.229\.1` and\s+`18\.10\.12020\.329` on `20260922\.246\.2`/u,
    );
    expect(guide).toMatch(/compiler toolset directory version remains\s+`14\.44\.35207/u);
    expect(guide).not.toContain('VC\\Tools\\MSVC\\14.50.35717');
    expect(guide).not.toContain('VC\\Tools\\MSVC\\14.44.35211');
    expect(tracker).not.toContain(
      '/Users/buns/Documents/GitHub/OpenCoven/coven-cave/.worktrees/opencoven-chat-v1-tracking',
    );
    expect(tracker).toContain('/Users/buns/Documents/GitHub/OpenCoven/coven-cave');
  });
});
