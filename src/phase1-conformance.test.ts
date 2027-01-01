import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { beforeAll, describe, expect, test, vi } from 'vitest';

import { verifyFrozenPackedConsumer } from '../scripts/contract-canary.mjs';
import {
  normalizeWindowsRealPathForProcess,
  quoteWindowsBatchCommand,
} from '../scripts/executable-resolution.mjs';
import {
  APPROVED_PHASE1_DIAGNOSTIC_IDS,
  REQUIRED_PHASE1_ASSERTION_IDS,
} from '../scripts/phase1-artifact-secret-scan.mjs';
import {
  adoptNativeCleanupReservation,
  assertExecutingHarnessAuthority,
  assertNoNodeRuntimeInjection,
  assertPairingStatus,
  assertProductionAdapterAtRevision,
  assertProductionChatAuthority,
  assertSdkCandidateProvenance,
  bootstrapWindowsSupervisor,
  CommandExecutionError,
  cargoBuildTimeoutMs,
  caveBuildEnvironment,
  classifyPackagingCommandFailure,
  cloneExactCheckout,
  covenIdentityFailureDiagnostic,
  createCleanupAdoptionRecovery,
  createVerifiedRunnerEnvironment,
  diagnoseCovenLifecycleFailure,
  evidenceValidationFailureDiagnostic,
  extractVerifiedRunnerDiagnostic,
  finalizeOperatorSafety,
  NativeRpcClient,
  nativeAdapterTestEnvironment,
  nativeMissingKeychainFailureDiagnostic,
  nativeMissingKeychainResponsesValid,
  normalizeSchemaV2ObservationTests,
  observeReleaseToolVersions,
  parseArgs,
  parseCaveConformanceOutput,
  parsePassedRustTests,
  parseSupervisorStatusFrame,
  publicPhase1FailureDiagnostic,
  recordCaveMatrixFailure,
  resolveLockedCovenDaemonCommand,
  resolveRustupHome,
  runCaveBuild,
  runNativeScenarioOrchestrator,
  runnerCheckoutFailureDiagnostic,
  runOwnedProcessStatusForTest,
  runPowerShellCommandWithArgs,
  runReservedNativePairing,
  runSupervisedCommandForTest,
  runtimeScenarioFailureDiagnostic,
  safeEnvironment,
  scrubEvidenceAuthorizationEnvironment,
  snapshotOperatorState,
  throwNativeScenarioFailures,
  unixProducerBindingEnvironment,
  validateSchemaV2AuthorityCheckouts,
  validateSupervisorArtifactFile,
  windowsJobBindingEnvironment,
  withFixtureDaemon,
  withOwnedArtifactRoot,
  wrapInfrastructureFailure,
} from '../scripts/phase1-conformance.mjs';
import {
  assertPhase1ProducerAuthority,
  readPhase1ConformanceLock,
  toGitSafeDirectoryPath,
} from '../scripts/phase1-conformance-lock.mjs';
// @ts-expect-error The executable script intentionally has no declaration file.
import * as schemaV2Producer from '../scripts/phase1-schema-v2-producer.mjs';
import { createProcessOwnedArtifactRoot } from '../scripts/process-owned-artifact-root.mjs';

const { bindMacosKeychainSessionEnvironment, cloneExactCheckout: cloneSchemaV2ExactCheckout } =
  schemaV2Producer;
const projectRoot = resolve(import.meta.dirname, '..');
// A few tests need this machine's toolchain to match CI's: the exact Node in
// .node-version, and rustup, which provides the Rust that rust-toolchain.toml
// pins. On a machine without them those tests skip, with the reason printed
// once, instead of failing deep inside the harness. CI always has both, so
// there a mismatch still fails them. The reason goes straight to stderr:
// Vitest drops console output from a file whose tests all skip.
const pinnedNodeVersion = `v${readFileSync(resolve(projectRoot, '.node-version'), 'utf8').trim()}`;
const rustupAvailable =
  spawnSync('rustup', ['--version'], { stdio: 'ignore', timeout: 30_000 }).status === 0;
const skipWithoutRustup = !rustupAvailable && !process.env.CI;
const skipWithoutPinnedToolchain =
  (process.version !== pinnedNodeVersion || !rustupAvailable) && !process.env.CI;
if (skipWithoutPinnedToolchain) {
  const gaps = [
    ...(process.version === pinnedNodeVersion
      ? []
      : [`Node is ${process.version}, not ${pinnedNodeVersion} from .node-version`]),
    ...(rustupAvailable ? [] : ['rustup is not on PATH']),
  ];
  process.stderr.write(
    `phase1-conformance.test.ts: ${gaps.join(' and ')}, so the tests that need CI's toolchain ` +
      'are skipped. CI runs them.\n',
  );
}

test.each([false, true])(
  'Windows Chat fetches retain frozen production for local clones (separate branch: %s)',
  (separateBranch) => {
    const workflow = readFileSync(
      resolve(projectRoot, '.github/workflows/client-v1-conformance.yml'),
      'utf8',
    );
    const fetchArguments = (label: string, revision: string) => {
      const end = workflow.indexOf(`-Label '${label}'`);
      expect(end).toBeGreaterThan(-1);
      const start = workflow.lastIndexOf('-ArgumentList @(', end);
      expect(start).toBeGreaterThan(-1);
      return [...workflow.slice(start, end).matchAll(/^\s*'([^']*)',?\s*$/gm)]
        .map((match) => {
          if (match[1] === undefined) throw new Error('Missing fetch argument');
          return match[1];
        })
        .concat(revision);
    };
    const root = mkdtempSync(join(tmpdir(), 'phase1-windows-chat-history-'));
    const remote = join(root, 'remote');
    const source = join(root, 'source');
    const destination = join(root, 'consumer');
    const git = (args: string[], cwd = root) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 10_000,
      }).trim();
    try {
      git(['init', '--initial-branch=main', remote]);
      git(['config', 'user.name', 'OpenCoven Test'], remote);
      git(['config', 'user.email', 'opencoven-test@example.com'], remote);
      git(['config', 'commit.gpgsign', 'false'], remote);
      const revisions = ['production', 'harness', 'producer'].map((name) => {
        if (separateBranch && name === 'harness') {
          git(['checkout', '--orphan', 'producer-history'], remote);
        }
        writeFileSync(join(remote, 'tracked.txt'), `${name}\n`);
        git(['add', 'tracked.txt'], remote);
        git(['commit', '-m', name], remote);
        return git(['rev-parse', 'HEAD'], remote);
      });
      const [production, harness, producer] = revisions;
      if (!production || !harness || !producer) throw new Error('Missing fixture revision');
      git(['init', source]);
      git(['remote', 'add', 'origin', pathToFileURL(remote).href], source);
      git(fetchArguments('Chat exact-SHA fetch', producer), source);
      git(['checkout', '--detach', 'FETCH_HEAD'], source);
      // The workflow also passes -C $workspace; cwd already selects that repository.
      const harnessFetch = fetchArguments('Chat harness exact-SHA fetch', harness);
      expect(harnessFetch.shift()).toBe('-C');
      git(harnessFetch, source);
      git(['update-ref', 'refs/tags/opencoven-phase1-harness', harness], source);
      // Replay the workflow's frozen-source fetch when present. Without it the
      // separate production branch is unavailable to the restricted local clone.
      if (workflow.includes("-Label 'Chat frozen source exact-SHA fetch'")) {
        const productionFetch = fetchArguments('Chat frozen source exact-SHA fetch', production);
        expect(productionFetch.shift()).toBe('-C');
        git(productionFetch, source);
        git(['update-ref', 'refs/tags/opencoven-phase1-chat-source', production], source);
      }
      git(['clone', '--local', '--no-hardlinks', '--no-checkout', '--quiet', source, destination]);
      git(['checkout', '--detach', '--force', production], destination);
      expect(git(['rev-parse', 'HEAD'], destination)).toBe(production);
      expect(readFileSync(join(destination, 'tracked.txt'), 'utf8')).toBe('production\n');
      expect(git(['rev-parse', '--is-shallow-repository'], source)).toBe('false');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  30_000,
);

function resolvePowerShellPath() {
  try {
    return execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['pwsh'], {
      encoding: 'utf8',
    })
      .split(/\r?\n/u)
      .find(Boolean);
  } catch {
    return undefined;
  }
}

const powerShellPath = resolvePowerShellPath();

test('binds the explicit macOS keychain path into native cleanup children', () => {
  const environment: Record<string, string> = { HOME: '/isolated/home' };

  expect(
    bindMacosKeychainSessionEnvironment(environment, {
      keychainPath: '/isolated/home/Library/Keychains/phase1.keychain-db',
    }),
  ).toBe(environment);
  expect(environment).toMatchObject({
    OPENCOVEN_PHASE1_TEST_KEYCHAIN_ISOLATED: '1',
    PHASE1_TEST_KEYCHAIN: '/isolated/home/Library/Keychains/phase1.keychain-db',
  });
});

function createSupervisorArtifactFixture(platform: string) {
  const root = realpathSync(mkdtempSync(resolve(tmpdir(), 'phase1-supervisor-artifact-')));
  const workspace = resolve(root, 'source');
  const artifactWorkspace = resolve(root, 'producer', 'workspace');
  const artifactDirectory = resolve(artifactWorkspace, '.artifacts');
  const nativeLockRoot = resolve(root, 'producer', 'native-credential-lock');
  const sourceRecord = resolve(artifactDirectory, `client-v1-conformance-${platform}.json`);
  mkdirSync(workspace, { recursive: true, mode: 0o555 });
  mkdirSync(artifactDirectory, { recursive: true, mode: 0o700 });
  mkdirSync(nativeLockRoot, { recursive: true, mode: 0o700 });
  chmodSync(workspace, 0o555);
  chmodSync(artifactWorkspace, 0o700);
  chmodSync(artifactDirectory, 0o700);
  chmodSync(nativeLockRoot, 0o700);
  return { root, workspace, artifactDirectory, nativeLockRoot, sourceRecord };
}

function processIsLive(pid: number) {
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
    }).trim();
    return state.length > 0 && !state.startsWith('Z');
  } catch {
    return false;
  }
}

async function waitForPidFile(path: string) {
  const deadline = Date.now() + 5_000;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) {
      throw new Error('descendant PID was not published');
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  return Number(readFileSync(path, 'utf8'));
}

class SynchronousCloseChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stdin = {
    write: (line: string) => {
      const request = JSON.parse(line) as { id: string };
      this.stdout.write(`${JSON.stringify({ id: request.id, ok: true, result: {} })}\n`);
      this.exitCode = 0;
      this.emit('close', 0, null);
      return true;
    },
  };
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
}

class SynchronousNonZeroCloseChild extends SynchronousCloseChild {
  override readonly stdin = {
    write: (line: string) => {
      const request = JSON.parse(line) as { id: string };
      this.stdout.write(`${JSON.stringify({ id: request.id, ok: true, result: {} })}\n`);
      this.exitCode = 7;
      this.emit('close', 7, null);
      return true;
    },
  };
}

class SynchronousSupervisorCloseChild extends SynchronousCloseChild {
  readonly __phase1SupervisorStatus = Promise.resolve({
    code: 0,
    signal: null,
    reason: 'exit',
  });
  override readonly stdin = {
    write: (line: string) => {
      const request = JSON.parse(line) as { id: string };
      this.stdout.write(`${JSON.stringify({ id: request.id, ok: true, result: {} })}\n`);
      this.signalCode = 'SIGKILL';
      this.emit('close', null, 'SIGKILL');
      return true;
    },
  };
}

class NeverCloseChild extends SynchronousCloseChild {
  override readonly stdin = {
    write: (line: string) => {
      const request = JSON.parse(line) as { id: string };
      this.stdout.write(`${JSON.stringify({ id: request.id, ok: true, result: {} })}\n`);
      return true;
    },
  };
}

class DelayedResponseChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stdin = {
    write: (line: string) => {
      const request = JSON.parse(line) as { id: string };
      setTimeout(() => {
        this.stdout.write(`${JSON.stringify({ id: request.id, ok: true, result: {} })}\n`);
      }, 20);
      return true;
    },
  };
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
}

describe('Phase 1 real-authority conformance harness', () => {
  test('normalizes the exact observation result map consumed by schema-v2 adaptation', () => {
    const sdk = new Set(['sdk observation']);
    const chat = new Set(['chat observation']);
    const chatRust = new Set(['chat rust observation']);
    const covenRust = new Set(['coven rust observation']);

    expect(normalizeSchemaV2ObservationTests({ sdk, chat, chatRust, covenRust })).toEqual({
      sdk,
      chat,
      chatRust,
      covenRust,
    });
    expect(() =>
      normalizeSchemaV2ObservationTests({
        sdkTests: sdk,
        chatTests: chat,
        chatRustTests: chatRust,
        covenRustTests: covenRust,
      } as never),
    ).toThrow(/incomplete or malformed/u);
  });

  test.skipIf(process.platform === 'win32')(
    'clones local sources without invoking their upload-pack hook',
    async () => {
      const source = mkdtempSync(join(tmpdir(), 'phase1-local-source-'));
      const owned = createProcessOwnedArtifactRoot({ prefix: 'phase1-local-clone-test' });
      const marker = join(source, 'upload-pack-hook-ran');
      const hook = join(source, 'upload-pack-hook.sh');
      try {
        execFileSync('git', ['init', '--initial-branch=main'], { cwd: source });
        execFileSync('git', ['config', 'user.name', 'OpenCoven Test'], { cwd: source });
        execFileSync('git', ['config', 'user.email', 'opencoven-test@example.com'], {
          cwd: source,
        });
        writeFileSync(join(source, 'tracked.txt'), 'committed\n');
        execFileSync('git', ['add', 'tracked.txt'], { cwd: source });
        execFileSync('git', ['commit', '-m', 'fixture'], { cwd: source });
        writeFileSync(
          hook,
          `#!/bin/sh\nprintf ran > ${JSON.stringify(marker)}\nexec git pack-objects "$@"\n`,
        );
        chmodSync(hook, 0o755);
        execFileSync('git', ['config', 'uploadpack.packObjectsHook', hook], {
          cwd: source,
        });
        const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: source,
          encoding: 'utf8',
        }).trim();
        const destination = join(owned.rootPath, 'checkout');

        await cloneExactCheckout({
          artifactRoot: owned,
          sourceRoot: source,
          destinationRoot: destination,
          repository: 'OpenCoven/chat',
          revision,
          environment: process.env,
          label: 'local source fixture',
        });

        expect(existsSync(marker)).toBe(false);
        expect(
          execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: destination,
            encoding: 'utf8',
          }).trim(),
        ).toBe(revision);
        expect(existsSync(join(destination, '.git', 'objects', 'info', 'alternates'))).toBe(false);
      } finally {
        await owned.cleanup();
        rmSync(source, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test.skipIf(process.platform === 'win32')(
    'clones an exact authority ref before inspecting the protected tag',
    async () => {
      const source = mkdtempSync(join(tmpdir(), 'phase1-shallow-source-'));
      const bin = mkdtempSync(join(tmpdir(), 'phase1-shallow-git-'));
      const owned = createProcessOwnedArtifactRoot({ prefix: 'phase1-shallow-clone-test' });
      try {
        execFileSync('git', ['init', '--initial-branch=main'], { cwd: source });
        execFileSync('git', ['config', 'user.name', 'OpenCoven Test'], { cwd: source });
        execFileSync('git', ['config', 'user.email', 'opencoven-test@example.com'], {
          cwd: source,
        });
        writeFileSync(join(source, 'tracked.txt'), 'historical\n');
        execFileSync('git', ['add', 'tracked.txt'], { cwd: source });
        execFileSync('git', ['commit', '-m', 'historical'], { cwd: source });
        const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: source,
          encoding: 'utf8',
        }).trim();
        writeFileSync(join(source, 'tracked.txt'), 'current\n');
        execFileSync('git', ['commit', '-am', 'current'], { cwd: source });
        const head = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: source,
          encoding: 'utf8',
        }).trim();
        execFileSync('git', ['tag', 'opencoven-phase1-harness', revision], { cwd: source });
        writeFileSync(join(source, '.git', 'shallow'), `${head}\n${revision}\n`);
        const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
        const gitWrapper = join(bin, 'git');
        const cloneStarted = join(bin, 'clone-started');
        const cloneArguments = join(bin, 'clone-arguments');
        writeFileSync(
          gitWrapper,
          [
            '#!/bin/sh',
            `if [ ! -e ${JSON.stringify(cloneStarted)} ]; then`,
            '  case " $* " in',
            '    *" for-each-ref "*|*" rev-parse "*) exit 91 ;;',
            '  esac',
            'fi',
            'is_clone=0',
            'has_branch=0',
            'previous=',
            'source=',
            'destination=',
            'for argument in "$@"; do',
            '  [ "$argument" = clone ] && is_clone=1',
            '  [ "$argument" = --branch ] && has_branch=1',
            '  source="$previous"',
            '  destination="$argument"',
            '  previous="$argument"',
            'done',
            `[ "$is_clone" = 1 ] && printf '%s\\n' "$@" > ${JSON.stringify(cloneArguments)}`,
            `[ "$is_clone" = 1 ] && : > ${JSON.stringify(cloneStarted)}`,
            'if [ "$is_clone" = 1 ] && [ "$has_branch" = 0 ]; then',
            `  exec ${JSON.stringify(realGit)} clone --no-tags --no-checkout --quiet "$source" "$destination"`,
            'fi',
            `exec ${JSON.stringify(realGit)} "$@"`,
            '',
          ].join('\n'),
        );
        chmodSync(gitWrapper, 0o755);
        const destination = join(owned.rootPath, 'checkout');

        await cloneExactCheckout({
          artifactRoot: owned,
          sourceRoot: source,
          destinationRoot: destination,
          revision,
          environment: {
            ...process.env,
            PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
          },
          label: 'shallow exact revision fixture',
          sourceRef: 'refs/tags/opencoven-phase1-harness',
        });

        expect(
          execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: destination,
            encoding: 'utf8',
          }).trim(),
        ).toBe(revision);
        expect(
          execFileSync(
            'git',
            ['show-ref', '--verify', '--hash', 'refs/tags/opencoven-phase1-harness'],
            {
              cwd: destination,
              encoding: 'utf8',
            },
          ).trim(),
        ).toBe(revision);
        const recordedCloneArguments = readFileSync(cloneArguments, 'utf8').trim().split('\n');
        expect(recordedCloneArguments).toContain(`safe.directory=${realpathSync(source)}`);
        expect(recordedCloneArguments).toContain(
          `safe.directory=${realpathSync(join(source, '.git'))}`,
        );

        execFileSync('git', ['branch', 'opencoven-phase1-harness', head], { cwd: source });
        await expect(
          cloneExactCheckout({
            artifactRoot: owned,
            sourceRoot: source,
            destinationRoot: join(owned.rootPath, 'ambiguous-checkout'),
            revision,
            environment: {
              ...process.env,
              PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
            },
            label: 'ambiguous shallow exact revision fixture',
            sourceRef: 'refs/tags/opencoven-phase1-harness',
          }),
        ).rejects.toThrow('source tag is unavailable or ambiguous');
      } finally {
        await owned.cleanup();
        rmSync(source, { recursive: true, force: true });
        rmSync(bin, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test.runIf(process.platform === 'win32')(
    'clones an exact protected tag from a shallow Windows source',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'phase1-windows-shallow-clone-'));
      const remote = join(root, 'remote');
      const source = join(root, 'source');
      const owned = createProcessOwnedArtifactRoot({ prefix: 'phase1-windows-shallow-clone' });
      const destination = join(owned.rootPath, 'destination');
      try {
        execFileSync('git', ['init', '--initial-branch=main', remote]);
        execFileSync('git', ['config', 'user.name', 'OpenCoven Test'], { cwd: remote });
        execFileSync('git', ['config', 'user.email', 'opencoven-test@example.com'], {
          cwd: remote,
        });
        writeFileSync(join(remote, 'tracked.txt'), 'historical\n');
        execFileSync('git', ['add', 'tracked.txt'], { cwd: remote });
        execFileSync('git', ['commit', '-m', 'historical'], { cwd: remote });
        const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: remote,
          encoding: 'utf8',
        }).trim();
        execFileSync('git', ['tag', 'opencoven-phase1-harness', revision], { cwd: remote });
        writeFileSync(join(remote, 'tracked.txt'), 'current\n');
        execFileSync('git', ['commit', '-am', 'current'], { cwd: remote });

        execFileSync(
          'git',
          ['clone', '--depth', '1', '--no-tags', pathToFileURL(remote).href, source],
          { stdio: 'pipe' },
        );
        execFileSync(
          'git',
          [
            '-C',
            source,
            'fetch',
            '--depth',
            '1',
            'origin',
            'refs/tags/opencoven-phase1-harness:refs/tags/opencoven-phase1-harness',
          ],
          { stdio: 'pipe' },
        );
        expect(existsSync(join(source, '.git', 'shallow'))).toBe(true);
        expect(
          execFileSync(
            'git',
            ['show-ref', '--verify', '--hash', 'refs/tags/opencoven-phase1-harness'],
            {
              cwd: source,
              encoding: 'utf8',
            },
          ).trim(),
        ).toBe(revision);

        bootstrapWindowsSupervisor({
          lockPath: resolve(projectRoot, 'phase1-conformance.lock.json'),
          windowsSupervisorPath: 'C:\\OpenCoven\\conformance\\phase1-process-supervisor.exe',
        });
        const gitPath = execFileSync('where.exe', ['git'], { encoding: 'utf8' })
          .split(/\r?\n/u)
          .find(Boolean);
        if (gitPath === undefined) {
          throw new Error('Windows Git executable is unavailable.');
        }
        const systemRoot = process.env.SYSTEMROOT ?? process.env.WINDIR;
        if (systemRoot === undefined) {
          throw new Error('Windows system root is unavailable.');
        }
        await cloneExactCheckout({
          artifactRoot: owned,
          sourceRoot: source,
          destinationRoot: destination,
          repository: 'OpenCoven/chat',
          revision,
          environment: {
            ...process.env,
            PATH: [
              dirname(gitPath),
              dirname(process.execPath),
              resolve(systemRoot, 'System32'),
            ].join(';'),
          },
          label: 'Windows shallow exact revision fixture',
          sourceRef: 'refs/tags/opencoven-phase1-harness',
        });
        expect(
          execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: destination,
            encoding: 'utf8',
          }).trim(),
        ).toBe(revision);
      } finally {
        await owned.cleanup();
        rmSync(root, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test('normalizes git safe.directory overrides to Git path separators', () => {
    expect(toGitSafeDirectoryPath('D:\\a\\chat\\chat')).toBe('D:/a/chat/chat');
    expect(toGitSafeDirectoryPath('D:\\a\\chat\\chat\\.git')).toBe('D:/a/chat/chat/.git');
    expect(toGitSafeDirectoryPath('\\\\server\\share\\repository')).toBe(
      '//server/share/repository',
    );
    expect(toGitSafeDirectoryPath('/home/runner/work/chat/chat')).toBe(
      '/home/runner/work/chat/chat',
    );
  });

  test('routes every git safe.directory override through Git path normalization', () => {
    for (const relativePath of [
      'scripts/phase1-conformance.mjs',
      'scripts/phase1-conformance-lock.mjs',
      'scripts/phase1-schema-v2-producer.mjs',
    ]) {
      const source = readFileSync(resolve(projectRoot, relativePath), 'utf8');
      const overrides = [...source.matchAll(/safe\.directory=\$\{([^}]+)\}/gu)];

      expect(overrides.length).toBeGreaterThan(0);
      for (const [, expression] of overrides) {
        expect(expression).toMatch(/^toGitSafeDirectoryPath\(/u);
      }
    }
  });

  test('selects the protected historical harness tag for the Windows verified-runner clone', () => {
    const source = readFileSync(resolve(projectRoot, 'scripts', 'phase1-conformance.mjs'), 'utf8');
    expect(source).toContain(
      "const protectedHarnessTagRef = 'refs/tags/opencoven-phase1-harness';",
    );
    const bootstrap = source.slice(
      source.indexOf('async function bootstrapVerifiedRunner'),
      source.indexOf("runPublicPhase1Stage('phase1.stage.runner-checkout-verification.failed'"),
    );

    expect(bootstrap).toContain(
      "sourceRef: process.platform === 'win32' ? protectedHarnessTagRef : undefined,",
    );
  });

  test.skipIf(process.platform === 'win32')(
    'scrubs the checkout-only Git attribute source before cloning',
    async () => {
      const source = mkdtempSync(join(tmpdir(), 'phase1-local-source-'));
      const bin = mkdtempSync(join(tmpdir(), 'phase1-git-wrapper-'));
      const owned = createProcessOwnedArtifactRoot({ prefix: 'phase1-local-clone-env-test' });
      try {
        execFileSync('git', ['init', '--initial-branch=main'], { cwd: source });
        execFileSync('git', ['config', 'user.name', 'OpenCoven Test'], { cwd: source });
        execFileSync('git', ['config', 'user.email', 'opencoven-test@example.com'], {
          cwd: source,
        });
        writeFileSync(join(source, 'tracked.txt'), 'committed\n');
        execFileSync('git', ['add', 'tracked.txt'], { cwd: source });
        execFileSync('git', ['commit', '-m', 'fixture'], { cwd: source });
        const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: source,
          encoding: 'utf8',
        }).trim();
        const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
        const gitWrapper = join(bin, 'git');
        writeFileSync(
          gitWrapper,
          [
            '#!/bin/sh',
            `if [ "\${GIT_ATTR_SOURCE+x}" = x ]; then`,
            '  exit 42',
            'fi',
            `exec ${JSON.stringify(realGit)} "$@"`,
            '',
          ].join('\n'),
        );
        chmodSync(gitWrapper, 0o755);

        for (const [label, clone] of [
          ['verified runner', cloneExactCheckout],
          ['schema-v2', cloneSchemaV2ExactCheckout],
        ] as const) {
          await clone({
            artifactRoot: owned,
            sourceRoot: source,
            destinationRoot: join(owned.rootPath, label),
            repository: 'OpenCoven/chat',
            revision,
            environment: {
              ...process.env,
              GIT_ATTR_SOURCE: 'HEAD',
              PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
            },
            label: `${label} checkout environment fixture`,
          });
        }
      } finally {
        await owned.cleanup();
        rmSync(source, { recursive: true, force: true });
        rmSync(bin, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test.skipIf(process.platform === 'win32')(
    'trusts the exact local Git directory when the immutable source owner differs',
    async () => {
      const source = mkdtempSync(join(tmpdir(), 'phase1-different-owner-source-'));
      const linkedSource = join(tmpdir(), `phase1-different-owner-worktree-${randomUUID()}`);
      const bin = mkdtempSync(join(tmpdir(), 'phase1-different-owner-git-'));
      const owned = createProcessOwnedArtifactRoot({
        prefix: 'phase1-different-owner-clone-test',
      });
      try {
        execFileSync('git', ['init', '--initial-branch=main'], { cwd: source });
        execFileSync('git', ['config', 'user.name', 'OpenCoven Test'], { cwd: source });
        execFileSync('git', ['config', 'user.email', 'opencoven-test@example.com'], {
          cwd: source,
        });
        writeFileSync(join(source, 'tracked.txt'), 'committed\n');
        execFileSync('git', ['add', 'tracked.txt'], { cwd: source });
        execFileSync('git', ['commit', '-m', 'fixture'], { cwd: source });
        const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: source,
          encoding: 'utf8',
        }).trim();
        execFileSync('git', ['worktree', 'add', '--detach', linkedSource, revision], {
          cwd: source,
        });
        const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
        const gitWrapper = join(bin, 'git');
        writeFileSync(
          gitWrapper,
          [
            '#!/bin/sh',
            'for argument in "$@"; do',
            '  if [ "$argument" = clone ]; then',
            '    export GIT_TEST_ASSUME_DIFFERENT_OWNER=1',
            '    break',
            '  fi',
            'done',
            `exec ${JSON.stringify(realGit)} "$@"`,
            '',
          ].join('\n'),
        );
        chmodSync(gitWrapper, 0o755);

        for (const [sourceLabel, sourceRoot] of [
          ['repository', source],
          ['worktree', linkedSource],
        ] as const) {
          for (const [cloneLabel, clone] of [
            ['verified-runner', cloneExactCheckout],
            ['schema-v2', cloneSchemaV2ExactCheckout],
          ] as const) {
            const label = `${sourceLabel}-${cloneLabel}`;
            await clone({
              artifactRoot: owned,
              sourceRoot,
              destinationRoot: join(owned.rootPath, label),
              repository: 'OpenCoven/chat',
              revision,
              environment: {
                ...process.env,
                PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
              },
              label: `${label} different-owner fixture`,
            });
          }
        }
      } finally {
        if (existsSync(linkedSource)) {
          execFileSync('git', ['worktree', 'remove', '--force', linkedSource], {
            cwd: source,
          });
        }
        await owned.cleanup();
        rmSync(source, { recursive: true, force: true });
        rmSync(bin, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test.skipIf(process.platform === 'win32')(
    'trusts both the schema-v2 local worktree and its Git directory',
    async () => {
      const source = mkdtempSync(join(tmpdir(), 'phase1-schema-v2-safe-source-'));
      const linkedSource = join(tmpdir(), `phase1-schema-v2-safe-worktree-${randomUUID()}`);
      const bin = mkdtempSync(join(tmpdir(), 'phase1-schema-v2-safe-git-'));
      const owned = createProcessOwnedArtifactRoot({
        prefix: 'phase1-schema-v2-safe-clone-test',
      });
      try {
        execFileSync('git', ['init', '--initial-branch=main'], { cwd: source });
        execFileSync('git', ['config', 'user.name', 'OpenCoven Test'], { cwd: source });
        execFileSync('git', ['config', 'user.email', 'opencoven-test@example.com'], {
          cwd: source,
        });
        writeFileSync(join(source, 'tracked.txt'), 'committed\n');
        execFileSync('git', ['add', 'tracked.txt'], { cwd: source });
        execFileSync('git', ['commit', '-m', 'fixture'], { cwd: source });
        const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: source,
          encoding: 'utf8',
        }).trim();
        execFileSync('git', ['worktree', 'add', '--detach', linkedSource, revision], {
          cwd: source,
        });
        const localGitDirectory = realpathSync(
          execFileSync('git', ['-C', linkedSource, 'rev-parse', '--absolute-git-dir'], {
            encoding: 'utf8',
          }).trim(),
        );
        const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
        const gitWrapper = join(bin, 'git');
        const cloneArguments = join(bin, 'clone-arguments');
        writeFileSync(
          gitWrapper,
          [
            '#!/bin/sh',
            'is_clone=0',
            'for argument in "$@"; do',
            '  [ "$argument" = clone ] && is_clone=1',
            'done',
            `[ "$is_clone" = 1 ] && printf '%s\\n' "$@" > ${JSON.stringify(cloneArguments)}`,
            `exec ${JSON.stringify(realGit)} "$@"`,
            '',
          ].join('\n'),
        );
        chmodSync(gitWrapper, 0o755);

        await cloneSchemaV2ExactCheckout({
          artifactRoot: owned,
          sourceRoot: linkedSource,
          destinationRoot: join(owned.rootPath, 'checkout'),
          repository: 'OpenCoven/chat',
          revision,
          environment: {
            ...process.env,
            PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
          },
          label: 'schema-v2 safe-directory fixture',
        });
        const recordedCloneArguments = readFileSync(cloneArguments, 'utf8').trim().split('\n');
        expect(recordedCloneArguments).toContain(`safe.directory=${realpathSync(linkedSource)}`);
        expect(recordedCloneArguments).toContain(`safe.directory=${localGitDirectory}`);
      } finally {
        if (existsSync(linkedSource)) {
          execFileSync('git', ['worktree', 'remove', '--force', linkedSource], {
            cwd: source,
          });
        }
        await owned.cleanup();
        rmSync(source, { recursive: true, force: true });
        rmSync(bin, { recursive: true, force: true });
      }
    },
    30_000,
  );

  describe('Chat authority checkouts', { concurrent: false }, () => {
    const lock = readPhase1ConformanceLock();
    const root = resolve(projectRoot, 'test-results', 'phase1-distinct-authorities', randomUUID());
    const harnessRoot = resolve(root, 'harness');

    function checkout(path: string, revision: string) {
      execFileSync('git', ['clone', '--quiet', '--no-checkout', projectRoot, path]);
      execFileSync('git', ['checkout', '--quiet', '--detach', revision], { cwd: path });
    }

    // Both contracts use the same read-only harness. The producer and
    // frozen production tree stay separate, real, detached Git checkouts.
    beforeAll(() => {
      mkdirSync(root, { recursive: true });
      const cleanup = () => rmSync(root, { recursive: true, force: true });
      try {
        checkout(harnessRoot, lock.harness.revision);
        return cleanup;
      } catch (error) {
        cleanup();
        throw error;
      }
    }, 30_000);

    test('keeps workflow producer HEAD distinct from the historical executable harness', () => {
      const sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: projectRoot,
        encoding: 'utf8',
      }).trim();
      const producerRoot = resolve(root, `producer-${randomUUID()}`);
      checkout(producerRoot, sourceRevision);
      // Use a distinct producer fixture even while a local pin update names HEAD.
      writeFileSync(resolve(producerRoot, 'producer-fixture.txt'), 'distinct producer tree\n');
      execFileSync('git', ['add', 'producer-fixture.txt'], { cwd: producerRoot });
      execFileSync(
        'git',
        [
          '-c',
          'user.name=OpenCoven test',
          '-c',
          'user.email=opencoven-test@example.com',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '--allow-empty',
          '-m',
          'distinct producer fixture',
        ],
        { cwd: producerRoot },
      );
      const [workflowRevision, workflowTree] = execFileSync(
        'git',
        ['rev-parse', 'HEAD', 'HEAD^{tree}'],
        {
          cwd: producerRoot,
          encoding: 'utf8',
        },
      )
        .trim()
        .split(/\s+/u);
      if (!workflowRevision || !workflowTree) throw new Error('Missing producer identity.');
      expect(workflowRevision).not.toBe(lock.harness.revision);
      const result = validateSchemaV2AuthorityCheckouts({
        lock,
        harnessRoot,
        producerRoot,
        producerIdentity: { revision: workflowRevision, tree: workflowTree },
      });
      expect(result).toEqual({
        harness: {
          revision: lock.harnessAuthority.revision,
          tree: lock.harnessAuthority.tree,
        },
        producer: { revision: workflowRevision, tree: workflowTree },
      });
      expect(() =>
        validateSchemaV2AuthorityCheckouts({
          lock,
          harnessRoot: producerRoot,
          producerRoot: harnessRoot,
          producerIdentity: { revision: workflowRevision, tree: workflowTree },
        }),
      ).toThrow(/harness|producer/u);
    }, 30_000);

    test.skipIf(process.platform === 'win32')(
      'accepts exact frozen Chat production authority independently of harness ancestry',
      () => {
        const roots = {
          chatRoot: resolve(root, `chat-${randomUUID()}`),
          chatHarnessRoot: harnessRoot,
        };
        checkout(roots.chatRoot, lock.chat.revision);
        expect(() => assertProductionChatAuthority(roots, lock)).not.toThrow();
        // Reuse the clean checkout already at the wrong production revision.
        const substituted = { ...roots, chatRoot: roots.chatHarnessRoot };
        expect(() => assertProductionChatAuthority(substituted, lock)).toThrow(
          'Production Chat identity does not match the immutable authority lock.',
        );
        appendFileSync(resolve(roots.chatRoot, 'src-tauri/src/coven.rs'), '\n// substituted\n');
        expect(() => assertProductionChatAuthority(roots, lock)).toThrow(
          'Production Chat is dirty',
        );
      },
      30_000,
    );
  });

  test('scrubs OIDC and GitHub bearer variables before evidence work begins', () => {
    const environment = {
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-token',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.invalid',
      GH_TOKEN: 'gh-token',
      GITHUB_TOKEN: 'github-token',
      PATH: '/trusted/bin',
    };

    expect(scrubEvidenceAuthorizationEnvironment(environment)).toEqual({
      PATH: '/trusted/bin',
    });
  });

  test('requires an exact nonce-bound Windows Job Object environment for Windows evidence', () => {
    const nonce = '0123456789abcdef0123456789abcdef';
    const bootstrapRoot = `C:\\OpenCoven\\oc${nonce.slice(0, 8)}`;
    const workspace = `${bootstrapRoot}\\workspace`;
    const caveConformanceTemp = `${bootstrapRoot}\\cave-conformance-temp`;
    const artifactDirectory = `${workspace}\\.artifacts`;
    const profileRoot = 'C:\\Users\\opencoven-conformance';
    const redirectedProfileRoot = `${bootstrapRoot}\\profile`;
    const binding = {
      OPENCOVEN_WINDOWS_JOB_REQUIRED: '1',
      OPENCOVEN_WINDOWS_JOB_NONCE: nonce,
      OPENCOVEN_WINDOWS_JOB_NAME: `Local\\OpenCoven.Chat.Conformance.${nonce}`,
      OPENCOVEN_WINDOWS_SYSTEM_PWSH: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      OPENCOVEN_WINDOWS_BOOTSTRAP_ROOT: bootstrapRoot,
      COVEN_WINDOWS_STATUS_STAGING_DIR: `${bootstrapRoot}\\status-staging`,
      COVEN_WINDOWS_STATUS_STAGING_SUPERVISOR_SID: 'S-1-5-21-100-200-300-1001',
      OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP: caveConformanceTemp,
      OPENCOVEN_WINDOWS_WORKSPACE: workspace,
      OPENCOVEN_WINDOWS_ARTIFACT_DIRECTORY: artifactDirectory,
      OPENCOVEN_WINDOWS_SOURCE_RECORD: `${artifactDirectory}\\client-v1-conformance-win32-x64.json`,
      OPENCOVEN_WINDOWS_PNPM_CLI: `${bootstrapRoot}\\tools\\pnpm\\node_modules\\pnpm\\bin\\pnpm.cjs`,
      SYSTEMROOT: 'C:\\Windows',
      WINDIR: 'C:\\Windows',
      COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
      TEMP: `${bootstrapRoot}\\temp`,
      TMP: `${bootstrapRoot}\\temp`,
      PATH: 'C:\\trusted\\node;C:\\trusted\\cargo',
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      USERPROFILE: redirectedProfileRoot,
      OPENCOVEN_WINDOWS_PROFILE_ROOT: profileRoot,
      LIB: [
        'C:\\Program Files\\Microsoft Visual Studio\\18\\Enterprise\\VC\\Tools\\MSVC\\14.44.35207\\lib\\x64',
        'C:\\Program Files (x86)\\Windows Kits\\10\\Lib\\10.0.26100.0\\um\\x64',
        'C:\\Program Files (x86)\\Windows Kits\\10\\Lib\\10.0.26100.0\\ucrt\\x64',
      ].join(';'),
      INCLUDE: [
        'C:\\Program Files\\Microsoft Visual Studio\\18\\Enterprise\\VC\\Tools\\MSVC\\14.44.35207\\include',
        'C:\\Program Files (x86)\\Windows Kits\\10\\Include\\10.0.26100.0\\ucrt',
      ].join(';'),
    };

    expect(windowsJobBindingEnvironment(binding, 'win32')).toEqual({
      ...binding,
    });
    expect(windowsJobBindingEnvironment(binding, 'linux')).toEqual({});
    for (const supervisorSid of [
      undefined,
      '',
      ' ',
      'not-a-sid',
      'S-1-5-4294967296',
      'S-1-281474976710656-1',
    ]) {
      expect(() =>
        windowsJobBindingEnvironment(
          {
            ...binding,
            COVEN_WINDOWS_STATUS_STAGING_SUPERVISOR_SID: supervisorSid,
          },
          'win32',
        ),
      ).toThrow('phase1.stage.invocation.windows-job-identity');
    }
    for (const stagingPath of [
      workspace,
      `${bootstrapRoot}\\temp`,
      'C:\\ambient\\status-staging',
    ]) {
      expect(() =>
        windowsJobBindingEnvironment(
          {
            ...binding,
            COVEN_WINDOWS_STATUS_STAGING_DIR: stagingPath,
          },
          'win32',
        ),
      ).toThrow('phase1.stage.invocation.windows-artifact-binding');
    }
    expect(() =>
      windowsJobBindingEnvironment(
        {
          ...binding,
          COVEN_WINDOWS_STATUS_STAGING_DIR: undefined,
        },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-path');
    for (const caveTempPath of [
      workspace,
      `${bootstrapRoot}\\temp`,
      'C:\\ambient\\cave-conformance-temp',
    ]) {
      expect(() =>
        windowsJobBindingEnvironment(
          {
            ...binding,
            OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP: caveTempPath,
          },
          'win32',
        ),
      ).toThrow('phase1.stage.invocation.windows-artifact-binding');
    }
    expect(() =>
      windowsJobBindingEnvironment(
        {
          ...binding,
          OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP: undefined,
        },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-path');
    expect(() =>
      windowsJobBindingEnvironment({ ...binding, OPENCOVEN_WINDOWS_JOB_REQUIRED: '0' }, 'win32'),
    ).toThrow('phase1.stage.invocation.windows-job-required');
    expect(() =>
      windowsJobBindingEnvironment(
        { ...binding, OPENCOVEN_WINDOWS_JOB_NAME: 'Local\\OpenCoven.Chat.Conformance.other' },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-job-identity');
    expect(() =>
      windowsJobBindingEnvironment(
        {
          ...binding,
          OPENCOVEN_WINDOWS_SYSTEM_PWSH: 'C:\\untrusted\\pwsh.exe',
        },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-powershell');
    expect(() =>
      windowsJobBindingEnvironment(
        {
          ...binding,
          LIB: 'C:\\untrusted\\library',
        },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-toolchain-path');
    expect(() =>
      windowsJobBindingEnvironment(
        {
          ...binding,
          OPENCOVEN_WINDOWS_SOURCE_RECORD: `${artifactDirectory}\\replacement.json`,
        },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-artifact-binding');
    expect(() =>
      windowsJobBindingEnvironment({ ...binding, TEMP: 'C:\\ambient\\temp' }, 'win32'),
    ).toThrow('phase1.stage.invocation.windows-artifact-binding');
    expect(() =>
      windowsJobBindingEnvironment({ ...binding, COMSPEC: 'C:\\untrusted\\cmd.exe' }, 'win32'),
    ).toThrow('phase1.stage.invocation.windows-os-environment');
    expect(() => windowsJobBindingEnvironment({ ...binding, PATH: '' }, 'win32')).toThrow(
      'phase1.stage.invocation.windows-executable-path',
    );
    expect(() => windowsJobBindingEnvironment({ ...binding, PATHEXT: '.EXE' }, 'win32')).toThrow(
      'phase1.stage.invocation.windows-path-extensions',
    );
    expect(() =>
      windowsJobBindingEnvironment(
        { ...binding, OPENCOVEN_WINDOWS_PNPM_CLI: 'C:\\untrusted\\pnpm.cjs' },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-artifact-binding');

    expect(() =>
      windowsJobBindingEnvironment(
        {
          ...binding,
          OPENCOVEN_WINDOWS_PROFILE_ROOT: 'relative-profile',
        },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-profile');
    expect(() =>
      windowsJobBindingEnvironment(
        {
          ...binding,
          USERPROFILE: 'relative-profile',
        },
        'win32',
      ),
    ).toThrow('phase1.stage.invocation.windows-profile');
    const supervisorSource = readFileSync(
      resolve(projectRoot, 'scripts', 'windows-job-supervisor.cs'),
      'utf8',
    );
    expect(supervisorSource).toMatch(
      /values\["OPENCOVEN_WINDOWS_PROFILE_ROOT"\]\s*=\s*isolatedUser\.OperatingSystemProfilePath;/,
    );
  });

  test('routes Windows native fixtures and cleanup grants through the validated token profile', () => {
    expect(schemaV2Producer.nativeScenarioHomes).toBeTypeOf('function');
    expect(
      schemaV2Producer.nativeScenarioHomes(
        'C:\\OpenCoven\\bootstrap\\workspace\\.artifacts\\run',
        { OPENCOVEN_WINDOWS_PROFILE_ROOT: 'C:\\Users\\opencoven-conformance' },
        'win32',
      ),
    ).toEqual({
      isolatedHome: 'C:\\Users\\opencoven-conformance',
      covenHome: 'C:\\Users\\opencoven-conformance\\.coven',
      caveHome: 'C:\\Users\\opencoven-conformance\\.coven\\cave',
    });
    expect(schemaV2Producer.nativeScenarioHomes('/artifacts/run', {}, 'linux')).toEqual({
      isolatedHome: '/artifacts/run/native-authority-home',
      covenHome: '/artifacts/run/native-authority-home/coven',
      caveHome: '/artifacts/run/native-authority-home/coven/cave',
    });
    expect(() => schemaV2Producer.nativeScenarioHomes('C:\\artifacts\\run', {}, 'win32')).toThrow(
      'phase1.native-scenarios.profile-home',
    );
    const cleanupGrantSource = readFileSync(
      resolve(projectRoot, 'src-tauri', 'src', 'cleanup_grant.rs'),
      'utf8',
    );
    expect(cleanupGrantSource).toMatch(
      /marker_home_uses_profile_identity\(&cleanup_home\)[\s\S]*WindowsDirectoryOwner::Trusted[\s\S]*WindowsDirectoryOwner::CurrentUser/,
    );
    expect(cleanupGrantSource).toMatch(/pin_directory\(home\.clone\(\),\s*home_owner\)\?/);
    expect(cleanupGrantSource).toMatch(
      /pin_directory\(\s*current\.clone\(\),\s*WindowsDirectoryOwner::CurrentUser,\s*\)\?/,
    );
  });

  test('routes only Windows Cave authority fixtures through the ACL-repairable temp root', () => {
    const environment = {
      PATH: 'C:\\trusted\\node',
      TMPDIR: 'C:\\restricted\\tmp',
      TMP: 'C:\\restricted\\tmp',
      TEMP: 'C:\\restricted\\tmp',
      OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP: 'C:\\isolated\\cave-conformance-temp',
    };

    expect(schemaV2Producer.caveAuthorityEnvironment(environment, 'win32')).toEqual({
      ...environment,
      TMPDIR: 'C:\\isolated\\cave-conformance-temp',
      TMP: 'C:\\isolated\\cave-conformance-temp',
      TEMP: 'C:\\isolated\\cave-conformance-temp',
    });
    expect(schemaV2Producer.caveAuthorityEnvironment(environment, 'linux')).toBe(environment);
  });

  test('invokes the pinned pnpm CLI through Node on Windows', () => {
    const pnpmCli = 'C:\\trusted\\pnpm\\bin\\pnpm.cjs';
    expect(
      schemaV2Producer.pnpmInvocation(['--version'], {
        platform: 'win32',
        nodePath: 'C:\\trusted\\node.exe',
        pnpmCli,
      }),
    ).toEqual({
      command: 'C:\\trusted\\node.exe',
      args: [pnpmCli, '--version'],
    });
    expect(
      schemaV2Producer.pnpmInvocation(['--version'], {
        platform: 'linux',
        nodePath: '/trusted/node',
      }),
    ).toEqual({ command: 'pnpm', args: ['--version'] });
  });

  test('runs every schema-v2 pnpm command with the pinned Windows CLI and no PATH shim', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'schema-v2-pnpm-'));
    try {
      const cli = resolve(root, 'pinned pnpm.cjs');
      writeFileSync(
        cli,
        'process.stdout.write(JSON.stringify({args: process.argv.slice(2), marker: process.env.PNPM_TEST_MARKER}));\n',
      );
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
            import { runSchemaV2CommandForTest } from ${JSON.stringify(
              pathToFileURL(resolve(projectRoot, 'scripts/phase1-schema-v2-producer.mjs')).href,
            )};
            Object.defineProperty(process, 'platform', { value: 'win32' });
            const tracked = [];
            const owner = {
              trackChild(child) { tracked.push(child.pid); },
              async terminateChild(child) { child.kill('SIGKILL'); },
            };
            const options = {
              cwd: process.argv[1],
              env: {
                PATH: '',
                OPENCOVEN_WINDOWS_PNPM_CLI: process.argv[2],
                PNPM_TEST_MARKER: 'restricted',
              },
              timeoutMs: 5000,
            };
            const commands = [
              ['install', '--frozen-lockfile'],
              ['build'],
              ['exec', 'vitest', 'run'],
              ['--ignore-workspace', 'run', 'verify'],
            ];
            const observations = [];
            for (const args of commands) {
              const result = await runSchemaV2CommandForTest(owner, 'pnpm', args, options);
              observations.push(JSON.parse(result.stdout));
            }
            const node = await runSchemaV2CommandForTest(
              owner,
              process.execPath,
              ['-e', 'process.stdout.write("node-unchanged")'],
              options,
            );
            const timeout = await runSchemaV2CommandForTest(
              owner,
              process.execPath,
              ['-e', 'setInterval(() => {}, 1000)'],
              { ...options, timeoutMs: 25 },
            ).then(
              () => 'unexpected-success',
              (error) => error.result.reason,
            );
            process.stdout.write(JSON.stringify({
              observations,
              tracked: tracked.length,
              node: node.stdout,
              timeout,
            }));
          `,
          root,
          cli,
        ],
        { encoding: 'utf8', timeout: 30_000 },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        observations: [
          { args: ['install', '--frozen-lockfile'], marker: 'restricted' },
          { args: ['build'], marker: 'restricted' },
          { args: ['exec', 'vitest', 'run'], marker: 'restricted' },
          { args: ['--ignore-workspace', 'run', 'verify'], marker: 'restricted' },
        ],
        tracked: 6,
        node: 'node-unchanged',
        timeout: 'timeout',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('requires a distinct Unix producer UID and native containment binding', () => {
    const fixture = createSupervisorArtifactFixture('linux-x64');
    const currentUid = process.getuid?.() ?? 1977;
    const brokerUid = currentUid === 1 ? 2 : currentUid - 1;
    const common = {
      OPENCOVEN_UNIX_PRODUCER_REQUIRED: '1',
      OPENCOVEN_UNIX_PRODUCER_PLATFORM: 'linux-x64',
      OPENCOVEN_UNIX_PRODUCER_UID: String(currentUid),
      OPENCOVEN_UNIX_PRODUCER_NAME: 'ocv0123456789abcdef',
      OPENCOVEN_UNIX_BROKER_UID: String(brokerUid),
      OPENCOVEN_UNIX_CONTAINMENT: 'linux-cgroup-v2',
      OPENCOVEN_UNIX_CGROUP_PATH: '/opencoven-chat-0123456789abcdef',
      OPENCOVEN_UNIX_WORKSPACE: fixture.workspace,
      OPENCOVEN_UNIX_ARTIFACT_DIRECTORY: fixture.artifactDirectory,
      OPENCOVEN_UNIX_SOURCE_RECORD: fixture.sourceRecord,
      OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: fixture.nativeLockRoot,
    };

    try {
      expect(
        unixProducerBindingEnvironment(
          common,
          'linux',
          'x64',
          currentUid,
          '0::/opencoven-chat-0123456789abcdef\n',
        ),
      ).toEqual(common);
      const darwinFixture = createSupervisorArtifactFixture('darwin-arm64');
      try {
        const darwin = {
          ...common,
          OPENCOVEN_UNIX_PRODUCER_PLATFORM: 'darwin-arm64',
          OPENCOVEN_UNIX_CONTAINMENT: 'macos-uid',
          OPENCOVEN_UNIX_CGROUP_PATH: undefined,
          OPENCOVEN_UNIX_WORKSPACE: darwinFixture.workspace,
          OPENCOVEN_UNIX_ARTIFACT_DIRECTORY: darwinFixture.artifactDirectory,
          OPENCOVEN_UNIX_SOURCE_RECORD: darwinFixture.sourceRecord,
          OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: darwinFixture.nativeLockRoot,
        };
        expect(unixProducerBindingEnvironment(darwin, 'darwin', 'arm64', currentUid, '')).toEqual(
          darwin,
        );
      } finally {
        rmSync(darwinFixture.root, { recursive: true, force: true });
      }
      expect(unixProducerBindingEnvironment(common, 'win32', 'x64', undefined, '')).toEqual({});

      for (const invalid of [
        { ...common, OPENCOVEN_UNIX_PRODUCER_REQUIRED: '0' },
        { ...common, OPENCOVEN_UNIX_PRODUCER_UID: String(brokerUid) },
        { ...common, OPENCOVEN_UNIX_BROKER_UID: String(currentUid) },
        { ...common, OPENCOVEN_UNIX_BROKER_UID: '0' },
        { ...common, OPENCOVEN_UNIX_PRODUCER_PLATFORM: 'linux-arm64' },
        { ...common, OPENCOVEN_UNIX_CONTAINMENT: 'process-group' },
        { ...common, OPENCOVEN_UNIX_CGROUP_PATH: '/other' },
        {
          ...common,
          OPENCOVEN_UNIX_SOURCE_RECORD: resolve(fixture.artifactDirectory, 'replacement.json'),
        },
        { ...common, OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: undefined },
        {
          ...common,
          OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: resolve(fixture.root, 'other-lock-root'),
        },
      ]) {
        expect(() =>
          unixProducerBindingEnvironment(
            invalid,
            'linux',
            'x64',
            currentUid,
            '0::/opencoven-chat-0123456789abcdef\n',
          ),
        ).toThrow(/Unix schema-v2 evidence/u);
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('projects only validated Unix supervision into the relocated verified runner', () => {
    const platform = process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64';
    const fixture = createSupervisorArtifactFixture(platform);
    const currentUid = process.getuid?.() ?? 1977;
    const brokerUid = currentUid === 1 ? 2 : currentUid - 1;
    const environment = {
      ...process.env,
      OPENCOVEN_UNIX_PRODUCER_REQUIRED: '1',
      OPENCOVEN_UNIX_PRODUCER_PLATFORM: platform,
      OPENCOVEN_UNIX_PRODUCER_UID: String(currentUid),
      OPENCOVEN_UNIX_PRODUCER_NAME: 'ocv0123456789abcdef',
      OPENCOVEN_UNIX_BROKER_UID: String(brokerUid),
      OPENCOVEN_UNIX_CONTAINMENT: process.platform === 'darwin' ? 'macos-uid' : 'linux-cgroup-v2',
      OPENCOVEN_UNIX_CGROUP_PATH:
        process.platform === 'darwin' ? undefined : '/opencoven-chat-0123456789abcdef',
      OPENCOVEN_UNIX_WORKSPACE: fixture.workspace,
      OPENCOVEN_UNIX_ARTIFACT_DIRECTORY: fixture.artifactDirectory,
      OPENCOVEN_UNIX_SOURCE_RECORD: fixture.sourceRecord,
      OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: fixture.nativeLockRoot,
      GITHUB_TOKEN: 'must-not-propagate',
    };
    const runtime = {
      platform: process.platform,
      architecture: process.arch,
      currentUid,
      cgroupMembership:
        process.platform === 'darwin' ? '' : '0::/opencoven-chat-0123456789abcdef\n',
    };

    try {
      const options = parseArgs(
        [
          '--validator-revision',
          'd'.repeat(40),
          '--platform',
          platform,
          '--output',
          fixture.sourceRecord,
        ],
        { environment, ...runtime },
      );
      const projected = createVerifiedRunnerEnvironment(
        options,
        resolve(fixture.root, 'relocated-harness'),
        environment,
        runtime,
      );
      expect(projected).toMatchObject({
        OPENCOVEN_UNIX_PRODUCER_REQUIRED: '1',
        OPENCOVEN_UNIX_PRODUCER_PLATFORM: platform,
        OPENCOVEN_UNIX_PRODUCER_UID: String(currentUid),
        OPENCOVEN_UNIX_PRODUCER_NAME: 'ocv0123456789abcdef',
        OPENCOVEN_UNIX_BROKER_UID: String(brokerUid),
        OPENCOVEN_UNIX_CONTAINMENT: process.platform === 'darwin' ? 'macos-uid' : 'linux-cgroup-v2',
        OPENCOVEN_UNIX_WORKSPACE: fixture.workspace,
        OPENCOVEN_UNIX_ARTIFACT_DIRECTORY: fixture.artifactDirectory,
        OPENCOVEN_UNIX_SOURCE_RECORD: fixture.sourceRecord,
        OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: fixture.nativeLockRoot,
        OPENCOVEN_PHASE1_VERIFIED_RUNNER: '1',
        OPENCOVEN_PHASE1_VERIFIED_RUNNER_ROOT: resolve(fixture.root, 'relocated-harness'),
      });
      expect(projected).not.toHaveProperty('GITHUB_TOKEN');
      expect(() =>
        createVerifiedRunnerEnvironment(
          options,
          resolve(fixture.root, 'relocated-harness'),
          { ...environment, OPENCOVEN_UNIX_SOURCE_RECORD: undefined },
          runtime,
        ),
      ).toThrow(/Unix schema-v2 evidence/u);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('projects only validated Windows Job and toolchain proof into the verified runner', () => {
    const nonce = '0123456789abcdef0123456789abcdef';
    const bootstrapRoot = `C:\\OpenCoven\\oc${nonce.slice(0, 8)}`;
    const workspace = `${bootstrapRoot}\\workspace`;
    const artifactDirectory = `${workspace}\\.artifacts`;
    const environment = {
      PATH: 'C:\\trusted\\node;C:\\trusted\\cargo',
      HOME: 'C:\\OpenCoven\\isolated\\profile',
      OPENCOVEN_WINDOWS_JOB_REQUIRED: '1',
      OPENCOVEN_WINDOWS_JOB_NONCE: nonce,
      OPENCOVEN_WINDOWS_JOB_NAME: `Local\\OpenCoven.Chat.Conformance.${nonce}`,
      OPENCOVEN_WINDOWS_SYSTEM_PWSH: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      OPENCOVEN_WINDOWS_BOOTSTRAP_ROOT: bootstrapRoot,
      OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP: `${bootstrapRoot}\\cave-conformance-temp`,
      COVEN_WINDOWS_STATUS_STAGING_DIR: `${bootstrapRoot}\\status-staging`,
      COVEN_WINDOWS_STATUS_STAGING_SUPERVISOR_SID: 'S-1-5-21-100-200-300-1001',
      OPENCOVEN_WINDOWS_WORKSPACE: workspace,
      OPENCOVEN_WINDOWS_ARTIFACT_DIRECTORY: artifactDirectory,
      OPENCOVEN_WINDOWS_SOURCE_RECORD: `${artifactDirectory}\\client-v1-conformance-win32-x64.json`,
      OPENCOVEN_WINDOWS_PNPM_CLI: `${bootstrapRoot}\\tools\\pnpm\\node_modules\\pnpm\\bin\\pnpm.cjs`,
      SYSTEMROOT: 'C:\\Windows',
      WINDIR: 'C:\\Windows',
      COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
      TEMP: `${bootstrapRoot}\\temp`,
      TMP: `${bootstrapRoot}\\temp`,
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      USERPROFILE: `${bootstrapRoot}\\profile`,
      OPENCOVEN_WINDOWS_PROFILE_ROOT: 'C:\\Users\\opencoven-conformance',
      LIB: [
        'C:\\Program Files\\Microsoft Visual Studio\\18\\Enterprise\\VC\\Tools\\MSVC\\14.44.35207\\lib\\x64',
        'C:\\Program Files (x86)\\Windows Kits\\10\\Lib\\10.0.26100.0\\um\\x64',
      ].join(';'),
      INCLUDE: [
        'C:\\Program Files\\Microsoft Visual Studio\\18\\Enterprise\\VC\\Tools\\MSVC\\14.44.35207\\include',
        'C:\\Program Files (x86)\\Windows Kits\\10\\Include\\10.0.26100.0\\ucrt',
      ].join(';'),
      GITHUB_TOKEN: 'must-not-propagate',
    };
    const runtime = {
      platform: 'win32' as const,
      architecture: 'x64',
      cgroupMembership: '',
    };
    const options = parseArgs(
      [
        '--validator-revision',
        'd'.repeat(40),
        '--platform',
        'win32-x64',
        '--output',
        environment.OPENCOVEN_WINDOWS_SOURCE_RECORD,
      ],
      { environment, ...runtime },
    );
    expect(() =>
      parseArgs(
        [
          '--validator-revision',
          'd'.repeat(40),
          '--platform',
          'win32-x64',
          '--output',
          `${artifactDirectory}\\client-v1-conformance-other.json`,
        ],
        { environment, ...runtime },
      ),
    ).toThrow('phase1.stage.invocation.windows-output-binding');
    const projected = createVerifiedRunnerEnvironment(
      options,
      'C:\\OpenCoven\\bootstrap\\harness',
      environment,
      runtime,
    );

    expect(projected).toMatchObject({
      COVEN_WINDOWS_STATUS_STAGING_DIR: `${bootstrapRoot}\\status-staging`,
      COVEN_WINDOWS_STATUS_STAGING_SUPERVISOR_SID: 'S-1-5-21-100-200-300-1001',
      OPENCOVEN_WINDOWS_JOB_REQUIRED: '1',
      OPENCOVEN_WINDOWS_JOB_NONCE: nonce,
      OPENCOVEN_WINDOWS_JOB_NAME: `Local\\OpenCoven.Chat.Conformance.${nonce}`,
      OPENCOVEN_WINDOWS_SYSTEM_PWSH: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP: `${bootstrapRoot}\\cave-conformance-temp`,
      OPENCOVEN_WINDOWS_WORKSPACE: workspace,
      OPENCOVEN_WINDOWS_ARTIFACT_DIRECTORY: artifactDirectory,
      OPENCOVEN_WINDOWS_SOURCE_RECORD: `${artifactDirectory}\\client-v1-conformance-win32-x64.json`,
      OPENCOVEN_WINDOWS_PROFILE_ROOT: 'C:\\Users\\opencoven-conformance',
      USERPROFILE: `${bootstrapRoot}\\profile`,
      SYSTEMROOT: 'C:\\Windows',
      WINDIR: 'C:\\Windows',
      COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
      TEMP: `${bootstrapRoot}\\temp`,
      TMP: `${bootstrapRoot}\\temp`,
      LIB: environment.LIB,
      INCLUDE: environment.INCLUDE,
      OPENCOVEN_PHASE1_VERIFIED_RUNNER: '1',
      OPENCOVEN_PHASE1_VERIFIED_RUNNER_ROOT: 'C:\\OpenCoven\\bootstrap\\harness',
    });
    expect(projected).not.toHaveProperty('GITHUB_TOKEN');
    expect(() =>
      createVerifiedRunnerEnvironment(
        options,
        'C:\\OpenCoven\\bootstrap\\harness',
        { ...environment, OPENCOVEN_WINDOWS_JOB_NONCE: '0'.repeat(32) },
        runtime,
      ),
    ).toThrow('phase1.stage.invocation.windows-job-identity');
  });

  test.skipIf(process.platform !== 'darwin')(
    'accepts the real Unix supervisor record path after verified-runner relocation',
    () => {
      const fixture = createSupervisorArtifactFixture('darwin-arm64');
      const relocatedRoot = resolve(fixture.root, 'relocated-harness');
      cpSync(resolve(projectRoot, 'scripts'), resolve(relocatedRoot, 'scripts'), {
        recursive: true,
      });
      const currentUid = process.getuid?.();
      if (currentUid === undefined) {
        throw new Error('Darwin supervisor test requires a native UID.');
      }
      const brokerUid = currentUid === 1 ? 2 : currentUid - 1;
      const result = spawnSync(
        process.execPath,
        [
          resolve(relocatedRoot, 'scripts', 'phase1-conformance.mjs'),
          '--lock',
          resolve(fixture.root, 'missing.lock.json'),
          '--validator-revision',
          'd'.repeat(40),
          '--platform',
          'darwin-arm64',
          '--output',
          fixture.sourceRecord,
        ],
        {
          cwd: relocatedRoot,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            OPENCOVEN_PHASE1_VERIFIED_RUNNER: '1',
            OPENCOVEN_PHASE1_VERIFIED_RUNNER_ROOT: relocatedRoot,
            OPENCOVEN_UNIX_PRODUCER_REQUIRED: '1',
            OPENCOVEN_UNIX_PRODUCER_PLATFORM: 'darwin-arm64',
            OPENCOVEN_UNIX_PRODUCER_UID: String(currentUid),
            OPENCOVEN_UNIX_PRODUCER_NAME: 'ocv0123456789abcdef',
            OPENCOVEN_UNIX_BROKER_UID: String(brokerUid),
            OPENCOVEN_UNIX_CONTAINMENT: 'macos-uid',
            OPENCOVEN_UNIX_WORKSPACE: fixture.workspace,
            OPENCOVEN_UNIX_ARTIFACT_DIRECTORY: fixture.artifactDirectory,
            OPENCOVEN_UNIX_SOURCE_RECORD: fixture.sourceRecord,
            OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: fixture.nativeLockRoot,
          },
        },
      );
      try {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('phase1.stage.lock.failed');
        expect(result.stderr).not.toContain('schema-v2 --output must match');
      } finally {
        rmSync(fixture.root, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(powerShellPath === undefined)(
    'passes Windows Job name and PID as exactly two PowerShell arguments',
    () => {
      const jobName = 'Local\\OpenCoven.Chat.Conformance.0123456789abcdef0123456789abcdef';
      const pid = '4242';
      const output = runPowerShellCommandWithArgs(
        powerShellPath as string,
        '[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @($args)))',
        [jobName, pid],
        {
          cwd: projectRoot,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
          timeout: 15_000,
        },
      );
      expect(JSON.parse(output)).toEqual([jobName, pid]);
    },
    20_000,
  );

  test('has no module-scope subprocess and makes Windows membership the first schema-v2 subprocess', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const firstExport = source.indexOf('export function scrubEvidenceAuthorizationEnvironment');
    const runStart = source.indexOf('export async function runSchemaV2Conformance');
    const runSource = source.slice(runStart);

    expect(source.slice(0, firstExport)).not.toContain('execFileSync(');
    expect(runSource.indexOf('scrubEvidenceAuthorizationEnvironment()')).toBeLessThan(
      runSource.indexOf('schemaV2SupervisorEnvironment(process.env)'),
    );
    expect(runSource.indexOf('schemaV2SupervisorEnvironment(process.env)')).toBeLessThan(
      runSource.indexOf('assertWindowsJobMembership(windowsJobBinding)'),
    );
    expect(runSource.indexOf('assertWindowsJobMembership(windowsJobBinding)')).toBeLessThan(
      runSource.indexOf('resolveRepositoryLayout()'),
    );
    expect(runSource.indexOf('resolveRepositoryLayout()')).toBeLessThan(
      runSource.indexOf('createExactCheckouts('),
    );
    expect(runSource).toContain("OPENCOVEN_PHASE1_SCHEMA_V2_EVIDENCE: '1'");
  });

  test('classifies schema-v2 setup failures before protected production begins', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const runPreflight = producer.runSchemaV2PreflightStage;
    expect(runPreflight).toBeTypeOf('function');
    if (typeof runPreflight !== 'function') {
      return;
    }

    for (const stage of [
      'phase1.stage.schema-v2-production.authorization-scrub',
      'phase1.stage.schema-v2-production.lock-version',
      'phase1.stage.schema-v2-production.platform',
      'phase1.stage.evidence-authority.failed',
      'phase1.stage.checkouts.failed',
      'phase1.operator-fingerprint.failed',
      'phase1.stage.execution-root.failed',
      'phase1.stage.environment.failed',
    ]) {
      let failure: unknown;
      try {
        runPreflight(stage, () => {
          throw new Error('private protected-run setup detail');
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(stage);
      expect((failure as Error).cause).toBeInstanceOf(Error);
      expect((failure as Error).message).not.toContain('private');
    }

    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const runStart = source.indexOf('export async function runSchemaV2Conformance');
    const runSource = source.slice(runStart, source.indexOf('\nasync function main(', runStart));
    for (const stage of [
      'phase1.stage.schema-v2-production.authorization-scrub',
      'phase1.stage.schema-v2-production.lock-version',
      'phase1.stage.schema-v2-production.platform',
      'phase1.stage.evidence-authority.failed',
      'phase1.stage.checkouts.failed',
      'phase1.operator-fingerprint.failed',
      'phase1.stage.execution-root.failed',
      'phase1.stage.environment.failed',
    ]) {
      expect(runSource).toContain(`runSchemaV2PreflightStage('${stage}'`);
    }
    expect(runSource).toContain(
      "const linuxSessionEnvironment = runSchemaV2PreflightStage(\n    'phase1.stage.environment.failed'",
    );
  });

  test('classifies asynchronous schema-v2 evidence finalization failures', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const runStage = producer.runSchemaV2StageAsync;
    expect(runStage).toBeTypeOf('function');
    if (typeof runStage !== 'function') {
      return;
    }

    const cause = new Error('private retained-evidence detail');
    await expect(
      runStage('phase1.stage.evidence-authority.failed', async () => {
        throw cause;
      }),
    ).rejects.toMatchObject({
      message: 'phase1.stage.evidence-authority.failed',
      cause,
    });
  });

  test('preserves bounded checkout and evidence-finalization substage diagnostics', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const runStage = producer.runSchemaV2StageAsync;
    expect(runStage).toBeTypeOf('function');
    if (typeof runStage !== 'function') {
      return;
    }

    const stages = [
      'phase1.stage.checkouts.chat.failed',
      'phase1.stage.checkouts.sdk.failed',
      'phase1.stage.checkouts.cave.failed',
      'phase1.stage.checkouts.coven.failed',
      'phase1.stage.checkouts.integrity.failed',
      'phase1.stage.checkouts.validator.failed',
      'phase1.stage.checkouts.producer.failed',
      'phase1.stage.evidence-authority.report.failed',
      'phase1.stage.evidence-authority.operator-state.failed',
      'phase1.stage.evidence-authority.isolation.failed',
      'phase1.stage.evidence-authority.assertions.failed',
      'phase1.stage.evidence-authority.build.failed',
      'phase1.stage.evidence-authority.serialize.failed',
      'phase1.stage.evidence-authority.scan.failed',
      'phase1.stage.evidence-authority.retain.failed',
    ];
    for (const stage of stages) {
      expect(publicPhase1FailureDiagnostic(new Error(stage))).toBe(stage);
      let stagedFailure: unknown;
      try {
        await runStage(stage, async () => {
          throw new Error('private protected-run detail');
        });
      } catch (error) {
        stagedFailure = error;
      }
      await expect(
        runStage('phase1.stage.schema-v2-production.failed', async () => {
          throw stagedFailure;
        }),
      ).rejects.toMatchObject({ message: stage });
    }
  });

  test('names the required assertion that left the primary report non-passing', () => {
    const { requirePassingPrimaryAssertions } = schemaV2Producer;
    expect(requirePassingPrimaryAssertions).toBeTypeOf('function');
    const report = (
      statuses: Record<string, 'passed' | 'failed' | 'blocked'>,
    ): { assertions: { id: string; status: string }[] } => ({
      assertions: Object.entries(statuses).map(([id, status]) => ({ id, status })),
    });

    expect(() =>
      requirePassingPrimaryAssertions(
        report({
          'phase1.pairing.denial': 'passed',
          'phase1.native.missing-keychain-trust': 'passed',
        }),
      ),
    ).not.toThrow();

    // A blocked assertion is how an unrecorded scenario reaches the report, and
    // the opaque build.failed category is what protected run 35704479061 showed
    // on Windows instead of this (#219).
    expect(() =>
      requirePassingPrimaryAssertions(
        report({
          'phase1.pairing.denial': 'passed',
          'phase1.native.missing-keychain-trust': 'blocked',
        }),
      ),
    ).toThrow(
      'phase1.stage.evidence-authority.report.assertions.blocked.native.missing-keychain-trust',
    );

    expect(() =>
      requirePassingPrimaryAssertions(report({ 'phase1.compat.api-major-min-client': 'failed' })),
    ).toThrow(
      'phase1.stage.evidence-authority.report.assertions.failed.compat.api-major-min-client',
    );

    // An identifier outside the frozen required set, or a status outside the
    // report's two non-passing ones, must not widen the category.
    expect(() =>
      requirePassingPrimaryAssertions(report({ 'phase1.not.a-required-assertion': 'failed' })),
    ).toThrow('phase1.stage.evidence-authority.report.assertions.unknown');
    expect(() =>
      requirePassingPrimaryAssertions({
        assertions: [{ id: 'phase1.pairing.denial', status: 'skipped' }],
      }),
    ).toThrow('phase1.stage.evidence-authority.report.assertions.unknown');
  });

  describe('Cave font recovery', () => {
    const font = 'Failed to fetch DM Sans from Google Fonts.';
    const binary =
      "Module not found: Can't resolve '@vercel/turbopack-next/internal/font/google/font'";
    const missing = "Module not found: Can't resolve './missing'";
    const command = (output: string, reason?: string, signal: string | null = null) =>
      new CommandExecutionError('Cave authority server package', {
        code: signal ? null : 1,
        signal,
        stdout: 'Creating an optimized production build',
        stderr: output,
        reason,
      });

    test.each(['authority', 'producer'])('%s waits once and preserves the result', async (path) => {
      const run =
        path === 'authority' ? runCaveBuild : schemaV2Producer.retryCaveBuildOnceOnFontFetch;
      const failure = (text: string) => {
        if (path === 'authority') return command(text);
        const result = command(text).result as object;
        return new schemaV2Producer.CommandExecutionError('Cave conformance package', {
          ...result,
          reason: schemaV2Producer.classifyCavePackageFailure(result),
        });
      };
      vi.useFakeTimers();
      try {
        const built = {};
        const clean = vi.fn().mockResolvedValue(built);
        await expect(run(clean)).resolves.toBe(built);
        expect(clean).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        for (const first of [font, binary]) {
          for (const last of [
            undefined,
            failure(first),
            failure(missing),
            failure('SyntaxError: invalid'),
          ]) {
            const build = vi.fn().mockRejectedValueOnce(failure(first));
            if (last) build.mockRejectedValueOnce(last);
            else build.mockResolvedValueOnce(built);
            const pending = run(build);
            const check = last
              ? expect(pending).rejects.toBe(last)
              : expect(pending).resolves.toBe(built);
            await vi.advanceTimersByTimeAsync(64_999);
            expect(build).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(1);
            await vi.advanceTimersByTimeAsync(1);
            await check;
            expect(build).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
          }
        }
      } finally {
        vi.useRealTimers();
      }
    });

    test.skipIf(process.platform === 'win32')(
      'cancels the detached runner during recovery',
      () => {
        const moduleUrl = pathToFileURL(
          resolve(projectRoot, 'scripts/phase1-conformance.mjs'),
        ).href;
        const runner = `
        import { CommandExecutionError, runCaveBuild } from '${moduleUrl}';
        let attempts = 0;
        await runCaveBuild(async () => {
          if (++attempts > 1) throw new Error('unexpected second build');
          setImmediate(() => console.log('waiting'));
          throw new CommandExecutionError('Cave authority server package', {
            code: 1, stdout: 'Creating an optimized production build',
            stderr: 'Failed to fetch DM Sans from Google Fonts.',
          });
        });
      `;
        // Send the signal only to a disposable bootstrap, never to Vitest.
        const bootstrap = `
        import { runSupervisedCommandForTest } from '${moduleUrl}';
        const before = process.listenerCount('SIGTERM');
        const root = { trackChild(child) {
          child.stdout.once('data', () => process.kill(process.pid, 'SIGTERM'));
        } };
        try {
          await runSupervisedCommandForTest(root, process.execPath,
            ['--input-type=module', '-e', ${JSON.stringify(runner)}],
            { cwd: process.cwd(), env: process.env, timeoutMs: 5000, forwardCancellation: true });
        } catch (error) {
          console.log(error.result.reason, process.listenerCount('SIGTERM') - before);
        }
      `;
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', bootstrap], {
          timeout: 10_000,
          encoding: 'utf8',
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.trim()).toBe('termination 0');
      },
      15_000,
    );

    test('rejects unrelated, mixed and interrupted builds immediately', async () => {
      for (const error of [
        command(missing),
        command(binary.replace("font'", "font-extra'")),
        command(font, 'timeout'),
        command(font, 'termination'),
        command(font, undefined, 'SIGTERM'),
        command('ECONNRESET registry.npmjs.org'),
        command('Failed to fetch data from Google Fonts API'),
        command(`Error: Turbopack build failed with 2 errors:\n${font}`),
        command(`${binary}\nError: The "use client" directive must come first.`),
        command(''),
        new Error(font),
        ...[
          missing,
          'heap out of memory',
          'SyntaxError: invalid',
          'TypeError: undefined',
          'RangeError: Maximum call stack size exceeded',
          'uncaughtException: spawn EAGAIN',
          'uncaughtException: spawn EMFILE',
          'Killed',
          'Error: Cannot find package abc',
          "Export foo doesn't exist in target module",
          'SIGTERM',
          'ENOMEM',
          'Error evaluating Node.js code',
          'SIGKILL',
        ].map((other) => command(`${binary}\n${other}\n${font}`)),
      ]) {
        const build = vi.fn().mockRejectedValueOnce(error);
        await expect(runCaveBuild(build)).rejects.toBe(error);
        expect(build).toHaveBeenCalledTimes(1);
        if (error instanceof CommandExecutionError) {
          expect(schemaV2Producer.classifyCavePackageFailure(error.result)).not.toBe(
            'compile-font-fetch',
          );
        }
      }
      for (const reason of [
        'compile-module-resolution',
        'memory-exhausted',
        'timeout',
        'process-killed',
        undefined,
      ]) {
        const error = new schemaV2Producer.CommandExecutionError('Cave conformance package', {
          reason,
        });
        const build = vi.fn().mockRejectedValueOnce(error);
        await expect(schemaV2Producer.retryCaveBuildOnceOnFontFetch(build)).rejects.toBe(error);
        expect(build).toHaveBeenCalledTimes(1);
      }
      const plain = new Error('compile-font-fetch');
      await expect(
        schemaV2Producer.retryCaveBuildOnceOnFontFetch(vi.fn().mockRejectedValue(plain)),
      ).rejects.toBe(plain);
    });
  });

  test('routes both Cave packaging commands through font recovery', () => {
    const runner = readFileSync(resolve(projectRoot, 'scripts/phase1-conformance.mjs'), 'utf8');
    expect(runner).toContain(
      "runPackagingCommand('phase1.packaging.cave-build', () => runCaveBuild(buildCave))",
    );
    expect(runner).toMatch(
      /const buildCave = \(\) =>\s+runCommand\(\s+artifactRoot,\s+'Cave authority server package'/u,
    );
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const builds = source.match(/'Cave conformance package', 'pnpm', \['build'\]/gu) ?? [];
    expect(builds).toHaveLength(1);
    const call = source.indexOf("'Cave conformance package', 'pnpm', ['build']");
    expect(source.lastIndexOf('retryCaveBuildOnceOnFontFetch(() =>', call)).toBeGreaterThan(
      source.lastIndexOf("onStage('phase1.packaging.cave-build.failed')", call),
    );
  });

  test('accepts only the Windows verified-stop exit code, and only when asked', async () => {
    const { triggerAndWaitForChildClose, covenVerifiedStopExitCode } = schemaV2Producer;
    const closing = (code: number | null, signal: string | null) => {
      const child = new EventEmitter();
      return {
        child,
        trigger: async () => {
          queueMicrotask(() => child.emit('close', code, signal));
        },
      };
    };

    // The default stays strict for every other caller.
    const strict = closing(1, null);
    await expect(triggerAndWaitForChildClose(strict.child, strict.trigger, 1_000)).rejects.toThrow(
      'child shutdown failed with exit code 1',
    );

    // Coven's Windows `daemon stop` ends the daemon with TerminateProcess(handle, 1).
    const terminated = closing(1, null);
    await expect(
      triggerAndWaitForChildClose(terminated.child, terminated.trigger, 1_000, 1),
    ).resolves.toBeUndefined();

    // Accepting 1 does not accept any other failure.
    for (const [code, signal] of [
      [0, null],
      [2, null],
      [null, 'SIGKILL'],
    ] as const) {
      const other = closing(code, signal);
      await expect(
        triggerAndWaitForChildClose(other.child, other.trigger, 1_000, 1),
      ).rejects.toThrow(/child shutdown failed/u);
    }

    expect(covenVerifiedStopExitCode).toBe(process.platform === 'win32' ? 1 : 0);
  });

  test('passes the verified-stop exit code only to the Coven daemon stop', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    expect(source).toContain(
      "export const covenVerifiedStopExitCode = process.platform === 'win32' ? 1 : 0;",
    );
    const uses = source.match(/covenVerifiedStopExitCode/gu) ?? [];
    // One declaration and exactly one use, at the authenticated stop.
    expect(uses).toHaveLength(2);
    const stop = source.indexOf("'Coven daemon authenticated stop'");
    const use = source.indexOf('covenVerifiedStopExitCode,', stop);
    expect(stop).toBeGreaterThan(-1);
    expect(use).toBeGreaterThan(stop);
    expect(source.slice(stop, use)).not.toContain('addAssertion');
  });

  test('prefers a recorded stage diagnostic over the assertion name', () => {
    const { requirePassingPrimaryAssertions } = schemaV2Producer;
    // What the Coven identity scenario records once it classified its own
    // failure. The stage is what a protected run needs, so it wins.
    expect(() =>
      requirePassingPrimaryAssertions({
        assertions: [
          {
            id: 'phase1.coven.same-user-identity',
            status: 'failed',
            diagnosticIds: ['phase1.coven-identity.daemon-ready'],
          },
        ],
      }),
    ).toThrow('phase1.coven-identity.daemon-ready');

    // A generic recorded diagnostic says less than the assertion name, so the
    // assertion-derived category is kept.
    expect(() =>
      requirePassingPrimaryAssertions({
        assertions: [
          {
            id: 'phase1.coven.same-user-identity',
            status: 'failed',
            diagnosticIds: ['phase1.assertion.failed'],
          },
        ],
      }),
    ).toThrow('phase1.stage.evidence-authority.report.assertions.failed.coven.same-user-identity');

    // An unapproved identifier must never reach the category.
    expect(() =>
      requirePassingPrimaryAssertions({
        assertions: [
          {
            id: 'phase1.coven.same-user-identity',
            status: 'failed',
            diagnosticIds: ['whatever the scenario felt like writing'],
          },
        ],
      }),
    ).toThrow('phase1.stage.evidence-authority.report.assertions.failed.coven.same-user-identity');
  });

  test('classifies the Coven same-user identity failure by handshake stage', () => {
    const { covenIdentityScenarioDiagnostic } = schemaV2Producer;
    expect(covenIdentityScenarioDiagnostic).toBeTypeOf('function');
    for (const stage of ['daemon-ready', 'rpc-start', 'unavailable-health', 'result']) {
      // The runner's own classifier is the reference; the producer must not drift.
      expect(covenIdentityScenarioDiagnostic(stage)).toBe(covenIdentityFailureDiagnostic(stage));
      expect(covenIdentityScenarioDiagnostic(stage)).toBe(`phase1.coven-identity.${stage}`);
    }
    for (const stage of ['', 'socket-mode', 'not-a-stage', undefined]) {
      // Stages this scenario cannot reach must not widen the recorded category.
      expect(covenIdentityScenarioDiagnostic(stage)).toBe('phase1.coven-identity.unknown');
    }
  });

  test('accepts every stage-specific identity diagnostic in a primary report', () => {
    for (const stage of ['daemon-ready', 'rpc-start', 'unavailable-health', 'result', 'unknown']) {
      expect(APPROVED_PHASE1_DIAGNOSTIC_IDS).toContain(`phase1.coven-identity.${stage}`);
    }
  });

  test('publishes a bounded report-assertion category for every required assertion', () => {
    for (const id of REQUIRED_PHASE1_ASSERTION_IDS) {
      for (const status of ['failed', 'blocked']) {
        const category = `phase1.stage.evidence-authority.report.assertions.${status}.${id.slice(
          'phase1.'.length,
        )}`;
        expect(publicPhase1FailureDiagnostic(new Error(category))).toBe(category);
      }
    }
    expect(
      publicPhase1FailureDiagnostic(
        new Error('phase1.stage.evidence-authority.report.assertions.unknown'),
      ),
    ).toBe('phase1.stage.evidence-authority.report.assertions.unknown');
  });

  test('assigns bounded diagnostics to checkout and evidence-finalization boundaries', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    for (const stage of [
      'phase1.stage.checkouts.chat.failed',
      'phase1.stage.checkouts.sdk.failed',
      'phase1.stage.checkouts.cave.failed',
      'phase1.stage.checkouts.coven.failed',
      'phase1.stage.checkouts.integrity.failed',
      'phase1.stage.checkouts.validator.failed',
      'phase1.stage.checkouts.producer.failed',
      'phase1.stage.evidence-authority.report.failed',
      'phase1.stage.evidence-authority.operator-state.failed',
      'phase1.stage.evidence-authority.isolation.failed',
      'phase1.stage.evidence-authority.assertions.failed',
      'phase1.stage.evidence-authority.build.failed',
      'phase1.stage.evidence-authority.serialize.failed',
      'phase1.stage.evidence-authority.scan.failed',
      'phase1.stage.evidence-authority.retain.failed',
    ]) {
      expect(source).toContain(stage);
    }
  });

  test('places final schema-v2 record creation inside the bounded retain stage', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const retainStage = source.indexOf(
      "await runSchemaV2StageAsync('phase1.stage.evidence-authority.retain.failed'",
    );
    const recordWrite = source.indexOf('writeFileSync(reportPath, canonical, { mode: 0o600 });');
    const returnEvidence = source.indexOf('return evidence;', retainStage);

    expect(retainStage).toBeGreaterThan(-1);
    expect(recordWrite).toBeGreaterThan(retainStage);
    expect(recordWrite).toBeLessThan(returnEvidence);
  });

  test('authenticates the executing harness before schema-v2 dispatch', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-conformance.mjs'),
      'utf8',
    );
    const runStart = source.indexOf('export async function runPhase1Conformance');
    const runSource = source.slice(runStart, source.indexOf('\nasync function main(', runStart));
    const lockBootstrap = runSource.indexOf('bootstrapWindowsSupervisor(options)');
    const authorityCheck = runSource.indexOf('assertExecutingHarnessAuthority(lock)');
    const schemaDispatch = runSource.indexOf('runSchemaV2Conformance(options,');
    const legacyCredentialCheck = runSource.indexOf('assertNativeCredentialProviderIsolated()');

    expect(lockBootstrap).toBeGreaterThan(-1);
    expect(authorityCheck).toBeGreaterThan(lockBootstrap);
    expect(schemaDispatch).toBeGreaterThan(authorityCheck);
    expect(legacyCredentialCheck).toBeGreaterThan(schemaDispatch);
    expect(runSource.slice(schemaDispatch, schemaDispatch + 160)).toContain('lock');
    expect(runSource.slice(schemaDispatch, schemaDispatch + 160)).toContain(
      'harnessAuthorityVerification',
    );
  });

  test('validates the cloned schema-v2 producer authority before SDK authority, package, or Cargo work', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const runStart = source.indexOf('export async function runSchemaV2Conformance');
    const runSource = source.slice(runStart, source.indexOf('\nasync function main(', runStart));
    const checkout = runSource.indexOf('createExactCheckouts(');
    const producerAuthority = runSource.indexOf('validateSchemaV2AuthorityCheckouts(');
    const sdkAuthority = runSource.indexOf('loadSdkEvidenceContract(');
    const packageWork = runSource.indexOf('packageLockedArtifacts(');
    const cargoObservations = runSource.indexOf('runSchemaV2ObservationSuites(');

    expect(checkout).toBeGreaterThan(-1);
    expect(producerAuthority).toBeGreaterThan(checkout);
    expect(sdkAuthority).toBeGreaterThan(producerAuthority);
    expect(packageWork).toBeGreaterThan(producerAuthority);
    expect(cargoObservations).toBeGreaterThan(producerAuthority);
    expect(runSource.indexOf('requirePhase1HarnessAuthorityVerification(')).toBeLessThan(
      runSource.indexOf('assertWindowsJobMembership('),
    );
    expect(runSource).toContain('harnessRoot: projectRoot');
    expect(runSource).toContain('producerRoot: roots.producerRoot');
    expect(source).not.toContain('const report = await runSchemaV2Conformance(options);');
  });

  test('runs the Tauri metadata probe from the dependency-installed producer workspace', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const collectorStart = source.indexOf('async function collectToolchainMetadata');
    const collectorEnd = source.indexOf('\nfunction sha256Tree', collectorStart);
    const runStart = source.indexOf('export async function runSchemaV2Conformance');

    expect(collectorStart).toBeGreaterThan(-1);
    expect(collectorEnd).toBeGreaterThan(collectorStart);
    expect(runStart).toBeGreaterThan(-1);
    const collectorSource = source.slice(collectorStart, collectorEnd);
    const runSource = source.slice(runStart);
    expect(collectorSource).toContain(
      'collectToolchainMetadata(artifactRoot, environment, expected, toolchainRoot)',
    );
    expect(collectorSource).toContain("['--ignore-workspace', 'exec', 'tauri', '--version']");
    expect(collectorSource).toContain('cwd: toolchainRoot');
    expect(runSource).toContain(
      'const toolchainRoot =\n        supervisorEnvironment.OPENCOVEN_WINDOWS_WORKSPACE ??\n        supervisorEnvironment.OPENCOVEN_UNIX_WORKSPACE;',
    );
    expect(runSource).toContain(
      'collectToolchainMetadata(\n        executionRoot,\n        environment,\n        sdkContract.frozenLock.toolchain,\n        toolchainRoot,\n      )',
    );
  });

  test('reuses the frozen packed-consumer verifier without rebuilding SDK tarballs', () => {
    expect(verifyFrozenPackedConsumer).toBeTypeOf('function');
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    expect(source).toContain('chatRoot: roots.producerRoot');
  });

  test('routes schema-v2 Cargo observations into the supervised build quota root', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    expect(source).toContain(
      "CARGO_TARGET_DIR: resolve(artifactRoot.rootPath, 'build', 'observation-target')",
    );
  });

  test('binds schema-v2 producer identity to the supplied workflow checkout', async () => {
    const producerModulePath = '../scripts/phase1-schema-v2-producer.mjs';
    const { readSchemaV2ProducerIdentity } = await import(producerModulePath);
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: projectRoot,
      encoding: 'utf8',
    }).trim();
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
      cwd: projectRoot,
      encoding: 'utf8',
    }).trim();

    expect(readSchemaV2ProducerIdentity(projectRoot)).toEqual({ revision, tree });
    const source = readFileSync(
      resolve(projectRoot, 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    expect(source).toContain(
      'cloneProducerCheckout(artifactRoot, options.chatSourceRoot, environment)',
    );
  });

  test.each([
    [new TypeError('/private/operator/type'), 'type-error'],
    [new ReferenceError('/private/operator/reference'), 'reference-error'],
    [new RangeError('/private/operator/range'), 'range-error'],
    [new SyntaxError('/private/operator/syntax'), 'syntax-error'],
    [
      new AggregateError([new Error('private nested cause')], 'private aggregate'),
      'aggregate-error',
    ],
    [new Error('private failure'), 'error'],
    ['private thrown value', 'non-error'],
  ])('bounds an unexpected schema-v2 failure to its error kind (%#)', async (failure, kind) => {
    const modulePath = '../scripts/phase1-conformance.mjs';
    const { runPublicPhase1StageAsync } = await import(modulePath);
    const diagnostic = `phase1.stage.schema-v2-production.unclassified.${kind}`;
    const caught = await runPublicPhase1StageAsync(
      'phase1.stage.schema-v2-production.failed',
      async () => {
        throw failure;
      },
    ).catch((error: unknown) => error);
    expect(publicPhase1FailureDiagnostic(caught)).toBe(diagnostic);
    expect(extractVerifiedRunnerDiagnostic(`phase1-conformance: ${diagnostic}`)).toBe(diagnostic);
    expect((caught as Error).cause).toBe(failure);
    expect((caught as Error).message).not.toContain('private');
  });

  test.each(['native-preflight', 'pairing-recovery', 'revocation-repair'])(
    'preserves the schema-v2 native %s stage through infrastructure and launcher wrapping',
    async (stage) => {
      const modulePath = '../scripts/phase1-conformance.mjs';
      const { runPublicPhase1StageAsync } = await import(modulePath);
      const diagnostic = `phase1.native-scenarios.${stage}`;
      const privateCause = new Error('/private/operator/native-custody');
      const nativeFailure = await schemaV2Producer
        .runSchemaV2StageAsync(diagnostic, async () => {
          throw privateCause;
        })
        .catch((error: Error) => error);
      const infrastructureFailure = schemaV2Producer.wrapInfrastructureFailure(nativeFailure, {});
      const caught = await runPublicPhase1StageAsync(
        'phase1.stage.schema-v2-production.failed',
        async () => {
          throw infrastructureFailure;
        },
      ).catch((error: unknown) => error);
      expect(caught).toBe(infrastructureFailure);
      expect(publicPhase1FailureDiagnostic(caught)).toBe(diagnostic);
      expect(extractVerifiedRunnerDiagnostic(`phase1-conformance: ${diagnostic}`)).toBe(diagnostic);
      expect((caught as Error).message).not.toContain('private');
      expect(nativeFailure.cause).toBe(privateCause);
    },
  );

  test('preserves a classified schema-v2 failure and unrelated stage fallbacks', async () => {
    const modulePath = '../scripts/phase1-conformance.mjs';
    const { runPublicPhase1StageAsync } = await import(modulePath);
    const classified = new Error('phase1.stage.cave-authority.failed');
    await expect(
      runPublicPhase1StageAsync('phase1.stage.schema-v2-production.failed', async () => {
        throw classified;
      }),
    ).rejects.toBe(classified);
    await expect(
      runPublicPhase1StageAsync('phase1.stage.runner-bootstrap.failed', async () => {
        throw new TypeError('private');
      }),
    ).rejects.toThrow('phase1.stage.runner-bootstrap.failed');
  });

  test.each(['authorization-scrub', 'lock-version', 'platform'])(
    'retains the bounded schema-v2 %s preflight diagnostic',
    (stage) => {
      const diagnostic = `phase1.stage.schema-v2-production.${stage}`;
      try {
        schemaV2Producer.runSchemaV2PreflightStage(diagnostic, () => {
          throw new Error('/private/operator/preflight');
        });
        throw new Error('Expected preflight failure');
      } catch (error) {
        expect(publicPhase1FailureDiagnostic(error)).toBe(diagnostic);
        expect(extractVerifiedRunnerDiagnostic(`phase1-conformance: ${diagnostic}`)).toBe(
          diagnostic,
        );
      }
    },
  );

  test('wires distinct diagnostics to the actual schema-v2 preflight checks', () => {
    const source = readFileSync(
      resolve(projectRoot, 'scripts/phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const entry = source.slice(source.indexOf('export async function runSchemaV2Conformance'));
    const preflight = entry.slice(0, entry.indexOf('const supervisorEnvironment'));
    const scrub = preflight.indexOf(
      "runSchemaV2PreflightStage('phase1.stage.schema-v2-production.authorization-scrub'",
    );
    const lock = preflight.indexOf(
      "runSchemaV2PreflightStage('phase1.stage.schema-v2-production.lock-version'",
    );
    const platform = preflight.indexOf(
      "runSchemaV2PreflightStage('phase1.stage.schema-v2-production.platform'",
    );
    expect(scrub).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(scrub);
    expect(platform).toBeGreaterThan(lock);
    expect(preflight.slice(scrub, lock)).toContain('scrubEvidenceAuthorizationEnvironment()');
    expect(preflight.slice(lock, platform)).toContain('lock.version !== 3 && lock.version !== 5');
    expect(preflight.slice(platform)).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Match literal producer source.
      'options.platform !== `${process.platform}-${process.arch}`',
    );
    expect(preflight).not.toContain("'phase1.stage.schema-v2-production.failed'");
  });

  test('preserves nested classified errors and ignores spoofed private error names', async () => {
    const modulePath = '../scripts/phase1-conformance.mjs';
    const { runPublicPhase1StageAsync } = await import(modulePath);
    const classified = new Error('phase1.stage.cave-authority.failed');
    const combined = new AggregateError([classified], 'private combined error');
    await expect(
      runPublicPhase1StageAsync('phase1.stage.schema-v2-production.failed', async () => {
        throw combined;
      }),
    ).rejects.toBe(combined);
    const spoofed = new Error('private message');
    spoofed.name = 'TypeError/private/path';
    const caught = await runPublicPhase1StageAsync(
      'phase1.stage.schema-v2-production.failed',
      async () => {
        throw spoofed;
      },
    ).catch((error: unknown) => error);
    expect(publicPhase1FailureDiagnostic(caught)).toBe(
      'phase1.stage.schema-v2-production.unclassified.error',
    );
  });

  test('preserves a private infrastructure cause only on the in-memory error object', () => {
    const cause = new Error('/private/operator/path should not be retained');
    const wrapped = wrapInfrastructureFailure(cause, { status: 'failed' });

    expect(wrapped.message).toBe('Phase 1 conformance infrastructure failed.');
    expect(wrapped.cause).toBe(cause);
    expect(JSON.stringify(wrapped.result)).not.toContain('/private/operator/path');
  });

  test('preserves a safe schema-v2 stage while retaining its private cause only in memory', () => {
    const diagnostic = 'phase1.stage.checkouts.failed';
    const cause = new Error('/private/operator/path should not be retained');
    const staged = new Error(diagnostic, { cause });
    const wrapped = wrapInfrastructureFailure(staged, { status: 'failed' });

    expect(wrapped.message).toBe(diagnostic);
    expect(publicPhase1FailureDiagnostic(wrapped)).toBe(diagnostic);
    expect(wrapped.cause).toBe(staged);
    expect(JSON.stringify(wrapped.result)).not.toContain('/private/operator/path');
  });

  test.each([
    'phase1.stage.invocation.windows-job-required',
    'phase1.stage.invocation.windows-job-identity',
    'phase1.stage.invocation.windows-powershell',
    'phase1.stage.invocation.windows-toolchain-path',
    'phase1.stage.invocation.windows-path',
    'phase1.stage.invocation.windows-artifact-binding',
    'phase1.stage.invocation.windows-os-environment',
    'phase1.stage.invocation.windows-executable-path',
    'phase1.stage.invocation.windows-path-extensions',
    'phase1.stage.invocation.windows-output-binding',
    'phase1.stage.invocation.unix-output-binding',
    'phase1.stage.invocation.platform-mismatch',
    'phase1.packaging.frozen-consumer.failed',
    'phase1.packaging.cave-install.failed',
    'phase1.packaging.cave-build.failed',
    'phase1.packaging.cave-build.phase.next-build.compile.permission',
    'phase1.packaging.cave-build.phase.next-build.compile.font-fetch',
    'phase1.packaging.cave-build.phase.next-build.compile.module-resolution',
    'phase1.packaging.cave-build.phase.next-build.compile.native-module',
    'phase1.packaging.cave-build.phase.next-build.compile.plugin',
    'phase1.packaging.chat-install.failed',
    'phase1.packaging.chat-web-build.failed',
    'phase1.packaging.chat-native-build.failed',
    'phase1.packaging.chat-native-build.process.crash',
    'phase1.packaging.chat-native-build.no-output',
    'phase1.packaging.coven-build.failed',
    'phase1.packaging.coven-build.process.crash',
    'phase1.packaging.coven-build.no-output',
    'phase1.packaging.outputs.failed',
  ])('publishes bounded schema-v2 packaging diagnostic %s', (diagnostic) => {
    const wrapped = wrapInfrastructureFailure(
      new Error(diagnostic, { cause: new Error('/private/operator/path') }),
      { status: 'failed' },
    );

    expect(wrapped.message).toBe(diagnostic);
    expect(publicPhase1FailureDiagnostic(wrapped)).toBe(diagnostic);
    expect(JSON.stringify(wrapped.result)).not.toContain('/private/operator/path');
  });

  test.each([
    'phase1.packaging.frozen-consumer.authority.failed',
    'phase1.packaging.frozen-consumer.artifacts.failed',
    'phase1.packaging.frozen-consumer.harness.failed',
    'phase1.packaging.frozen-consumer.install.failed',
    'phase1.packaging.frozen-consumer.isolation.failed',
    'phase1.packaging.frozen-consumer.fixture.failed',
    'phase1.packaging.frozen-consumer.build.failed',
    'phase1.packaging.frozen-consumer.verify.failed',
    'phase1.packaging.frozen-consumer.cleanup.failed',
  ])('publishes bounded frozen-consumer diagnostic %s', (diagnostic) => {
    const wrapped = wrapInfrastructureFailure(
      new Error(diagnostic, { cause: new Error('/private/operator/path') }),
      { status: 'failed' },
    );

    expect(wrapped.message).toBe(diagnostic);
    expect(publicPhase1FailureDiagnostic(wrapped)).toBe(diagnostic);
    expect(JSON.stringify(wrapped.result)).not.toContain('/private/operator/path');
  });

  test('persists only a bounded frozen-consumer substage across the verifier process', () => {
    const source = readFileSync(
      resolve(projectRoot, 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );

    expect(source).toContain('verify-frozen-consumer-failure.json');
    expect(source).toContain('onStage(stage)');
    expect(source).toContain('JSON.stringify({ stage: activeStage })');
    expect(source).toContain('`phase1.packaging.frozen-consumer.$' + '{failure.stage}.failed`');
    expect(source).not.toContain('JSON.stringify({ stage: activeStage, error');
  });

  test('tracks the active schema-v2 packaging substage before each bounded operation', () => {
    const source = readFileSync(
      resolve(projectRoot, 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );

    for (const diagnostic of [
      'phase1.packaging.frozen-consumer.failed',
      'phase1.packaging.cave-install.failed',
      'phase1.packaging.cave-build.failed',
      'phase1.packaging.chat-install.failed',
      'phase1.packaging.chat-web-build.failed',
      'phase1.packaging.chat-native-build.failed',
      'phase1.packaging.coven-build.failed',
      'phase1.packaging.outputs.failed',
    ]) {
      expect(source).toContain(`onStage('${diagnostic}')`);
    }
    expect(source).toContain(
      ['      onStage(stage) {', '        activeStage = stage;', '      },'].join('\n'),
    );
    expect(source.indexOf("onStage('phase1.packaging.chat-native-build.failed')")).toBeLessThan(
      source.indexOf('mkdirSync(chatTarget'),
    );
    expect(source.indexOf("onStage('phase1.packaging.coven-build.failed')")).toBeLessThan(
      source.indexOf("'Coven CLI package'"),
    );
  });

  test('tracks bounded schema-v2 native substages through scenario and cleanup failures', () => {
    const source = readFileSync(
      resolve(projectRoot, 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const nativeScenarios = source.slice(
      source.indexOf('async function runNativeScenarios({'),
      source.indexOf('async function runCovenIdentityScenario('),
    );

    for (const stage of [
      'fixture-daemon',
      'fixture',
      'rpc-start',
      'native-preflight',
      'launch',
      'pairing',
      'restart-health',
      'reads',
      'reconciliation',
      'revocation-status',
      'stale-discovery',
      'cleanup',
      'cleanup-grant',
      'cleanup-custody',
      'cleanup-rpc',
      'cleanup-fixture-daemon',
      'missing-keychain',
      'isolation-proof',
    ]) {
      expect(nativeScenarios).toContain(`'${stage}'`);
    }
    expect(nativeScenarios).toContain(
      'throw new Error(schemaV2NativeFailureDiagnostic(activeNativeStage, error), { cause: error });',
    );
    expect(nativeScenarios.match(/scenarioFailure = retainSchemaV2NativeFailure\(/gu)).toHaveLength(
      8,
    );
    // Application-directory cleanup now belongs to the supervisor after pin release.
    expect(nativeScenarios.match(/cleanupFailure = retainSchemaV2NativeFailure\(/gu)).toHaveLength(
      4,
    );
    expect(nativeScenarios).not.toContain('cause.message');
  });

  test.each([
    [
      'native RPC cave_launch failed with cave_not_installed',
      'phase1.native-scenarios.launch.not-installed',
    ],
    [
      'native RPC cave_launch failed with cave_launch_configuration_invalid',
      'phase1.native-scenarios.launch.configuration-invalid',
    ],
    [
      'native RPC cave_launch failed with cave_launch_failed',
      'phase1.native-scenarios.launch.process',
    ],
    [
      'native RPC cave_launch failed with service_unavailable',
      'phase1.native-scenarios.launch.service-unavailable',
    ],
    [
      'native RPC cave_launch failed with cave_launch_spawn_timeout',
      'phase1.native-scenarios.launch.spawn-timeout',
    ],
    [
      'native RPC cave_launch failed with cave_launch_worker_unavailable',
      'phase1.native-scenarios.launch.worker-unavailable',
    ],
    [
      'native RPC cave_launch failed with cave_launch_worker_closed',
      'phase1.native-scenarios.launch.worker-closed',
    ],
    [
      'native RPC cave_launch failed with cave_launch_discovery_not_found',
      'phase1.native-scenarios.launch.discovery-not-found',
    ],
    [
      'native RPC cave_launch failed with cave_launch_discovery_unavailable',
      'phase1.native-scenarios.launch.discovery-unavailable',
    ],
    [
      'native RPC cave_launch failed with cave_launch_discovery_rejected',
      'phase1.native-scenarios.launch.discovery-rejected',
    ],
    [
      'native RPC cave_launch failed with cave_launch_health_unavailable',
      'phase1.native-scenarios.launch.health-unavailable',
    ],
    [
      'native RPC cave_launch failed with cave_launch_revalidation_unavailable',
      'phase1.native-scenarios.launch.revalidation-unavailable',
    ],
    ['native RPC timed out for cave_launch', 'phase1.native-scenarios.launch.timeout'],
    ['native RPC closed before responding', 'phase1.native-scenarios.launch.rpc-closed'],
    [
      'native RPC cave_read_discovery did not return cave_discovery_not_found',
      'phase1.native-scenarios.launch.initial-discovery',
    ],
    [
      'native RPC cave_read_discovery initial outcome present',
      'phase1.native-scenarios.launch.initial-present',
    ],
    [
      'native RPC cave_read_discovery initial outcome unavailable',
      'phase1.native-scenarios.launch.initial-unavailable',
    ],
    [
      'native RPC cave_read_discovery initial outcome unsafe',
      'phase1.native-scenarios.launch.initial-unsafe',
    ],
    [
      'native RPC cave_read_discovery initial outcome invalid',
      'phase1.native-scenarios.launch.initial-invalid',
    ],
    [
      'native RPC cave_read_discovery initial outcome body-limit',
      'phase1.native-scenarios.launch.initial-body-limit',
    ],
    [
      'native RPC cave_read_discovery initial outcome service',
      'phase1.native-scenarios.launch.initial-service',
    ],
    [
      'native RPC cave_read_discovery initial outcome unknown',
      'phase1.native-scenarios.launch.initial-unknown',
    ],
    [
      'native RPC did not discover the launched Cave',
      'phase1.native-scenarios.launch.discovery-timeout',
    ],
    [
      'native RPC cave_health failed with service_unavailable',
      'phase1.native-scenarios.launch.health',
    ],
    ['native RPC timed out for cave_health', 'phase1.native-scenarios.launch.health'],
    [
      'launched Cave returned an invalid health envelope',
      'phase1.native-scenarios.launch.health-envelope',
    ],
    [
      'native RPC cave_health failed with attacker_secret',
      'phase1.native-scenarios.launch.unknown',
    ],
    ['private protected-run failure', 'phase1.native-scenarios.launch.unknown'],
  ])('classifies launch failure without exposing detail', async (message, expected) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2NativeFailureDiagnostic;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }

    const diagnostic = diagnose('launch', new Error(message));

    expect(diagnostic).toBe(expected);
    expect(diagnostic).not.toContain('private');
  });

  test.each([
    'not-installed',
    'configuration-invalid',
    'process',
    'service-unavailable',
    'spawn-timeout',
    'worker-unavailable',
    'worker-closed',
    'discovery-not-found',
    'discovery-unavailable',
    'discovery-rejected',
    'health-unavailable',
    'revalidation-unavailable',
    'timeout',
    'rpc-closed',
    'initial-discovery',
    'initial-present',
    'initial-unavailable',
    'initial-unsafe',
    'initial-unsafe-probe-profile-type',
    'initial-unsafe-probe-profile-reparse',
    'initial-unsafe-probe-profile-owner',
    'initial-unsafe-probe-profile-owner-acl',
    'initial-unsafe-probe-profile-owner-acl-unavailable',
    'initial-unsafe-probe-profile-acl',
    'initial-unsafe-probe-profile-missing',
    'initial-unsafe-probe-profile-unavailable',
    'initial-unsafe-probe-coven-type',
    'initial-unsafe-probe-coven-reparse',
    'initial-unsafe-probe-coven-owner',
    'initial-unsafe-probe-coven-owner-acl',
    'initial-unsafe-probe-coven-owner-acl-unavailable',
    'initial-unsafe-probe-coven-acl',
    'initial-unsafe-probe-coven-missing',
    'initial-unsafe-probe-coven-unavailable',
    'initial-unsafe-probe-cave-type',
    'initial-unsafe-probe-cave-reparse',
    'initial-unsafe-probe-cave-owner',
    'initial-unsafe-probe-cave-owner-acl',
    'initial-unsafe-probe-cave-owner-acl-unavailable',
    'initial-unsafe-probe-cave-acl',
    'initial-unsafe-probe-cave-missing',
    'initial-unsafe-probe-cave-unavailable',
    'initial-unsafe-probe-directories-safe',
    'initial-unsafe-probe-unknown',

    'initial-invalid',
    'initial-body-limit',
    'initial-service',
    'initial-unknown',
    'discovery-timeout',
    'health',
    'health-envelope',
    'unknown',
  ])('preserves the bounded launch.%s diagnostic through public extraction', (category) => {
    const diagnostic = `phase1.native-scenarios.launch.${category}`;
    expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(diagnostic);
    expect(extractVerifiedRunnerDiagnostic(`phase1-conformance: ${diagnostic}`)).toBe(diagnostic);
    expect(extractVerifiedRunnerDiagnostic(`phase1-conformance: ${diagnostic}`)).toBe(diagnostic);
  });

  test.each([
    [{ ok: false, error: { code: 'cave_discovery_not_found' } }, null],
    [{ ok: true, result: { private: 'value' } }, 'present'],
    [{ ok: false, error: { code: 'cave_discovery_unavailable' } }, 'unavailable'],
    [{ ok: false, error: { code: 'unsafe_discovery_record' } }, 'unsafe'],
    [{ ok: false, error: { code: 'invalid_discovery_record' } }, 'invalid'],
    [{ ok: false, error: { code: 'discovery_body_limit' } }, 'body-limit'],
    [{ ok: false, error: { code: 'service_unavailable' } }, 'service'],
    [{ ok: false, error: { code: 'private-native-error' } }, 'unknown'],
    [{ ok: false, error: { code: 'constructor' } }, 'unknown'],
    [{ ok: false, error: { code: '__proto__' } }, 'unknown'],
    [{ ok: false, error: { code: 'toString' } }, 'unknown'],
    [{ ok: false, error: { code: ['unsafe_discovery_record'] } }, 'unknown'],
    [{ ok: false, error: { code: { toString: 'private' } } }, 'unknown'],
    [null, 'unknown'],
    [undefined, 'unknown'],
    [{ ok: false, error: { code: 7 } }, 'unknown'],
    [{ private: 'response' }, 'unknown'],
  ])('bounds the initial discovery response as %s', async (response, expected) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const classify = producer.classifyInitialDiscoveryOutcome;
    expect(classify).toBeTypeOf('function');
    if (typeof classify !== 'function') {
      return;
    }

    const outcome = classify(response);

    expect(outcome).toBe(expected);
    expect(String(outcome)).not.toContain('private');
  });

  test.each([
    'profile-type',
    'profile-reparse',
    'profile-owner',
    'profile-owner-acl',
    'profile-owner-acl-unavailable',
    'profile-acl',
    'profile-missing',
    'profile-unavailable',
    'coven-type',
    'coven-reparse',
    'coven-owner',
    'coven-owner-acl',
    'coven-owner-acl-unavailable',
    'coven-acl',
    'coven-missing',
    'coven-unavailable',
    'cave-type',
    'cave-reparse',
    'cave-owner',
    'cave-owner-acl',
    'cave-owner-acl-unavailable',
    'cave-acl',
    'cave-missing',
    'cave-unavailable',
    'directories-safe',
    'unknown',
  ])('maps follow-up safety category %s to its public diagnostic', async (category) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const diagnostic = `phase1.native-scenarios.launch.initial-unsafe-probe-${category}`;
    expect(
      producer.schemaV2NativeFailureDiagnostic(
        'launch',
        new Error(`native RPC initial unsafe follow-up probe ${category}`),
      ),
    ).toBe(diagnostic);
    expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(diagnostic);
    expect(extractVerifiedRunnerDiagnostic(`phase1-conformance: ${diagnostic}`)).toBe(diagnostic);
  });

  test('probes only Windows initial unsafe and preserves probe failures without raw errors', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const calls: string[] = [];
    const rpc = {
      ok: async (command: string) => {
        calls.push(command);
        throw new Error('private-path-and-sid');
      },
    };
    for (const [outcome, platform] of [
      ['unsafe', 'linux'],
      ['unsafe', 'darwin'],
      ['present', 'win32'],
      [null, 'win32'],
      ['unknown', 'win32'],
    ]) {
      expect(await producer.observeInitialDiscoverySafety(rpc, outcome, platform)).toBeNull();
    }
    expect(calls).toEqual([]);
    expect(await producer.observeInitialDiscoverySafety(rpc, 'unsafe', 'win32')).toBe('unknown');
    expect(calls).toEqual(['conformance_discovery_safety']);
    expect(
      await producer.observeInitialDiscoverySafety(
        {
          ok: async () => ({
            directories: [['profile', 'owner-acl']],
          }),
        },
        'unsafe',
        'win32',
      ),
    ).toBe('profile-owner-acl');
  });

  test.each([
    [{ directories: [['profile', 'owner']] }, 'profile-owner'],
    [{ directories: [['profile', 'owner-acl']] }, 'profile-owner-acl'],
    [{ directories: [['profile', 'owner-acl-unavailable']] }, 'profile-owner-acl-unavailable'],
    [
      {
        directories: [
          ['profile', 'safe'],
          ['coven', 'acl'],
        ],
      },
      'coven-acl',
    ],
    [
      {
        directories: [
          ['profile', 'safe'],
          ['coven', 'safe'],
          ['cave', 'safe'],
        ],
      },
      'directories-safe',
    ],
    [{ directories: [['cave', 'owner']] }, 'unknown'],
    [{ directories: [['profile', 'safe']] }, 'unknown'],
    [
      {
        directories: [
          ['profile', 'owner'],
          ['coven', 'safe'],
        ],
      },
      'unknown',
    ],
    [{ directories: [['profile', 'private']] }, 'unknown'],
    [{ directories: [['profile', 'owner', 'private']] }, 'unknown'],
    [null, 'unknown'],
  ])('bounds follow-up discovery safety observations', async (response, expected) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    expect(producer.classifyDiscoverySafetyProbe(response)).toBe(expected);
  });

  test.each([
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_service_unavailable',
      'phase1.native-scenarios.cleanup-grant.service-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_process_secret_unavailable',
      'phase1.native-scenarios.cleanup-grant.process-secret-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_random_unavailable',
      'phase1.native-scenarios.cleanup-grant.random-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_marker_identity_unavailable',
      'phase1.native-scenarios.cleanup-grant.marker-identity-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_marker_home_unavailable',
      'phase1.native-scenarios.cleanup-grant.marker-home-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_marker_directory_create_unavailable',
      'phase1.native-scenarios.cleanup-grant.marker-directory-create-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_marker_directory_open_unavailable',
      'phase1.native-scenarios.cleanup-grant.marker-directory-open-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_marker_directory_metadata_unavailable',
      'phase1.native-scenarios.cleanup-grant.marker-directory-metadata-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_marker_directory_trust_unavailable',
      'phase1.native-scenarios.cleanup-grant.marker-directory-trust-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_marker_sync_unavailable',
      'phase1.native-scenarios.cleanup-grant.marker-sync-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_marker_publish_unavailable',
      'phase1.native-scenarios.cleanup-grant.marker-publish-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_collision_exhausted',
      'phase1.native-scenarios.cleanup-grant.collision-exhausted',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with secure_store_unavailable',
      'phase1.native-scenarios.cleanup-grant.secure-store-unavailable',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with keychain_failure',
      'phase1.native-scenarios.cleanup-grant.keychain-failure',
    ],
    [
      'native RPC conformance_issue_native_custody_cleanup failed with cleanup_grant_rejected',
      'phase1.native-scenarios.cleanup-grant.cleanup-grant-rejected',
    ],
    [
      'native RPC timed out for conformance_issue_native_custody_cleanup',
      'phase1.native-scenarios.cleanup-grant.timeout',
    ],
    ['native RPC closed before responding', 'phase1.native-scenarios.cleanup-grant.process'],
    [
      'Native custody cleanup grant was not canonical.',
      'phase1.native-scenarios.cleanup-grant.response',
    ],
    ['private protected-run failure', 'phase1.native-scenarios.cleanup-grant.unknown'],
  ])('classifies cleanup-grant failure without exposing detail', async (message, expected) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2NativeFailureDiagnostic;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }

    const diagnostic = diagnose('cleanup-grant', new Error(message));

    expect(diagnostic).toBe(expected);
    expect(diagnostic).not.toContain('private');
  });

  test.each([
    [
      'native RPC conformance_cleanup_native_custody failed with secure_store_unavailable',
      'phase1.native-scenarios.cleanup-custody.secure-store-unavailable',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with keychain_failure',
      'phase1.native-scenarios.cleanup-custody.keychain-failure',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_grant_rejected',
      'phase1.native-scenarios.cleanup-custody.cleanup-grant-rejected',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_backend_unavailable',
      'phase1.native-scenarios.cleanup-custody.backend-unavailable',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_lock_unavailable',
      'phase1.native-scenarios.cleanup-custody.lock-unavailable',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_lock_process_unavailable',
      'phase1.native-scenarios.cleanup-custody.lock-process-unavailable',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_lock_path_unavailable',
      'phase1.native-scenarios.cleanup-custody.lock-path-unavailable',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_lock_file_unavailable',
      'phase1.native-scenarios.cleanup-custody.lock-file-unavailable',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_lock_contended',
      'phase1.native-scenarios.cleanup-custody.lock-contended',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_installation_delete_unavailable',
      'phase1.native-scenarios.cleanup-custody.installation-delete-unavailable',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with cleanup_credential_delete_unavailable',
      'phase1.native-scenarios.cleanup-custody.credential-delete-unavailable',
    ],
    [
      'native RPC conformance_cleanup_native_custody failed with invalid_native_input',
      'phase1.native-scenarios.cleanup-custody.invalid-native-input',
    ],
    [
      'native RPC timed out for conformance_cleanup_native_custody',
      'phase1.native-scenarios.cleanup-custody.timeout',
    ],
    ['native RPC closed before responding', 'phase1.native-scenarios.cleanup-custody.process'],
    [
      'Native custody cleanup did not prove an empty available macos-keychain backend',
      'phase1.native-scenarios.cleanup-custody.proof',
    ],
    ['private protected-run failure', 'phase1.native-scenarios.cleanup-custody.unknown'],
  ])('classifies cleanup-custody failure without exposing detail', async (message, expected) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2NativeFailureDiagnostic;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }

    const diagnostic = diagnose('cleanup-custody', new Error(message));

    expect(diagnostic).toBe(expected);
    expect(diagnostic).not.toContain('private');
  });

  test.each([
    'marker-directory-create-unavailable',
    'marker-directory-open-unavailable',
    'marker-directory-metadata-unavailable',
    'marker-directory-trust-unavailable',
  ])('preserves cleanup-grant %s through schema-v2 stage wrapping', async (category) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2FailureDiagnostic;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }
    const expected = `phase1.native-scenarios.cleanup-grant.${category}`;

    expect(diagnose(new Error(expected), 'phase1.stage.native-scenarios.failed')).toBe(expected);
  });

  test.each([
    'secure-store-unavailable',
    'keychain-failure',
    'cleanup-grant-rejected',
    'lock-process-unavailable',
    'lock-path-unavailable',
    'lock-file-unavailable',
    'lock-contended',
    'invalid-native-input',
    'timeout',
    'process',
    'proof',
    'unknown',
  ])('preserves cleanup-custody %s through schema-v2 stage wrapping', async (category) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2FailureDiagnostic;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }
    const expected = `phase1.native-scenarios.cleanup-custody.${category}`;

    expect(diagnose(new Error(expected), 'phase1.stage.native-scenarios.failed')).toBe(expected);
  });

  test.each([
    ['Verified environment does not match linux-x64.', 'environment'],
    ['Cave evidence record does not match the verified run.', 'cave-record'],
    ['Verified isolation metadata is incomplete.', 'isolation'],
    ['Observed Chat assertions are missing required results.', 'assertions'],
  ])(
    'classifies and preserves evidence build failure %s without exposing details',
    async (message, category) => {
      // @ts-expect-error The executable script intentionally has no declaration file.
      const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
        string,
        unknown
      >;
      const diagnose = producer.schemaV2FailureDiagnostic;
      expect(diagnose).toBeTypeOf('function');
      if (typeof diagnose !== 'function') {
        return;
      }

      const diagnostic = `phase1.stage.evidence-authority.build.${category}`;
      const cause = new Error(`${message} private protected-run detail`);
      expect(diagnose(cause, 'phase1.stage.evidence-authority.build.failed')).toBe(diagnostic);
      expect(publicPhase1FailureDiagnostic(new Error(diagnostic, { cause }))).toBe(diagnostic);
      expect(
        publicPhase1FailureDiagnostic(new Error(`${diagnostic}: private protected-run detail`)),
      ).toBeUndefined();
    },
  );

  test.each([
    ['pnpm version verification', 'pnpm'],
    ['Rust version verification', 'rust'],
    ['Tauri version verification', 'tauri'],
  ])('classifies %s command failures within toolchain verification', async (label, category) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2FailureDiagnostic;
    const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
      label: string,
      result: {
        code: number | null;
        signal: string | null;
        stdout: string;
        stderr: string;
        reason: string;
      },
    ) => Error;
    expect(diagnose).toBeTypeOf('function');
    expect(SchemaV2CommandExecutionError).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }
    const error = new SchemaV2CommandExecutionError(label, {
      code: 1,
      signal: null,
      stdout: '',
      stderr: '',
      reason: 'exit-nonzero',
    });

    expect(diagnose(error, 'phase1.stage.toolchain.failed')).toBe(
      `phase1.stage.toolchain.${category}`,
    );
  });

  test('classifies frozen toolchain metadata mismatch', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2FailureDiagnostic;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }

    expect(
      diagnose(
        new Error('Observed toolchain does not match the SDK frozen contract.'),
        'phase1.stage.toolchain.failed',
      ),
    ).toBe('phase1.stage.toolchain.metadata');
  });

  test.each([
    'phase1.stage.toolchain.pnpm',
    'phase1.stage.toolchain.rust',
    'phase1.stage.toolchain.tauri',
    'phase1.stage.toolchain.metadata',
  ])('preserves %s through schema-v2 and public failure wrappers', (diagnostic) => {
    const wrapped = schemaV2Producer.wrapInfrastructureFailure(new Error(diagnostic), {
      schemaVersion: 2,
    });

    expect(wrapped.message).toBe(diagnostic);
    expect(publicPhase1FailureDiagnostic(wrapped)).toBe(diagnostic);
  });

  test.each([
    'phase1.stage.evidence-authority.producer',
    'phase1.stage.evidence-authority.validator',
    'phase1.stage.evidence-authority.compatibility',
    'phase1.stage.evidence-authority.lock',
    'phase1.stage.evidence-authority.checkout',
    'phase1.stage.evidence-authority.artifacts',
    'phase1.stage.evidence-authority.identities',
  ])('publishes bounded %s diagnostics', (diagnostic) => {
    expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(diagnostic);
  });

  test('bounds each schema-v2 authority verification step independently', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    for (const diagnostic of [
      'phase1.stage.evidence-authority.producer',
      'phase1.stage.evidence-authority.validator',
      'phase1.stage.evidence-authority.compatibility',
      'phase1.stage.evidence-authority.lock',
      'phase1.stage.evidence-authority.checkout',
      'phase1.stage.evidence-authority.artifacts',
      'phase1.stage.evidence-authority.identities',
    ]) {
      expect(source).toMatch(
        new RegExp(
          `runSchemaV2(?:PreflightStage|StageAsync)\\(\\s*'${diagnostic.replaceAll('.', '\\.')}'`,
          'u',
        ),
      );
    }
  });

  test('retains the first schema-v2 infrastructure failure when a later stage also fails', () => {
    const source = readFileSync(
      resolve(projectRoot, 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );

    expect(source).toContain(
      [
        '  } catch (error) {',
        '    infrastructureFailure ??= schemaV2',
        '      ? new Error(schemaV2FailureDiagnostic(error, activeStage), { cause: error })',
        '      : error;',
        '    runSchemaV2FinalizationOperation(',
        "      'failure-assertions',",
        "      () => fillMissingAssertions(results, 'failed', 'phase1.assertion.failed'),",
        '      infrastructureFailure,',
        '    );',
      ].join('\n'),
    );
  });

  test('uses Chat native coven_health and never the Coven status CLI for identity proof', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '..', 'scripts', 'phase1-conformance.mjs'),
      'utf8',
    );

    expect(source).toContain("rpc.ok('coven_health'");
    expect(source).toContain("rpc.error('coven_health'");
    expect(source).not.toContain("['daemon', 'status'");
    expect(source).not.toContain('daemon authenticated status');
    expect(source).not.toContain('error instanceof Error ? error.message');
    expect(source).toContain('phase1-process-supervisor.mjs');
    expect(source).toContain('detached: !windowsSupervised');
    expect(source).toContain('trackChild(child)');
    expect(source).toContain('lockedCovenCheckoutRoot: roots.covenRoot');
    expect(source).toContain('cwd: covenCommand.cwd');
  });

  test.skipIf(process.platform === 'win32')(
    'resolves and runs the Coven daemon command from the explicit owned locked checkout',
    async () => {
      const root = resolve(
        process.cwd(),
        'test-results',
        'phase1-coven-command-root',
        randomUUID(),
      );
      const covenRoot = resolve(root, 'checkouts', 'coven');
      const marker = resolve(root, 'command.json');
      const tracked: import('node:child_process').ChildProcess[] = [];
      try {
        mkdirSync(covenRoot, { recursive: true });
        execFileSync('git', ['init', '--quiet'], { cwd: covenRoot });
        writeFileSync(
          resolve(covenRoot, 'daemon'),
          [
            "import{writeFileSync}from'node:fs';",
            'writeFileSync(process.env.MARKER,JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)}));',
          ].join(''),
        );
        execFileSync('git', ['add', 'daemon'], { cwd: covenRoot });
        execFileSync(
          'git',
          [
            '-c',
            'user.name=Phase1 Test',
            '-c',
            'user.email=phase1@example.invalid',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '--quiet',
            '-m',
            'fixture',
          ],
          { cwd: covenRoot },
        );
        const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: covenRoot,
          encoding: 'utf8',
        }).trim();
        expect(() =>
          resolveLockedCovenDaemonCommand(
            { rootPath: root },
            covenRoot,
            'f'.repeat(40),
            process.execPath,
          ),
        ).toThrow('Coven command root does not match the locked revision.');
        const command = resolveLockedCovenDaemonCommand(
          { rootPath: root },
          covenRoot,
          revision,
          process.execPath,
        );

        expect(command).toEqual({
          executable: realpathSync(process.execPath),
          args: ['daemon', 'serve'],
          cwd: covenRoot,
        });
        await runSupervisedCommandForTest(
          {
            rootPath: root,
            trackChild(child) {
              tracked.push(child);
            },
          },
          command.executable,
          command.args,
          {
            cwd: command.cwd,
            env: { ...process.env, MARKER: marker },
            timeoutMs: 5_000,
            outputLimitBytes: 4_096,
          },
        );
        expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({
          cwd: realpathSync(covenRoot),
          args: ['serve'],
        });
        expect(tracked).toHaveLength(1);
        expect(tracked[0]?.exitCode ?? tracked[0]?.signalCode).not.toBeNull();
      } finally {
        for (const child of tracked) {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
            await new Promise<void>((resolveClose) => child.once('close', () => resolveClose()));
          }
        }
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test('rejects missing and wrong explicit Coven checkout roots', () => {
    const root = resolve(process.cwd(), 'test-results', 'phase1-coven-command-root', randomUUID());
    const wrongRoot = resolve(root, 'checkouts', 'not-coven');
    try {
      mkdirSync(wrongRoot, { recursive: true });
      expect(() =>
        resolveLockedCovenDaemonCommand(
          { rootPath: root },
          undefined as never,
          '0'.repeat(40),
          process.execPath,
        ),
      ).toThrow('Locked Coven checkout root must be a non-empty path string.');
      expect(() =>
        resolveLockedCovenDaemonCommand(
          { rootPath: root },
          wrongRoot,
          '0'.repeat(40),
          process.execPath,
        ),
      ).toThrow('Coven command root is not the owned locked checkout.');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('rejects every cmd metacharacter and quotes valid spaced batch tokens canonically', () => {
    for (const token of ['&', '|', '<', '>', '(', ')', '^', '%', '!', '"', '\r', '\n', '\0']) {
      expect(() => quoteWindowsBatchCommand('C:\\safe\\tool.cmd', [`payload${token}`])).toThrow(
        'Windows batch invocation contains an unsafe token.',
      );
      expect(() => quoteWindowsBatchCommand(`C:\\safe\\tool${token}.cmd`, ['safe'])).toThrow(
        'Windows batch invocation contains an unsafe token.',
      );
    }
    expect(quoteWindowsBatchCommand('C:\\safe spaced\\tool.cmd', ['valid spaced arg'])).toBe(
      'call "C:\\safe spaced\\tool.cmd" "valid spaced arg"',
    );
  });

  test('normalizes Windows drive namespace paths without accepting network namespaces', () => {
    expect(normalizeWindowsRealPathForProcess('\\\\?\\C:\\safe path\\tool.cmd')).toBe(
      'C:\\safe path\\tool.cmd',
    );
    expect(normalizeWindowsRealPathForProcess('\\\\?\\UNC\\server\\share\\tool.cmd')).toBe(
      '\\\\?\\UNC\\server\\share\\tool.cmd',
    );
  });

  test('consumes frozen SDK artifacts instead of rebuilding release tarballs', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '..', 'scripts', 'phase1-conformance.mjs'),
      'utf8',
    );

    expect(source).not.toContain('packPublicPackages');
    expect(source).not.toContain('package-artifacts.mjs');
    expect(source).toContain('sdkArtifacts');
    expect(source).toContain('assertSdkCandidateProvenance');
    expect(source).toContain("'--ignore-workspace'");
  });

  test('runs locked producer and Chat adapter tests before emitting platform assertions', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '..', 'scripts', 'phase1-conformance.mjs'),
      'utf8',
    );

    expect(source).toContain("'Chat native adapter tests'");
    expect(source).toContain(`\`Coven producer client \${group} tests\``);
    expect(source).toContain("'--package', 'coven-client'");
    expect(source).toContain('createAssertionRecorder');
    expect(source).not.toContain('passingAssertions');
    expect(source).toContain('phase1.sdk-candidate.');
    expect(source).toContain('phase1.sdk-manifest.');
    expect(source).toContain('phase1.toolchain.rust.');
    expect(source).not.toContain('spawn(command, args');
    expect(source.match(/\bspawn\(/gu)).toHaveLength(2);
    expect(source).toContain('configuredWindowsSupervisorPath');
  });

  test('runs the shared-home Coven health integration suite serially', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '..', 'scripts', 'phase1-conformance.mjs'),
      'utf8',
    );

    expect(source).toMatch(
      /\[\s*'health',\s*\[\s*'test',\s*'--locked',\s*'--package',\s*'coven-client',\s*'--test',\s*'health',\s*'--',\s*'--test-threads=1',\s*\],\s*\]/u,
    );
  });

  test.skipIf(process.platform === 'win32')(
    'keeps locked Coven lifecycle sockets within the Darwin path limit',
    async () => {
      const source = readFileSync(
        resolve(import.meta.dirname, '..', 'scripts', 'phase1-conformance.mjs'),
        'utf8',
      );
      expect(source).toContain(
        "createProcessOwnedArtifactRoot({ prefix: 'p1run', shortPath: true })",
      );
      expect(source).toContain(
        "createProcessOwnedArtifactRoot({ prefix: 'p1boot', shortPath: true })",
      );

      const root = createProcessOwnedArtifactRoot({
        prefix: 'p1run',
        shortPath: true,
      });
      try {
        const socketPath = resolve(
          root.rootPath,
          'checkouts',
          'coven',
          'c',
          `r${'f'.repeat(32)}`,
          'coven.sock',
        );
        expect(Buffer.byteLength(socketPath)).toBeLessThan(104);
      } finally {
        await root.cleanup();
      }
    },
  );

  describe('SDK candidate and evidence authority', { concurrent: false }, () => {
    const lock = structuredClone(readPhase1ConformanceLock());
    let roots: { sdkRoot: string; sdkEvidenceRoot: string };
    beforeAll(() => {
      const root = mkdtempSync(resolve(tmpdir(), 'sdk-authority-'));
      roots = {
        sdkRoot: resolve(root, 'candidate'),
        sdkEvidenceRoot: resolve(root, 'evidence'),
      };
      const cleanup = () => rmSync(root, { recursive: true, force: true });
      const git = (cwd: string, args: string[]) =>
        execFileSync('git', args, {
          cwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      try {
        for (const path of Object.values(roots)) {
          mkdirSync(path);
          git(path, ['init', '--initial-branch=main']);
        }
        for (const [directory, name] of [
          ['core', '@opencoven/sdk-core'],
          ['cave', '@opencoven/cave-client'],
          ['coven', '@opencoven/coven-client'],
          ['sdk', '@opencoven/sdk'],
        ] as const) {
          const path = resolve(roots.sdkRoot, 'packages', directory);
          mkdirSync(path, { recursive: true });
          writeFileSync(
            resolve(path, 'package.json'),
            JSON.stringify({ name, version: lock.release.sdkManifest.version }),
          );
        }
        for (const key of ['assertionRegistry', 'schema', 'contract'] as const) {
          const entry = lock.evidence[key];
          const bytes = `fixture ${key}\n`;
          const path = resolve(roots.sdkEvidenceRoot, entry.path);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, bytes);
          entry.sha256 = createHash('sha256').update(bytes).digest('hex');
        }
        for (const path of Object.values(roots)) {
          git(path, ['add', '.']);
          git(path, [
            '-c',
            'user.name=OpenCoven test',
            '-c',
            'user.email=opencoven-test@example.com',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-m',
            'fixture authority',
          ]);
        }
        lock.sdk.revision = git(roots.sdkRoot, ['rev-parse', 'HEAD']);
        lock.evidence.revision = git(roots.sdkEvidenceRoot, ['rev-parse', 'HEAD']);
        return cleanup;
      } catch (error) {
        cleanup();
        throw error;
      }
    }, 30_000);

    test('accepts the locked SDK candidate and independent evidence', () => {
      expect(() => assertSdkCandidateProvenance(roots, lock)).not.toThrow();
    }, 30_000);

    test.each(['sdk', 'evidence'] as const)(
      'rejects a substituted %s revision',
      (key) => {
        const wrong = structuredClone(lock);
        wrong[key].revision = 'f'.repeat(40);
        expect(() => assertSdkCandidateProvenance(roots, wrong)).toThrow('identity does not match');
      },
      30_000,
    );

    test.each(['assertionRegistry', 'schema', 'contract'] as const)(
      'rejects a substituted %s digest',
      (key) => {
        const wrong = structuredClone(lock);
        wrong.evidence[key].sha256 = 'f'.repeat(64);
        expect(() => assertSdkCandidateProvenance(roots, wrong)).toThrow(
          'does not match the immutable conformance lock',
        );
      },
      30_000,
    );

    test.each(['candidate', 'evidence'])(
      'rejects a dirty SDK %s checkout',
      (name) => {
        const path =
          name === 'candidate'
            ? resolve(roots.sdkRoot, 'packages/core/package.json')
            : resolve(roots.sdkEvidenceRoot, lock.evidence.contract.path);
        const original = readFileSync(path);
        try {
          appendFileSync(path, '\n');
          expect(() => assertSdkCandidateProvenance(roots, lock)).toThrow('is dirty');
        } finally {
          writeFileSync(path, original);
        }
      },
      30_000,
    );
  });

  test('builds the conformance driver around production adapter bytes from the locked Chat commit', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '..', 'scripts', 'phase1-conformance.mjs'),
      'utf8',
    );

    expect(source).toContain('assertProductionAdapterAtRevision');
    expect(source).toContain('assertProductionChatAuthority');
    expect(source).toContain("assertCleanPhase1Checkout(roots.chatRoot, 'Production Chat')");
    expect(source).toContain('lock.chatAuthority.tree');
    expect(source).toContain("'src-tauri/src/coven.rs'");
    expect(source).toContain('assertPhase1ProducerAuthority(lock, harnessRoot)');
    expect(source).toContain("resolve(roots.chatHarnessRoot, 'src-tauri', 'Cargo.toml')");
    expect(source).not.toContain("resolve(projectRoot, 'src-tauri', 'Cargo.toml')");
  });

  test.skipIf(process.platform === 'win32')(
    'accepts the exact detached harness authority and rejects dirty executable or native delta bytes',
    () => {
      const lock = readPhase1ConformanceLock();
      const root = resolve(process.cwd(), 'test-results', 'phase1-harness-authority', randomUUID());
      const harnessRoot = resolve(root, 'harness');
      try {
        mkdirSync(root, { recursive: true });
        execFileSync('git', ['clone', '--quiet', '--no-checkout', projectRoot, harnessRoot]);
        execFileSync('git', ['checkout', '--quiet', '--detach', lock.harness.revision], {
          cwd: harnessRoot,
        });
        const verifiedEnvironment = {
          ...process.env,
          OPENCOVEN_PHASE1_VERIFIED_RUNNER: '1',
          OPENCOVEN_PHASE1_VERIFIED_RUNNER_ROOT: harnessRoot,
        };

        expect(() =>
          assertExecutingHarnessAuthority(lock, harnessRoot, verifiedEnvironment),
        ).not.toThrow();
        expect(assertPhase1ProducerAuthority).toBeTypeOf('function');
        expect(() => assertPhase1ProducerAuthority(lock, harnessRoot)).not.toThrow();
        expect(() => assertProductionAdapterAtRevision(harnessRoot, lock)).not.toThrow();

        const runner = resolve(harnessRoot, 'scripts', 'phase1-conformance.mjs');
        appendFileSync(runner, '\n// substituted\n');
        expect(() =>
          assertExecutingHarnessAuthority(lock, harnessRoot, verifiedEnvironment),
        ).toThrow('Executing Phase 1 harness module does not match its immutable authority.');
        expect(() => assertPhase1ProducerAuthority(lock, harnessRoot)).toThrow(
          'Executing Phase 1 harness module does not match its immutable authority.',
        );
        execFileSync('git', ['checkout', '--quiet', '--', 'scripts/phase1-conformance.mjs'], {
          cwd: harnessRoot,
        });

        const nativeEntrypoint = resolve(
          harnessRoot,
          'src-tauri',
          'src',
          'bin',
          'phase1-native-rpc.rs',
        );
        appendFileSync(nativeEntrypoint, '\n// substituted\n');
        expect(() => assertProductionAdapterAtRevision(harnessRoot, lock)).toThrow(
          'Chat conformance native delta does not match its immutable allowlist.',
        );
        expect(() => assertPhase1ProducerAuthority(lock, harnessRoot)).toThrow(
          'Chat conformance native delta does not match its immutable allowlist.',
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test('uses production keyring custody and a new RPC process for restart reuse', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '..', 'scripts', 'phase1-conformance.mjs'),
      'utf8',
    );

    expect(source).toContain(
      "OPENCOVEN_PHASE1_CONFORMANCE_NATIVE_PROVIDER_PRESET: 'production-keyring'",
    );
    const nativeScenario = source.slice(
      source.indexOf('async function runNativeScenarios'),
      source.indexOf('export function resolveLockedCovenDaemonCommand'),
    );
    expect(nativeScenario).toContain('...nativeAdapterTestEnvironment(environment)');
    expect(nativeScenario).toContain('OPENCOVEN_PHASE1_CONFORMANCE_CLEANUP_HOME: isolatedHome');
    expect(nativeScenario).not.toMatch(/^\s+HOME: isolatedHome,/mu);
    const emergencyCleanupBoundary = source.slice(
      source.indexOf('async function runEmergencyNativeCredentialCleanup'),
      source.indexOf('const cleanupCapabilityPattern'),
    );
    expect(emergencyCleanupBoundary).toContain('...nativeAdapterTestEnvironment(environment)');
    const nativeStages = [
      "activeNativeStage = 'restart'",
      "activeNativeStage = 'restart-rpc-start'",
      "activeNativeStage = 'restart-discovery'",
      "activeNativeStage = 'restart-health'",
      "activeNativeStage = 'restart-cleanup-adoption'",
      "activeNativeStage = 'restart-status'",
      "activeNativeStage = 'restart-handoff-close'",
      "activeNativeStage = 'restart-launch'",
      "activeNativeStage = 'restart-rediscovery'",
      "activeNativeStage = 'restart-restarted-health'",
      "activeNativeStage = 'restart-restarted-status'",
      "activeNativeStage = 'restart-result'",
      "activeNativeStage = 'reads'",
      "activeNativeStage = 'reconciliation'",
      "activeNativeStage = 'revocation'",
      "activeNativeStage = 'revocation-delete'",
      "activeNativeStage = 'revocation-initial-status'",
      "activeNativeStage = 'revocation-rediscovery'",
      "activeNativeStage = 'revocation-health'",
      "activeNativeStage = 'revocation-status'",
      'activeNativeStage = `revocation-repair-$' + '{stage}`',
      "activeNativeStage = 'revocation-result'",
      "activeNativeStage = 'credential-cleanup'",
      "activeNativeStage = 'credential-cleanup-discovery'",
      "activeNativeStage = 'credential-cleanup-health'",
      "activeNativeStage = 'credential-cleanup-identity'",
      "activeNativeStage = 'credential-cleanup-forget'",
      "activeNativeStage = 'credential-cleanup-status'",
      "activeNativeStage = 'credential-cleanup-result'",
    ].map((stage) => nativeScenario.indexOf(stage));
    expect(nativeStages.every((stage) => stage >= 0)).toBe(true);
    expect(nativeStages).toEqual([...nativeStages].sort((left, right) => left - right));
    expect(source).toContain("'security', ['default-keychain', '-d', 'user']");
    expect(source).toContain('cave-client-v1:');
    expect(source).toContain("await rpc.ok('cave_forget_credential'");
    expect(source).toContain('credentialMayExist');
    expect(source).toContain("'conformance_delete_native_credential'");
    expect(source).toContain("'conformance_prepare_native_cleanup'");
    expect(source).toContain("'conformance_cancel_prepared_native_cleanup'");
    expect(source).toContain('runEmergencyNativeCredentialCleanup');
    const reservedBoundary = source.slice(
      source.indexOf('export async function runReservedNativePairing'),
      source.indexOf('async function runNativeScenarios'),
    );
    expect(reservedBoundary.indexOf('await establishNativeCleanupReservation')).toBeLessThan(
      reservedBoundary.indexOf("rpc.ok('cave_credential_status'"),
    );
    expect(reservedBoundary.indexOf("rpc.ok('cave_credential_status'")).toBeLessThan(
      reservedBoundary.indexOf('onCredentialMayExist()'),
    );
    expect(reservedBoundary.indexOf('onCredentialMayExist()')).toBeLessThan(
      reservedBoundary.indexOf('await pairNative('),
    );
    expect(source.indexOf('replacementRpc = await startNativeRpc')).toBeLessThan(
      source.indexOf('await previousRpc.close()'),
    );
    expect(source.indexOf('await adoptNativeCleanupReservation')).toBeLessThan(
      source.indexOf('await previousRpc.close()'),
    );
    const predecessorCloseIndex = nativeScenario.indexOf('await previousRpc.close()');
    const restartLaunchIndex = nativeScenario.indexOf(
      "await rpc.ok('cave_launch')",
      predecessorCloseIndex,
    );
    const closedPredecessorBoundary = nativeScenario.slice(
      predecessorCloseIndex,
      restartLaunchIndex,
    );
    expect(closedPredecessorBoundary).not.toContain("rpc.ok('cave_credential_status'");
    expect(source).not.toContain("await rpc.ok('conformance_reset_native_state')");
    expect(source).not.toContain('phase1-native-credential-store-not-addressed');
    expect(source).not.toContain('OPENCOVEN_PHASE1_NATIVE_CREDENTIAL_STORE_ISOLATED');
  });

  test.each(['command-failure', 'malformed-response', 'response-lost'] as const)(
    'reservation %s blocks the actual pairing and credential orchestration boundary',
    async (failureMode) => {
      let markerPresent = false;
      const rpcCalls: string[] = [];
      const approvals: string[] = [];
      const credentialMayExistTransitions: boolean[] = [];
      const pairingStages: string[] = [];
      let subsequentLifecycleCalls = 0;
      const rpc = {
        async request(command: string) {
          rpcCalls.push(command);
          expect(command).toBe('conformance_prepare_native_cleanup');
          if (failureMode === 'command-failure') {
            return { ok: false, error: { code: 'keychain_failure', retryable: false } };
          }
          markerPresent = true;
          if (failureMode === 'response-lost') {
            throw new Error('response lost');
          }
          return {
            ok: true,
            result: {
              reservationHandle: '00000000-0000-4000-8000-000000000001',
            },
          };
        },
        async ok(command: string) {
          rpcCalls.push(command);
          expect(command).toBe('conformance_cancel_prepared_native_cleanup');
          markerPresent = false;
          return { status: 'missing' };
        },
        operation() {
          throw new Error('pairing operation must remain unreachable');
        },
      };

      await expect(
        runNativeScenarioOrchestrator({
          runPairing: () =>
            runReservedNativePairing({
              rpc,
              handle: 'native-handle',
              origin: 'http://127.0.0.1:4310',
              adminToken: 'redacted-test-token',
              installationId: 'phase1-installation-test',
              approvePairing: async () => {
                approvals.push('approve');
              },
              onCredentialMayExist: () => {
                credentialMayExistTransitions.push(true);
              },
              onStage: (stage) => {
                pairingStages.push(stage);
              },
            }),
          runLifecycle: async () => {
            subsequentLifecycleCalls += 1;
          },
        }),
      ).rejects.toThrow('Native cleanup reservation could not be established.');
      expect(rpcCalls).toEqual([
        'conformance_prepare_native_cleanup',
        'conformance_cancel_prepared_native_cleanup',
      ]);
      expect(
        rpcCalls.filter((command) =>
          [
            'cave_credential_status',
            'cave_pairing_create',
            'cave_pairing_poll',
            'cave_pairing_exchange',
            'cave_forget_credential',
          ].includes(command),
        ),
      ).toEqual([]);
      expect(approvals).toEqual([]);
      expect(credentialMayExistTransitions).toEqual([]);
      expect(pairingStages).toEqual(
        failureMode === 'command-failure'
          ? ['reservation-request', 'reservation-keychain']
          : failureMode === 'malformed-response'
            ? ['reservation-request', 'reservation-response']
            : ['reservation-request'],
      );
      expect(subsequentLifecycleCalls).toBe(0);
      expect(markerPresent).toBe(false);
    },
  );

  test('validates cleanup ownership adoption and rejects stale owner acknowledgements', async () => {
    const reservation = {
      reservationHandle: '00000000-0000-4000-8000-000000000001',
      capability: '00000000-0000-4000-8000-000000000002',
      ownerToken: '00000000-0000-4000-8000-000000000003',
    };
    await expect(
      adoptNativeCleanupReservation(
        {
          request: async (command, args) => {
            const values = args as { successorOwnerToken: string };
            return command === 'conformance_begin_adopt_native_cleanup'
              ? {
                  ok: true,
                  result: { ...reservation, ownerToken: values.successorOwnerToken },
                }
              : {
                  ok: true,
                  result: { status: 'committed', ownerToken: values.successorOwnerToken },
                };
          },
          ok: async () => ({ status: 'aborted' }),
        },
        createCleanupAdoptionRecovery(reservation),
      ),
    ).resolves.toMatchObject({
      reservationHandle: reservation.reservationHandle,
      capability: reservation.capability,
      ownerToken: expect.not.stringMatching(reservation.ownerToken),
    });
    await expect(
      adoptNativeCleanupReservation(
        {
          request: async () => ({ ok: true, result: reservation }),
          ok: async () => ({ status: 'aborted' }),
        },
        createCleanupAdoptionRecovery(reservation),
      ),
    ).rejects.toThrow('Native cleanup reservation adoption was invalid.');
  });

  test('recovers an idempotent adoption commit after its first response is lost', async () => {
    const reservation = {
      reservationHandle: '00000000-0000-4000-8000-000000000001',
      capability: '00000000-0000-4000-8000-000000000002',
      ownerToken: '00000000-0000-4000-8000-000000000003',
    };
    let commitAttempts = 0;
    let successorOwnerToken = '';
    const adopted = await adoptNativeCleanupReservation(
      {
        request: async (command, args) => {
          const values = args as { successorOwnerToken: string };
          successorOwnerToken = values.successorOwnerToken;
          if (command === 'conformance_begin_adopt_native_cleanup') {
            return {
              ok: true,
              result: { ...reservation, ownerToken: successorOwnerToken },
            };
          }
          commitAttempts += 1;
          if (commitAttempts === 1) throw new Error('commit response lost');
          return {
            ok: true,
            result: { status: 'committed', ownerToken: successorOwnerToken },
          };
        },
        ok: async () => ({ status: 'aborted' }),
      },
      createCleanupAdoptionRecovery(reservation),
    );

    expect(commitAttempts).toBe(2);
    expect(adopted.ownerToken).toBe(successorOwnerToken);
  });

  test('aborts a pending adoption when the begin response is lost', async () => {
    const reservation = {
      reservationHandle: '00000000-0000-4000-8000-000000000001',
      capability: '00000000-0000-4000-8000-000000000002',
      ownerToken: '00000000-0000-4000-8000-000000000003',
    };
    const calls: string[] = [];
    await expect(
      adoptNativeCleanupReservation(
        {
          request: async (command) => {
            calls.push(command);
            throw new Error('begin response lost');
          },
          ok: async (command) => {
            calls.push(command);
            return { status: 'aborted' };
          },
        },
        createCleanupAdoptionRecovery(reservation),
      ),
    ).rejects.toThrow('Native cleanup reservation adoption was invalid.');
    expect(calls).toEqual([
      'conformance_begin_adopt_native_cleanup',
      'conformance_abort_adopt_native_cleanup',
    ]);
  });

  test('retains successor recovery material and deletes after an ambiguous applied commit', async () => {
    const recovery = createCleanupAdoptionRecovery({
      reservationHandle: '00000000-0000-4000-8000-000000000001',
      capability: '00000000-0000-4000-8000-000000000002',
      ownerToken: '00000000-0000-4000-8000-000000000003',
    });
    const freshCalls: string[] = [];
    await expect(
      adoptNativeCleanupReservation(
        {
          request: async (command, args) => {
            const values = args as { successorOwnerToken: string };
            if (command === 'conformance_begin_adopt_native_cleanup') {
              return {
                ok: true,
                result: { ...recovery.successor, ownerToken: values.successorOwnerToken },
              };
            }
            throw new Error('commit response lost');
          },
          ok: async () => ({ status: 'aborted' }),
        },
        recovery,
        async () => ({
          request: async (command: string, args: unknown) => {
            freshCalls.push(command);
            const values = args as { successorOwnerToken: string };
            return {
              ok: true,
              result: { status: 'committed', ownerToken: values.successorOwnerToken },
            };
          },
          ok: async (command: string) => {
            freshCalls.push(command);
            return { status: 'missing' };
          },
          close: async () => undefined,
        }),
      ),
    ).rejects.toThrow('Native cleanup reservation commit could not be confirmed.');
    expect(recovery.deleted).toBe(true);
    expect(freshCalls).toEqual([
      'conformance_commit_adopt_native_cleanup',
      'conformance_delete_native_credential',
    ]);
  });

  test('parses only the complete all-scenario command line', () => {
    expect(
      parseArgs([
        '--lock',
        './phase1-conformance.lock.json',
        '--scenario',
        'all',
        '--retain-sanitized-report',
        './test-results/phase1-conformance/report.json',
      ]),
    ).toMatchObject({
      scenario: 'all',
      lockPath: expect.stringContaining('phase1-conformance.lock.json'),
      retainSanitizedReport: expect.stringContaining('report.json'),
      sdkEvidenceSourceRoot: expect.stringContaining('sdk'),
    });
    expect(() => parseArgs(['--scenario', 'pairing-only'])).toThrow(
      /only --scenario all is supported/,
    );
    expect(() => parseArgs(['--unknown'])).toThrow(/unknown option/);
  });

  test('parses the protected schema-v2 platform invocation without legacy output flags', () => {
    const platform = process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64';
    const fixture = createSupervisorArtifactFixture(platform);
    const currentUid = process.getuid?.() ?? 1977;
    const brokerUid = currentUid === 1 ? 2 : currentUid - 1;
    const environment = {
      ...process.env,
      OPENCOVEN_UNIX_PRODUCER_REQUIRED: '1',
      OPENCOVEN_UNIX_PRODUCER_PLATFORM: platform,
      OPENCOVEN_UNIX_PRODUCER_UID: String(currentUid),
      OPENCOVEN_UNIX_PRODUCER_NAME: 'ocv0123456789abcdef',
      OPENCOVEN_UNIX_BROKER_UID: String(brokerUid),
      OPENCOVEN_UNIX_CONTAINMENT: process.platform === 'darwin' ? 'macos-uid' : 'linux-cgroup-v2',
      OPENCOVEN_UNIX_CGROUP_PATH:
        process.platform === 'darwin' ? undefined : '/opencoven-chat-0123456789abcdef',
      OPENCOVEN_UNIX_WORKSPACE: fixture.workspace,
      OPENCOVEN_UNIX_ARTIFACT_DIRECTORY: fixture.artifactDirectory,
      OPENCOVEN_UNIX_SOURCE_RECORD: fixture.sourceRecord,
      OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: fixture.nativeLockRoot,
    };
    const runtime = {
      environment,
      platform: process.platform,
      architecture: process.arch,
      currentUid,
      cgroupMembership:
        process.platform === 'darwin' ? '' : '0::/opencoven-chat-0123456789abcdef\n',
    };
    try {
      expect(
        parseArgs(
          [
            '--validator-revision',
            'd'.repeat(40),
            '--platform',
            platform,
            '--output',
            fixture.sourceRecord,
          ],
          runtime,
        ),
      ).toMatchObject({
        platform,
        validatorRevision: 'd'.repeat(40),
        outputPath: fixture.sourceRecord,
      });
      expect(() =>
        parseArgs(['--validator-revision', 'd'.repeat(40), '--platform', 'linux-x64'], runtime),
      ).toThrow(/requires --output/u);
      expect(() =>
        parseArgs(['--platform', 'linux-x64', '--output', fixture.sourceRecord], runtime),
      ).toThrow(/requires --validator-revision/u);
      expect(() =>
        parseArgs(
          [
            '--validator-revision',
            'D'.repeat(40),
            '--platform',
            platform,
            '--output',
            fixture.sourceRecord,
          ],
          runtime,
        ),
      ).toThrow(/lowercase immutable 40-character commit SHA/u);
      expect(() =>
        parseArgs(
          [
            '--platform',
            platform,
            '--validator-revision',
            'd'.repeat(40),
            '--output',
            resolve(fixture.artifactDirectory, 'client-v1-conformance-other.json'),
          ],
          runtime,
        ),
      ).toThrow('phase1.stage.invocation.unix-output-binding');
      expect(() =>
        parseArgs(
          [
            '--platform',
            platform,
            '--validator-revision',
            'd'.repeat(40),
            '--output',
            fixture.sourceRecord,
            '--retain-sanitized-report',
            './legacy.json',
          ],
          runtime,
        ),
      ).toThrow(/cannot combine/u);
      expect(() =>
        parseArgs(['--validator-revision', 'd'.repeat(40), '--scenario', 'all'], runtime),
      ).toThrow(/only valid with schema-v2/u);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('binds schema output to the supervisor path while retaining the supplied Chat source', () => {
    const platform = process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64';
    const fixture = createSupervisorArtifactFixture(platform);
    const currentUid = process.getuid?.() ?? 1977;
    const brokerUid = currentUid === 1 ? 2 : currentUid - 1;
    const chatSourceRoot = resolve(fixture.root, 'workflow-chat-source');
    mkdirSync(chatSourceRoot, { mode: 0o555 });
    const environment = {
      ...process.env,
      OPENCOVEN_UNIX_PRODUCER_REQUIRED: '1',
      OPENCOVEN_UNIX_PRODUCER_PLATFORM: platform,
      OPENCOVEN_UNIX_PRODUCER_UID: String(currentUid),
      OPENCOVEN_UNIX_PRODUCER_NAME: 'ocv0123456789abcdef',
      OPENCOVEN_UNIX_BROKER_UID: String(brokerUid),
      OPENCOVEN_UNIX_CONTAINMENT: process.platform === 'darwin' ? 'macos-uid' : 'linux-cgroup-v2',
      OPENCOVEN_UNIX_CGROUP_PATH:
        process.platform === 'darwin' ? undefined : '/opencoven-chat-0123456789abcdef',
      OPENCOVEN_UNIX_WORKSPACE: fixture.workspace,
      OPENCOVEN_UNIX_ARTIFACT_DIRECTORY: fixture.artifactDirectory,
      OPENCOVEN_UNIX_SOURCE_RECORD: fixture.sourceRecord,
      OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: fixture.nativeLockRoot,
    };
    try {
      const parsed = parseArgs(
        [
          '--chat-root',
          chatSourceRoot,
          '--validator-revision',
          'd'.repeat(40),
          '--platform',
          platform,
          '--output',
          fixture.sourceRecord,
        ],
        {
          environment,
          platform: process.platform,
          architecture: process.arch,
          currentUid,
          cgroupMembership:
            process.platform === 'darwin' ? '' : '0::/opencoven-chat-0123456789abcdef\n',
        },
      );
      expect(parsed.chatSourceRoot).toBe(chatSourceRoot);
      expect(parsed.outputPath).toBe(fixture.sourceRecord);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('rejects Node preload and loader runtime injection indicators', () => {
    for (const argument of [
      '-r',
      '-rmodule.cjs',
      '--require',
      '--require=module.cjs',
      '--import',
      '--import=module.mjs',
      '--loader',
      '--loader=x',
      '--experimental-loader',
      '--experimental-loader=x',
      '--experimental-policy=policy.json',
      '--policy-integrity=sha256-test',
      '--conditions=custom',
      '-C=custom',
    ]) {
      expect(() => assertNoNodeRuntimeInjection({}, [argument])).toThrow(
        'Node runtime injection is forbidden for Phase 1 conformance.',
      );
    }
    expect(() =>
      assertNoNodeRuntimeInjection({ NODE_OPTIONS: '--require module.cjs' }, []),
    ).toThrow('Node runtime injection is forbidden for Phase 1 conformance.');
  });

  test('emits fixed public diagnostics for entrypoint preflight failures', () => {
    const harness = resolve(projectRoot, 'scripts', 'phase1-conformance.mjs');
    const baseEnvironment = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
    };
    const runtimeInjection = spawnSync(process.execPath, [harness], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...baseEnvironment,
        NODE_OPTIONS: '--no-warnings',
      },
    });
    expect(runtimeInjection.status).toBe(1);
    expect(runtimeInjection.stderr).toContain('phase1.stage.runtime-integrity.failed');
    expect(runtimeInjection.stderr).not.toContain('Node runtime injection is forbidden');

    const invalidInvocation = spawnSync(process.execPath, [harness, '--invalid-option'], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: baseEnvironment,
    });
    expect(invalidInvocation.status).toBe(1);
    expect(invalidInvocation.stderr).toContain('phase1.stage.invocation.failed');
    expect(invalidInvocation.stderr).not.toContain('--invalid-option');
  });

  test.skipIf(process.platform === 'win32')(
    'trusted outer launcher strips preload injection before Node starts',
    () => {
      const root = resolve(
        process.cwd(),
        'test-results',
        'phase1-launcher-injection',
        randomUUID(),
      );
      const marker = resolve(root, 'preload.marker');
      const preload = resolve(root, 'preload.cjs');
      const missingSdk = resolve(root, 'missing-sdk');
      const launcher = resolve(projectRoot, 'scripts', 'phase1-conformance-launcher.sh');
      const runner = resolve(projectRoot, 'scripts', 'phase1-conformance.mjs');
      try {
        mkdirSync(root, { recursive: true });
        writeFileSync(
          preload,
          `require('node:fs').writeFileSync(${JSON.stringify(marker)},'loaded',{flag:'a'});`,
        );
        for (const nodeOptions of [`-r ${preload}`, `-r${preload}`]) {
          expect(() =>
            execFileSync('/bin/sh', [launcher, process.execPath, '--sdk-root', missingSdk], {
              cwd: projectRoot,
              env: { ...process.env, NODE_OPTIONS: nodeOptions },
              stdio: 'ignore',
              timeout: 30_000,
            }),
          ).toThrow();
          expect(existsSync(marker)).toBe(false);
        }

        expect(() =>
          execFileSync(process.execPath, ['-r', preload, runner, '--sdk-root', missingSdk], {
            cwd: projectRoot,
            env: process.env,
            stdio: 'ignore',
            timeout: 30_000,
          }),
        ).toThrow();
        expect(existsSync(marker)).toBe(true);
        expect(existsSync(resolve(root, 'report.json'))).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    70_000,
  );

  test.skipIf(skipWithoutPinnedToolchain)(
    'observes the exact Node, pnpm, and Rust release toolchain',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'phase1-pnpm-version-'));
      const command = resolve(root, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');
      const originalPath = process.env.PATH;
      try {
        writeFileSync(
          command,
          process.platform === 'win32'
            ? '@echo off\r\necho 10.34.0\r\n'
            : '#!/bin/sh\nprintf "10.34.0\\n"\n',
        );
        if (process.platform !== 'win32') {
          chmodSync(command, 0o700);
        }
        process.env.PATH = `${root}${delimiter}${originalPath ?? ''}`;
        expect(observeReleaseToolVersions()).toEqual({
          nodeVersion: 'v24.18.1',
          packageManagerVersion: 'pnpm@10.34.0',
          rustVersion: '1.95.0',
        });
      } finally {
        if (originalPath === undefined) {
          delete process.env.PATH;
        } else {
          process.env.PATH = originalPath;
        }
        rmSync(root, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test('rejects missing or digest-mismatched frozen Windows supervisors', () => {
    const root = mkdtempSync(join(tmpdir(), 'phase1-supervisor-preflight-'));
    const path = resolve(root, 'phase1-process-supervisor.exe');
    try {
      expect(() =>
        validateSupervisorArtifactFile(path, { size: 4, sha256: '0'.repeat(64) }),
      ).toThrow();
      writeFileSync(path, 'tool');
      expect(() =>
        validateSupervisorArtifactFile(path, { size: 4, sha256: '0'.repeat(64) }),
      ).toThrow(/immutable lock/);
      const sha256 = createHash('sha256').update('tool').digest('hex');
      expect(validateSupervisorArtifactFile(path, { size: 4, sha256 })).toBe(realpathSync(path));
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  test('parses Cave assertion output without retaining diagnostic prose', () => {
    const parsed = parseCaveConformanceOutput(
      [
        'client-v1-conformance: phase B on http://127.0.0.1:54321',
        'ok pairing.poll-pending — private detail omitted by the caller',
        'ok pairing.admin-approve',
        'FAIL pairing.exchange — response included sensitive prose',
        'skip reads.messages-canonical-conversation-id — platform condition',
      ].join('\n'),
    );

    expect(parsed.get('pairing.poll-pending')).toBe('passed');
    expect(parsed.get('pairing.admin-approve')).toBe('passed');
    expect(parsed.get('pairing.exchange')).toBe('failed');
    expect(parsed.get('reads.messages-canonical-conversation-id')).toBe('skipped');
    expect([...parsed.keys()].join(' ')).not.toContain('private detail');
  });

  test('extracts only successful Rust test names for assertion proof binding', () => {
    const passed = parsePassedRustTests(
      [
        'test discovery::tests::owner_only_pipe_validation ... ok',
        'test health_failure ... FAILED',
        'test connected_peer_uid_must_match ... ok',
      ].join('\n'),
    );

    expect([...passed]).toEqual([
      'discovery::tests::owner_only_pipe_validation',
      'connected_peer_uid_must_match',
    ]);
  });

  test('accepts pairing denial as a successful status envelope', () => {
    expect(assertPairingStatus({ status: 'denied' }, 'denied')).toEqual({ status: 'denied' });
    expect(() => assertPairingStatus({ status: 'pending' }, 'denied')).toThrow(
      /pairing status was pending instead of denied/,
    );
  });

  test('observes a native RPC child that closes synchronously during shutdown', async () => {
    const client = new NativeRpcClient(new SynchronousCloseChild());

    const outcome = await Promise.race([
      client.close().then(() => 'closed'),
      new Promise<'timed-out'>((resolveTimeout) =>
        setTimeout(() => resolveTimeout('timed-out'), 50),
      ),
    ]);

    expect(outcome).toBe('closed');
  });

  test('rejects a native RPC child that exits unsuccessfully during shutdown', async () => {
    const client = new NativeRpcClient(new SynchronousNonZeroCloseChild());

    await expect(client.close()).rejects.toThrow(/exit code 7/);
  });

  test('accepts the owned supervisor group kill after a successful shutdown response', async () => {
    const client = new NativeRpcClient(new SynchronousSupervisorCloseChild(), {
      supervised: true,
    });

    await expect(client.close()).resolves.toBeUndefined();
  });

  test.each([
    ['nonzero', Promise.resolve({ code: 1, signal: null, reason: 'exit' })],
    ['panic', Promise.resolve({ code: null, signal: 'SIGABRT', reason: 'exit' })],
    ['missing', undefined],
    ['malformed', Promise.resolve('malformed status')],
  ] as const)('rejects %s long-lived supervisor status', async (_kind, status) => {
    const child = new SynchronousSupervisorCloseChild() as SynchronousSupervisorCloseChild & {
      __phase1SupervisorStatus?: Promise<unknown>;
    };
    Object.defineProperty(child, '__phase1SupervisorStatus', {
      value: status,
      configurable: true,
    });

    const client = new NativeRpcClient(child, { supervised: true });

    await expect(client.close()).rejects.toThrow();
  });

  test('rejects missing malformed and duplicate private supervisor frames', () => {
    for (const frame of [
      '',
      '{}\n',
      '{"code":0,"signal":null,"reason":"exit"}\n{"code":0,"signal":null,"reason":"exit"}\n',
      '{"code":0,"signal":null,"reason":"forged"}\n',
      '{"code":0,"signal":"SIGTERM","reason":"exit"}\n',
    ]) {
      expect(() => parseSupervisorStatusFrame(frame)).toThrow(
        'supervisor status frame was not canonical',
      );
    }
  });

  test.skipIf(process.platform === 'win32')(
    'retains authenticated nonzero and panic status for long-lived owned targets',
    async () => {
      const exit = (await runOwnedProcessStatusForTest(
        process.execPath,
        ['-e', 'process.exit(1)'],
        {
          cwd: projectRoot,
          env: process.env,
        },
      )) as { status: { code: number | null; signal: string | null; reason: string } };
      expect(exit.status).toEqual({ code: 1, signal: null, reason: 'exit' });

      const panic = (await runOwnedProcessStatusForTest(
        process.execPath,
        ['-e', 'process.abort()'],
        {
          cwd: projectRoot,
          env: process.env,
        },
      )) as { status: { code: number | null; signal: string | null; reason: string } };
      expect(panic.status.reason).toBe('exit');
      expect(panic.status.code).toBeNull();
      expect(panic.status.signal).toMatch(/SIGABRT|SIGTRAP/u);
    },
  );

  test('rejects a native RPC child that crashed before shutdown began', async () => {
    const child = new SynchronousCloseChild();
    child.exitCode = 7;
    const client = new NativeRpcClient(child);

    await expect(client.close()).rejects.toThrow(/exit code 7/);
  });

  test('bounds native RPC shutdown when the child never closes', async () => {
    const client = new NativeRpcClient(new NeverCloseChild(), { shutdownTimeoutMs: 10 });

    await expect(client.close()).rejects.toThrow(/shutdown timed out/);
  });

  test.each(['packaged', 'producer'])(
    'bounds %s launch RPC responses independently',
    async (kind) => {
      // @ts-expect-error The executable script intentionally has no declaration file.
      const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
      const Client = kind === 'producer' ? producer.NativeRpcClient : NativeRpcClient;
      vi.useFakeTimers();
      try {
        const child = new DelayedResponseChild();
        child.stdin.write = (line: string) => {
          const request = JSON.parse(line) as { id: string; command: string };
          if (request.command !== 'cave_launch') return true;
          setTimeout(() => {
            child.stdout.write(`${JSON.stringify({ id: request.id, ok: true, result: {} })}\n`);
          }, 20_000);
          return true;
        };
        const client = new Client(child);
        const normal = expect(client.request('app_installation_id')).rejects.toThrow(
          'native RPC timed out for app_installation_id',
        );
        const launch = Promise.allSettled([client.request('cave_launch')]);
        await vi.advanceTimersByTimeAsync(10_000);
        await normal;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await launch).toMatchObject([{ status: 'fulfilled', value: { ok: true } }]);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  test.each(['packaged', 'producer'])('preserves delayed %s native launch errors', async (kind) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const Client = kind === 'producer' ? producer.NativeRpcClient : NativeRpcClient;
    vi.useFakeTimers();
    try {
      const child = new DelayedResponseChild();
      child.stdin.write = (line: string) => {
        const request = JSON.parse(line) as { id: string };
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ id: request.id, ok: false, error: { code: 'service_unavailable' } })}\n`,
          );
        }, 30_000);
        return true;
      };
      const response = Promise.allSettled([new Client(child).request('cave_launch')]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await response).toMatchObject([
        {
          status: 'fulfilled',
          value: {
            ok: false,
            error: { code: 'service_unavailable' },
          },
        },
      ]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test.each(['packaged', 'producer'])(
    'expires unanswered %s launch after native deadline plus transport allowance',
    async (kind) => {
      // @ts-expect-error The executable script intentionally has no declaration file.
      const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
      const Client = kind === 'producer' ? producer.NativeRpcClient : NativeRpcClient;
      const module =
        kind === 'producer'
          ? producer
          : ((await import('../scripts/phase1-conformance.mjs')) as Record<string, unknown>);
      expect(module.caveLaunchRpcTimeoutForPlatform).toBeTypeOf('function');
      const timeoutForPlatform = module.caveLaunchRpcTimeoutForPlatform as (
        platform: NodeJS.Platform,
      ) => number;
      expect(timeoutForPlatform('win32')).toBe(40_000);
      expect(timeoutForPlatform('linux')).toBe(40_000);
      const timeoutMs = timeoutForPlatform(process.platform);
      vi.useFakeTimers();
      try {
        const child = new DelayedResponseChild();
        child.stdin.write = () => true;
        let settled = false;
        const response = new Client(child).request('cave_launch').finally(() => {
          settled = true;
        });
        const failure = expect(response).rejects.toThrow('native RPC timed out for cave_launch');
        await vi.advanceTimersByTimeAsync(timeoutMs - 1);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await failure;
        expect(settled).toBe(true);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  test('rejects pending RPC requests when child stdin closes without an unhandled stream error', async () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stdin: EventEmitter & { write(value: string, callback?: (error?: Error) => void): boolean };
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
    };
    child.stdout = new PassThrough();
    child.stdin = Object.assign(new EventEmitter(), {
      write(_value: string, callback?: (error?: Error) => void) {
        const error = new Error('broken pipe');
        callback?.(error);
        child.stdin.emit('error', error);
        return false;
      },
    });
    child.exitCode = null;
    child.signalCode = null;
    const rpc = new NativeRpcClient(child);

    await expect(rpc.request('app_installation_id')).rejects.toThrow('native RPC transport closed');
  });

  test('closes the fixture daemon when native scenario setup fails', async () => {
    let closed = false;
    const fixtureDaemon = {
      close: async () => {
        closed = true;
      },
    };

    await expect(
      withFixtureDaemon(fixtureDaemon, async () => {
        throw new Error('native setup failed');
      }),
    ).rejects.toThrow(/native setup failed/);
    expect(closed).toBe(true);
  });

  test('preserves a failed Cave subprocess as an infrastructure failure', () => {
    const results = new Map();
    const failure = new CommandExecutionError('Cave Client v1 conformance', {
      stdout: ['ok pairing.ttl-poll-expired', 'ok pairing.ttl-exchange-expired'].join('\n'),
    });

    expect(recordCaveMatrixFailure(results, failure)).toBe(failure);
    expect(results.get('phase1.pairing.expiry')).toMatchObject({ status: 'failed' });
  });

  test('classifies subprocess failures without exposing captured output', () => {
    const timeout = new CommandExecutionError('Chat native RPC package', {
      reason: 'timeout',
      stderr: 'private compiler output',
    });

    expect(timeout.message).toBe('Chat native RPC package failed (timeout).');
    expect(timeout.message).not.toContain('private compiler output');
  });

  test('extracts only one allowlisted verified-runner diagnostic from captured stderr', () => {
    expect(
      extractVerifiedRunnerDiagnostic(
        [
          'private compiler output',
          'phase1-conformance: phase1.coven-identity.socket-mode',
          'private operator path',
        ].join('\n'),
      ),
    ).toBe('phase1.coven-identity.socket-mode');
    expect(
      extractVerifiedRunnerDiagnostic('phase1-conformance: private operator path'),
    ).toBeUndefined();
    expect(
      extractVerifiedRunnerDiagnostic(
        [
          'phase1-conformance: phase1.coven-identity.socket-mode',
          'phase1-conformance: phase1.stage.isolation.failed',
        ].join('\n'),
      ),
    ).toBeUndefined();
  });

  test('classifies the failed Cave release build phase without exposing output', () => {
    const failure = new CommandExecutionError('private command', {
      code: 1,
      stdout: [
        '> coven-cave@0.3.11 prebuild /private/coven-cave',
        '> coven-cave@0.3.11 build /private/coven-cave',
        'Creating an optimized production build',
        '> coven-cave@0.3.11 build:server /private/coven-cave',
        '> coven-cave@0.3.11 postbuild /private/coven-cave',
        'private budget details',
      ].join('\n'),
      stderr: 'private stderr',
    });

    const diagnostic = classifyPackagingCommandFailure('phase1.packaging.cave-build', failure);
    expect(diagnostic).toBe('phase1.packaging.cave-build.phase.postbuild');
    expect(diagnostic).not.toContain('private');

    const resourceFailure = new CommandExecutionError('private command', {
      code: 1,
      stdout: 'Creating an optimized production build\nuncaughtException: spawn EAGAIN',
      stderr: 'private stderr',
    });
    expect(classifyPackagingCommandFailure('phase1.packaging.cave-build', resourceFailure)).toBe(
      'phase1.packaging.cave-build.phase.next-build.resource.spawn',
    );
    expect(
      classifyPackagingCommandFailure(
        'phase1.packaging.cave-build',
        new CommandExecutionError('private command', {
          code: 1,
          stdout: '\u001b[31mCreating an optimized production build\r\nheap out of memory\u001b[0m',
          stderr: 'private stderr',
        }),
      ),
    ).toBe('phase1.packaging.cave-build.phase.next-build.resource.memory.heap');
    expect(
      classifyPackagingCommandFailure(
        'phase1.packaging.cave-build',
        new CommandExecutionError('private command', {
          code: 1,
          stdout: 'Creating an optimized production build',
          stderr: 'private path: ENOMEM',
        }),
      ),
    ).toBe('phase1.packaging.cave-build.phase.next-build.resource.memory.allocation');
    expect(
      classifyPackagingCommandFailure(
        'phase1.packaging.cave-build',
        new CommandExecutionError('private command', {
          code: 1,
          stdout: 'Creating an optimized production build',
          stderr: 'private path: Killed: 9',
        }),
      ),
    ).toBe('phase1.packaging.cave-build.phase.next-build.resource.killed');
  });

  test.each([
    [
      'permission failure',
      "Creating an optimized production build\nFailed to compile\nError: EACCES: permission denied, mkdir '/private/path'",
      'compile-permission',
      'phase1.packaging.cave-build.phase.next-build.compile.permission',
    ],
    [
      'Google Fonts font-file download failure',
      'Creating an optimized production build\nError: Turbopack build failed with 187 errors:\n' +
        "[next]/internal/font/google/dm_sans_9ebfb2aa.module.css:7:8\nError: Module not found: Can't resolve '@vercel/turbopack-next/internal/font/google/font'\n".repeat(
          187,
        ),
      'compile-font-fetch',
      'phase1.packaging.cave-build.phase.next-build.compile.font-fetch',
    ],
    [
      'Google Fonts stylesheet failure',
      'Creating an optimized production build\nError: Turbopack build failed with 25 errors:\n' +
        'Error: next/font: error:\nFailed to fetch DM Sans from Google Fonts.\n'.repeat(25),
      'compile-font-fetch',
      'phase1.packaging.cave-build.phase.next-build.compile.font-fetch',
    ],
    [
      'module resolution failure',
      "Creating an optimized production build\nModule not found: Can't resolve 'private-module'",
      'compile-module-resolution',
      'phase1.packaging.cave-build.phase.next-build.compile.module-resolution',
    ],
    [
      'native module failure',
      'Creating an optimized production build\nFailed to load external module private.node\nError: dlopen(private.node): image not found',
      'compile-native-module',
      'phase1.packaging.cave-build.phase.next-build.compile.native-module',
    ],
    [
      'plugin syntax exception',
      'Creating an optimized production build\nError evaluating Node.js code\nSyntaxError: private plugin detail',
      'compile-plugin-syntax',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin.syntax',
    ],
    [
      'plugin type exception',
      'Creating an optimized production build\nError evaluating Node.js code\nTypeError: private plugin detail',
      'compile-plugin-type',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin.type',
    ],
    [
      'plugin reference exception',
      'Creating an optimized production build\nError evaluating Node.js code\nReferenceError: private plugin detail',
      'compile-plugin-reference',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin.reference',
    ],
    [
      'plugin range exception',
      'Creating an optimized production build\nError evaluating Node.js code\nRangeError: private plugin detail',
      'compile-plugin-range',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin.range',
    ],
    [
      'ambiguous plugin exceptions',
      'Creating an optimized production build\nError evaluating Node.js code\nTypeError: private plugin detail\nSyntaxError: other private detail',
      'compile-plugin',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin',
    ],
    [
      'unknown plugin exception',
      'Creating an optimized production build\nError evaluating Node.js code\nPrivateError: private detail',
      'compile-plugin',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin',
    ],
    [
      'mixed known and unknown plugin exceptions',
      'Creating an optimized production build\nError evaluating Node.js code\nTypeError: private detail\nPrivateError: private detail',
      'compile-plugin',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin',
    ],
    [
      'inline exception-like private text',
      'Creating an optimized production build\nError evaluating Node.js code\nprivate message containing SyntaxError: detail',
      'compile-plugin',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin',
    ],
    [
      'plugin evaluation failure',
      'Creating an optimized production build\nError evaluating Node.js code\nprivate plugin detail',
      'compile-plugin',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin',
    ],
  ])(
    'classifies a bounded Cave %s without exposing output',
    async (_, output, expectedReason, expectedDiagnostic) => {
      const schemaV2Producer = '../scripts/phase1-schema-v2-producer.mjs';
      const { classifyCavePackageFailure: classifySchemaV2CavePackageFailure } = await import(
        schemaV2Producer
      );
      const result = { code: 1, stdout: output, stderr: 'private stderr' };

      expect(classifySchemaV2CavePackageFailure(result)).toBe(expectedReason);
      expect(
        classifyPackagingCommandFailure(
          'phase1.packaging.cave-build',
          new CommandExecutionError('private command', result),
        ),
      ).toBe(expectedDiagnostic);
    },
  );

  test.each([
    ['Compiled successfully', 'typescript'],
    ['Collecting page data', 'page-data'],
    ['Generating static pages', 'static-pages'],
    ['Finalizing page optimization', 'finalization'],
  ])(
    'does not classify module-resolution output after the Next.js %s phase as a compile failure',
    async (phaseMarker, expectedPhase) => {
      const schemaV2Producer = '../scripts/phase1-schema-v2-producer.mjs';
      const { classifyCavePackageFailure: classifySchemaV2CavePackageFailure } = await import(
        schemaV2Producer
      );
      const result = {
        code: 1,
        stdout: [
          'Creating an optimized production build',
          phaseMarker,
          "Module not found: Can't resolve 'private-module'",
        ].join('\n'),
        stderr: 'private stderr',
      };

      expect(classifySchemaV2CavePackageFailure(result)).toBeUndefined();
      expect(
        classifyPackagingCommandFailure(
          'phase1.packaging.cave-build',
          new CommandExecutionError('private command', result),
        ),
      ).toBe(`phase1.packaging.cave-build.phase.next-build.${expectedPhase}`);
    },
  );

  test('preserves a bounded Cave build diagnostic through schema-v2 stage wrapping', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2FailureDiagnostic;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }
    const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
      label: string,
      result: {
        code: number;
        signal: null;
        stdout: string;
        stderr: string;
      },
    ) => Error;
    const failure = new SchemaV2CommandExecutionError('private command', {
      code: 1,
      signal: null,
      stdout: 'Creating an optimized production build\nuncaughtException: spawn EAGAIN',
      stderr: 'private operator path',
    });

    const diagnostic = diagnose(failure, 'phase1.packaging.cave-build.failed');

    expect(diagnostic).toBe('phase1.packaging.cave-build.phase.next-build.resource.spawn');
    expect(diagnostic).not.toContain('private');
  });

  test.each([
    [
      'missing system package',
      'The system library `javascriptcoregtk-4.1` required by crate `javascriptcore-rs-sys` was not found.\nThe file `javascriptcoregtk-4.1.pc` needs to be installed.',
      'phase1.packaging.chat-native-build.native-dependency',
    ],
    [
      'dependency download',
      'error: failed to get `coven-client` as a dependency\nCaused by: failed to clone into: /private/cache',
      'phase1.packaging.chat-native-build.dependency-fetch',
    ],
    [
      'Windows disk exhaustion',
      'error: failed to write /private/output: There is not enough space on the disk. (os error 112)',
      'phase1.packaging.chat-native-build.resource.disk',
    ],
    ['native process crash', '', 'phase1.packaging.chat-native-build.process.crash', 0xc0000005],
    ['silent nonzero exit', '', 'phase1.packaging.chat-native-build.no-output'],
    [
      'linker failure',
      'error: linking with `cc` failed: exit status: 1\n/private/object.o',
      'phase1.packaging.chat-native-build.linker',
    ],
    [
      'compiler failure',
      'error[E0308]: mismatched types\nerror: could not compile `opencoven-chat`',
      'phase1.packaging.chat-native-build.compile',
    ],
    [
      'unrecognized Cargo failure',
      'error: the lock file /private/Cargo.lock needs to be updated but --locked was passed',
      'phase1.packaging.chat-native-build.unknown',
    ],
    [
      'non-Rust bracketed error',
      'error[lockfile]: private non-compiler failure',
      'phase1.packaging.chat-native-build.unknown',
    ],
    [
      'embedded Rust error code',
      'noterror[E0308]: private non-compiler failure',
      'phase1.packaging.chat-native-build.unknown',
    ],
    [
      'embedded compile phrase',
      'note: helper could not compile private component',
      'phase1.packaging.chat-native-build.unknown',
    ],
  ])(
    'classifies bounded Cargo %s failures without exposing output',
    async (_, stderr, expected, code = 1) => {
      // @ts-expect-error The executable script intentionally has no declaration file.
      const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
        string,
        unknown
      >;
      const diagnose = producer.schemaV2FailureDiagnostic;
      const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
        label: string,
        result: {
          code: number;
          signal: null;
          stdout: string;
          stderr: string;
        },
      ) => Error;
      expect(diagnose).toBeTypeOf('function');
      if (typeof diagnose !== 'function') {
        return;
      }

      const diagnostic = diagnose(
        new SchemaV2CommandExecutionError('private cargo command', {
          code,
          signal: null,
          stdout: '',
          stderr,
        }),
        'phase1.packaging.chat-native-build.failed',
      );

      expect(diagnostic).toBe(expected);
      expect(diagnostic).not.toContain('private');
    },
  );

  test.each([
    ['win32', 'phase1.packaging.chat-native-build.resource.disk'],
    ['linux', 'phase1.packaging.chat-native-build.dependency-fetch'],
  ])('interprets numeric os error 112 for %s', async (platform, expected) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const classify = producer.classifyCargoBuildFailureDiagnostic;
    const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
      label: string,
      result: {
        code: number;
        signal: null;
        stdout: string;
        stderr: string;
      },
    ) => Error;
    expect(classify).toBeTypeOf('function');
    if (typeof classify !== 'function') {
      return;
    }

    expect(
      classify(
        'phase1.packaging.chat-native-build',
        new SchemaV2CommandExecutionError('private cargo command', {
          code: 1,
          signal: null,
          stdout: '',
          stderr: 'error: failed to download /private/crate\nCaused by: os error 112',
        }),
        platform,
      ),
    ).toBe(expected);
  });

  test.each([
    ['SIGKILL', 'phase1.packaging.chat-native-build.resource.killed'],
    ['SIGSEGV', 'phase1.packaging.chat-native-build.process.crash'],
  ])('classifies Cargo %s termination before empty output', async (signal, expected) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2FailureDiagnostic;
    const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
      label: string,
      result: {
        code: number | null;
        signal: string | null;
        stdout: string;
        stderr: string;
      },
    ) => Error;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }

    expect(
      diagnose(
        new SchemaV2CommandExecutionError('private cargo command', {
          code: null,
          signal,
          stdout: '',
          stderr: '',
        }),
        'phase1.packaging.chat-native-build.failed',
      ),
    ).toBe(expected);
  });

  test('classifies an actual pnpm Cave prebuild header with its workspace path', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2FailureDiagnostic;
    const classifyCaveFailure = producer.classifyCavePackageFailure;
    const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
      label: string,
      result: {
        code: number;
        signal: null;
        stdout: string;
        stderr: string;
      },
    ) => Error;
    expect(diagnose).toBeTypeOf('function');
    expect(classifyCaveFailure).toBeTypeOf('function');
    if (typeof diagnose !== 'function' || typeof classifyCaveFailure !== 'function') {
      return;
    }
    const result = {
      code: 1,
      signal: null as null,
      stdout: '> coven-cave@0.3.12 prebuild /private/coven-cave\nprivate generator failure',
      stderr: 'private operator path: EACCES',
    };
    const failure = new SchemaV2CommandExecutionError('private command', result);

    expect(classifyCaveFailure(result)).toBeUndefined();
    const diagnostic = diagnose(failure, 'phase1.packaging.cave-build.failed');

    expect(diagnostic).toBe('phase1.packaging.cave-build.phase.prebuild');
    expect(diagnostic).not.toContain('private');
  });

  test('keeps a server bundle module-resolution failure in the server-bundle phase', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2FailureDiagnostic;
    const classifyCaveFailure = producer.classifyCavePackageFailure;
    const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
      label: string,
      result: {
        code: number;
        signal: null;
        stdout: string;
        stderr: string;
      },
    ) => Error;
    expect(diagnose).toBeTypeOf('function');
    expect(classifyCaveFailure).toBeTypeOf('function');
    if (typeof diagnose !== 'function' || typeof classifyCaveFailure !== 'function') {
      return;
    }
    const result = {
      code: 1,
      signal: null as null,
      stdout: [
        '> coven-cave@0.3.12 build /private/coven-cave',
        'Creating an optimized production build',
        'Compiled successfully',
        '> coven-cave@0.3.12 build:server /private/coven-cave',
      ].join('\n'),
      stderr: "Module not found: Can't resolve 'private-module'",
    };
    const failure = new SchemaV2CommandExecutionError('private command', result);

    expect(classifyCaveFailure(result)).toBeUndefined();
    const diagnostic = diagnose(failure, 'phase1.packaging.cave-build.failed');

    expect(diagnostic).toBe('phase1.packaging.cave-build.phase.server-bundle');
  });

  test.each(['build', 'build:conformance'])(
    'classifies a Cave conformance wrapper failure before a lifecycle stage starts for %s',
    async (lifecycleCommand) => {
      // @ts-expect-error The executable script intentionally has no declaration file.
      const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
        string,
        unknown
      >;
      const diagnose = producer.schemaV2FailureDiagnostic;
      const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
        label: string,
        result: {
          code: number;
          signal: null;
          stdout: string;
          stderr: string;
        },
      ) => Error;
      expect(diagnose).toBeTypeOf('function');
      if (typeof diagnose !== 'function') {
        return;
      }
      const failure = new SchemaV2CommandExecutionError('private command', {
        code: 1,
        signal: null,
        stdout: `> coven-cave@0.3.12 ${lifecycleCommand} /private/coven-cave`,
        stderr: 'private operator path',
      });

      const diagnostic = diagnose(failure, 'phase1.packaging.cave-build.failed');

      expect(diagnostic).toBe('phase1.packaging.cave-build.phase.conformance-wrapper');
      expect(diagnostic).not.toContain('private');
    },
  );

  test.each([
    ['memory-exhausted', 'phase1.packaging.cave-build.phase.next-build.resource.memory'],
    ['process-killed', 'phase1.packaging.cave-build.phase.next-build.resource.killed'],
    ['page-data-failed', 'phase1.packaging.cave-build.phase.next-build.page-data'],
    ['compile-failed', 'phase1.packaging.cave-build.phase.next-build.compile'],
    ['compile-permission', 'phase1.packaging.cave-build.phase.next-build.compile.permission'],
    ['compile-font-fetch', 'phase1.packaging.cave-build.phase.next-build.compile.font-fetch'],
    [
      'compile-module-resolution',
      'phase1.packaging.cave-build.phase.next-build.compile.module-resolution',
    ],
    ['compile-native-module', 'phase1.packaging.cave-build.phase.next-build.compile.native-module'],
    ['compile-plugin', 'phase1.packaging.cave-build.phase.next-build.compile.plugin'],
    ['compile-plugin-syntax', 'phase1.packaging.cave-build.phase.next-build.compile.plugin.syntax'],
    ['compile-plugin-type', 'phase1.packaging.cave-build.phase.next-build.compile.plugin.type'],
    [
      'compile-plugin-reference',
      'phase1.packaging.cave-build.phase.next-build.compile.plugin.reference',
    ],
    ['compile-plugin-range', 'phase1.packaging.cave-build.phase.next-build.compile.plugin.range'],
    ['compiler-crash', 'phase1.packaging.cave-build.phase.next-build.compile'],
    ['worker-exited', 'phase1.packaging.cave-build.phase.next-build.compile'],
    ['turbopack-plugin-timeout', 'phase1.packaging.cave-build.timeout'],
    ['disk-exhausted', 'phase1.packaging.cave-build.phase.next-build.resource'],
  ])(
    'preserves the classified Cave build %s reason without raw output',
    async (reason, expected) => {
      // @ts-expect-error The executable script intentionally has no declaration file.
      const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
        string,
        unknown
      >;
      const diagnose = producer.schemaV2FailureDiagnostic;
      const SchemaV2CommandExecutionError = producer.CommandExecutionError as new (
        label: string,
        result: {
          code: number;
          reason: string;
          stdout: string;
          stderr: string;
        },
      ) => Error;
      expect(diagnose).toBeTypeOf('function');
      if (typeof diagnose !== 'function') {
        return;
      }
      const failure = new SchemaV2CommandExecutionError('private command', {
        code: 1,
        reason,
        stdout: 'private output without a phase banner',
        stderr: 'private operator path',
      });

      const diagnostic = diagnose(failure, 'phase1.packaging.cave-build.failed');

      expect(diagnostic).toBe(expected);
      expect(diagnostic).not.toContain('private');
    },
  );

  test('publishes only an allowlisted schema-v2 native failure stage', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const diagnose = producer.schemaV2NativeFailureDiagnostic;
    expect(diagnose).toBeTypeOf('function');
    if (typeof diagnose !== 'function') {
      return;
    }

    expect(diagnose('restart-health')).toBe('phase1.native-scenarios.restart-health');
    expect(diagnose('private operator path')).toBe('phase1.stage.native-scenarios.failed');
  });

  test.each(['cleanup-grant', 'cleanup-custody', 'cleanup-rpc', 'cleanup-fixture-daemon'])(
    'publishes the bounded schema-v2 native %s stage',
    async (stage) => {
      // @ts-expect-error The executable script intentionally has no declaration file.
      const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
        string,
        unknown
      >;
      const diagnose = producer.schemaV2NativeFailureDiagnostic;
      expect(diagnose).toBeTypeOf('function');
      if (typeof diagnose !== 'function') {
        return;
      }
      expect(diagnose(stage)).toBe(`phase1.native-scenarios.${stage}`);
    },
  );

  test('retains the first caught schema-v2 native assertion failure', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const retain = producer.retainSchemaV2NativeFailure;
    expect(retain).toBeTypeOf('function');
    if (typeof retain !== 'function') {
      return;
    }
    const first = retain(undefined, 'launch', new Error('private launch failure')) as Error;
    const retained = retain(first, 'reads', new Error('private read failure')) as Error;

    expect(first.message).toBe('phase1.native-scenarios.launch.unknown');
    expect(first.cause).toEqual(new Error('private launch failure'));
    expect(retained).toBe(first);
  });

  test('classifies Coven verification failures without exposing command output', () => {
    for (const [result, expected] of [
      [{ code: 101, signal: null }, 'phase1.packaging.coven-client-lib-tests.cargo-failure'],
      [{ reason: 'timeout' }, 'phase1.packaging.coven-client-lib-tests.timeout'],
      [{ reason: 'stdout-limit' }, 'phase1.packaging.coven-client-lib-tests.output-limit'],
      [{ reason: 'supervisor-termination' }, 'phase1.packaging.coven-client-lib-tests.supervisor'],
      [{ reason: 'spawn' }, 'phase1.packaging.coven-client-lib-tests.spawn'],
    ] as const) {
      const error = new CommandExecutionError('private command', {
        ...result,
        stdout: 'private stdout',
        stderr: 'private stderr',
      });

      const diagnostic = classifyPackagingCommandFailure(
        'phase1.packaging.coven-client-lib-tests',
        error,
      );
      expect(diagnostic).toBe(expected);
      expect(diagnostic).not.toContain('private');
    }
    const exactFailure = new CommandExecutionError('private command', {
      code: 101,
      stdout:
        '\u001b[31m---- lifecycle::tests::macos_tmp_spellings_have_the_same_canonical_filesystem_identity stdout ----\u001b[0m\r\nprivate\r\ntest result: FAILED. 0 passed; 1 failed\r\n',
      stderr: 'private stderr',
    });
    expect(
      classifyPackagingCommandFailure('phase1.packaging.coven-client-lib-tests', exactFailure),
    ).toBe('phase1.packaging.coven-client-lib-tests.libtest.lifecycle');
    const transportFailure = new CommandExecutionError('private command', {
      code: 101,
      stdout:
        '---- transport::unix::tests::response_reader_retries_interrupted_reads stdout ----\ntest result: FAILED. 0 passed; 1 failed\n',
      stderr: 'private stderr',
    });
    expect(
      classifyPackagingCommandFailure('phase1.packaging.coven-client-lib-tests', transportFailure),
    ).toBe('phase1.packaging.coven-client-lib-tests.libtest.transport-unix');
    const malformed = new CommandExecutionError('private command', {
      code: 101,
      stdout: '---- private::module::secret stdout ----\ntest result: FAILED.\n',
      stderr: 'private stderr',
    });
    expect(
      classifyPackagingCommandFailure('phase1.packaging.coven-client-lib-tests', malformed),
    ).toBe('phase1.packaging.coven-client-lib-tests.malformed-output');
  });

  test('reruns every lifecycle test diagnostically without clearing the original failure', async () => {
    const original = new CommandExecutionError('private command', {
      code: 101,
      stdout:
        '---- lifecycle::tests::macos_tmp_spellings_have_the_same_canonical_filesystem_identity stdout ----\ntest result: FAILED. 0 passed; 1 failed\n',
      stderr: 'private stderr',
    });
    const rerun: string[] = [];
    await expect(
      diagnoseCovenLifecycleFailure(original, async (testName) => {
        rerun.push(testName);
      }),
    ).rejects.toThrow(
      'phase1.packaging.coven-client-lib-tests.lifecycle.concurrency-or-order-dependent',
    );
    expect(rerun).toHaveLength(7);

    await expect(
      diagnoseCovenLifecycleFailure(original, async (testName) => {
        if (testName.endsWith('macos_legacy_shutdown_fails_closed_with_upgrade_guidance')) {
          throw new Error('private rerun output');
        }
      }),
    ).rejects.toThrow(
      'phase1.packaging.coven-client-lib-tests.lifecycle.macos_legacy_shutdown_fails_closed_with_upgrade_guidance',
    );

    for (const [message, category] of [
      ['bind selected lifecycle socket', 'socket-setup'],
      ['make selected socket private', 'socket-setup'],
      ['unlink selected socket after lifecycle pre-check', 'unlink-selected-socket'],
      ['move selected profile out of the way', 'move-selected-profile'],
      ['create substituted profile home', 'create-substituted-home'],
      ['make substituted profile private', 'create-substituted-home'],
      [
        'profile replacement must not be classified as a stopped daemon',
        'identity-substitution-accepted',
      ],
      ['assertion failed: matches!(error, crate::ClientError::Discovery(_))', 'wrong-error-class'],
      ['clean moved lifecycle test home', 'cleanup-moved-home'],
      ['private unrecognized panic', 'unknown'],
    ] as const) {
      await expect(
        diagnoseCovenLifecycleFailure(original, async (testName) => {
          if (testName.endsWith('lifecycle_discovery_does_not_hide_a_replaced_profile_home')) {
            throw new CommandExecutionError('private rerun', {
              code: 101,
              stdout: `\u001b[31m${message}\u001b[0m\r\n`,
              stderr: 'private path and error',
            });
          }
        }),
      ).rejects.toThrow(
        `phase1.packaging.coven-client-lib-tests.lifecycle.replaced-profile.${category}`,
      );
    }
  });

  test.skipIf(process.platform === 'win32')(
    'supervised output limits terminate compiler-shaped descendant trees',
    async () => {
      const root = createProcessOwnedArtifactRoot({ prefix: 'phase1-output-limit' });
      const pidPath = resolve(root.rootPath, 'compiler-descendant.pid');
      try {
        await expect(
          runSupervisedCommandForTest(
            root,
            process.execPath,
            [
              '-e',
              [
                "const {spawn}=require('node:child_process');",
                "const {writeFileSync}=require('node:fs');",
                "const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});",
                `writeFileSync(${JSON.stringify(pidPath)},String(child.pid));`,
                "process.stdout.write('x'.repeat(2048));",
                'setInterval(()=>{},1000);',
              ].join(''),
            ],
            {
              cwd: root.rootPath,
              env: process.env,
              outputLimitBytes: 1024,
              timeoutMs: 5_000,
            },
          ),
        ).rejects.toThrow(/stdout-limit/);
        const descendantPid = await waitForPidFile(pidPath);
        await root.cleanup();
        expect(processIsLive(descendantPid)).toBe(false);
      } finally {
        await root.cleanup().catch(() => undefined);
      }
    },
  );

  test.skipIf(process.platform === 'win32' || !existsSync('/bin/sh'))(
    'supervises a validated POSIX multicall symlink through its invocation path',
    async () => {
      const root = createProcessOwnedArtifactRoot({
        prefix: 'phase1-multicall-supervisor',
      });
      try {
        const target = realpathSync(process.execPath);
        const command = resolve(root.rootPath, 'rustc');
        symlinkSync(target, command);
        const args = [
          '--input-type=module',
          '--eval',
          "import { basename } from 'node:path'; process.stdout.write(basename(process.argv0));",
        ];

        const result = await runSupervisedCommandForTest(root, command, args, {
          cwd: root.rootPath,
          env: { ...process.env, PATH: root.rootPath },
          timeoutMs: 5_000,
          outputLimitBytes: 4_096,
        });

        expect(result).toMatchObject({ stdout: 'rustc' });
      } finally {
        await root.cleanup();
      }
    },
    30_000,
  );

  test.skipIf(process.platform === 'win32')(
    'supervises a validated target with a separate multicall invocation name',
    async () => {
      const root = createProcessOwnedArtifactRoot({
        prefix: 'phase1-validated-supervisor-target',
      });
      try {
        const target = realpathSync(process.execPath);
        const command = resolve(root.rootPath, 'rustc');
        const supervisor = resolve(projectRoot, 'scripts', 'phase1-process-supervisor.mjs');
        symlinkSync(target, command);
        const child = spawn(
          process.execPath,
          [
            supervisor,
            '--timeout-ms',
            '5000',
            '--invocation-path',
            command,
            '--',
            target,
            '--input-type=module',
            '--eval',
            "import { basename } from 'node:path'; process.stdout.write(basename(process.argv0));",
          ],
          {
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
          },
        );
        const stdout: Buffer[] = [];
        const statusFrames: Buffer[] = [];
        const stdoutStream = child.stdout;
        const statusStream = child.stdio[3];
        if (stdoutStream === null || statusStream === null || statusStream === undefined) {
          throw new Error('Supervisor output stream was unavailable.');
        }
        stdoutStream.on('data', (chunk) => stdout.push(Buffer.from(chunk)));
        statusStream.on('data', (chunk) => statusFrames.push(Buffer.from(chunk)));
        await new Promise<void>((resolveClose, rejectClose) => {
          child.once('error', rejectClose);
          child.once('close', () => resolveClose());
        });

        expect(Buffer.concat(stdout).toString('utf8')).toBe('rustc');
        expect(parseSupervisorStatusFrame(Buffer.concat(statusFrames))).toEqual({
          code: 0,
          signal: null,
          reason: 'exit',
        });
      } finally {
        await root.cleanup();
      }
    },
    30_000,
  );

  test.skipIf(process.platform === 'win32' || !existsSync('/bin/sh'))(
    'supervisor status cannot be forged through the legacy environment or target fd3 (requires POSIX /bin/sh)',
    async () => {
      const root = createProcessOwnedArtifactRoot({
        prefix: 'phase1-private-supervisor-status',
      });
      try {
        const legacyStatusPath = resolve(root.rootPath, 'legacy-status.json');
        const forgedFrame = '{"code":0,"signal":null,"reason":"exit"}';
        const source = [
          `if [ -n "\${OPENCOVEN_PHASE1_SUPERVISOR_STATUS_PATH:-}" ]; then`,
          `  printf '%s' '${forgedFrame}' > "$OPENCOVEN_PHASE1_SUPERVISOR_STATUS_PATH"`,
          'fi',
          `printf '%s' '${forgedFrame}' >&3 2>/dev/null || true`,
          'exit 7',
        ].join('\n');
        await expect(
          runSupervisedCommandForTest(root, '/bin/sh', ['-c', source], {
            cwd: root.rootPath,
            env: {
              ...process.env,
              OPENCOVEN_PHASE1_SUPERVISOR_STATUS_PATH: legacyStatusPath,
            },
            timeoutMs: 5_000,
            outputLimitBytes: 4_096,
          }),
        ).rejects.toMatchObject({
          result: expect.objectContaining({ code: 7 }),
        });
        expect(existsSync(legacyStatusPath)).toBe(false);
      } finally {
        await root.cleanup();
      }
    },
  );

  test.skipIf(process.platform === 'win32')(
    'rejects a forged success frame when supervisor group kill fails and a descendant survives',
    async () => {
      const root = createProcessOwnedArtifactRoot({ prefix: 'phase1-group-kill-failure' });
      const pidPath = resolve(root.rootPath, 'surviving-descendant.pid');
      let descendantPid: number | undefined;
      try {
        const source = [
          "const{spawn}=require('node:child_process');const{writeFileSync}=require('node:fs');",
          "const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});",
          'child.unref();',
          `writeFileSync(${JSON.stringify(pidPath)},String(child.pid));`,
        ].join('');
        await expect(
          runSupervisedCommandForTest(root, process.execPath, ['-e', source], {
            cwd: root.rootPath,
            env: { ...process.env, OPENCOVEN_PHASE1_TEST_GROUP_KILL_FAILURE: '1' },
            timeoutMs: 5_000,
            outputLimitBytes: 4_096,
          }),
        ).rejects.toThrow(/supervisor-termination/);
        descendantPid = await waitForPidFile(pidPath);
        expect(processIsLive(descendantPid)).toBe(true);
      } finally {
        if (descendantPid !== undefined && processIsLive(descendantPid)) {
          process.kill(descendantPid, 'SIGKILL');
          const deadline = Date.now() + 2_000;
          while (processIsLive(descendantPid) && Date.now() < deadline) {
            await new Promise((resolveWait) => setTimeout(resolveWait, 10));
          }
        }
        await root.cleanup();
      }
    },
    10_000,
  );

  test.skipIf(process.platform === 'win32')(
    'supervised timeouts terminate package-manager-shaped descendant trees',
    async () => {
      const root = createProcessOwnedArtifactRoot({ prefix: 'phase1-command-timeout' });
      const pidPath = resolve(root.rootPath, 'package-descendant.pid');
      try {
        await expect(
          runSupervisedCommandForTest(
            root,
            process.execPath,
            [
              '-e',
              [
                "const {spawn}=require('node:child_process');",
                "const {writeFileSync}=require('node:fs');",
                "const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});",
                `writeFileSync(${JSON.stringify(pidPath)},String(child.pid));`,
                'setInterval(()=>{},1000);',
              ].join(''),
            ],
            {
              cwd: root.rootPath,
              env: process.env,
              outputLimitBytes: 1024,
              timeoutMs: 500,
            },
          ),
        ).rejects.toThrow(/timeout/);
        const descendantPid = await waitForPidFile(pidPath);
        await root.cleanup();
        expect(processIsLive(descendantPid)).toBe(false);
      } finally {
        await root.cleanup().catch(() => undefined);
      }
    },
  );

  test('preserves safe subprocess classification when attaching the final report', () => {
    const report = { status: 'failed' };
    const original = new CommandExecutionError('Cave real-authority conformance', {
      reason: 'timeout',
      stdout: 'private output',
      stderr: 'private error',
    });

    const wrapped = wrapInfrastructureFailure(original, report);

    expect(wrapped.message).toBe('Cave real-authority conformance failed (timeout).');
    expect(wrapped.result).toEqual({ reason: 'timeout', report });
  });

  test('publishes only stable operator fingerprint diagnostic IDs', () => {
    expect(
      publicPhase1FailureDiagnostic(
        new AggregateError([
          new Error('private operator path'),
          new Error('phase1.operator-fingerprint.control-file-limit'),
        ]),
      ),
    ).toBe('phase1.operator-fingerprint.control-file-limit');
    expect(publicPhase1FailureDiagnostic(new Error('phase1.stage.native-provider.failed'))).toBe(
      'phase1.stage.native-provider.failed',
    );
    expect(publicPhase1FailureDiagnostic(new Error('phase1.stage.runner-bootstrap.failed'))).toBe(
      'phase1.stage.runner-bootstrap.failed',
    );
    expect(publicPhase1FailureDiagnostic(new Error('phase1.stage.runner-checkout.failed'))).toBe(
      'phase1.stage.runner-checkout.failed',
    );
    expect(
      publicPhase1FailureDiagnostic(new Error('phase1.stage.runner-checkout.unsafe-source-owner')),
    ).toBe('phase1.stage.runner-checkout.unsafe-source-owner');
    expect(publicPhase1FailureDiagnostic(new Error('phase1.stage.environment.failed'))).toBe(
      'phase1.stage.environment.failed',
    );
    expect(
      publicPhase1FailureDiagnostic(new Error('phase1.environment.rust-toolchain.failed')),
    ).toBe('phase1.environment.rust-toolchain.failed');
    expect(publicPhase1FailureDiagnostic(new Error('phase1.native-scenarios.restart'))).toBe(
      'phase1.native-scenarios.restart',
    );
    expect(
      publicPhase1FailureDiagnostic(new Error('phase1.native-scenarios.restart-discovery')),
    ).toBe('phase1.native-scenarios.restart-discovery');
    expect(
      publicPhase1FailureDiagnostic(
        new Error('private outer wrapper', {
          cause: new Error('phase1.native-scenarios.restart-discovery'),
        }),
      ),
    ).toBe('phase1.native-scenarios.restart-discovery');
    expect(publicPhase1FailureDiagnostic(new Error('private operator path'))).toBeUndefined();
  });

  test('preserves a verified-runner failure when bootstrap cleanup also fails', async () => {
    const harness = (await import('../scripts/phase1-conformance.mjs')) as Record<string, unknown>;
    const throwCombined = harness.throwCombinedPhase1Failures;
    expect(throwCombined).toBeTypeOf('function');
    if (typeof throwCombined !== 'function') {
      return;
    }
    const primary = new Error('phase1.packaging.cave-build.phase.prebuild');
    const cleanup = new Error('private bootstrap cleanup path');

    let failure: unknown;
    try {
      throwCombined(primary, cleanup, 'Verified runner execution and cleanup both failed.');
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AggregateError);
    expect(publicPhase1FailureDiagnostic(failure)).toBe(
      'phase1.packaging.cave-build.phase.prebuild',
    );
  });

  test('classifies unsafe local checkout ownership without exposing the repository path', () => {
    const diagnostic = runnerCheckoutFailureDiagnostic(
      new CommandExecutionError('Verified runner clone', {
        code: 128,
        signal: null,
        stdout: '',
        stderr:
          "fatal: detected dubious ownership in repository at '/private/operator/repository/.git'",
      }),
    );

    expect(diagnostic).toBe('phase1.stage.runner-checkout.unsafe-source-owner');
    expect(diagnostic).not.toContain('/private/operator/repository');
  });

  test.each([
    [
      new CommandExecutionError('Verified Chat conformance harness source reference', {
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'private source reference failure',
      }),
      'phase1.stage.runner-checkout.source-reference',
    ],
    [
      new CommandExecutionError('Verified Chat conformance harness source revision', {
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'private source revision failure',
      }),
      'phase1.stage.runner-checkout.source-revision',
    ],
    [
      new Error('Verified Chat conformance harness source tag is unavailable or ambiguous.'),
      'phase1.stage.runner-checkout.source-tag',
    ],
    [
      new Error(
        'Verified Chat conformance harness source tag does not match the immutable revision.',
      ),
      'phase1.stage.runner-checkout.source-tag',
    ],
    [
      new CommandExecutionError('Verified Chat conformance harness clone', {
        code: 128,
        signal: null,
        stdout: '',
        stderr: 'private clone failure',
      }),
      'phase1.stage.runner-checkout.clone',
    ],
    [
      new CommandExecutionError('Verified Chat conformance harness checkout', {
        code: 128,
        signal: null,
        stdout: '',
        stderr: 'private checkout failure',
      }),
      'phase1.stage.runner-checkout.checkout',
    ],
  ])(
    'classifies fixed runner checkout stages without exposing private output',
    (failure, expected) => {
      const diagnostic = runnerCheckoutFailureDiagnostic(failure);

      expect(diagnostic).toBe(expected);
      expect(diagnostic).not.toContain('private');
      expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(expected);
    },
  );

  test.each([
    'phase1.stage.isolation-proof.failed',
    'phase1.stage.assertion-recording.failed',
    'phase1.stage.evidence-build.failed',
    'phase1.stage.evidence-validation.failed',
    'phase1.stage.evidence-retention.failed',
  ])('publishes the bounded post-runtime diagnostic %s', (diagnosticId) => {
    expect(publicPhase1FailureDiagnostic(new Error(diagnosticId))).toBe(diagnosticId);
  });

  test.each([
    ['evidence exceeds the 1-byte evidence limit', 'size'],
    ['Evidence exceeds the 50000-node limit', 'size'],
    ['Evidence exceeds the 32-level depth limit', 'size'],
    ['Chat Phase 1 platform evidence is not valid JSON: private parser detail', 'json'],
    ['duplicate JSON object key at private.path', 'duplicate-key'],
    ['evidence.private contains a possible secret', 'possible-secret'],
    ['evidence.private contains a private filesystem path', 'private-path'],
    ['forbidden evidence field "private"', 'forbidden-field'],
    ['evidence.private contains a non-JSON value', 'non-json'],
    ['Chat Phase 1 platform evidence.private has unexpected field "detail"', 'shape'],
    ['private validator failure', 'unknown'],
  ])('classifies evidence validation %s without exposing details', (message, category) => {
    const diagnosticId = `phase1.stage.evidence-validation.${category}`;
    expect(evidenceValidationFailureDiagnostic(new Error(message))).toBe(diagnosticId);
    expect(publicPhase1FailureDiagnostic(new Error(diagnosticId))).toBe(diagnosticId);
  });

  test('wraps operator-state comparison in the bounded isolation-proof stage', () => {
    const source = readFileSync(resolve(projectRoot, 'scripts', 'phase1-conformance.mjs'), 'utf8');
    const postRuntime = source.slice(
      source.indexOf('const { operatorStateAfter, isolationRoots }'),
      source.indexOf("const assertionResults = runPublicPhase1Stage('phase1.stage.assertion"),
    );

    expect(postRuntime).toContain("'phase1.stage.isolation-proof.failed'");
    expect(postRuntime).toContain('operatorStateAfter: finalizeOperatorSafety({');
  });

  test.each([
    [
      'timeout',
      { terminationReason: 'timeout' },
      'phase1.native-scenarios.missing-keychain-timeout',
    ],
    [
      'output limit',
      { terminationReason: 'stdout-limit' },
      'phase1.native-scenarios.missing-keychain-output-limit',
    ],
    ['process', { processFailed: true }, 'phase1.native-scenarios.missing-keychain-process'],
    [
      'termination',
      { supervised: true, signal: null },
      'phase1.native-scenarios.missing-keychain-termination',
    ],
    [
      'supervisor',
      { supervisorStatusValid: false },
      'phase1.native-scenarios.missing-keychain-supervisor',
    ],
    ['canary', { canaryExposed: true }, 'phase1.native-scenarios.missing-keychain-canary'],
    ['home', { homeChanged: true }, 'phase1.native-scenarios.missing-keychain-home'],
    ['response', { responseValid: false }, 'phase1.native-scenarios.missing-keychain-response'],
  ] as const)(
    'classifies missing-keychain %s failures without private output',
    (_name, change, id) => {
      const diagnostic = nativeMissingKeychainFailureDiagnostic({
        supervised: true,
        code: null,
        signal: 'SIGKILL',
        supervisorStatusValid: true,
        terminationReason: undefined,
        killFailed: false,
        processFailed: false,
        canaryExposed: false,
        homeChanged: false,
        responseValid: true,
        ...change,
      });

      expect(diagnostic).toBe(id);
      expect(publicPhase1FailureDiagnostic(new Error(diagnostic ?? 'missing'))).toBe(id);
    },
  );
  test('passes the observed supervisor status into missing-keychain diagnostics', () => {
    const source = readFileSync(resolve(projectRoot, 'scripts', 'phase1-conformance.mjs'), 'utf8');
    const scenario = source.slice(
      source.indexOf('async function runNativeMissingKeychainTrustScenario'),
      source.indexOf('async function runNativeScenarios'),
    );

    expect(scenario).toContain('supervisorStatusValid: supervisedStatusValid');
  });

  test('accepts exact missing-keychain responses regardless of object key order', () => {
    const responses = [
      JSON.parse(
        '{"error":{"code":"secure_store_unavailable","retryable":true},"id":"installation","ok":false}',
      ),
      JSON.parse('{"id":"shutdown","ok":true,"result":{"status":"shutting_down"}}'),
    ];

    expect(nativeMissingKeychainResponsesValid(responses)).toBe(true);
    expect(
      nativeMissingKeychainResponsesValid([{ ...responses[0], extra: true }, responses[1]]),
    ).toBe(false);
  });

  test('classifies the first failed runtime scenario without exposing private output', () => {
    const classifications = [
      [
        'phase1.missing-cave.validated-launch',
        'phase1.runtime-assertions.missing-cave-validated-launch',
      ],
      [
        'phase1.pairing.create-pending-approve-exchange',
        'phase1.runtime-assertions.pairing-create-pending-approve-exchange',
      ],
      ['phase1.pairing.denial', 'phase1.runtime-assertions.pairing-denial'],
      ['phase1.pairing.expiry', 'phase1.runtime-assertions.pairing-expiry'],
      [
        'phase1.pairing.wrong-secret-replay',
        'phase1.runtime-assertions.pairing-wrong-secret-replay',
      ],
      [
        'phase1.pairing.failure-budget-retry-after',
        'phase1.runtime-assertions.pairing-failure-budget-retry-after',
      ],
      ['phase1.credential.restart-reuse', 'phase1.runtime-assertions.credential-restart-reuse'],
      [
        'phase1.credential.revocation-repair',
        'phase1.runtime-assertions.credential-revocation-repair',
      ],
      ['phase1.hpke.endpoint-takeover', 'phase1.runtime-assertions.hpke-endpoint-takeover'],
      ['phase1.reads.bounded-canonical', 'phase1.runtime-assertions.reads-bounded-canonical'],
      [
        'phase1.reads.stale-generation-cursor-reconciliation',
        'phase1.runtime-assertions.reads-stale-generation-cursor-reconciliation',
      ],
      ['phase1.coven.same-user-identity', 'phase1.runtime-assertions.coven-same-user-identity'],
      [
        'phase1.native.missing-keychain-trust',
        'phase1.runtime-assertions.native-missing-keychain-trust',
      ],
    ] as const;
    const results = new Map<string, { status: string }>();

    for (const [id, diagnosticId] of classifications) {
      const diagnostic = runtimeScenarioFailureDiagnostic(results);
      expect(diagnostic).toBe(diagnosticId);
      expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(diagnosticId);
      results.set(id, { status: 'passed' });
    }
    expect(runtimeScenarioFailureDiagnostic(results)).toBeUndefined();
  });

  test.each([
    'rpc-start',
    'unavailable-health',
    'daemon-spawn',
    'daemon-ready',
    'malicious-home',
    'wrong-mode-home',
    'symlink-socket-home',
    'socket-mode',
    'result',
  ])('classifies the fixed Coven identity %s stage', (stage) => {
    const diagnosticId = covenIdentityFailureDiagnostic(stage);
    expect(diagnosticId).toBe(`phase1.coven-identity.${stage}`);
    expect(publicPhase1FailureDiagnostic(new Error(diagnosticId))).toBe(diagnosticId);
    expect(
      runtimeScenarioFailureDiagnostic(
        new Map([
          ['phase1.missing-cave.validated-launch', { status: 'passed' }],
          ['phase1.pairing.create-pending-approve-exchange', { status: 'passed' }],
          ['phase1.pairing.denial', { status: 'passed' }],
          ['phase1.pairing.expiry', { status: 'passed' }],
          ['phase1.pairing.wrong-secret-replay', { status: 'passed' }],
          ['phase1.pairing.failure-budget-retry-after', { status: 'passed' }],
          ['phase1.credential.restart-reuse', { status: 'passed' }],
          ['phase1.credential.revocation-repair', { status: 'passed' }],
          ['phase1.hpke.endpoint-takeover', { status: 'passed' }],
          ['phase1.reads.bounded-canonical', { status: 'passed' }],
          ['phase1.reads.stale-generation-cursor-reconciliation', { status: 'passed' }],
          ['phase1.coven.same-user-identity', { status: 'failed', diagnosticIds: [diagnosticId] }],
        ]),
      ),
    ).toBe(diagnosticId);
  });

  test('bounds unknown Coven identity failure stages', () => {
    const diagnosticId = covenIdentityFailureDiagnostic('private stage detail');
    expect(diagnosticId).toBe('phase1.coven-identity.unknown');
    expect(publicPhase1FailureDiagnostic(new Error(diagnosticId))).toBe(diagnosticId);
  });

  test('records the active fixed Coven identity stage on failure', () => {
    const source = readFileSync(resolve(projectRoot, 'scripts', 'phase1-conformance.mjs'), 'utf8');
    const scenario = source.slice(
      source.indexOf('async function runCovenIdentityScenario'),
      source.indexOf('function recordCaveBackedAssertions'),
    );

    for (const stage of [
      'rpc-start',
      'unavailable-health',
      'daemon-spawn',
      'daemon-ready',
      'malicious-home',
      'wrong-mode-home',
      'symlink-socket-home',
      'socket-mode',
      'result',
    ]) {
      expect(scenario).toContain(`activeCovenIdentityStage = '${stage}'`);
    }
    expect(scenario).toContain(
      'const diagnosticId = covenIdentityFailureDiagnostic(activeCovenIdentityStage)',
    );
    expect(scenario).toContain(
      "addAssertion(results, 'phase1.coven.same-user-identity', 'failed', diagnosticId)",
    );
  });

  test('expects the bounded production diagnostic from rejected Coven child probes', () => {
    const source = readFileSync(resolve(projectRoot, 'scripts', 'phase1-conformance.mjs'), 'utf8');
    const scenario = source.slice(
      source.indexOf('async function runCovenIdentityScenario'),
      source.indexOf('function recordCaveBackedAssertions'),
    );

    expect(scenario.match(/'service_unavailable'/gu)).toHaveLength(5);
    expect(scenario).not.toContain("'reconcile_required'");
  });

  test('always performs the operator after-check and aggregates scenario cleanup and mutation failures', () => {
    const primary = new Error('scenario failed');
    const cleanup = new Error('cleanup failed');
    const mutation = new Error('operator state changed');
    const snapshots: string[] = [];
    const comparisons: unknown[][] = [];

    expect(() =>
      finalizeOperatorSafety({
        primaryFailure: primary,
        cleanupFailure: cleanup,
        operatorStateBefore: { digest: 'before' },
        snapshotAfter: () => {
          snapshots.push('after');
          return { digest: 'after' };
        },
        compare: (before, after) => {
          comparisons.push([before, after]);
          throw mutation;
        },
      }),
    ).toThrow(expect.objectContaining({ errors: [primary, cleanup, mutation] }));
    expect(snapshots).toEqual(['after']);
    expect(comparisons).toEqual([[{ digest: 'before' }, { digest: 'after' }]]);
  });

  test('fingerprints large Coven homes without reading unrelated journal content', () => {
    const scratchParent = resolve(projectRoot, 'test-results', 'vitest', 'operator-fingerprint');
    mkdirSync(scratchParent, { recursive: true });
    const home = mkdtempSync(resolve(scratchParent, 'large-home-'));
    try {
      const covenHome = resolve(home, '.coven');
      mkdirSync(resolve(covenHome, 'memory'), { recursive: true });
      const journalPath = resolve(covenHome, 'memory', 'journal.bin');
      writeFileSync(journalPath, '');
      truncateSync(journalPath, 65 * 1024 * 1024);
      const caveHome = resolve(covenHome, 'cave');
      mkdirSync(resolve(caveHome, 'conversations'), { recursive: true });
      const conversationPath = resolve(caveHome, 'conversations', 'history.json');
      writeFileSync(conversationPath, '');
      truncateSync(conversationPath, 65 * 1024 * 1024);

      const state = snapshotOperatorState(home);

      expect(state['coven-home']).toMatch(/^[0-9a-f]{64}$/u);
      expect(state['cave-home']).toMatch(/^[0-9a-f]{64}$/u);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('detects top-level and authority control mutations without exposing paths', () => {
    const scratchParent = resolve(projectRoot, 'test-results', 'vitest', 'operator-fingerprint');
    mkdirSync(scratchParent, { recursive: true });
    const home = mkdtempSync(resolve(scratchParent, 'mutation-home-'));
    try {
      const covenHome = resolve(home, '.coven');
      mkdirSync(resolve(covenHome, 'memory'), { recursive: true });
      const before = snapshotOperatorState(home);

      writeFileSync(resolve(covenHome, 'daemon.json'), '{"pid":1}\n');
      const controlMutation = snapshotOperatorState(home);
      expect(controlMutation['coven-home']).not.toBe(before['coven-home']);

      writeFileSync(resolve(covenHome, 'new-authority-entry'), 'created\n');
      const topLevelMutation = snapshotOperatorState(home);
      expect(topLevelMutation['coven-home']).not.toBe(controlMutation['coven-home']);
      expect(JSON.stringify(topLevelMutation)).not.toContain(home);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('ignores content churn inside unrelated Cave conversation trees', () => {
    const scratchParent = resolve(projectRoot, 'test-results', 'vitest', 'operator-fingerprint');
    mkdirSync(scratchParent, { recursive: true });
    const home = mkdtempSync(resolve(scratchParent, 'cave-conversation-home-'));
    try {
      const conversations = resolve(home, '.coven', 'cave', 'conversations');
      mkdirSync(conversations, { recursive: true });
      const before = snapshotOperatorState(home);

      writeFileSync(resolve(conversations, 'active.json'), '{"message":"private"}\n');
      const after = snapshotOperatorState(home);

      expect(after['cave-home']).toBe(before['cave-home']);
      expect(after.projects).toBe(before.projects);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('rejects symlinked Coven control files without following them', () => {
    const scratchParent = resolve(projectRoot, 'test-results', 'vitest', 'operator-fingerprint');
    mkdirSync(scratchParent, { recursive: true });
    const home = mkdtempSync(resolve(scratchParent, 'symlink-home-'));
    try {
      const covenHome = resolve(home, '.coven');
      mkdirSync(covenHome, { recursive: true });
      const outside = resolve(home, 'outside.json');
      writeFileSync(outside, '{"private":"outside"}\n');
      symlinkSync(outside, resolve(covenHome, 'daemon.json'), 'file');

      expect(() => snapshotOperatorState(home)).toThrow(
        'phase1.operator-fingerprint.unsafe-control-resource',
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('rejects broken symlinked Coven control files as unsafe', () => {
    const scratchParent = resolve(projectRoot, 'test-results', 'vitest', 'operator-fingerprint');
    mkdirSync(scratchParent, { recursive: true });
    const home = mkdtempSync(resolve(scratchParent, 'broken-symlink-home-'));
    try {
      const covenHome = resolve(home, '.coven');
      mkdirSync(covenHome, { recursive: true });
      symlinkSync(resolve(home, 'missing.json'), resolve(covenHome, 'daemon.json'), 'file');

      expect(() => snapshotOperatorState(home)).toThrow(
        'phase1.operator-fingerprint.unsafe-control-resource',
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('rejects oversized Coven authority control files without reading them', () => {
    const scratchParent = resolve(projectRoot, 'test-results', 'vitest', 'operator-fingerprint');
    mkdirSync(scratchParent, { recursive: true });
    const home = mkdtempSync(resolve(scratchParent, 'oversized-control-home-'));
    try {
      const covenHome = resolve(home, '.coven');
      mkdirSync(covenHome, { recursive: true });
      const statusPath = resolve(covenHome, 'daemon.json');
      writeFileSync(statusPath, '');
      truncateSync(statusPath, 64 * 1024 + 1);

      expect(() => snapshotOperatorState(home)).toThrow(
        'phase1.operator-fingerprint.control-file-limit',
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test.skipIf(process.platform === 'win32')(
    'fingerprints the Coven Unix socket as metadata without reading it',
    async () => {
      const owned = createProcessOwnedArtifactRoot({
        prefix: 'fp',
        shortPath: true,
      });
      const home = owned.rootPath;
      const covenHome = resolve(home, '.coven');
      const socketPath = resolve(covenHome, 'coven.sock');
      mkdirSync(covenHome, { recursive: true });
      const server = createServer();
      try {
        await new Promise<void>((resolveListen, rejectListen) => {
          server.once('error', rejectListen);
          server.listen(socketPath, resolveListen);
        });

        expect(snapshotOperatorState(home)['coven-home']).toMatch(/^[0-9a-f]{64}$/u);
      } finally {
        if (server.listening) {
          await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
        }
        await owned.cleanup();
      }
    },
  );

  test('aggregates native scenario cleanup RPC and daemon failures in deterministic order', () => {
    const [scenario, cleanup, rpc, daemon] = [
      new Error('scenario'),
      new Error('cleanup'),
      new Error('rpc'),
      new Error('daemon'),
    ];
    for (const [property, error] of [
      ['scenarioFailure', scenario],
      ['cleanupFailure', cleanup],
      ['rpcCleanupFailure', rpc],
      ['daemonCloseFailure', daemon],
    ] as const) {
      expect(() => throwNativeScenarioFailures({ [property]: error })).toThrow(
        expect.objectContaining({ errors: [error] }),
      );
    }
    expect(() =>
      throwNativeScenarioFailures({
        scenarioFailure: scenario,
        cleanupFailure: cleanup,
        rpcCleanupFailure: rpc,
        daemonCloseFailure: daemon,
      }),
    ).toThrow(expect.objectContaining({ errors: [scenario, cleanup, rpc, daemon] }));
  });

  test('cleans an owned root when setup fails before its child starts', async () => {
    let cleaned = false;
    const ownedRoot = {
      cleanup: async () => {
        cleaned = true;
      },
    };

    await expect(
      withOwnedArtifactRoot(ownedRoot, async () => {
        throw new Error('spawn failed');
      }),
    ).rejects.toThrow(/spawn failed/);
    expect(cleaned).toBe(true);

    const source = readFileSync(
      resolve(import.meta.dirname, '..', 'scripts', 'phase1-conformance.mjs'),
      'utf8',
    );
    const rootCreation = source.indexOf(
      "const executionRoot = runPublicPhase1Stage('phase1.stage.execution-root.failed'",
    );
    const guardedSetup = source.indexOf('try {', rootCreation);
    expect(rootCreation).toBeGreaterThan(-1);
    expect(guardedSetup).toBeGreaterThan(rootCreation);
    expect(
      source.indexOf(
        "environment = runPublicPhase1Stage('phase1.stage.environment.failed'",
        guardedSetup,
      ),
    ).toBeGreaterThan(guardedSetup);
  });

  test('retains a schema-v2 action failure when owned-root cleanup also fails', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const withSchemaV2OwnedRoot = producer.withOwnedArtifactRoot;
    expect(withSchemaV2OwnedRoot).toBeTypeOf('function');
    if (typeof withSchemaV2OwnedRoot !== 'function') {
      return;
    }
    const ownedRoot = {
      cleanup: async () => {
        throw new Error('private cleanup path');
      },
    };

    let failure: unknown;
    try {
      await withSchemaV2OwnedRoot(ownedRoot, async () => {
        throw new Error('phase1.packaging.cave-build.phase.conformance-wrapper');
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AggregateError);
    expect(publicPhase1FailureDiagnostic(failure)).toBe(
      'phase1.packaging.cave-build.phase.conformance-wrapper',
    );
  });

  test('preserves finalization diagnostics when owned-root cleanup also fails', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const diagnostic = 'phase1.stage.evidence-authority.serialize.failed';
    const cleanupFailure = new Error('private cleanup path');
    const actionFailure = new Error(diagnostic);
    let failure: unknown;
    try {
      await producer.runSchemaV2StageAsync('phase1.stage.evidence-authority.failed', () =>
        producer.withOwnedArtifactRoot(
          {
            cleanup: async () => {
              throw cleanupFailure;
            },
          },
          async () => {
            throw actionFailure;
          },
        ),
      );
    } catch (error) {
      failure = error;
    }
    expect(publicPhase1FailureDiagnostic(failure)).toBe(diagnostic);
    expect((failure as Error).cause).toBeInstanceOf(AggregateError);
    expect(((failure as Error).cause as AggregateError).errors).toEqual([
      actionFailure,
      cleanupFailure,
    ]);
  });

  test('does not swallow undefined schema-v2 action or owned-root cleanup failures', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const withSchemaV2OwnedRoot = producer.withOwnedArtifactRoot;
    expect(withSchemaV2OwnedRoot).toBeTypeOf('function');
    if (typeof withSchemaV2OwnedRoot !== 'function') {
      return;
    }

    let actionRejected = false;
    try {
      await withSchemaV2OwnedRoot({ cleanup: async () => undefined }, async () => {
        throw undefined;
      });
    } catch (error) {
      actionRejected = true;
      expect(error).toBeUndefined();
    }
    expect(actionRejected).toBe(true);

    let cleanupRejected = false;
    try {
      await withSchemaV2OwnedRoot(
        {
          cleanup: async () => {
            throw undefined;
          },
        },
        async () => 'result',
      );
    } catch (error) {
      cleanupRejected = true;
      expect(error).toBeUndefined();
    }
    expect(cleanupRejected).toBe(true);
  });

  test('isolates Cargo credentials while using the resolved Rust toolchain', () => {
    const root = mkdtempSync(join(tmpdir(), 'phase1-safe-environment-'));
    try {
      const staging = {
        COVEN_WINDOWS_STATUS_STAGING_DIR: 'C:\\bound\\status-staging',
        COVEN_WINDOWS_STATUS_STAGING_SUPERVISOR_SID: 'S-1-5-21-100-200-300-1001',
      };
      const environment = safeEnvironment(root, staging);
      expect(environment).toMatchObject(staging);

      expect(environment.CARGO_HOME).toBe(resolve(root, 'cargo-home'));
      expect(environment.RUSTUP_HOME).toBeUndefined();
      expect(environment.HOME).toBe(resolve(root, 'home'));
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  test.skipIf(skipWithoutRustup).each([
    ['schema-v1', 'supervisor'],
    ['schema-v1', 'empty'],
    ['schema-v2', 'supervisor'],
    ['schema-v2', 'empty'],
  ] as const)('%s preserves resolved Cargo ahead of the %s PATH', (schema, pathKind) => {
    const root = mkdtempSync(join(tmpdir(), 'phase1-cargo-path-'));
    try {
      const cargoPath = realpathSync(
        execFileSync('rustup', ['which', 'cargo'], { encoding: 'utf8' }).trim(),
      );
      const supervisorPath = pathKind === 'empty' ? '' : resolve(root, 'supervisor-tools');
      if (supervisorPath !== '') mkdirSync(supervisorPath);
      const buildEnvironment: typeof safeEnvironment =
        schema === 'schema-v1' ? safeEnvironment : schemaV2Producer.safeEnvironment;
      const environment = buildEnvironment(root, { PATH: supervisorPath });
      const expectedPath = [dirname(cargoPath), supervisorPath].filter(Boolean).join(delimiter);
      expect(environment.PATH).toBe(expectedPath);
      expect(environment.RUSTUP_HOME).toBeUndefined();
      expect(environment.CARGO_HOME).toBe(resolve(root, 'cargo-home'));
      const result = spawnSync('cargo', ['--version'], {
        cwd: root,
        env: environment,
        encoding: 'utf8',
        timeout: 10_000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stdout).toBe(execFileSync(cargoPath, ['--version'], { encoding: 'utf8' }));
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  test('uses fixed resource limits for the Cave release build', () => {
    expect(
      caveBuildEnvironment({
        PATH: '/safe/bin',
        NODE_OPTIONS: '--require=/private/injection.cjs',
        CIRCLE_NODE_TOTAL: '999',
      }),
    ).toEqual({
      PATH: '/safe/bin',
      NODE_OPTIONS: '--max-old-space-size=6144',
      CIRCLE_NODE_TOTAL: '2',
    });
  });

  test('runs the schema-v2 Cave build through pinned pnpm without a nested Corepack lookup', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const schemaV2CaveBuildEnvironment = producer.schemaV2CaveBuildEnvironment;
    expect(schemaV2CaveBuildEnvironment).toBeTypeOf('function');
    if (typeof schemaV2CaveBuildEnvironment !== 'function') {
      return;
    }
    expect(
      schemaV2CaveBuildEnvironment(
        {
          HOME: '/safe/home',
          PATH: '/safe/bin',
          NODE_OPTIONS: '--require=/private/injection.cjs',
          CIRCLE_NODE_TOTAL: '999',
        },
        'linux',
      ),
    ).toEqual({
      HOME: '/safe/home',
      COVEN_HOME: '/safe/home/.coven',
      COVEN_CAVE_HOME: '/safe/home/.coven/cave',
      PATH: '/safe/bin',
      NODE_OPTIONS: '--max-old-space-size=6144',
      CIRCLE_NODE_TOTAL: '2',
      COVEN_CAVE_CLIENT_V1_COMPATIBILITY_CONTROL: '1',
    });
    expect(
      schemaV2CaveBuildEnvironment({ HOME: resolve(projectRoot, 'cave-build-test-home') }),
    ).toEqual(
      expect.objectContaining({
        NODE_OPTIONS: '--max-old-space-size=6144',
        CIRCLE_NODE_TOTAL: '2',
        COVEN_CAVE_CLIENT_V1_COMPATIBILITY_CONTROL: '1',
      }),
    );

    const source = readFileSync(
      resolve(projectRoot, 'scripts/phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const packagingStart = source.indexOf("  onStage('phase1.packaging.cave-install.failed');");
    const packagingEnd = source.indexOf("  onStage('phase1.packaging.chat-install.failed');");
    expect(packagingStart).toBeGreaterThanOrEqual(0);
    expect(packagingEnd).toBeGreaterThan(packagingStart);
    const packaging = source.slice(packagingStart, packagingEnd);
    expect(packaging).toContain('await retryCaveBuildOnceOnFontFetch(() =>');
    expect(packaging).toContain(
      "runCommand(artifactRoot, 'Cave conformance package', 'pnpm', ['build'],",
    );
    expect(packaging).not.toContain("['build:conformance']");
  });

  test('bounds Windows native build output without changing Unix or schema-v1 profiles', async () => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = (await import('../scripts/phase1-schema-v2-producer.mjs')) as Record<
      string,
      unknown
    >;
    const nativeBuildEnvironment = producer.schemaV2NativeBuildEnvironment;
    expect(nativeBuildEnvironment).toBeTypeOf('function');
    if (typeof nativeBuildEnvironment !== 'function') {
      throw new Error('Missing schema-v2 native build environment.');
    }
    const environment = {
      PATH: '/safe/bin',
      CARGO_PROFILE_DEV_DEBUG: '2',
      CARGO_INCREMENTAL: '1',
      CARGO_PROFILE_DEV_OPT_LEVEL: '0',
      CARGO_PROFILE_DEV_DEBUG_ASSERTIONS: 'true',
    };
    const windowsEnvironment = {
      ...environment,
      CARGO_PROFILE_DEV_DEBUG: '0',
      CARGO_INCREMENTAL: '0',
    };
    expect(nativeBuildEnvironment(environment, 'win32')).toEqual(windowsEnvironment);
    expect(nativeBuildEnvironment(environment, 'linux')).toBe(environment);
    expect(nativeBuildEnvironment(environment, 'darwin')).toBe(environment);
    expect(nativeBuildEnvironment(environment)).toEqual(
      process.platform === 'win32' ? windowsEnvironment : environment,
    );
    expect(environment.CARGO_PROFILE_DEV_DEBUG).toBe('2');
    expect(environment.CARGO_INCREMENTAL).toBe('1');

    const source = readFileSync(
      resolve(projectRoot, 'scripts/phase1-schema-v2-producer.mjs'),
      'utf8',
    );
    const packaging = source.slice(
      source.indexOf('async function packageLockedArtifacts('),
      source.indexOf('async function runCaveAuthorityMatrix('),
    );
    expect(packaging).toMatch(
      /const nativeBuildEnvironment = schemaV2\s*\?\s*schemaV2NativeBuildEnvironment\(environment\)\s*:\s*environment/u,
    );
    for (const target of ['chatTarget', 'covenTarget']) {
      expect(packaging).toContain(
        `env: { ...nativeBuildEnvironment, CARGO_TARGET_DIR: ${target} }`,
      );
    }
    expect(packaging).toContain('renameSync(builtNativeRpcPath, nativeRpcPath);');
    expect(packaging).toContain('rmSync(chatTarget, { recursive: true });');
    expect(packaging).toContain('renameSync(builtCovenBinaryPath, covenBinaryPath);');
    expect(packaging).toContain('rmSync(covenTarget, { recursive: true });');
    expect(source).toMatch(
      /const observationEnvironment = \{\s*\.\.\.schemaV2NativeBuildEnvironment\(environment\),\s*CARGO_TARGET_DIR:/u,
    );
  });

  test.each([
    ['create status replacement home: private error', 'setup'],
    ['write current status: private error', 'setup'],
    ['assertion `left != right` failed: open status reader', 'reader-open'],
    ['status replacement should wait for the active reader', 'early-result'],
    ['status replacement result: Timeout', 'result-timeout'],
    ['status replacement result: Disconnected', 'result-disconnected'],
    ...[
      'create-temporary-file',
      'write-contents',
      'write-newline',
      'sync-temporary-file',
      'convert-security-descriptor',
      'open-process-token',
      'read-process-token',
      'apply-owner-only-security',
      'replace-status-file',
    ].flatMap((operation) =>
      [
        [2, 'file-not-found'],
        [3, 'path-not-found'],
        [5, 'access-denied'],
        [32, 'sharing-violation'],
        [1307, 'invalid-owner'],
        [1314, 'privilege-not-held'],
      ].map(([code, category]) => [
        `replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status: ${operation}", source: Os { code: ${code}, kind: Other, message: "private message" } }`,
        `writer-error.${operation}.${category}`,
      ]),
    ),
    ...['private-operation', 'replace-status-file.extra', '', 'replace-status-file '].map(
      (operation) => [
        `replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status: ${operation}", source: Os { code: 5, kind: Other, message: "private message" } }`,
        'writer-error',
      ],
    ),
    ['replace status after reader closes: private writer error', 'writer-error'],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\u{1b}" } }',
      'writer-error.access-denied',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\u{202e}" } }',
      'writer-error.access-denied',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\u{10ffff}" } }',
      'writer-error.access-denied',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\x1b" } }',
      'writer-error.access-denied',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\u{d800}" } }',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\u{110000}" } }',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\u{}" } }',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\x80" } }',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\\\u{d800}" } }',
      'writer-error.access-denied',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\q" } }',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "private\\u{zz}" } }',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: PermissionDenied, message: "path C:\\\\private\\\\file and \\"quote\\"" } }',
      'writer-error.access-denied',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: ',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: Other',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: Other, message: "unterminated',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: Other, message: "private" }',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: Other, message: "private" } } trailing',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 5, kind: Other, message: "private message" } }',
      'writer-error.access-denied',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 32, kind: Other, message: "private message" } }',
      'writer-error.sharing-violation',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 1314, kind: Other, message: "private message" } }',
      'writer-error.privilege-not-held',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 1307, kind: Other, message: "private message" } }',
      'writer-error.invalid-owner',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 2, kind: Other, message: "private message" } }',
      'writer-error.file-not-found',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 3, kind: Other, message: "private message" } }',
      'writer-error.path-not-found',
    ],
    ['replace status after reader closes: private writer error code: 5', 'writer-error'],
    [
      'replace status after reader closes: Io { operation: "wrong operation", source: Os { code: 5, kind: Other, message: "private" } }',
      'writer-error',
    ],
    [
      'replace status after reader closes: Io { operation: "failed to write owner-only Windows daemon status", source: Os { code: 999999, kind: Other, message: "code: 5" } }',
      'writer-error',
    ],
    ['status replacement thread: private join error', 'writer-join'],
    ['read replaced status: private error', 'readback'],
    ['assertion `left == right` failed', 'content'],
    ['remove status replacement home: private error', 'cleanup'],
  ])('classifies bounded status replacement panic %s', async (message, category) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const name = 'discovery::tests::status_file_reader_allows_an_atomic_status_replacement';
    const error = new producer.CommandExecutionError(
      `Coven native trust observation tests ${name}`,
      {
        code: 101,
        signal: null,
        stdout: `test ${name} ... FAILED\n\n---- ${name} stdout ----\nthread '${name}' (3156804) panicked at crates/coven-client/src/discovery.rs:2084:9:\n${message}\nprivate trailing payload\n`,
        stderr: '',
      },
    );
    const actual = producer.schemaV2FailureDiagnostic(
      error,
      'phase1.runtime-observations.coven-rust-tests.failed',
    );
    expect(actual).toBe(
      `phase1.runtime-observations.coven-rust-tests.status-replacement.assertion.${category}`,
    );
    expect(publicPhase1FailureDiagnostic(new Error(actual))).toBe(actual);
    expect(actual).not.toContain('private');
  });

  test.each(['wrong-thread', 'wrong-file', 'unknown-message', 'unattributed-message'])(
    'keeps status replacement panic %s unclassified',
    async (variant) => {
      // @ts-expect-error The executable script intentionally has no declaration file.
      const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
      const name = 'discovery::tests::status_file_reader_allows_an_atomic_status_replacement';
      const thread = variant === 'wrong-thread' ? 'unrelated_test' : name;
      const file = variant === 'wrong-file' ? 'status.rs' : 'discovery.rs';
      const header =
        variant === 'unattributed-message'
          ? ''
          : `thread '${thread}' (3156804) panicked at crates/coven-client/src/${file}:2084:9:\n`;
      const message =
        variant === 'unknown-message'
          ? 'private unknown message'
          : 'status replacement should wait for the active reader';
      const error = new producer.CommandExecutionError(
        `Coven native trust observation tests ${name}`,
        {
          code: 101,
          signal: null,
          stdout: `test ${name} ... FAILED\n${header}${message}\n`,
          stderr: '',
        },
      );
      expect(
        producer.schemaV2FailureDiagnostic(
          error,
          'phase1.runtime-observations.coven-rust-tests.failed',
        ),
      ).toBe('phase1.runtime-observations.coven-rust-tests.status-replacement.test-failed');
    },
  );

  test.each([
    ['legacy_v1_case_check_rejects_sensitive_or_unverifiable_ancestors', 'legacy-case'],
    ['recorded_windows_pipe_candidates_accept_only_coven_stable_or_legacy_shapes', 'pipe-shapes'],
    ['recorded_daemon_status_rejects_a_stable_pipe_for_another_profile', 'profile-pipe'],
    [
      'windows_security_inspection_waits_are_finite_and_preserve_submillisecond_budget',
      'inspection-wait',
    ],
    ['status_file_reader_allows_an_atomic_status_replacement', 'status-replacement'],
  ])('identifies bounded Coven observation failure for %s', async (name, category) => {
    // @ts-expect-error The executable script intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const stage = 'phase1.runtime-observations.coven-rust-tests.failed';
    const testName = `discovery::tests::${name}`;
    const label = `Coven native trust observation tests ${testName}`;
    const base = `phase1.runtime-observations.coven-rust-tests.${category}`;
    for (const [reason, stdout, stderr, expected] of [
      [undefined, `test ${testName} ... FAILED\n`, 'private assertion payload', 'test-failed'],
      [undefined, '', 'error[E0308]: private compiler payload', 'compile'],
      ['timeout', `test ${testName} ... FAILED\n`, 'private timeout payload', 'timeout'],
      [undefined, 'unrecognized private test output', '', 'unknown'],
      [undefined, 'test discovery::tests::unselected ... FAILED\n', '', 'unknown'],
      ['stdout-limit', `test ${testName} ... FAILED\n`, 'private output', 'output-limit'],
      ['tracking', '', '', 'tracking'],
    ]) {
      const error = new producer.CommandExecutionError(label, {
        reason,
        code: 101,
        signal: null,
        stdout,
        stderr,
      });
      const actual = producer.schemaV2FailureDiagnostic(error, stage);
      expect(actual).toBe(`${base}.${expected}`);
      expect(publicPhase1FailureDiagnostic(new Error(actual, { cause: error }))).toBe(actual);
      expect(actual).not.toContain('private');
    }
    const missing = new Error(`Coven native trust observation tests did not execute ${testName}.`);
    expect(producer.schemaV2FailureDiagnostic(missing, stage)).toBe(`${base}.not-observed`);
    expect(publicPhase1FailureDiagnostic(new Error(`${base}.not-observed`))).toBe(
      `${base}.not-observed`,
    );
    expect(publicPhase1FailureDiagnostic(new Error(`${base}.private-payload`))).toBeUndefined();
    expect(producer.schemaV2FailureDiagnostic(new Error('private arbitrary failure'), stage)).toBe(
      stage,
    );
    expect(
      producer.schemaV2FailureDiagnostic(
        new producer.CommandExecutionError('private unknown test', {
          reason: undefined,
          code: 101,
          signal: null,
          stdout: `test ${testName} ... FAILED\n`,
          stderr: '',
        }),
        stage,
      ),
    ).toBe(stage);
  });

  test.each(['ENOENT', 'EACCES', 'EPERM', 'EINVAL', 'E2BIG', 'ENOMEM', 'private-path'])(
    'bounds Coven observation launch error %s',
    (spawnCode) => {
      const base = 'phase1.runtime-observations.coven-rust-tests.legacy-case';
      const error = new schemaV2Producer.CommandExecutionError(
        'Coven native trust observation tests discovery::tests::legacy_v1_case_check_rejects_sensitive_or_unverifiable_ancestors',
        { reason: 'spawn', spawnCode, code: null, signal: null, stdout: '', stderr: '' },
      );
      const expected =
        spawnCode === 'private-path' ? `${base}.spawn` : `${base}.spawn.${spawnCode.toLowerCase()}`;
      expect(
        schemaV2Producer.schemaV2FailureDiagnostic(
          error,
          'phase1.runtime-observations.coven-rust-tests.failed',
        ),
      ).toBe(expected);
      expect(publicPhase1FailureDiagnostic(new Error(expected))).toBe(expected);
      expect(
        publicPhase1FailureDiagnostic(new Error(`${base}.spawn.private-path`)),
      ).toBeUndefined();
    },
  );

  test('retains the bounded spawn error code from a missing executable', async () => {
    const owner = createProcessOwnedArtifactRoot({ prefix: 'p1spawn' });
    try {
      await expect(
        schemaV2Producer.runSchemaV2CommandForTest(
          owner,
          resolve(owner.rootPath, 'missing-executable'),
          [],
          { cwd: owner.rootPath },
        ),
      ).rejects.toMatchObject({ result: { reason: 'spawn', spawnCode: 'ENOENT' } });
    } finally {
      await owner.cleanup();
    }
  });

  test('tracks bounded schema-v2 observation substages without exposing command output', () => {
    const source = readFileSync(
      resolve(projectRoot, 'scripts', 'phase1-schema-v2-producer.mjs'),
      'utf8',
    );

    for (const stage of [
      'phase1.runtime-observations.sdk-install.failed',
      'phase1.runtime-observations.chat-install.failed',
      'phase1.runtime-observations.sdk-tests.failed',
      'phase1.runtime-observations.chat-tests.failed',
      'phase1.runtime-observations.chat-rust-tests.failed',
      'phase1.runtime-observations.coven-rust-tests.failed',
      'phase1.runtime-observations.cleanup.failed',
    ]) {
      expect(publicPhase1FailureDiagnostic(new Error(stage))).toBe(stage);
      expect(source).toContain(`onStage('${stage}')`);
    }
    expect(source).toContain(
      ['        (stage) => {', '          activeStage = stage;', '        },'].join('\n'),
    );
  });

  test('uses the operator home only for isolated macOS keychain process tests', () => {
    const isolated = { HOME: '/isolated/home', CARGO_HOME: '/isolated/cargo' };
    expect(nativeAdapterTestEnvironment(isolated, 'darwin', { HOME: '/operator/home' })).toEqual({
      HOME: '/operator/home',
      CARGO_HOME: '/isolated/cargo',
    });
    expect(nativeAdapterTestEnvironment(isolated, 'linux', { HOME: '/operator/home' })).toBe(
      isolated,
    );
    expect(() => nativeAdapterTestEnvironment(isolated, 'darwin', { HOME: 'relative' })).toThrow(
      'phase1.packaging.native-test-home.invalid',
    );
  });

  test('resolves absent and empty RUSTUP_HOME through absolute HOME', () => {
    expect(resolveRustupHome({ HOME: '/reviewed/home' })).toBe('/reviewed/home/.rustup');
    expect(resolveRustupHome({ HOME: '/reviewed/home', RUSTUP_HOME: '' })).toBe(
      '/reviewed/home/.rustup',
    );
    expect(resolveRustupHome({ HOME: '/reviewed/home', RUSTUP_HOME: '/reviewed/rustup' })).toBe(
      '/reviewed/rustup',
    );
  });

  test('rejects relative or non-canonical Rustup homes', () => {
    for (const rustupHome of ['relative/rustup', '/reviewed/../rustup']) {
      expect(() => resolveRustupHome({ HOME: '/reviewed/home', RUSTUP_HOME: rustupHome })).toThrow(
        'phase1.environment.rustup-home.invalid',
      );
    }
  });

  test.skipIf(process.platform === 'win32')(
    'launcher with empty CI RUSTUP_HOME reaches a later reviewed failure',
    () => {
      const root = resolve(projectRoot, 'test-results', 'phase1-empty-rustup', randomUUID());
      const missingSdk = resolve(root, 'missing-sdk');
      const launcher = resolve(projectRoot, 'scripts', 'phase1-conformance-launcher.sh');
      try {
        mkdirSync(root, { recursive: true });
        let failure: unknown;
        try {
          execFileSync('/bin/sh', [launcher, process.execPath, '--sdk-root', missingSdk], {
            cwd: projectRoot,
            env: { ...process.env, RUSTUP_HOME: '' },
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 30_000,
          });
        } catch (error) {
          failure = error;
        }
        expect(failure).toMatchObject({ stderr: expect.any(String) });
        const stderr = String((failure as { stderr: string }).stderr);
        expect(stderr).toMatch(
          /phase1\.stage\.(?:native-provider|harness-authority|checkouts)\.failed/u,
        );
        expect(stderr).not.toContain('phase1.environment.rust-toolchain.failed');
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    },
    30_000,
  );

  test('allows cold isolated Cargo builds to exceed the general command deadline', () => {
    expect(cargoBuildTimeoutMs).toBeGreaterThan(20 * 60_000);
  });
});

describe('schema-v2 bounded Cave startup exit details', () => {
  const prefix = 'client-v1-conformance: Cave exited before readiness.';
  const exits = ['zero', 'nonzero', 'signal', 'windows-crash', 'unknown'];
  const errors = [
    'not-observed',
    'output-limit',
    'address-in-use',
    'access-denied',
    'out-of-memory',
    'module-not-found',
    'other',
  ];

  test.each(exits.flatMap((exit) => errors.map((stderr) => [exit, stderr])))(
    'retains finite exit %s and stderr %s through every public gate',
    async (exit, stderr) => {
      // @ts-expect-error Executable module intentionally has no declaration file.
      const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
      const expected = `phase1.cave-authority.startup.exit.status.${exit}.stderr.${stderr}`;
      const error = new producer.CommandExecutionError('private command label', {
        code: 1,
        signal: null,
        stdout: '',
        stderr: `${prefix} [exit=${exit}; stderr=${stderr}]`,
      });
      const actual = producer.schemaV2FailureDiagnostic(
        error,
        'phase1.stage.cave-authority.failed',
      );
      expect(actual).toBe(expected);
      expect(publicPhase1FailureDiagnostic(new Error(actual))).toBe(expected);
      expect(extractVerifiedRunnerDiagnostic(`phase1-conformance: ${actual}`)).toBe(expected);
      expect(producer.wrapInfrastructureFailure(new Error(actual), {}).message).toBe(expected);
      expect(publicPhase1FailureDiagnostic(new Error(`${actual}: private secret`))).toBeUndefined();
    },
  );

  test.each([
    '',
    ' [exit=private-secret; stderr=access-denied]',
    ' [exit=nonzero; stderr=private-secret]',
    ' [exit=nonzero; stderr=access-denied] private-secret',
    ' [stderr=access-denied; exit=nonzero]',
    ' [exit=nonzero;stderr=access-denied]',
  ])('keeps absent or malformed details private: %s', async (suffix) => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    expect(producer.classifyCavePreAssertionFailure(`${prefix}${suffix}`)).toBe(
      'phase1.cave-authority.startup.exit',
    );
  });

  test('preserves the first startup failure instead of promoting later exit detail', async () => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    expect(
      producer.classifyCavePreAssertionFailure(
        'client-v1-conformance: Cave health is not ready.\n' +
          `${prefix} [exit=nonzero; stderr=access-denied]`,
      ),
    ).toBe('phase1.cave-authority.startup.health');
  });

  test('captures bounded Cave exit details through actual Node pipes', async () => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const owner = createProcessOwnedArtifactRoot({ prefix: 'p1exit' });
    try {
      const error = await producer
        .runSchemaV2CommandForTest(
          owner,
          process.execPath,
          [
            '-e',
            `
          process.stderr.write('private fixture output\\nclient-v1-conformance: Cave exited');
          setImmediate(() => {
            process.stderr.write(' before readiness. [exit=nonzero; stderr=access-denied]\\n');
            process.exitCode = 1;
          });
        `,
          ],
          { cwd: owner.rootPath },
        )
        .then(
          () => {
            throw new Error('The failing fixture unexpectedly succeeded.');
          },
          (failure: unknown) => failure,
        );
      const diagnostic = producer.schemaV2FailureDiagnostic(
        error,
        'phase1.stage.cave-authority.failed',
      );
      expect(diagnostic).toBe(
        'phase1.cave-authority.startup.exit.status.nonzero.stderr.access-denied',
      );
      expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(diagnostic);
      expect(diagnostic).not.toContain('private fixture');
    } finally {
      await owner.cleanup();
    }
  });

  test.each([
    ['timeout', 'timeout'],
    ['stderr-limit', 'output-limit'],
    ['supervisor-termination', 'supervisor'],
  ])('does not replace command failure %s with child startup detail', async (reason, expected) => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const error = new producer.CommandExecutionError('private command label', {
      code: 1,
      signal: null,
      reason,
      stdout: '',
      stderr: `${prefix} [exit=nonzero; stderr=access-denied]`,
    });
    expect(producer.schemaV2FailureDiagnostic(error, 'phase1.stage.cave-authority.failed')).toBe(
      `phase1.cave-authority.${expected}`,
    );
  });
});

describe('schema-v2 bounded Cave discovery details', () => {
  const reads = [
    'not-found',
    'access-denied',
    'operation-not-permitted',
    'not-directory',
    'other-read-error',
    'invalid-json',
    'invalid-shape',
  ];
  const publications = [
    'not-observed',
    'output-limit',
    'disabled-other',
    'root-owner-unverified',
    'root-owner-shared',
    'target-owner-unverified',
    'target-owner-shared',
    'root-not-directory',
    'root-symlink',
    'target-not-file',
    'endpoint-invalid',
    'authority-init',
  ];
  const prefix = 'client-v1-conformance: Client v1 discovery record is not published.';

  test.each(reads.flatMap((read) => publications.map((publication) => [read, publication])))(
    'retains fixed read %s and publication %s categories through both public gates',
    async (read, publication) => {
      // @ts-expect-error Executable module intentionally has no declaration file.
      const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
      const error = new producer.CommandExecutionError('private command label', {
        code: 1,
        signal: null,
        stdout: '',
        stderr: `${prefix} [read=${read}; publication=${publication}]`,
      });
      const expected = `phase1.cave-authority.startup.discovery.missing.read.${read}.publication.${publication}`;
      const actual = producer.schemaV2FailureDiagnostic(
        error,
        'phase1.stage.cave-authority.failed',
      );
      expect(actual).toBe(expected);
      expect(publicPhase1FailureDiagnostic(new Error(actual))).toBe(expected);
      expect(extractVerifiedRunnerDiagnostic(`phase1-conformance: ${actual}`)).toBe(expected);
      expect(
        publicPhase1FailureDiagnostic(
          new CommandExecutionError('private command label', {
            code: 1,
            signal: null,
            stdout: '',
            stderr: `phase1-conformance: ${actual}`,
          }),
        ),
      ).toBe(expected);
      expect(producer.wrapInfrastructureFailure(new Error(actual), {}).message).toBe(expected);
      expect(publicPhase1FailureDiagnostic(new Error(`${actual}: private secret`))).toBeUndefined();
      expect(
        extractVerifiedRunnerDiagnostic(`phase1-conformance: ${actual}: private secret`),
      ).toBeUndefined();
    },
  );

  test.each([
    ['[read=private-secret; publication=not-observed]', ''],
    ['[read=not-found; publication=private-secret]', ''],
    ['[read=not-found; publication=not-observed] private-secret', ''],
    ['[read=not-found; publication=not-observed; token=private-secret]', ''],
    ['[publication=not-observed; read=not-found]', ''],
    ['[read=not-found;publication=not-observed]', ''],
    [
      '[read=not-found; publication=not-observed]\nprivate-secret',
      '.read.not-found.publication.not-observed',
    ],
  ])('keeps unknown or malformed detail private: %s', async (suffix, detail) => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const actual = producer.classifyCavePreAssertionFailure(`${prefix} ${suffix}`);
    expect(actual).not.toContain('private-secret');
    expect(actual).toBe(`phase1.cave-authority.startup.discovery.missing${detail}`);
  });

  test.each([
    ['timeout', '', 'timeout'],
    ['stderr-limit', '', 'output-limit'],
    ['supervisor-termination', '', 'supervisor'],
    [undefined, 'FAIL pairing.private', 'assertion.pairing'],
    [undefined, 'ok pairing.private', 'exit-nonzero'],
  ])('preserves command and assertion precedence for %s / %s', async (reason, stdout, category) => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const error = new producer.CommandExecutionError('private label', {
      reason,
      code: 1,
      signal: null,
      stdout,
      stderr: `${prefix} [read=not-found; publication=root-owner-unverified]`,
    });
    expect(producer.schemaV2FailureDiagnostic(error, 'phase1.stage.cave-authority.failed')).toBe(
      `phase1.cave-authority.${category}`,
    );
  });
});

describe('schema-v2 bounded Cave authority diagnostics', () => {
  test.each([
    ['timeout', '', 'timeout'],
    ['timeout', 'FAIL pairing.private', 'timeout'],
    ['stdout-limit', '', 'output-limit'],
    ['stderr-limit', '', 'output-limit'],
    ['spawn', '', 'spawn'],
    ['tracking', '', 'spawn'],
    ['supervisor-termination', '', 'supervisor'],
    ['termination', '', 'supervisor'],
    [undefined, 'FAIL pairing.ttl-poll-expired private secret', 'assertion.pairing'],
    [undefined, 'FAIL health.identity private path', 'assertion.health'],
    [undefined, 'FAIL pairing.a\nFAIL health.b', 'assertion.multiple'],
    [undefined, 'FAIL arbitrary.private-id', 'assertion.unknown'],
    [undefined, 'FAIL pairing.a\nFAIL unknown.private', 'assertion.unknown'],
    [undefined, 'ok pairing.a', 'exit-nonzero'],
    [undefined, 'private token and path', 'phase.setup'],
    [undefined, 'FAIL pairing.a\nFAIL pairing.a', 'output.invalid'],
  ])('classifies %s / %s without copying output', async (reason, stdout, category) => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const error = new producer.CommandExecutionError('private command label', {
      reason,
      code: 1,
      signal: null,
      stdout,
      stderr: 'private credentials',
    });
    const diagnostic = producer.schemaV2FailureDiagnostic(
      error,
      'phase1.stage.cave-authority.failed',
    );
    expect(diagnostic).toBe(`phase1.cave-authority.${category}`);
    expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(diagnostic);
    expect(
      publicPhase1FailureDiagnostic(new Error(`${diagnostic}: private secret`)),
    ).toBeUndefined();
    expect(producer.wrapInfrastructureFailure(new Error(diagnostic), {}).message).toBe(diagnostic);
  });

  test.each([
    ['', 'client-v1-conformance: Cave readiness timed out after 120 seconds.', 'startup.timeout'],
    ['', 'client-v1-conformance: Cave exited before readiness. private path', 'startup.exit'],
    ['', 'client-v1-conformance: Cave health is not ready.', 'startup.health'],
    [
      '',
      'client-v1-conformance: Client v1 discovery record is not published.',
      'startup.discovery.missing',
    ],
    [
      '',
      'client-v1-conformance: Client v1 discovery endpoint does not match the listening Cave.',
      'startup.discovery.endpoint',
    ],
    [
      '',
      'client-v1-conformance: Client v1 discovery pid does not match the launched Cave.',
      'startup.discovery.pid',
    ],
    ['', 'client-v1-conformance: pairing creation answered 500: unlink private path', 'pairing'],
    ['', 'client-v1-conformance: private path contains rmdir and ECONNRESET', 'phase.setup'],
    ['', 'client-v1-conformance: connect ECONNREFUSED 127.0.0.1:1', 'request'],
    [
      'client-v1-conformance: phase B (admin token configured) on http://127.0.0.1:1',
      "client-v1-conformance: EPERM: operation not permitted, rmdir 'private path'",
      'cleanup',
    ],
    [
      'client-v1-conformance: phase B (admin token configured) on http://127.0.0.1:1',
      'client-v1-conformance: pairing creation answered 500: private response',
      'pairing',
    ],
    [
      'client-v1-conformance: phase B (admin token configured) on http://127.0.0.1:1',
      'client-v1-conformance: paging /private did not terminate within 50 pages',
      'reads',
    ],
    [
      'client-v1-conformance: phase B (admin token configured) on http://127.0.0.1:1',
      'client-v1-conformance: request timed out',
      'request',
    ],
    [
      'client-v1-conformance: phase A (no admin token) on http://127.0.0.1:1',
      'client-v1-conformance: private failure',
      'phase.unconfigured',
    ],
    [
      'client-v1-conformance: phase B (admin token configured) on http://127.0.0.1:1',
      'client-v1-conformance: private failure',
      'phase.configured',
    ],
    [
      [
        'client-v1-conformance: phase B (admin token configured) on http://127.0.0.1:1',
        'client-v1-conformance: phase A (no admin token) on http://127.0.0.1:2',
      ].join('\n'),
      'client-v1-conformance: private failure',
      'phase.unconfigured',
    ],
    [
      'private client-v1-conformance: phase B (admin token configured) on http://127.0.0.1:1',
      'client-v1-conformance: private failure',
      'phase.setup',
    ],
  ])('classifies pre-assertion Cave failure as %s / %s', async (stdout, stderr, category) => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const error = new producer.CommandExecutionError('private command label', {
      code: 1,
      signal: null,
      stdout,
      stderr,
    });
    const diagnostic = producer.schemaV2FailureDiagnostic(
      error,
      'phase1.stage.cave-authority.failed',
    );
    expect(diagnostic).toBe(`phase1.cave-authority.${category}`);
    expect(diagnostic).not.toContain('private');
    expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(diagnostic);
  });

  test('classifies signaled Cave exits without disclosing the signal text', async () => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const error = new producer.CommandExecutionError('private', {
      code: null,
      signal: 'private-signal',
      stdout: '',
      stderr: '',
    });
    const diagnostic = producer.schemaV2FailureDiagnostic(
      error,
      'phase1.stage.cave-authority.failed',
    );
    expect(diagnostic).toBe('phase1.cave-authority.signal');
    expect(publicPhase1FailureDiagnostic(new Error(diagnostic))).toBe(diagnostic);
  });

  test('does not relabel unrelated stages or unknown errors', async () => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    expect(
      producer.schemaV2FailureDiagnostic(
        new Error('private operator data'),
        'phase1.stage.cave-authority.failed',
      ),
    ).toBe('phase1.stage.cave-authority.failed');
    const error = new producer.CommandExecutionError('private', {
      code: 1,
      stdout: 'FAIL pairing.a',
      stderr: '',
    });
    expect(producer.schemaV2FailureDiagnostic(error, 'phase1.stage.native-scenarios.failed')).toBe(
      'phase1.stage.native-scenarios.failed',
    );
  });

  test('distinguishes missing and malformed records while retaining successful JSON', async () => {
    // @ts-expect-error Executable module intentionally has no declaration file.
    const producer = await import('../scripts/phase1-schema-v2-producer.mjs');
    const root = mkdtempSync(join(tmpdir(), 'cave-record-diagnostic-'));
    try {
      const path = join(root, 'record.json');
      expect(() => producer.readCaveAuthorityRecord(path)).toThrow(
        'phase1.cave-authority.record.read',
      );
      writeFileSync(path, 'private malformed record');
      expect(() => producer.readCaveAuthorityRecord(path)).toThrow(
        'phase1.cave-authority.record.invalid',
      );
      writeFileSync(path, '{"private":"unchanged"}');
      expect(producer.readCaveAuthorityRecord(path)).toEqual({ private: 'unchanged' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
