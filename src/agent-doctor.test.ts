import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  assessChecks,
  assessDeployment,
  assessIssue,
  assessRuntime,
  collectDoctor,
  formatDoctor,
} from '../scripts/agent-doctor.mjs';

describe('agent doctor delivery gates', () => {
  test('collector keeps denied evidence unknown and only requests read-only commands', () => {
    const root = mkdtempSync(join(tmpdir(), 'chat-doctor-test-'));
    const commands: Array<{ program: string; args: string[] }> = [];
    try {
      mkdirSync(join(root, '.git'));
      mkdirSync(join(root, 'src-tauri/src'), { recursive: true });
      mkdirSync(join(root, '.github/workflows'), { recursive: true });
      writeFileSync(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.34.0' }));
      writeFileSync(join(root, '.node-version'), '24.18.1');
      writeFileSync(join(root, 'rust-toolchain.toml'), 'channel = "1.95.0"');
      writeFileSync(
        join(root, 'src-tauri/src/coven_install.rs'),
        'const COVEN_VERSION: &str = "0.4.10";',
      );
      writeFileSync(join(root, '.github/workflows/ios.yml'), 'unknown policy');
      const run = (program: string, args: string[]) => {
        commands.push({ program, args });
        if (program === 'gh') return { ok: false, value: null };
        if (program !== 'git') return { ok: true, value: 'unavailable fixture version' };
        if (args.includes('--show-toplevel') || args.includes('--git-common-dir'))
          return { ok: true, value: args.includes('--git-common-dir') ? join(root, '.git') : root };
        if (args[0] === 'status') return { ok: false, value: null };
        if (args[0] === 'config') return { ok: false, value: null };
        if (args[0] === 'rev-parse' || args[0] === 'merge-base')
          return { ok: true, value: 'a'.repeat(40) };
        return { ok: true, value: '' };
      };
      const report = collectDoctor({ root, run, prNumber: 4 });
      expect(report.ci.head).toBeNull();
      expect(report.deployment.status).toBe('unknown');
      expect(report.checkout.dirty).toBeNull();
      expect(report.tracking.status).toBe('unknown');
      expect(report.ci.status).toBe('unknown');
      expect(report.runtime.installer.status).toBe('unknown');
      expect(commands.some((c) => c.program === 'gh')).toBe(true);
      expect(
        commands
          .filter((c) => c.program === 'gh')
          .every(
            (c) =>
              c.args.join(' ') === '--version' ||
              c.args.slice(0, 3).join(' ') === 'api --method GET',
          ),
      ).toBe(true);
      expect(
        commands
          .filter((c) => c.program === 'git')
          .every((c) =>
            [
              'rev-parse',
              'branch',
              'status',
              'worktree',
              'merge-base',
              'diff',
              'ls-files',
              'config',
            ].includes(c.args[0] ?? ''),
          ),
      ).toBe(true);
      expect(commands.some((c) => c.program === 'coven' || c.program === 'coven-code')).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('green source candidates cannot certify an unsupported installer runtime', () => {
    const report = assessRuntime({
      chatSha: 'a'.repeat(40),
      installerPin: '0.4.10',
      engineSetupPin: '0.8.0',
      required: ['run_budget_v1'],
      releases: [{ tag_name: 'v0.4.10', draft: false, prerelease: false }],
      receipts: [
        {
          scope: 'candidate',
          chatSha: 'a'.repeat(40),
          covenVersion: '0.5.2',
          capabilities: ['run_budget_v1'],
          outcome: 'passed',
          evidence: 'local candidate test',
          engineVersion: '0.9.3',
          covenSha: 'c'.repeat(40),
          engineSha: 'e'.repeat(40),
        },
        {
          scope: 'installer',
          chatSha: 'a'.repeat(40),
          covenVersion: '0.4.10',
          capabilities: [],
          outcome: 'passed',
          evidence: 'installer fixture',
          engineVersion: '0.8.0',
        },
      ],
    });
    expect(report.installer.status).toBe('blocked');
    expect(report.candidates[0]?.status).toBe('attested');
    expect(report.installer.detail).toContain('run_budget_v1');
  });

  test('a different engine cannot attest installer compatibility', () => {
    const sha = 'a'.repeat(40);
    const result = assessRuntime({
      chatSha: sha,
      installerPin: '1',
      engineSetupPin: '2',
      releases: [{ tag_name: 'v1' }],
      receipts: [
        {
          scope: 'installer',
          chatSha: sha,
          covenVersion: '1',
          engineVersion: '3',
          outcome: 'passed',
          evidence: 'fixture',
          capabilities: ['feature'],
        },
      ],
    });
    expect(result.installer.status).toBe('unknown');
  });

  test('an older owner releasing cannot clear the newest claimant', () => {
    const row = assessIssue(
      { number: 1, body: '> **State (2026-11-19):** Next: wait. Who: Alice.' },
      [
        { created_at: '2026-11-20', body: '**Claimed** by Bob (Codex)' },
        { created_at: '2026-11-21', body: '**Released** by Alice (Codex)' },
      ],
      [],
    );
    expect(row.owner).toBe('bob');
    expect(row.claim).toContain('Bob');
  });
  test('missing releases and mismatched receipts stay unknown', () => {
    const report = assessRuntime({
      chatSha: 'a'.repeat(40),
      installerPin: '0.4.10',
      required: [],
      releases: null,
      receipts: [
        {
          scope: 'installer',
          chatSha: 'b'.repeat(40),
          covenVersion: '0.4.10',
          engineVersion: '0.9.2',
          capabilities: [],
          outcome: 'passed',
          evidence: 'old test',
        },
      ],
    });
    expect(report.installer.status).toBe('unknown');
    expect(report.published.status).toBe('unknown');
  });

  test('skipped required checks are untested and denied rules are unknown', () => {
    expect(assessChecks(null, [], [], [], null).status).toBe('unknown');
    const report = assessChecks(
      ['Rust', 'Web checks'],
      [
        {
          name: 'Rust',
          conclusion: 'skipped',
          status: 'completed',
          started_at: '2026-11-19T00:00:00Z',
          head_sha: 'abc',
        },
        {
          name: 'Web checks',
          conclusion: 'success',
          status: 'completed',
          started_at: '2026-11-19T00:00:00Z',
          head_sha: 'abc',
        },
      ],
      [],
      [],
      [],
    );
    expect(report.status).toBe('blocked');
    expect(report.checks.find((c: { name: string }) => c.name === 'Rust')?.status).toBe('untested');
  });

  test('uses the newest check attempt rather than a superseded success', () => {
    const report = assessChecks(
      ['Rust'],
      [
        { id: 1, name: 'Rust', conclusion: 'success', started_at: '2026-11-18T00:00:00Z' },
        { id: 2, name: 'Rust', conclusion: 'failure', started_at: '2026-11-19T00:00:00Z' },
      ],
      [],
      [],
      [],
    );
    expect(report.status).toBe('blocked');
  });

  test('does not mask an in-progress check with a successful commit status', () => {
    expect(
      assessChecks(
        ['Rust'],
        [{ name: 'Rust', conclusion: null, status: 'in_progress' }],
        [{ context: 'Rust', state: 'success' }],
        [],
        [],
      ).status,
    ).toBe('blocked');
  });

  test('does not hide a failing commit status behind a successful check with the same name', () => {
    expect(
      assessChecks(
        ['Rust'],
        [{ name: 'Rust', conclusion: 'success', status: 'completed' }],
        [{ context: 'Rust', state: 'failure' }],
        [],
        [],
      ).status,
    ).toBe('blocked');
  });

  test('requires exact source identities for candidate receipts and publication for published receipts', () => {
    const report = assessRuntime({
      chatSha: 'a'.repeat(40),
      installerPin: '0.4.10',
      releases: [],
      receipts: [
        {
          scope: 'candidate',
          chatSha: 'a'.repeat(40),
          covenVersion: '0.5.2',
          engineVersion: '0.9.3',
          capabilities: [],
          outcome: 'passed',
          evidence: 'version only',
        },
        {
          scope: 'published',
          chatSha: 'a'.repeat(40),
          covenVersion: '99.0.0',
          engineVersion: '99.0.0',
          capabilities: [],
          outcome: 'passed',
          evidence: 'source build',
        },
      ],
    });
    expect(report.candidates[0]?.status).toBe('unknown');
    expect(report.publishedReceipts[0]?.status).toBe('blocked');
  });

  test('warns about TestFlight only for the current upload path, unknown on unrecognized workflow', () => {
    const workflow =
      "branches: [main]\npaths:\n - 'apps/ios/**'\n - 'src-tauri/**'\nif: github.event_name == 'push'\ngit diff --quiet \"$BEFORE\" \"$SHA\" -- apps/ios\nmode=upload";
    expect(assessDeployment(['apps/ios/Foo.swift'], workflow).status).toBe('blocked');
    expect(assessDeployment(['src-tauri/src/foo.rs'], workflow).detail).toContain(
      'no iOS app change',
    );
    expect(assessDeployment(['apps/ios/Foo.swift'], 'new workflow').status).toBe('unknown');
  });

  test('flags reverted completion and preserves an active claim', () => {
    const row = assessIssue(
      {
        number: 652,
        state: 'open',
        body: '> **State (2026-11-18):** Done: complete. Next: none. Who: previous session.',
        labels: [{ name: 'in-progress' }],
        updated_at: '2026-11-19T00:00:00Z',
      },
      [
        {
          body: '**Claimed** by release-owner (Codex). Next: wait for published runtime.',
          created_at: '2026-11-19T00:00:00Z',
        },
        {
          body: 'Reopened after revert #658. Reland only after published runtime support.',
          created_at: '2026-11-19T01:00:00Z',
        },
      ],
      [],
    );
    expect(row.warnings.join(' ')).toContain('contradict');
    expect(row.claim).toContain('release-owner');
    expect(row.nextAction).toContain('latest comment');
  });
});

describe('agent doctor path inventory', () => {
  const head = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  const renamed = { filename: 'notes.md', previous_filename: 'apps/ios/old.md', status: 'renamed' };
  function collect(
    diff: 'committed' | 'staged',
    files?: object[],
    count = files?.length,
    moved = false,
  ) {
    let reads = 0;
    return collectDoctor({
      ...(files ? { prNumber: 42 } : {}),
      run(program, args) {
        const ok = (value: string) => ({ ok: true, value });
        if (program === 'gh') {
          const path = args.at(-1);
          if (path?.endsWith('/pulls/42')) {
            reads++;
            return ok(
              JSON.stringify({
                number: 42,
                head: { sha: moved && reads > 1 ? base : head },
                base: { sha: base },
                changed_files: count,
              }),
            );
          }
          if (path?.includes('/pulls/42/files?')) return ok(JSON.stringify([files]));
          return { ok: false, value: null };
        }
        if (program !== 'git') return ok('0');
        if (args[0] === 'branch') return ok('fixture');
        if (args[0] === 'merge-base') return ok(base);
        if (args[0] === 'rev-parse')
          return args.includes('HEAD') ? ok(head) : { ok: false, value: null };
        if (args[0] === 'diff' && args.includes(base) === (diff === 'committed')) {
          return ok(
            args.includes('--no-renames')
              ? 'apps/ios/old.md\0src-tauri/src/setup.rs\0notes.md\0new.md\0'
              : 'notes.md\0new.md\0',
          );
        }
        return ok('');
      },
    });
  }
  test.each(['committed', 'staged'] as const)('counts both ends of %s renames', (diff) => {
    const report = collect(diff);
    expect(report.deployment.status).toBe('blocked');
    expect(report.ci).toMatchObject({ additionalCoverage: { ciFullNeeded: true } });
    expect(formatDoctor(report)).toContain('Changed paths require ci:full.');
  });
  test('distinguishes the selected PR from local changes', () => {
    const report = collect('staged', [{ filename: 'notes.md' }]);
    expect(report.deployment.status).toBe('observed');
    expect(formatDoctor(report)).toContain('Local deployment: blocked');
    expect(formatDoctor(report)).toContain('Changed paths do not require ci:full.');
    expect(collect('staged', [renamed]).deployment.status).toBe('blocked');
  });
  test('does not clear a partial, malformed or changing PR inventory', () => {
    const file = { filename: 'notes.md' };
    for (const report of [
      collect('staged', [file], 2),
      collect('staged', [file], 3001),
      collect('staged', [file], 1, true),
      collect('staged', [{ ...file, status: 'renamed' }]),
      collect('staged', [file, file]),
    ]) {
      expect(report.deployment.status).toBe('unknown');
      expect(report.ci).toMatchObject({ additionalCoverage: { ciFullNeeded: null } });
      expect(formatDoctor(report)).toContain(
        'Cannot determine whether changed paths require ci:full.',
      );
    }
  });
});

describe('agent doctor local evidence', () => {
  function local(git: (args: string[]) => string | null, root = process.cwd()) {
    return collectDoctor({
      root,
      offline: true,
      run(program, args) {
        const value = program === 'git' ? git(args) : '1.0.0';
        return { ok: value !== null, value };
      },
    });
  }
  test('reports a stale hooks override without exposing the custom directory', () => {
    const path = join(tmpdir(), 'private-old-checkout', 'hooks');
    const report = local((args) => {
      if (args.includes('core.hooksPath') || args.includes('--git-path')) return path;
      return null;
    });
    expect(report.hooks).toMatchObject({ status: 'observed', state: 'missing' });
    expect(formatDoctor(report)).toContain('core.hooksPath points to a missing directory');
    expect(JSON.stringify(report)).not.toContain('private-old-checkout');
  });
  test('distinguishes default and disabled hooks from missing directories', () => {
    function inspect(path: string | null) {
      return local((args) =>
        args.includes('core.hooksPath') || args.includes('--git-path') ? path : null,
      ).hooks;
    }
    expect(inspect('')).toMatchObject({ state: 'default' });
    expect(inspect('/dev/null')).toMatchObject({ state: 'disabled' });
    expect(inspect(tmpdir())).toMatchObject({ state: 'directory' });
    expect(inspect(join(process.cwd(), 'package.json'))).toMatchObject({ state: 'not-directory' });
    expect(inspect(null)).toMatchObject({ status: 'unknown' });
  });

  test('explains explicit signing without collecting key values or certifying a signature', () => {
    const report = local((args) => {
      if (args.includes('commit.gpgsign')) return 'false';
      if (args.includes('gpg.format')) return 'ssh';
      if (args.some((arg) => arg.includes('signingkey')))
        return args.includes('--name-only') ? 'user.signingkey' : 'private-key-location';
      return null;
    });
    expect(report.signing).toMatchObject({ status: 'unknown', automatic: false, format: 'ssh' });
    expect(formatDoctor(report)).toContain('git commit -S');
    expect(formatDoctor(report)).toContain('git verify-commit HEAD');
    expect(JSON.stringify(report)).not.toContain('private-key-location');
  });
  test('does not echo malformed signing settings or claim automatic verification', () => {
    const report = local((args) => {
      if (args.includes('commit.gpgsign')) return 'true';
      if (args.includes('gpg.format')) return 'private-format-value';
      return null;
    });
    expect(report.signing).toMatchObject({ status: 'unknown', automatic: true, format: null });
    expect(formatDoctor(report)).toContain('git verify-commit HEAD');
    expect(formatDoctor(report)).not.toContain('private-format-value');
    expect(JSON.stringify(report)).not.toContain('private-format-value');
  });

  test('keeps checkout evidence when a Git directory disappears during collection', () => {
    const report = local((args) => {
      if (args.includes('--show-toplevel')) return process.cwd();
      if (args.includes('--git-common-dir') || args.includes('--absolute-git-dir'))
        return join(tmpdir(), 'missing-common-directory-for-doctor');
      if (args[0] === 'status') return ' M notes.md';
      return null;
    });
    expect(report.checkout).toMatchObject({ isolation: 'unknown', dirty: true });
    expect(formatDoctor(report)).toContain('Cannot resolve Git directories');
  });

  test('does not mistake a separate primary Git directory for a linked checkout', () => {
    const root = mkdtempSync(join(tmpdir(), 'doctor-separate-'));
    try {
      const common = join(root, 'repository');
      mkdirSync(common);
      writeFileSync(join(root, '.git'), 'gitdir: repository\n');
      const report = local((args) => {
        if (args.includes('--show-toplevel')) return root;
        if (args.includes('--git-common-dir') || args.includes('--absolute-git-dir')) return common;
        return null;
      });
      expect(report.checkout.isolation).toBe('primary');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.each(['{ incomplete', 'null', '{"packageManager":3}', '{"packageManager":"npm@1.0.0"}'])(
    'retains independent observations with an unusable package pin (%s)',
    (manifest) => {
      const root = mkdtempSync(join(tmpdir(), 'doctor-pin-'));
      try {
        writeFileSync(join(root, 'package.json'), manifest);
        writeFileSync(join(root, '.node-version'), '1.0.0');
        writeFileSync(join(root, 'rust-toolchain.toml'), '');
        const report = local(() => null, root);
        expect(report.toolchains).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: 'pnpm', status: 'unknown', actual: '1.0.0' }),
            expect.objectContaining({ name: 'rust', status: 'unknown', actual: '1.0.0' }),
            expect.objectContaining({ name: 'node', status: 'observed', actual: '1.0.0' }),
          ]),
        );
        expect(formatDoctor(report)).toContain('Tool pin unavailable: pnpm');
        expect(formatDoctor(report)).not.toContain('Tool unavailable: pnpm');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test('keeps local evidence when the runtime policy cannot be parsed', () => {
    const root = mkdtempSync(join(tmpdir(), 'doctor-runtime-'));
    try {
      writeFileSync(join(root, 'runtime-compatibility.json'), '{ broken');
      const report = local((args) => (args[0] === 'status' ? '' : null), root);
      expect(report.checkout.dirty).toBe(false);
      expect(report.runtime.installer.status).toBe('unknown');
      expect(formatDoctor(report)).toContain('Cannot parse runtime-compatibility.json');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('an unknown installer pin is not a missing release named vnull', () => {
    const report = assessRuntime({ chatSha: 'a'.repeat(40), installerPin: null, releases: [] });
    expect(report.published.status).toBe('unknown');
    expect(report.published.detail).not.toContain('vnull');
  });
});
