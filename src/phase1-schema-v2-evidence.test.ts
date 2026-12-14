import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

import { describe, expect, test } from 'vitest';

import {
  REQUIRED_PHASE1_ASSERTION_IDS,
  validatePhase1SanitizedReport,
} from '../scripts/phase1-artifact-secret-scan.mjs';
import {
  buildObservedSchemaV2Assertions,
  publicPhase1FailureDiagnostic,
} from '../scripts/phase1-conformance.mjs';
import { readPhase1ConformanceLock } from '../scripts/phase1-conformance-lock.mjs';
import {
  assertSdkContractMatchesPhase1Lock,
  buildSchemaV2PlatformEvidence,
  createObservedAssertionRecorder,
  loadSdkEvidenceContract,
  serializeValidatedSchemaV2PlatformEvidence,
  validateCaveRecord,
} from '../scripts/phase1-schema-v2-evidence.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sdkSourceFixtureRoot = resolve(projectRoot, 'src', 'test', 'fixtures', 'sdk-c614dfe7');
const sdkSourceLockFixturePath = resolve(
  sdkSourceFixtureRoot,
  'client-v1-cross-repository-lock.json.fixture',
);
const sdkSourceLockProvenancePath = resolve(
  sdkSourceFixtureRoot,
  'client-v1-cross-repository-lock.provenance.json',
);
const validatorRoot =
  process.env.OPENCOVEN_SDK_VALIDATOR_ROOT ??
  resolve(projectRoot, '..', 'build-conformance-contract');
const validatorAvailable = existsSync(
  resolve(validatorRoot, 'scripts', 'conformance-contract.mjs'),
);
const validatorCommit = validatorAvailable
  ? execFileSync('git', ['-C', validatorRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim()
  : '';
const validatorTree = validatorAvailable
  ? execFileSync('git', ['-C', validatorRoot, 'rev-parse', 'HEAD^{tree}'], {
      encoding: 'utf8',
    }).trim()
  : '';
const phase1CompatibilityValidator = {
  commit: 'c614dfe72e494d21b267b825edd5ff78da184acb',
  tree: '3668a30c3291f3b7ac248fc0473ffae70e9aca4d',
} as const;

type JsonRecord = Record<string, unknown>;

function sha256(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function metadata(path: string, bytes: string | Buffer) {
  const value = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
  return {
    path,
    size: value.byteLength,
    sha256: sha256(value),
  };
}

function passingPrimaryReport() {
  return validatePhase1SanitizedReport({
    schemaVersion: 1,
    completed: true,
    status: 'passed',
    platform: { os: 'darwin', arch: 'arm64' },
    versions: {
      harness: '2.0.0',
      node: '24.18.1',
      rust: '1.95.0',
      tauri: '2.11.4',
    },
    revisions: {
      chat: 'f'.repeat(40),
      sdk: 'a'.repeat(40),
      cave: 'b'.repeat(40),
      coven: 'c'.repeat(40),
    },
    artifactDigests: {
      'sdk-core': '1'.repeat(64),
      'sdk-cave': '2'.repeat(64),
      'sdk-coven': '3'.repeat(64),
      'sdk-root': '4'.repeat(64),
    },
    assertions: REQUIRED_PHASE1_ASSERTION_IDS.map((id) => ({
      id,
      status: 'passed',
      diagnosticIds: ['phase1.assertion.passed'],
    })),
    summary: {
      required: REQUIRED_PHASE1_ASSERTION_IDS.length,
      passed: REQUIRED_PHASE1_ASSERTION_IDS.length,
      failed: 0,
      blocked: 0,
      skipped: 0,
    },
    diagnosticIds: ['phase1.conformance.passed'],
  });
}

function reverseObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(reverseObjectKeys);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, nested]) => [key, reverseObjectKeys(nested)]),
  );
}

function validatorModuleFixture(objectFormat: 'sha1' | 'sha256' = 'sha1') {
  const scratchParent = resolve(projectRoot, '.artifacts');
  mkdirSync(scratchParent, { recursive: true });
  const root = mkdtempSync(resolve(scratchParent, 'schema-v2-validator-modules-'));
  const producerRoot = resolve(root, 'producer');
  const contractPath = resolve(root, 'scripts', 'conformance-contract.mjs');
  const githubContractPath = resolve(root, 'scripts', 'github-conformance-evidence.mjs');
  const contractBytes = Buffer.from(`
export const marker = 'committed-contract';
export function parseFrozenConformanceLock(text) {
  return JSON.parse(text);
}
export function validateFrozenConformanceBindings(lock, schemaText, registryText) {
  return {
    lock,
    schema: JSON.parse(schemaText),
    registry: JSON.parse(registryText),
  };
}
export function assertEvidenceProducerCompatibility(lock) {
  return lock.evidenceProducer;
}
`);
  const githubContractBytes = Buffer.from(`
import { marker } from './github-conformance-helper.mjs';
export function verifyProtectedWorkflow() {
  if (marker !== 'committed-helper') {
    throw new Error('mutable GitHub contract dependency executed');
  }
}
`);
  const packageBytes = Buffer.from('{"name":"validator-module-fixture"}\n');
  const harnessBytes = Buffer.from('export {};\n');
  const workflowBytes = Buffer.from('name: validator module fixture\n');
  const schemaBytes = Buffer.from('{"sourceMarker":"committed-schema"}\n');
  const registryBytes = Buffer.from('{"sourceMarker":"committed-registry"}\n');
  const producer = {
    status: 'compatible',
    repository: 'OpenCoven/chat',
    commit: 'a'.repeat(40),
    tree: 'b'.repeat(40),
    packageManifest: metadata('package.json', packageBytes),
    harness: {
      ...metadata('scripts/phase1-conformance.mjs', harnessBytes),
      version: '2.0.0',
    },
    workflow: metadata('.github/workflows/client-v1-conformance.yml', workflowBytes),
  };
  const frozenLockBytes = Buffer.from(
    `${JSON.stringify({
      sourceMarker: 'committed-lock',
      evidenceProducer: producer,
      toolchain: {},
    })}\n`,
  );
  const files = new Map<string, string | Buffer>([
    ['scripts/conformance-contract.mjs', contractBytes],
    ['scripts/github-conformance-evidence.mjs', githubContractBytes],
    ['scripts/github-conformance-helper.mjs', "export const marker = 'committed-helper';\n"],
    ['conformance/client-v1-cross-repository-lock.json', frozenLockBytes],
    ['conformance/client-v1-cross-repository-evidence.schema.json', schemaBytes],
    ['conformance/client-v1-cross-repository-assertions.json', registryBytes],
    ['producer/package.json', packageBytes],
    ['producer/scripts/phase1-conformance.mjs', harnessBytes],
    ['producer/.github/workflows/client-v1-conformance.yml', workflowBytes],
  ]);
  for (const [relativePath, bytes] of files) {
    const path = resolve(root, relativePath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
  execFileSync('git', ['init', '--quiet', `--object-format=${objectFormat}`], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=OpenCoven Tests',
      '-c',
      'user.email=tests@opencoven.invalid',
      'commit',
      '--quiet',
      '-m',
      'validator module fixture',
    ],
    { cwd: root },
  );

  return {
    root,
    producerRoot,
    producer,
    contractPath,
    githubContractPath,
    contractBytes,
    frozenLockBytes,
    schemaBytes,
    registryBytes,
    objectFormat,
    commit: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
  };
}

function corruptLooseValidatorBlob(
  validator: ReturnType<typeof validatorModuleFixture>,
  relativePath: string,
  committedBytes: Buffer,
) {
  const objectId = execFileSync('git', ['rev-parse', `${validator.commit}:${relativePath}`], {
    cwd: validator.root,
    encoding: 'utf8',
  }).trim();
  const corruptedBytes = Buffer.from(
    committedBytes.toString('utf8').replace('committed-', 'corrupted-'),
    'utf8',
  );
  if (
    corruptedBytes.equals(committedBytes) ||
    corruptedBytes.byteLength !== committedBytes.byteLength
  ) {
    throw new Error('Corrupt validator fixture must replace equal-length committed bytes.');
  }

  const looseObjectPath = resolve(
    validator.root,
    execFileSync(
      'git',
      ['rev-parse', '--git-path', `objects/${objectId.slice(0, 2)}/${objectId.slice(2)}`],
      {
        cwd: validator.root,
        encoding: 'utf8',
      },
    ).trim(),
  );
  const looseObjectBytes = deflateSync(
    Buffer.concat([Buffer.from(`blob ${corruptedBytes.byteLength}\0`, 'utf8'), corruptedBytes]),
  );
  chmodSync(looseObjectPath, 0o600);
  writeFileSync(looseObjectPath, looseObjectBytes);

  return {
    objectId,
    corruptedBytes,
    actualObjectId: execFileSync('git', ['hash-object', '--stdin'], {
      cwd: validator.root,
      encoding: 'utf8',
      input: corruptedBytes,
    }).trim(),
  };
}

type ValidatorModuleFixture = ReturnType<typeof validatorModuleFixture>;
type GitObjectType = 'blob' | 'commit' | 'tree';

function validatorObjectIdByteLength(validator: ValidatorModuleFixture) {
  return validator.objectFormat === 'sha1' ? 20 : 32;
}

function readRawGitObject(
  validator: ValidatorModuleFixture,
  type: GitObjectType,
  objectId: string,
) {
  return execFileSync('git', ['cat-file', type, objectId], {
    cwd: validator.root,
  });
}

function looseGitObjectPath(validator: ValidatorModuleFixture, objectId: string) {
  return resolve(
    validator.root,
    execFileSync(
      'git',
      ['rev-parse', '--git-path', `objects/${objectId.slice(0, 2)}/${objectId.slice(2)}`],
      {
        cwd: validator.root,
        encoding: 'utf8',
      },
    ).trim(),
  );
}

function overwriteLooseGitObject(
  validator: ValidatorModuleFixture,
  storedObjectId: string,
  type: GitObjectType,
  bytes: Buffer,
) {
  const objectPath = looseGitObjectPath(validator, storedObjectId);
  chmodSync(objectPath, 0o600);
  writeFileSync(
    objectPath,
    deflateSync(Buffer.concat([Buffer.from(`${type} ${bytes.byteLength}\0`, 'utf8'), bytes])),
  );
}

function writeGitObject(
  validator: ValidatorModuleFixture,
  type: GitObjectType,
  bytes: Buffer,
  literally = false,
) {
  return execFileSync(
    'git',
    ['hash-object', '-t', type, ...(literally ? ['--literally'] : []), '-w', '--stdin'],
    {
      cwd: validator.root,
      encoding: 'utf8',
      input: bytes,
    },
  ).trim();
}

function writeFixtureTree(
  validator: ValidatorModuleFixture,
  entries: Array<{
    mode: '100644' | '100755' | '40000';
    name: string;
    objectId: string;
    type: 'blob' | 'tree';
  }>,
) {
  return execFileSync('git', ['mktree'], {
    cwd: validator.root,
    encoding: 'utf8',
    input: entries
      .map((entry) => `${entry.mode} ${entry.type} ${entry.objectId}\t${entry.name}\n`)
      .join(''),
  }).trim();
}

function parseFixtureTreeEntries(validator: ValidatorModuleFixture, treeBytes: Buffer) {
  const objectIdByteLength = validatorObjectIdByteLength(validator);
  const entries: Array<{
    end: number;
    mode: string;
    name: string;
    nameBytes: Buffer;
    objectId: string;
    start: number;
  }> = [];
  let offset = 0;
  while (offset < treeBytes.byteLength) {
    const modeEnd = treeBytes.indexOf(0x20, offset);
    const nameEnd = modeEnd < 0 ? -1 : treeBytes.indexOf(0, modeEnd + 1);
    const objectIdEnd = nameEnd < 0 ? -1 : nameEnd + 1 + objectIdByteLength;
    if (modeEnd <= offset || nameEnd <= modeEnd + 1 || objectIdEnd > treeBytes.byteLength) {
      throw new Error('Validator fixture tree is malformed.');
    }
    const nameBytes = treeBytes.subarray(modeEnd + 1, nameEnd);
    entries.push({
      start: offset,
      end: objectIdEnd,
      mode: treeBytes.subarray(offset, modeEnd).toString('ascii'),
      name: nameBytes.toString('utf8'),
      nameBytes,
      objectId: treeBytes.subarray(nameEnd + 1, objectIdEnd).toString('hex'),
    });
    offset = objectIdEnd;
  }
  return entries;
}

function replaceFixtureTreeEntry(
  validator: ValidatorModuleFixture,
  treeBytes: Buffer,
  name: string,
  replacement: { mode?: string; modeBytes?: Buffer; objectId?: string },
) {
  const entries = parseFixtureTreeEntries(validator, treeBytes);
  const entry = entries.find((candidate) => candidate.name === name);
  if (entry === undefined || entries.filter((candidate) => candidate.name === name).length !== 1) {
    throw new Error(`Validator fixture tree entry is unavailable: ${name}`);
  }
  const objectId = replacement.objectId ?? entry.objectId;
  const replacementBytes = Buffer.concat([
    replacement.modeBytes ?? Buffer.from(replacement.mode ?? entry.mode, 'ascii'),
    Buffer.from(' ', 'ascii'),
    entry.nameBytes,
    Buffer.from([0]),
    Buffer.from(objectId, 'hex'),
  ]);
  return Buffer.concat([
    treeBytes.subarray(0, entry.start),
    replacementBytes,
    treeBytes.subarray(entry.end),
  ]);
}

function duplicateFixtureTreeEntry(
  validator: ValidatorModuleFixture,
  treeBytes: Buffer,
  name: string,
) {
  const entries = parseFixtureTreeEntries(validator, treeBytes);
  const entry = entries.find((candidate) => candidate.name === name);
  if (entry === undefined || entries.filter((candidate) => candidate.name === name).length !== 1) {
    throw new Error(`Validator fixture tree entry is unavailable: ${name}`);
  }
  return Buffer.concat([
    treeBytes.subarray(0, entry.end),
    treeBytes.subarray(entry.start, entry.end),
    treeBytes.subarray(entry.end),
  ]);
}

function replaceFixtureTreeEntryName(
  validator: ValidatorModuleFixture,
  treeBytes: Buffer,
  name: string,
  replacementName: string,
) {
  const entries = parseFixtureTreeEntries(validator, treeBytes);
  const entry = entries.find((candidate) => candidate.name === name);
  if (entry === undefined || entries.filter((candidate) => candidate.name === name).length !== 1) {
    throw new Error(`Validator fixture tree entry is unavailable: ${name}`);
  }
  return Buffer.concat([
    treeBytes.subarray(0, entry.start),
    Buffer.from(entry.mode, 'ascii'),
    Buffer.from(' ', 'ascii'),
    Buffer.from(replacementName, 'utf8'),
    Buffer.from([0]),
    Buffer.from(entry.objectId, 'hex'),
    treeBytes.subarray(entry.end),
  ]);
}

function replaceFixtureCommitTree(commitBytes: Buffer, treeObjectId: string) {
  const firstLineEnd = commitBytes.indexOf(0x0a);
  if (
    firstLineEnd < 0 ||
    !commitBytes.subarray(0, firstLineEnd).toString('ascii').startsWith('tree ')
  ) {
    throw new Error('Validator fixture commit is malformed.');
  }
  return Buffer.concat([
    Buffer.from(`tree ${treeObjectId}`, 'ascii'),
    commitBytes.subarray(firstLineEnd),
  ]);
}

function createFixtureIdentity(
  validator: ValidatorModuleFixture,
  treeObjectId: string,
  commitBytes = replaceFixtureCommitTree(
    readRawGitObject(validator, 'commit', validator.commit),
    treeObjectId,
  ),
) {
  const commit = writeGitObject(validator, 'commit', commitBytes, true);
  execFileSync('git', ['update-ref', 'HEAD', commit], { cwd: validator.root });
  return {
    repository: 'OpenCoven/sdk',
    commit,
    tree: treeObjectId,
  } as const;
}

function createFixtureIdentityWithScriptsTree(
  validator: ValidatorModuleFixture,
  scriptsTreeBytes: Buffer,
  literally = false,
) {
  const scriptsTree = writeGitObject(validator, 'tree', scriptsTreeBytes, literally);
  const rootTreeBytes = replaceFixtureTreeEntry(
    validator,
    readRawGitObject(validator, 'tree', validator.tree),
    'scripts',
    { objectId: scriptsTree },
  );
  const tree = writeGitObject(validator, 'tree', rootTreeBytes);
  return {
    ...createFixtureIdentity(validator, tree),
    scriptsTree,
  };
}

function redirectedValidatorContract(validator: ValidatorModuleFixture) {
  const redirectedBytes = Buffer.from(
    validator.contractBytes
      .toString('utf8')
      .replace("'committed-contract'", "'redirected-contract'"),
    'utf8',
  );
  const redirectedBlob = writeGitObject(validator, 'blob', redirectedBytes);
  const scriptsTree = execFileSync('git', ['rev-parse', `${validator.commit}:scripts`], {
    cwd: validator.root,
    encoding: 'utf8',
  }).trim();
  const redirectedScriptsBytes = replaceFixtureTreeEntry(
    validator,
    readRawGitObject(validator, 'tree', scriptsTree),
    'conformance-contract.mjs',
    { objectId: redirectedBlob },
  );
  return {
    redirectedBlob,
    redirectedBytes,
    redirectedScriptsBytes,
    scriptsTree,
  };
}

function runFixtureContractLoader(
  validator: ValidatorModuleFixture,
  identity: { commit: string; tree: string } = validator,
  timeout?: number,
) {
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        const { loadSdkEvidenceContract } = await import(process.argv[1]);
        const loaded = await loadSdkEvidenceContract({
          validatorRoot: process.argv[2],
          validatorIdentity: {
            repository: 'OpenCoven/sdk',
            commit: process.argv[3],
            tree: process.argv[4],
          },
        });
        process.stdout.write(JSON.stringify({
          contract: loaded.contract.marker,
          lock: loaded.frozenLock.sourceMarker,
          schema: loaded.schema.sourceMarker,
          registry: loaded.registry.sourceMarker,
        }));
      `,
      pathToFileURL(resolve(projectRoot, 'scripts', 'phase1-schema-v2-evidence.mjs')).href,
      validator.root,
      identity.commit,
      identity.tree,
    ],
    {
      encoding: 'utf8',
      timeout,
    },
  );
}

function expectFixtureLoaderFailure(
  result: ReturnType<typeof runFixtureContractLoader>,
  diagnostic: string,
) {
  expect(result.error).toBeUndefined();
  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain(`Error: ${diagnostic}`);
}

async function fixture() {
  // Load the external committed validator with Node, outside Vite's module resolver.
  const contract = createRequire(import.meta.url)(
    resolve(validatorRoot, 'scripts', 'conformance-contract.mjs'),
  );
  const schemaText = readFileSync(
    resolve(validatorRoot, 'conformance', 'client-v1-cross-repository-evidence.schema.json'),
    'utf8',
  );
  const registryText = readFileSync(
    resolve(validatorRoot, 'conformance', 'client-v1-cross-repository-assertions.json'),
    'utf8',
  );
  const frozenLock = JSON.parse(
    readFileSync(
      resolve(validatorRoot, 'conformance', 'client-v1-cross-repository-lock.json'),
      'utf8',
    ),
  ) as JsonRecord;
  const registry = contract.parseAssertionRegistry(
    registryText,
    'test assertion registry',
  ) as JsonRecord;
  const chat = {
    repository: 'OpenCoven/chat',
    commit: 'f'.repeat(40),
    tree: 'e'.repeat(40),
  };
  const frozenProducer = frozenLock.evidenceProducer as JsonRecord;
  const producer = {
    ...frozenProducer,
    status: 'compatible',
    repository: 'OpenCoven/chat',
    commit: chat.commit,
    tree: chat.tree,
    ...(Object.hasOwn(frozenProducer, 'source')
      ? {
          source: {
            repository: chat.repository,
            commit: 'd'.repeat(40),
            tree: chat.tree,
          },
        }
      : {}),
    ...(Object.hasOwn(frozenProducer, 'sourceAuthorityPath')
      ? {
          sourceAuthorityPath: [],
        }
      : {}),
    ...(Object.hasOwn(frozenProducer, 'harnessAuthority')
      ? {
          harnessAuthority: {
            repository: chat.repository,
            commit: 'a'.repeat(40),
            tree: 'b'.repeat(40),
          },
        }
      : {}),
    packageManifest: {
      path: 'package.json',
      size: 3_500,
      sha256: '9'.repeat(64),
    },
    harness: {
      path: 'scripts/phase1-conformance.mjs',
      version: '2.0.0',
      size: 120_000,
      sha256: '8'.repeat(64),
    },
    command: 'test:phase1-conformance',
    recordSchemaVersion: 2,
    workflow: {
      ...((frozenLock.evidenceProducer as JsonRecord).workflow as JsonRecord),
      name: 'client-v1 conformance',
      path: '.github/workflows/client-v1-conformance.yml',
      size: 4_000,
      sha256: '7'.repeat(64),
      job: 'platform-conformance',
      jobNameTemplate: 'platform-conformance ({platform})',
      aggregationJob: 'aggregate-conformance',
      aggregationJobName: 'aggregate-conformance',
      aggregationRunnerLabels: ['ubuntu-24.04'],
      environment: 'client-v1-conformance',
      environmentId: '1',
      artifactNameTemplate: 'client-v1-conformance-{platform}',
      recordPathTemplate: '.artifacts/client-v1-conformance-{platform}.json',
      sourceRef: 'refs/heads/main',
      runnerLabels: structuredClone(
        ((frozenLock.evidenceProducer as JsonRecord).workflow as JsonRecord).runnerLabels,
      ),
      signerWorkflow: 'OpenCoven/chat/.github/workflows/client-v1-conformance.yml',
      signerDigest: chat.commit,
      sourceDigest: chat.commit,
      sourceDescent: [],
      predicateType: 'https://slsa.dev/provenance/v1',
      denySelfHostedRunners: true,
    },
  };
  const compatibleLock = {
    ...frozenLock,
    sources: {
      ...(frozenLock.sources as JsonRecord),
      chat: {
        ...((frozenLock.sources as JsonRecord).chat as JsonRecord),
        ...chat,
      },
    },
    evidenceProducer: producer,
  };
  const lockText = contract.serializeCanonicalJson(compatibleLock);
  const parsedLock = contract.parseFrozenConformanceLock(
    lockText,
    'test compatible lock',
  ) as JsonRecord;
  const candidate = parsedLock.candidate as JsonRecord;
  const sources = parsedLock.sources as {
    cave: JsonRecord;
    coven: JsonRecord;
    chat: JsonRecord;
  };
  const assertions = registry.assertions as {
    cave: string[];
    sdk: string[];
    chat: {
      common: string[];
      platforms: Record<string, string[]>;
    };
  };
  const startedAt = '2026-08-29T04:00:00.000Z';
  const completedAt = '2026-08-29T04:00:01.000Z';
  const caveRecord = {
    harness: 'scripts/client-v1-conformance.mjs',
    issues: ['OpenCoven/coven-cave#4832', 'OpenCoven/coven-cave#4838'],
    scope: 'cave-only',
    ranAt: startedAt,
    caveVersion: sources.cave.releaseVersion,
    commit: sources.cave.commit,
    platform: 'darwin-arm64',
    nodeVersion: 'v24.18.1',
    includeTtl: true,
    authorityTakeover: {
      authorityMode: 'enforce',
      discoveryVersion: 2,
      mechanism: 'hpke-bound-v1',
    },
    notCovered: [
      'The SDK and Chat halves of #4838. Both live in other repositories; this run is the Cave half only.',
      'The production Coven daemon. /familiars is served from a loopback fixture daemon in hub mode.',
      'A genuinely remote peer. Off-machine ingress is exercised by making the listener classify a loopback request as forwarded.',
      'The write scopes. Nothing enforces them yet — there are no write routes on this surface.',
      'OAuth-backed flows and the desktop consent UI. Approval is driven through the admin HTTP route.',
      'Cross-process pairing state. The pairing store is in-memory and process-local by contract.',
    ],
    findings: [
      {
        id: 'backslash-refusal-is-unreachable',
        where: 'docs/api/client-v1.md — Reaching the API at all',
        says: 'a malformed/noncanonical escaped target, backslash target, or escaped non-conversation target is answered 400 {"ok":false,"error":"invalid client v1 path"}',
        measured:
          'the "%" half holds; a "\\" is normalised to "/" by Next and answered 308 to the normalised target before proxy.ts runs, and that target is then refused 401 by the ordinary gate',
        severity: 'documentation',
        why: 'no handler is reached and nothing is served, so the gate still holds; the doc describes an answer no client will observe',
      },
      {
        id: 'admin-unauthorized-envelope-is-unreachable',
        where: 'docs/api/client-v1.md — Administrator routes, Authentication',
        says: 'a mismatched or absent x-coven-cave-token is 401 unauthorized from requireClientV1Admin',
        measured:
          'the proxy\'s sidecar-token gate answers first, so the wire carries 401 {"ok":false,"error":"unauthorized"} and requireClientV1Admin\'s envelope is never produced on a Cave with a token configured',
        severity: 'documentation',
        why: 'the refusal is correct and same-status; only its body differs from the documented one, which a handler-level test cannot see',
      },
    ],
    summary: {
      total: assertions.cave.length,
      passed: assertions.cave.length,
      failed: 0,
      skipped: 0,
      status: 'passed',
    },
    assertions: assertions.cave.map((id) => ({
      id,
      result: 'pass',
      detail: id === 'harness.assertion-coverage' ? 'complete' : '',
    })),
  };
  const primaryReport = passingPrimaryReport();
  primaryReport.revisions = {
    chat: String(sources.chat.commit),
    sdk: String(candidate.commit),
    cave: String(sources.cave.commit),
    coven: String(sources.coven.commit),
  };
  primaryReport.artifactDigests = {
    'sdk-core': String((candidate.sdkPackages as Array<JsonRecord>)[0]?.sha256),
    'sdk-cave': String((candidate.sdkPackages as Array<JsonRecord>)[1]?.sha256),
    'sdk-coven': String((candidate.sdkPackages as Array<JsonRecord>)[2]?.sha256),
    'sdk-root': String((candidate.sdkPackages as Array<JsonRecord>)[3]?.sha256),
  };

  const evidenceSchema = parsedLock.evidenceSchema as JsonRecord;
  const contractBytes = readFileSync(resolve(validatorRoot, 'scripts', 'conformance-contract.mjs'));
  const validator = {
    repository: 'OpenCoven/sdk',
    commit: 'd'.repeat(40),
    tree: 'c'.repeat(40),
    contract: metadata('scripts/conformance-contract.mjs', contractBytes),
    schema: {
      path: evidenceSchema.path,
      size: evidenceSchema.size,
      sha256: evidenceSchema.sha256,
    },
  };
  const artifacts = {
    frozenLock: metadata('conformance/client-v1-cross-repository-lock.json', lockText),
    assertionRegistry: metadata(
      'conformance/client-v1-cross-repository-assertions.json',
      registryText,
    ),
    releaseManifest: candidate.releaseManifest,
    sdkPackages: candidate.sdkPackages,
    candidateCaveFiles: candidate.cavePackageFiles,
    caveAuthorityFiles: sources.cave.files,
    consumerLock: sources.chat.consumerLock,
    chatVendorFiles: sources.chat.vendorFiles,
  };
  const input = {
    primaryReport,
    caveRecord,
    platform: 'darwin-arm64',
    timing: { startedAt, completedAt },
    sdkContract: {
      frozenLock: parsedLock,
      frozenLockText: lockText,
      registry,
      registryText,
      schema: JSON.parse(schemaText),
      contract,
      validatorIdentity: {
        repository: validator.repository,
        commit: validator.commit,
        tree: validator.tree,
      },
    },
    observedAssertions: {
      sdk: assertions.sdk.map((id) => ({
        id,
        result: 'pass',
        diagnosticId: 'phase1.assertion.passed',
      })),
      chat: [...assertions.chat.common, ...(assertions.chat.platforms['darwin-arm64'] ?? [])].map(
        (id) => ({
          id,
          result: 'pass',
          diagnosticId: 'phase1.assertion.passed',
        }),
      ),
    },
    verified: {
      validator,
      candidate: {
        repository: candidate.repository,
        commit: candidate.commit,
        tree: candidate.tree,
      },
      cave: {
        repository: sources.cave.repository,
        commit: sources.cave.commit,
        tree: sources.cave.tree,
      },
      coven: {
        repository: sources.coven.repository,
        commit: sources.coven.commit,
        tree: sources.coven.tree,
      },
      chat: {
        repository: sources.chat.repository,
        commit: sources.chat.commit,
        tree: sources.chat.tree,
      },
      harness: {
        name: 'scripts/phase1-conformance.mjs',
        version: '2.0.0',
        repository: 'OpenCoven/chat',
        commit: producer.commit,
        tree: producer.tree,
        invocationId: '123e4567-e89b-42d3-a456-426614174000',
      },
      artifacts,
      environment: {
        os: 'darwin',
        arch: 'arm64',
        nodeVersion: 'v24.18.1',
        pnpmVersion: 'pnpm@10.34.0',
        rustVersion: '1.95.0',
        tauriVersion: '2.11.4',
        nativeCustody: {
          backend: 'macos-keychain',
          available: true,
        },
        covenIdentity: {
          backend: 'unix-peer-credentials',
          available: true,
        },
      },
      isolation: {
        strategy: 'process-owned-temporary-roots',
        network: 'loopback-only',
        sourceCheckoutDependency: false,
        workspaceLinkDependency: false,
        retainedPrivatePaths: false,
        retainedSocketHandles: false,
        roots: ['cave-home', 'coven-home', 'consumer-home', 'native-credential-store'].map(
          (id, index) => ({
            id,
            opaqueId: `${index + 1}`.repeat(32),
            ownershipVerified: true,
            removedAfterRun: true,
          }),
        ),
        operatorState: ['cave-home', 'coven-home', 'native-credential-store', 'projects'].map(
          (id, index) => ({
            id,
            beforeSha256: `${index + 5}`.repeat(64),
            afterSha256: `${index + 5}`.repeat(64),
          }),
        ),
      },
    },
  };

  return { contract, input, registry };
}

describe('Phase 1 SDK source contract authority', () => {
  test('requires a new SDK binding without rewriting the complete pre-adoption registry', () => {
    const root = resolve(projectRoot, 'src/test/fixtures/sdk-88332efc');
    const provenance = JSON.parse(readFileSync(resolve(root, 'provenance.json'), 'utf8'));
    expect(provenance).toMatchObject({
      repository: 'OpenCoven/sdk',
      revision: '88332efc34a74b1984743f06972d24c9e846c459',
      tree: '3a7df9f184d806fe614a6c883acb54626e7ef4ab',
    });
    expect(provenance.files.map((file: { sha256: string }) => file.sha256)).toEqual([
      '09b561479951ce7a5018defd2037df9faa06893d7d9d81c0f59fceed4fa89b40',
      'fee0c8bb2c38afa9116e0b26fdf0266c3e4e4e833937cfd38200a3c26914583b',
    ]);
    for (const file of provenance.files) {
      const bytes = readFileSync(resolve(root, file.fixture));
      expect(bytes.byteLength).toBe(file.size);
      expect(sha256(bytes)).toBe(file.sha256);
      expect(
        createHash('sha1')
          .update(Buffer.from(`blob ${bytes.byteLength}\0`))
          .update(bytes)
          .digest('hex'),
      ).toBe(file.blob);
    }
    const frozenLock = JSON.parse(
      readFileSync(resolve(root, 'client-v1-cross-repository-lock.json.fixture'), 'utf8'),
    );
    const registry = JSON.parse(
      readFileSync(resolve(root, 'client-v1-cross-repository-assertions.json.fixture'), 'utf8'),
    );
    const phase1Lock = readPhase1ConformanceLock();
    // The fixture binds the previous candidate and consumer; Phase 1 has since
    // adopted the replacement candidate cd10a3f and consumer dabcdd4.
    expect(frozenLock.candidate.commit).toBe('96804bc483a063e41e9a9738a4ace61970f6c0a4');
    expect(frozenLock.sources.chat.commit).toBe('ef8c747f1dbae0fd2bc9fcb24d3a0914f9f1cc49');
    expect(frozenLock.candidate.commit).not.toBe(phase1Lock.sdk.revision);
    expect(frozenLock.sources.coven.commit).toBe(phase1Lock.coven.revision);
    expect(frozenLock.sources.cave.releaseVersion).toBe('0.4.4');
    expect(registry.assertions.cave).toHaveLength(110);
    expect(new Set(registry.assertions.cave).size).toBe(110);
    expect(registry.assertions.cave).toContain('harness.assertion-coverage');
    expect(registry.provenance).toEqual({
      repository: frozenLock.sources.cave.repository,
      commit: frozenLock.sources.cave.commit,
      tree: frozenLock.sources.cave.tree,
      engine: frozenLock.sources.cave.files[0],
      includeTtl: true,
      includeAuthorityTakeover: true,
    });
    expect(frozenLock.candidate.cavePackageFiles).toContainEqual({
      path: 'packages/cave/fixtures/contract-fixture.provenance.json',
      size: 333,
      sha256: 'a2600544f609137df465c0350ee38e7ff56c2eb649556440714c2e0ba3b96010',
    });
    expect(() => assertSdkContractMatchesPhase1Lock({ frozenLock }, phase1Lock)).toThrow(
      'Phase 1 sdk pin does not match the SDK frozen contract.',
    );
    // With the fixture's own candidate and consumer, the Cave pin alone still
    // requires a new SDK binding.
    const preAdoptionLock = {
      ...phase1Lock,
      sdk: { ...phase1Lock.sdk, revision: frozenLock.candidate.commit },
      chat: { ...phase1Lock.chat, revision: frozenLock.sources.chat.commit },
    };
    expect(() => assertSdkContractMatchesPhase1Lock({ frozenLock }, preAdoptionLock)).toThrow(
      'Phase 1 cave pin does not match the SDK frozen contract.',
    );
  });

  test.each(['unstaged', 'staged', 'untracked', 'hidden'] as const)(
    'loads committed schema, registry, and lock bytes despite a %s checkout substitute',
    (substitution) => {
      const validator = validatorModuleFixture();
      const relativePaths = [
        'conformance/client-v1-cross-repository-lock.json',
        'conformance/client-v1-cross-repository-evidence.schema.json',
        'conformance/client-v1-cross-repository-assertions.json',
      ] as const;
      try {
        if (substitution === 'untracked') {
          execFileSync('git', ['rm', '--cached', '--quiet', '--force', '--', ...relativePaths], {
            cwd: validator.root,
          });
        } else if (substitution === 'hidden') {
          execFileSync('git', ['update-index', '--skip-worktree', '--', ...relativePaths], {
            cwd: validator.root,
          });
        }

        writeFileSync(
          resolve(validator.root, relativePaths[0]),
          '{"sourceMarker":"substituted-lock","evidenceProducer":{},"toolchain":{}}\n',
        );
        writeFileSync(
          resolve(validator.root, relativePaths[1]),
          '{"sourceMarker":"substituted-schema"}\n',
        );
        writeFileSync(
          resolve(validator.root, relativePaths[2]),
          '{"sourceMarker":"substituted-registry"}\n',
        );
        if (substitution === 'staged') {
          execFileSync('git', ['add', '--', ...relativePaths], { cwd: validator.root });
        }

        expect(
          execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: validator.root,
            encoding: 'utf8',
          }).trim(),
        ).toBe(validator.commit);
        expect(
          execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
            cwd: validator.root,
            encoding: 'utf8',
          }).trim(),
        ).toBe(validator.tree);

        const loaded = JSON.parse(
          execFileSync(
            process.execPath,
            [
              '--input-type=module',
              '--eval',
              `
                const { loadSdkEvidenceContract } = await import(process.argv[1]);
                const loaded = await loadSdkEvidenceContract({
                  validatorRoot: process.argv[2],
                  validatorIdentity: {
                    repository: 'OpenCoven/sdk',
                    commit: process.argv[3],
                    tree: process.argv[4],
                  },
                });
                process.stdout.write(JSON.stringify({
                  frozenLock: loaded.frozenLock,
                  schema: loaded.schema,
                  registry: loaded.registry,
                  frozenLockText: loaded.frozenLockText,
                  schemaText: loaded.schemaText,
                  registryText: loaded.registryText,
                  validator: loaded.validator,
                }));
              `,
              pathToFileURL(resolve(projectRoot, 'scripts', 'phase1-schema-v2-evidence.mjs')).href,
              validator.root,
              validator.commit,
              validator.tree,
            ],
            { encoding: 'utf8' },
          ),
        ) as JsonRecord;

        expect((loaded.frozenLock as JsonRecord).sourceMarker).toBe('committed-lock');
        expect((loaded.schema as JsonRecord).sourceMarker).toBe('committed-schema');
        expect((loaded.registry as JsonRecord).sourceMarker).toBe('committed-registry');
        expect(loaded.frozenLockText).toBe(validator.frozenLockBytes.toString('utf8'));
        expect(loaded.schemaText).toBe(validator.schemaBytes.toString('utf8'));
        expect(loaded.registryText).toBe(validator.registryBytes.toString('utf8'));
        expect((loaded.validator as JsonRecord).schema).toEqual(
          metadata(
            'conformance/client-v1-cross-repository-evidence.schema.json',
            validator.schemaBytes,
          ),
        );
      } finally {
        rmSync(validator.root, { recursive: true, force: true });
      }
    },
  );

  test.each([
    {
      label: 'frozen lock',
      path: 'conformance/client-v1-cross-repository-lock.json',
      bytes: (validator: ReturnType<typeof validatorModuleFixture>) => validator.frozenLockBytes,
    },
    {
      label: 'evidence schema',
      path: 'conformance/client-v1-cross-repository-evidence.schema.json',
      bytes: (validator: ReturnType<typeof validatorModuleFixture>) => validator.schemaBytes,
    },
    {
      label: 'assertion registry',
      path: 'conformance/client-v1-cross-repository-assertions.json',
      bytes: (validator: ReturnType<typeof validatorModuleFixture>) => validator.registryBytes,
    },
    {
      label: 'executable contract module',
      path: 'scripts/conformance-contract.mjs',
      bytes: (validator: ReturnType<typeof validatorModuleFixture>) => validator.contractBytes,
    },
  ])(
    'rejects a corrupt loose $label object even when the verified tree reports its expected OID',
    ({ path, bytes }) => {
      const validator = validatorModuleFixture();
      try {
        const corruption = corruptLooseValidatorBlob(validator, path, bytes(validator));
        const treeEntry = execFileSync(
          'git',
          ['ls-tree', '-z', '-l', validator.commit, '--', path],
          {
            cwd: validator.root,
            encoding: 'utf8',
          },
        )
          .split('\0')
          .filter((entry) => entry.length > 0);
        const [entryMetadata, entryPath] = treeEntry[0]?.split('\t') ?? [];

        expect(
          execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: validator.root,
            encoding: 'utf8',
          }).trim(),
        ).toBe(validator.commit);
        expect(
          execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
            cwd: validator.root,
            encoding: 'utf8',
          }).trim(),
        ).toBe(validator.tree);
        expect(treeEntry).toHaveLength(1);
        expect(entryMetadata?.split(/\s+/u)).toEqual([
          '100644',
          'blob',
          corruption.objectId,
          String(corruption.corruptedBytes.byteLength),
        ]);
        expect(entryPath).toBe(path);
        expect(
          execFileSync('git', ['cat-file', 'blob', corruption.objectId], {
            cwd: validator.root,
          }),
        ).toEqual(corruption.corruptedBytes);
        expect(corruption.actualObjectId).not.toBe(corruption.objectId);
        expect(() =>
          execFileSync('git', ['fsck', '--no-progress'], {
            cwd: validator.root,
            stdio: ['ignore', 'ignore', 'ignore'],
          }),
        ).toThrow();

        const result = spawnSync(
          process.execPath,
          [
            '--input-type=module',
            '--eval',
            `
              const { loadSdkEvidenceContract } = await import(process.argv[1]);
              const loaded = await loadSdkEvidenceContract({
                validatorRoot: process.argv[2],
                validatorIdentity: {
                  repository: 'OpenCoven/sdk',
                  commit: process.argv[3],
                  tree: process.argv[4],
                },
              });
              process.stdout.write(JSON.stringify({
                contract: loaded.contract.marker,
                lock: loaded.frozenLock.sourceMarker,
                schema: loaded.schema.sourceMarker,
                registry: loaded.registry.sourceMarker,
              }));
            `,
            pathToFileURL(resolve(projectRoot, 'scripts', 'phase1-schema-v2-evidence.mjs')).href,
            validator.root,
            validator.commit,
            validator.tree,
          ],
          {
            encoding: 'utf8',
          },
        );

        expect(result.error).toBeUndefined();
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('Error: SDK committed blob failed object ID verification.');
        expect(result.stderr).not.toContain(path);
      } finally {
        rmSync(validator.root, { recursive: true, force: true });
      }
    },
  );

  test('rejects a corrupt intermediate tree that redirects a verified module', () => {
    const validator = validatorModuleFixture();
    try {
      const redirected = redirectedValidatorContract(validator);
      overwriteLooseGitObject(
        validator,
        redirected.scriptsTree,
        'tree',
        redirected.redirectedScriptsBytes,
      );

      expect(
        execFileSync('git', ['rev-parse', `${validator.commit}:scripts/conformance-contract.mjs`], {
          cwd: validator.root,
          encoding: 'utf8',
        }).trim(),
      ).toBe(redirected.redirectedBlob);
      expect(
        execFileSync('git', ['cat-file', 'blob', redirected.redirectedBlob], {
          cwd: validator.root,
        }),
      ).toEqual(redirected.redirectedBytes);
      expect(
        execFileSync('git', ['hash-object', '-t', 'tree', '--stdin'], {
          cwd: validator.root,
          encoding: 'utf8',
          input: redirected.redirectedScriptsBytes,
        }).trim(),
      ).not.toBe(redirected.scriptsTree);

      expectFixtureLoaderFailure(
        runFixtureContractLoader(validator),
        'SDK committed tree failed object ID verification.',
      );
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test('rejects a corrupt root tree that redirects a verified module graph', () => {
    const validator = validatorModuleFixture();
    try {
      const redirected = redirectedValidatorContract(validator);
      const redirectedScriptsTree = writeGitObject(
        validator,
        'tree',
        redirected.redirectedScriptsBytes,
      );
      const redirectedRootBytes = replaceFixtureTreeEntry(
        validator,
        readRawGitObject(validator, 'tree', validator.tree),
        'scripts',
        { objectId: redirectedScriptsTree },
      );
      overwriteLooseGitObject(validator, validator.tree, 'tree', redirectedRootBytes);

      expect(
        execFileSync('git', ['rev-parse', `${validator.commit}:scripts/conformance-contract.mjs`], {
          cwd: validator.root,
          encoding: 'utf8',
        }).trim(),
      ).toBe(redirected.redirectedBlob);
      expect(
        execFileSync('git', ['hash-object', '-t', 'tree', '--stdin'], {
          cwd: validator.root,
          encoding: 'utf8',
          input: redirectedRootBytes,
        }).trim(),
      ).not.toBe(validator.tree);

      expectFixtureLoaderFailure(
        runFixtureContractLoader(validator),
        'SDK committed tree failed object ID verification.',
      );
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test('rejects corrupt raw commit bytes even when HEAD and its tree OID are unchanged', () => {
    const validator = validatorModuleFixture();
    try {
      const commitBytes = readRawGitObject(validator, 'commit', validator.commit);
      const corruptCommitBytes = Buffer.from(
        commitBytes
          .toString('utf8')
          .replace('validator module fixture', 'validator module fixturE'),
        'utf8',
      );
      if (corruptCommitBytes.equals(commitBytes)) {
        throw new Error('Validator fixture commit corruption was not applied.');
      }
      overwriteLooseGitObject(validator, validator.commit, 'commit', corruptCommitBytes);

      expect(
        execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: validator.root,
          encoding: 'utf8',
        }).trim(),
      ).toBe(validator.commit);

      expectFixtureLoaderFailure(
        runFixtureContractLoader(validator),
        'SDK validator commit failed object ID verification.',
      );
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test('rejects a commit with more than one tree header', () => {
    const validator = validatorModuleFixture();
    try {
      const commitBytes = readRawGitObject(validator, 'commit', validator.commit);
      const firstLineEnd = commitBytes.indexOf(0x0a);
      if (firstLineEnd < 0) {
        throw new Error('Validator fixture commit is malformed.');
      }
      const duplicateTreeHeaderCommit = Buffer.concat([
        commitBytes.subarray(0, firstLineEnd + 1),
        Buffer.from(`tree ${validator.tree}\n`, 'ascii'),
        commitBytes.subarray(firstLineEnd + 1),
      ]);
      const identity = createFixtureIdentity(validator, validator.tree, duplicateTreeHeaderCommit);

      expect(
        execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
          cwd: validator.root,
          encoding: 'utf8',
        }).trim(),
      ).toBe(validator.tree);
      expectFixtureLoaderFailure(
        runFixtureContractLoader(validator, identity),
        'SDK validator commit tree header is invalid.',
      );
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test.each([
    {
      label: 'trailing junk',
      diagnostic: 'SDK committed tree is malformed.',
      mutate: (_validator: ValidatorModuleFixture, treeBytes: Buffer) =>
        Buffer.concat([treeBytes, Buffer.from([0x31])]),
    },
    {
      label: 'a duplicate entry',
      diagnostic: 'SDK committed tree contains duplicate entry names.',
      mutate: (validator: ValidatorModuleFixture, treeBytes: Buffer) =>
        duplicateFixtureTreeEntry(validator, treeBytes, 'conformance-contract.mjs'),
    },
    {
      label: 'an unsafe entry name',
      diagnostic: 'SDK committed tree contains an unsafe entry name.',
      mutate: (validator: ValidatorModuleFixture, treeBytes: Buffer) =>
        replaceFixtureTreeEntryName(validator, treeBytes, 'conformance-contract.mjs', '..'),
    },
    {
      label: 'a symlink mode',
      diagnostic: 'SDK committed tree entry mode is unsupported.',
      mutate: (validator: ValidatorModuleFixture, treeBytes: Buffer) =>
        replaceFixtureTreeEntry(validator, treeBytes, 'conformance-contract.mjs', {
          mode: '120000',
        }),
    },
    {
      label: 'a gitlink mode',
      diagnostic: 'SDK committed tree entry mode is unsupported.',
      mutate: (validator: ValidatorModuleFixture, treeBytes: Buffer) =>
        replaceFixtureTreeEntry(validator, treeBytes, 'conformance-contract.mjs', {
          mode: '160000',
        }),
    },
    {
      label: 'a noncanonical regular-file mode',
      diagnostic: 'SDK committed tree entry mode is unsupported.',
      mutate: (validator: ValidatorModuleFixture, treeBytes: Buffer) =>
        replaceFixtureTreeEntry(validator, treeBytes, 'conformance-contract.mjs', {
          mode: '100664',
        }),
    },
    {
      label: 'high-bit mode bytes that ASCII-decode as a regular file',
      diagnostic: 'SDK committed tree entry mode is unsupported.',
      mutate: (validator: ValidatorModuleFixture, treeBytes: Buffer) =>
        replaceFixtureTreeEntry(validator, treeBytes, 'conformance-contract.mjs', {
          modeBytes: Buffer.from([0xb1, 0xb0, 0xb0, 0xb6, 0xb4, 0xb4]),
        }),
    },
  ])('rejects a verified tree object containing $label', ({ diagnostic, mutate }) => {
    const validator = validatorModuleFixture();
    try {
      const scriptsTree = execFileSync('git', ['rev-parse', `${validator.commit}:scripts`], {
        cwd: validator.root,
        encoding: 'utf8',
      }).trim();
      const identity = createFixtureIdentityWithScriptsTree(
        validator,
        mutate(validator, readRawGitObject(validator, 'tree', scriptsTree)),
        true,
      );

      expectFixtureLoaderFailure(runFixtureContractLoader(validator, identity), diagnostic);
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test('rejects a regular-file target whose object is a tree', () => {
    const validator = validatorModuleFixture();
    try {
      const scriptsTree = execFileSync('git', ['rev-parse', `${validator.commit}:scripts`], {
        cwd: validator.root,
        encoding: 'utf8',
      }).trim();
      const scriptsTreeBytes = replaceFixtureTreeEntry(
        validator,
        readRawGitObject(validator, 'tree', scriptsTree),
        'conformance-contract.mjs',
        { objectId: scriptsTree },
      );
      const identity = createFixtureIdentityWithScriptsTree(validator, scriptsTreeBytes);

      expectFixtureLoaderFailure(
        runFixtureContractLoader(validator, identity),
        'SDK committed tree entry object type is invalid.',
      );
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test('rejects an intermediate tree target whose mode is a regular file', () => {
    const validator = validatorModuleFixture();
    try {
      const rootTreeBytes = replaceFixtureTreeEntry(
        validator,
        readRawGitObject(validator, 'tree', validator.tree),
        'scripts',
        { mode: '100644' },
      );
      const tree = writeGitObject(validator, 'tree', rootTreeBytes, true);
      const identity = createFixtureIdentity(validator, tree);

      expectFixtureLoaderFailure(
        runFixtureContractLoader(validator, identity),
        'SDK committed tree entry type is invalid.',
      );
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test('bounds shared-subtree traversal independently of unique tree objects and module bytes', () => {
    const validator = validatorModuleFixture();
    try {
      const leafBlob = writeGitObject(validator, 'blob', Buffer.from('leaf', 'utf8'));
      let sharedTree = writeFixtureTree(validator, [
        {
          mode: '100644',
          type: 'blob',
          objectId: leafBlob,
          name: 'leaf.txt',
        },
      ]);
      for (let depth = 0; depth < 28; depth += 1) {
        sharedTree = writeFixtureTree(validator, [
          {
            mode: '40000',
            type: 'tree',
            objectId: sharedTree,
            name: 'left',
          },
          {
            mode: '40000',
            type: 'tree',
            objectId: sharedTree,
            name: 'right',
          },
        ]);
      }

      const contractBlob = execFileSync(
        'git',
        ['rev-parse', `${validator.commit}:scripts/conformance-contract.mjs`],
        {
          cwd: validator.root,
          encoding: 'utf8',
        },
      ).trim();
      const githubBlob = execFileSync(
        'git',
        ['rev-parse', `${validator.commit}:scripts/github-conformance-evidence.mjs`],
        {
          cwd: validator.root,
          encoding: 'utf8',
        },
      ).trim();
      const scriptsTree = writeFixtureTree(validator, [
        {
          mode: '100644',
          type: 'blob',
          objectId: contractBlob,
          name: 'conformance-contract.mjs',
        },
        {
          mode: '100644',
          type: 'blob',
          objectId: githubBlob,
          name: 'github-conformance-evidence.mjs',
        },
        {
          mode: '40000',
          type: 'tree',
          objectId: sharedTree,
          name: 'shared',
        },
      ]);
      const rootTree = writeGitObject(
        validator,
        'tree',
        replaceFixtureTreeEntry(
          validator,
          readRawGitObject(validator, 'tree', validator.tree),
          'scripts',
          { objectId: scriptsTree },
        ),
      );
      const identity = createFixtureIdentity(validator, rootTree);

      // Git verifies the fixture objects in separate processes before the traversal limit
      // is reached. The exact rejection below checks the limit; this timeout bounds hangs.
      expectFixtureLoaderFailure(
        runFixtureContractLoader(validator, identity, 30_000),
        'SDK validator module graph exceeds the traversal limit.',
      );
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  }, 60_000);

  test('loads committed authority from a SHA-256 validator repository', () => {
    const validator = validatorModuleFixture('sha256');
    try {
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
            const { loadSdkEvidenceContract } = await import(process.argv[1]);
            const loaded = await loadSdkEvidenceContract({
              validatorRoot: process.argv[2],
              validatorIdentity: {
                repository: 'OpenCoven/sdk',
                commit: process.argv[3],
                tree: process.argv[4],
              },
            });
            process.stdout.write(JSON.stringify({
              validator: loaded.validator,
              contract: loaded.contract.marker,
              lock: loaded.frozenLock.sourceMarker,
              schema: loaded.schema.sourceMarker,
              registry: loaded.registry.sourceMarker,
            }));
          `,
          pathToFileURL(resolve(projectRoot, 'scripts', 'phase1-schema-v2-evidence.mjs')).href,
          validator.root,
          validator.commit,
          validator.tree,
        ],
        {
          encoding: 'utf8',
        },
      );
      const loaded = JSON.parse(result.stdout) as JsonRecord;

      expect(validator.commit).toMatch(/^[0-9a-f]{64}$/u);
      expect(validator.tree).toMatch(/^[0-9a-f]{64}$/u);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(loaded.validator).toMatchObject({
        repository: 'OpenCoven/sdk',
        commit: validator.commit,
        tree: validator.tree,
      });
      expect(loaded.contract).toBe('committed-contract');
      expect(loaded.lock).toBe('committed-lock');
      expect(loaded.schema).toBe('committed-schema');
      expect(loaded.registry).toBe('committed-registry');
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test('preserves the historical SDK source contract and rejects it for the adopted GLib source', () => {
    const provenance = JSON.parse(readFileSync(sdkSourceLockProvenancePath, 'utf8')) as JsonRecord;
    expect(provenance).toEqual({
      repository: 'OpenCoven/sdk',
      revision: phase1CompatibilityValidator.commit,
      tree: phase1CompatibilityValidator.tree,
      path: 'conformance/client-v1-cross-repository-lock.json',
      blob: 'c4355017545fe8fbb6db34a84846ba66d6fe4fb8',
      size: 10942,
      sha256: '896e9a46162f5a82fdbc1e502da7c5f614d6493fc4787273d791213a88471e4b',
    });

    const frozenLockBytes = readFileSync(sdkSourceLockFixturePath);
    expect(frozenLockBytes.byteLength).toBe(provenance.size);
    expect(sha256(frozenLockBytes)).toBe(provenance.sha256);
    const frozenLock = JSON.parse(frozenLockBytes.toString('utf8')) as JsonRecord;
    const phase1Lock = readPhase1ConformanceLock();

    const historicalPhase1Lock = {
      ...phase1Lock,
      sdk: {
        repository: 'OpenCoven/sdk',
        revision: '1597835325cf3762b51408ff0a565037eeb25f64',
      },
      cave: {
        repository: 'OpenCoven/coven-cave',
        revision: 'd20d83c46ba0c32433ce8dc6a358fb14b6bd0e45',
      },
      coven: {
        repository: 'OpenCoven/coven',
        revision: 'c0c979cdee96327bf24218bc7c7ecb90d719cb27',
      },
      chat: {
        repository: 'OpenCoven/chat',
        revision: '841a88f8885bc20cac2f9d5b5b6bc2a23a76e657',
      },
    };
    const adoptedGlibPhase1Lock = {
      ...historicalPhase1Lock,
      chat: phase1Lock.chat,
    };
    expect(() =>
      assertSdkContractMatchesPhase1Lock({ frozenLock }, historicalPhase1Lock),
    ).not.toThrow();
    expect(() => assertSdkContractMatchesPhase1Lock({ frozenLock }, adoptedGlibPhase1Lock)).toThrow(
      'Phase 1 chat pin does not match the SDK frozen contract.',
    );
    expect(() => assertSdkContractMatchesPhase1Lock({ frozenLock }, phase1Lock)).toThrow(
      'Phase 1 sdk pin does not match the SDK frozen contract.',
    );
    expect(frozenLock.sources).toMatchObject({
      cave: {
        repository: 'OpenCoven/coven-cave',
        commit: historicalPhase1Lock.cave.revision,
      },
      coven: {
        repository: 'OpenCoven/coven',
        commit: historicalPhase1Lock.coven.revision,
      },
      chat: {
        repository: 'OpenCoven/chat',
        commit: historicalPhase1Lock.chat.revision,
      },
    });
    expect(frozenLock.candidate).toMatchObject({
      repository: 'OpenCoven/sdk',
      commit: historicalPhase1Lock.sdk.revision,
    });
    expect(frozenLock.evidenceProducer).toMatchObject({
      status: 'compatible',
      repository: 'OpenCoven/chat',
      commit: '724690e64c4be820bdf4e0e1f8c568db516ba490',
      tree: 'd04b68843f534ef992642e4de281a0a3071c4f09',
    });
  });
});

describe('bounded Cave record diagnostics', () => {
  test.each(['0.4.3', '0.4.4'])(
    'binds the Cave5409 engine release without accepting %s',
    (oldVersion) => {
      const lock = readPhase1ConformanceLock();
      expect(lock.cave.revision).toBe('ecdcdcf8a75b62bb912ec48215ae20ab0809a181');
      const record = {
        platform: 'linux-x64',
        commit: lock.cave.revision,
        caveVersion: '0.4.2',
        nodeVersion: 'v24.18.1',
        ranAt: '2026-09-14T11:00:00.000Z',
        assertions: [{ id: 'one', result: 'pass', detail: '' }],
      };
      const expected = {
        platform: record.platform,
        commit: lock.cave.revision,
        releaseVersion: lock.release.caveVersion,
        nodeVersion: record.nodeVersion,
        startedAt: record.ranAt,
        completedAt: '2026-09-14T11:00:01.000Z',
      };
      const registry = { assertions: { cave: ['one'] } };
      expect(() => validateCaveRecord(record, registry, expected)).not.toThrow();
      expect(() =>
        validateCaveRecord({ ...record, caveVersion: oldVersion }, registry, expected),
      ).toThrow('phase1.stage.evidence-authority.build.cave-record.identity.cave-version');
      expect(() =>
        validateCaveRecord(
          {
            ...record,
            commit: '5217470786d72e05d2d0d8820c3c7d30c03eafb2',
          },
          registry,
          expected,
        ),
      ).toThrow('phase1.stage.evidence-authority.build.cave-record.identity.commit');
    },
  );

  test.each([
    'identity.platform',
    'identity.commit',
    'identity.cave-version',
    'identity.node-version',
    'timing.invalid-null',
    'timing.invalid-number',
    'timing.invalid-string',
    'timing.invalid-offset',
    'timing.invalid-calendar',
    'timing.before-run',
    'timing.after-run',
    'assertions.shape',
    'assertions.count',
    'assertions.unexpected',
    'assertions.duplicate',
    'assertions.result',
    'assertions.detail',
  ])('distinguishes bounded Cave record mismatch %s through both wrappers', async (category) => {
    const caveRecord = {
      platform: 'linux-x64',
      commit: 'a'.repeat(40),
      caveVersion: '0.3.12',
      nodeVersion: 'v24.18.1',
      ranAt: '2026-08-29T04:00:00.000Z',
      assertions: [
        { id: 'one', result: 'pass', detail: '' },
        { id: 'two', result: 'pass', detail: '' },
      ],
    } as Record<string, unknown>;
    const expected = {
      platform: 'linux-x64',
      commit: 'a'.repeat(40),
      releaseVersion: '0.3.12',
      nodeVersion: 'v24.18.1',
      startedAt: '2026-08-29T04:00:00.000Z',
      completedAt: '2026-08-29T04:00:01.000Z',
    };
    const registry = { assertions: { cave: ['one', 'two'] } };
    expect(() => validateCaveRecord(caveRecord, registry, expected)).not.toThrow();
    const assertions = caveRecord.assertions as Array<Record<string, unknown>>;
    const [first, second] = assertions;
    if (first === undefined || second === undefined)
      throw new Error('Incomplete assertion fixture');
    if (category.startsWith('identity.')) {
      const field = category.slice('identity.'.length).replace('-version', 'Version');
      caveRecord[field] = 'private mismatching record value';
    } else if (category.startsWith('timing.invalid-')) {
      const invalid: Record<string, unknown> = {
        'timing.invalid-null': null,
        'timing.invalid-number': 0,
        'timing.invalid-string': 'private invalid timestamp',
        'timing.invalid-offset': '2026-08-29T04:00:00.000+00:00',
        'timing.invalid-calendar': '2026-02-30T04:00:00.000Z',
      };
      caveRecord.ranAt = invalid[category];
    } else if (category === 'timing.before-run') {
      caveRecord.ranAt = '2026-08-29T03:59:59.999Z';
    } else if (category === 'timing.after-run') {
      caveRecord.ranAt = '2026-08-29T04:00:01.001Z';
    } else if (category === 'assertions.shape') {
      caveRecord.assertions = 'private malformed assertions';
    } else if (category === 'assertions.count') {
      assertions.pop();
    } else if (category === 'assertions.unexpected') {
      first.id = 'private unexpected assertion';
    } else if (category === 'assertions.duplicate') {
      second.id = first.id;
    } else if (category === 'assertions.result') {
      first.result = 'fail';
    } else if (category === 'assertions.detail') {
      first.detail = null;
    }
    let failure: unknown;
    try {
      validateCaveRecord(caveRecord, registry, expected);
    } catch (error) {
      failure = error;
    }
    const suffix = category.startsWith('timing.invalid-') ? 'timing.invalid' : category;
    const diagnostic = `phase1.stage.evidence-authority.build.cave-record.${suffix}`;
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(diagnostic);
    // @ts-expect-error The executable producer intentionally has no declaration file.
    const { schemaV2FailureDiagnostic } = await import('../scripts/phase1-schema-v2-producer.mjs');
    expect(schemaV2FailureDiagnostic(failure, 'phase1.stage.evidence-authority.build.failed')).toBe(
      diagnostic,
    );
    expect(publicPhase1FailureDiagnostic(new Error(diagnostic, { cause: failure }))).toBe(
      diagnostic,
    );
    expect(
      publicPhase1FailureDiagnostic(new Error(`${diagnostic}: private detail`)),
    ).toBeUndefined();
  });
});

describe.skipIf(!validatorAvailable)('Phase 1 SDK schema-v2 evidence adapter', () => {
  test('records each observed assertion exactly once without filling omissions', () => {
    const recorder = createObservedAssertionRecorder(['sdk.one', 'sdk.two'], 'SDK');
    recorder.pass('sdk.two');
    recorder.pass('sdk.one');

    expect(recorder.complete()).toEqual([
      {
        id: 'sdk.one',
        result: 'pass',
        diagnosticId: 'phase1.assertion.passed',
      },
      {
        id: 'sdk.two',
        result: 'pass',
        diagnosticId: 'phase1.assertion.passed',
      },
    ]);
    expect(() => recorder.pass('sdk.one')).toThrow(/duplicate/u);
    expect(() => createObservedAssertionRecorder(['sdk.one'], 'SDK').pass('sdk.unknown')).toThrow(
      /unexpected/u,
    );
    expect(() => createObservedAssertionRecorder(['sdk.one'], 'SDK').complete()).toThrow(
      /missing/u,
    );
  });

  test('derives the complete registry only from named checks observed during the run', async () => {
    const { input, registry } = await fixture();
    const sdkTests = new Set([
      'canonicalizes routes and validates strict discovery v2',
      'rejects stale or malformed discovery records',
      'invalidates an instance-replaced credential before bearer attachment',
      'accepts Cave health responses when the minimum client version is compatible',
      'creates, polls, exchanges, validates, and forgets a paired credential',
      "surfaces pairing exchange errors: 'pairing_pending'",
      "surfaces pairing exchange errors: 'pairing_denied'",
      "surfaces pairing exchange errors: 'pairing_expired'",
      'allows only one transport exchange across concurrent exchange attempts',
      'allows retry after a pre-send authority mismatch without replaying the secret',
      'preserves the managed contract error code and retry semantics for rate_limited',
      'never parses a proxy rejection as a Client v1 health envelope',
      'uses exact canonical routes, deterministic queries, encoded ids',
      'validates page options and conversation ids before transport I/O',
      'parses the optional top-level cursor with core canonical validation',
      'propagates reconcile_required from messages without retrying and forwards the id',
      'preserves revoked bearer rejection without fallback or retry',
      'prefers non-empty COVEN_HOME without invoking the CLI',
      'sends only the reviewed health request and parses a valid response',
      'preserves structured daemon error fields without flattening them',
      'reports connect timeout and honors cancellation',
      'rejects a Unix response received at its 1ms absolute deadline',
      "rejects 'oversized body declaration'",
      'rejects invalid HTTP health framing',
      'rejects missing Entry constructors as secure_store_unavailable',
      'fails closed before discovery when transport security is missing at runtime',
    ]);
    const chatTests = new Set([
      'never places secret canaries in managed command arguments or results',
      'surfaces reconcile_required separately from generic errors',
      'only revokes after a confirmed packed managed credential status',
      'propagates a managed SDK deadline to native cancellation and caps native duration',
    ]);
    const chatRust = new Set([
      'transport::tests::pairing_exchange_empty_post_declares_zero_content_length',
      'coven::tests::maps_client_failures_to_bounded_diagnostics_without_leaking_details',
    ]);
    const covenRust = new Set([
      'transport::unix::tests::platform_peer_credentials_report_the_connected_process_uid',
      'transport::unix::tests::connected_peer_uid_must_match_discovered_and_current_owner',
      'discovers_only_an_owner_local_unix_socket',
      'a_mutation_is_not_sent_to_a_replacement_before_that_peer_is_negotiated',
    ]);
    const native = {
      backend: 'macos-keychain',
      compatibilityBeforePairing: true,
      releaseDiscovery: true,
      compatibleHealth: true,
      pairingCreate: true,
      pairingPending: true,
      pairingExchange: true,
      pairingDenied: true,
      pairingSecretNative: true,
      bearerNative: true,
      bearerNeverCrossedBoundary: true,
      nativeStoreRoundtrip: true,
      restartCredentialReused: true,
      noAutomaticRepairing: true,
      staleStateRefused: true,
      reads: {
        familiars: true,
        projects: true,
        conversations: true,
        conversation: true,
        messages: true,
      },
      reconcileRequired: true,
      reconcileDidNotPair: true,
      revocationTransition: true,
      revokedReads: {
        familiars: true,
        projects: true,
        conversations: true,
        conversation: true,
        messages: true,
      },
      allRevokedReadsRefused: true,
      keychainUnavailable: true,
    };
    const options = {
      registry,
      platform: 'darwin-arm64',
      packageObservations: {
        sdk: input.observedAssertions.sdk.slice(0, 6).map(({ id }) => id),
        chat: input.observedAssertions.chat.slice(0, 4).map(({ id }) => id),
      },
      primaryReport: input.primaryReport,
      caveRecord: input.caveRecord,
      native,
      coven: {
        ownerLocal: true,
        health: true,
        connectedIdentity: true,
        executableTrusted: true,
        executableTrustFailure: true,
        trustProviderUnavailable: true,
      },
      tests: { sdk: sdkTests, chat: chatTests, chatRust, covenRust },
      scansPassed: true,
    };

    const observed = buildObservedSchemaV2Assertions(options);
    expect(observed.sdk.map(({ id }) => id)).toEqual(
      (registry.assertions as { sdk: string[] }).sdk,
    );
    expect(observed.chat).toHaveLength(input.observedAssertions.chat.length);

    sdkTests.delete('reports connect timeout and honors cancellation');
    expect(() => buildObservedSchemaV2Assertions(options)).toThrow(/missing/u);
  });

  test('accepts the canonical source pins without treating this Chat head as the SDK producer', () => {
    const expectedLock = JSON.parse(
      execFileSync(
        'git',
        [
          '-C',
          validatorRoot,
          'show',
          `${validatorCommit}:conformance/client-v1-cross-repository-lock.json`,
        ],
        { encoding: 'utf8' },
      ),
    ) as JsonRecord;
    const loaded = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
            const {
              assertSdkContractMatchesPhase1Lock,
              loadSdkEvidenceContract,
            } = await import(process.argv[1]);
            const { readPhase1ConformanceLock } = await import(process.argv[2]);
            const loaded = await loadSdkEvidenceContract({
              validatorRoot: process.argv[3],
              validatorIdentity: {
                repository: 'OpenCoven/sdk',
                commit: process.argv[4],
                tree: process.argv[5],
              },
            });
            const phase1Lock = readPhase1ConformanceLock();
            assertSdkContractMatchesPhase1Lock(loaded, phase1Lock);
            process.stdout.write(JSON.stringify({
              validator: loaded.validator,
              frozenLockSchemaVersion: loaded.frozenLock.schemaVersion,
              registrySchemaVersion: loaded.registry.schemaVersion,
              schemaId: loaded.schema.$id,
              producer: loaded.contract.assertEvidenceProducerCompatibility(
                loaded.frozenLock,
              ),
              phase1Sources: {
                sdk: phase1Lock.sdk,
                cave: phase1Lock.cave,
                coven: phase1Lock.coven,
                chat: phase1Lock.chat,
              },
              frozenSources: {
                sdk: {
                  repository: loaded.frozenLock.candidate.repository,
                  revision: loaded.frozenLock.candidate.commit,
                },
                cave: {
                  repository: loaded.frozenLock.sources.cave.repository,
                  revision: loaded.frozenLock.sources.cave.commit,
                },
                coven: {
                  repository: loaded.frozenLock.sources.coven.repository,
                  revision: loaded.frozenLock.sources.coven.commit,
                },
                chat: {
                  repository: loaded.frozenLock.sources.chat.repository,
                  revision: loaded.frozenLock.sources.chat.commit,
                },
              },
            }));
          `,
          pathToFileURL(resolve(projectRoot, 'scripts', 'phase1-schema-v2-evidence.mjs')).href,
          pathToFileURL(resolve(projectRoot, 'scripts', 'phase1-conformance-lock.mjs')).href,
          validatorRoot,
          validatorCommit,
          validatorTree,
        ],
        { encoding: 'utf8' },
      ),
    ) as {
      validator: JsonRecord;
      frozenLockSchemaVersion: number;
      registrySchemaVersion: number;
      schemaId: string;
      producer: JsonRecord;
      phase1Sources: JsonRecord;
      frozenSources: JsonRecord;
    };

    expect(loaded.validator.commit).toBe(validatorCommit);
    expect(loaded.validator.tree).toBe(validatorTree);
    expect(loaded.frozenLockSchemaVersion).toBe(2);
    expect(loaded.registrySchemaVersion).toBe(2);
    expect(loaded.schemaId).toBe(
      'urn:opencoven:schema:client-v1-cross-repository-platform-evidence:2',
    );
    expect((loaded.validator.contract as JsonRecord).path).toBe('scripts/conformance-contract.mjs');
    expect(loaded.producer).toEqual(expectedLock.evidenceProducer);
    expect(loaded.phase1Sources).toEqual(loaded.frozenSources);
  }, 30_000);

  test('executes the committed contract bytes after its checkout path mutates', async () => {
    const validator = validatorModuleFixture();
    try {
      const result = JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '--eval',
            `
              import { writeFileSync } from 'node:fs';
              const {
                createVerifiedValidatorModuleSnapshot,
              } = await import(process.argv[1]);
              const snapshot = createVerifiedValidatorModuleSnapshot({
                validatorRoot: process.argv[2],
                validatorIdentity: {
                  repository: 'OpenCoven/sdk',
                  commit: process.argv[3],
                  tree: process.argv[4],
                },
              });
              writeFileSync(
                process.argv[5],
                "export const marker = 'mutated-contract';\\n",
              );
              const contract = await snapshot.importModule(
                'scripts/conformance-contract.mjs',
              );
              process.stdout.write(JSON.stringify({
                marker: contract.marker,
                metadata: snapshot.metadata(
                  'scripts/conformance-contract.mjs',
                ),
              }));
            `,
            pathToFileURL(resolve(projectRoot, 'scripts', 'phase1-schema-v2-evidence.mjs')).href,
            validator.root,
            validator.commit,
            validator.tree,
            validator.contractPath,
          ],
          { encoding: 'utf8' },
        ),
      ) as JsonRecord;

      expect(result.marker).toBe('committed-contract');
      expect(result.metadata).toEqual(
        metadata('scripts/conformance-contract.mjs', validator.contractBytes),
      );
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  });

  test('executes the snapshotted GitHub contract after its checkout path mutates', async () => {
    const validator = validatorModuleFixture();
    try {
      const result = JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '--eval',
            `
              import { writeFileSync } from 'node:fs';
              const {
                loadSdkEvidenceContract,
                verifySchemaV2ProducerCheckout,
              } = await import(process.argv[1]);
              const sdkContract = await loadSdkEvidenceContract({
                validatorRoot: process.argv[2],
                validatorIdentity: {
                  repository: 'OpenCoven/sdk',
                  commit: process.argv[3],
                  tree: process.argv[4],
                },
              });
              writeFileSync(
                process.argv[5],
                [
                  'export function verifyProtectedWorkflow() {',
                  "  throw new Error('mutable GitHub contract executed');",
                  '}',
                  '',
                ].join('\\n'),
              );
              const result = await verifySchemaV2ProducerCheckout({
                producerRoot: process.argv[6],
                producerIdentity: JSON.parse(process.argv[7]),
                sdkContract,
              });
              process.stdout.write(JSON.stringify(result));
            `,
            pathToFileURL(resolve(projectRoot, 'scripts', 'phase1-schema-v2-evidence.mjs')).href,
            validator.root,
            validator.commit,
            validator.tree,
            validator.githubContractPath,
            validator.producerRoot,
            JSON.stringify({
              revision: validator.producer.commit,
              tree: validator.producer.tree,
            }),
          ],
          { encoding: 'utf8' },
        ),
      ) as JsonRecord;

      expect(result).toMatchObject({
        identity: {
          repository: 'OpenCoven/chat',
          commit: validator.producer.commit,
          tree: validator.producer.tree,
        },
      });
    } finally {
      rmSync(validator.root, { recursive: true, force: true });
    }
  }, 30_000);

  test('rejects a file that mutates during its evidence snapshot', async () => {
    const module = await import('../scripts/phase1-schema-v2-evidence.mjs');
    const readSnapshot = Reflect.get(module, 'readConsistentEvidenceFile');
    expect(readSnapshot).toBeTypeOf('function');
    if (typeof readSnapshot !== 'function') {
      return;
    }

    const scratchParent = resolve(projectRoot, '.artifacts');
    mkdirSync(scratchParent, { recursive: true });
    const scratchRoot = mkdtempSync(resolve(scratchParent, 'schema-v2-snapshot-'));
    const mutatingPath = resolve(scratchRoot, 'mutating.bin');
    writeFileSync(mutatingPath, Buffer.alloc(16 * 1024 * 1024, 0x61));

    const worker = spawn(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
          import { closeSync, ftruncateSync, openSync } from 'node:fs';
          const descriptor = openSync(process.argv[1], 'r+');
          process.stdout.write('ready\\n');
          let large = false;
          try {
            while (true) {
              ftruncateSync(descriptor, large ? 16 * 1024 * 1024 : 4 * 1024 * 1024);
              large = !large;
            }
          } finally {
            closeSync(descriptor);
          }
        `,
        mutatingPath,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    try {
      const ready = Promise.race([
        once(worker.stdout, 'data').then(([chunk]) => String(chunk)),
        once(worker, 'exit').then(([code, signal]) => {
          throw new Error(`Snapshot mutation worker exited early: ${code ?? signal}.`);
        }),
      ]);
      await expect(ready).resolves.toContain('ready');

      let rejectedRace = false;
      for (let attempt = 0; attempt < 50 && !rejectedRace; attempt += 1) {
        try {
          readSnapshot(scratchRoot, 'mutating.bin', 'Mutating evidence file');
        } catch (error) {
          rejectedRace =
            error instanceof Error && /changed while it was being read/u.test(error.message);
        }
      }
      expect(rejectedRace).toBe(true);
    } finally {
      if (worker.exitCode === null && worker.signalCode === null) {
        worker.kill('SIGKILL');
        await once(worker, 'exit');
      }
      rmSync(scratchRoot, { recursive: true, force: true });
    }
  });

  test('rejects a validator checkout at the wrong commit or tree', async () => {
    await expect(
      loadSdkEvidenceContract({
        validatorRoot,
        validatorIdentity: {
          repository: 'OpenCoven/sdk',
          commit: '0'.repeat(40),
          tree: validatorTree,
        },
      }),
    ).rejects.toThrow(/validator commit/u);
    await expect(
      loadSdkEvidenceContract({
        validatorRoot,
        validatorIdentity: {
          repository: 'OpenCoven/sdk',
          commit: validatorCommit,
          tree: '0'.repeat(40),
        },
      }),
    ).rejects.toThrow(/validator tree/u);
  });

  test('adapts a complete passing schema-v1 result into SDK-accepted canonical bytes', async () => {
    const { contract, input, registry } = await fixture();
    const evidence = buildSchemaV2PlatformEvidence(input);
    const bytes = serializeValidatedSchemaV2PlatformEvidence(evidence, {
      contract,
      schema: input.sdkContract.schema,
    });

    expect(
      contract.parsePlatformEvidence(bytes, 'chat platform evidence', input.sdkContract.schema),
    ).toEqual(evidence);
    expect(evidence.sdkAssertions.map(({ id }: { id: string }) => id)).toEqual(
      (registry.assertions as { sdk: string[] }).sdk,
    );
    expect(evidence.chatAssertions.map(({ id }: { id: string }) => id)).toEqual([
      ...(registry.assertions as { chat: { common: string[] } }).chat.common,
      ...((registry.assertions as { chat: { platforms: Record<string, string[]> } }).chat.platforms[
        'darwin-arm64'
      ] ?? []),
    ]);
    expect(
      [...evidence.sdkAssertions, ...evidence.chatAssertions].every(
        ({ result }: { result: string }) => result === 'pass',
      ),
    ).toBe(true);
    expect(bytes.endsWith('\n')).toBe(true);
  });

  test('normalizes the verified Cave run into the frozen SDK registry order', async () => {
    const { input, registry } = await fixture();
    const caveRecord = structuredClone(input.caveRecord);
    const ttl = caveRecord.assertions.filter(({ id }) => id.startsWith('pairing.ttl-'));
    caveRecord.assertions = caveRecord.assertions.filter(
      ({ id }) => !id.startsWith('pairing.ttl-'),
    );
    caveRecord.assertions.splice(43, 0, ...ttl);

    const evidence = buildSchemaV2PlatformEvidence({
      ...input,
      caveRecord,
    });

    expect(evidence.caveRecord.assertions.map(({ id }: { id: string }) => id)).toEqual(
      (registry.assertions as { cave: string[] }).cave,
    );
  });

  test('removes private Cave pass details from the retained record', async () => {
    const { contract, input } = await fixture();
    const caveRecord = structuredClone(input.caveRecord);
    const assertion = caveRecord.assertions.find(({ id }) => id === 'ingress.forwarded.public');
    const coverage = caveRecord.assertions.find(({ id }) => id === 'harness.assertion-coverage');
    if (assertion === undefined || coverage === undefined) {
      throw new Error('Cave assertion fixture is incomplete');
    }
    assertion.detail = 'observed https://operator.example.invalid/private';
    coverage.detail = 'all frozen assertions were observed';

    const evidence = buildSchemaV2PlatformEvidence({
      ...input,
      caveRecord,
    });

    expect(
      evidence.caveRecord.assertions.find(
        ({ id }: { id: string }) => id === 'ingress.forwarded.public',
      )?.detail,
    ).toBe('');
    expect(
      evidence.caveRecord.assertions.find(
        ({ id }: { id: string }) => id === 'harness.assertion-coverage',
      )?.detail,
    ).toBe('complete');
    expect(() =>
      serializeValidatedSchemaV2PlatformEvidence(evidence, {
        contract,
        schema: input.sdkContract.schema,
      }),
    ).not.toThrow();
  });

  test.each(['missing', 'duplicate', 'unexpected', 'skip', 'fail'])(
    'rejects %s primary assertion outcomes',
    async (kind) => {
      const { input } = await fixture();
      const assertions = input.primaryReport.assertions.map((entry) => ({
        ...entry,
        diagnosticIds: [...entry.diagnosticIds],
      }));
      const first = assertions[0];
      if (first === undefined) {
        throw new Error('primary assertion fixture is empty');
      }
      if (kind === 'missing') {
        assertions.pop();
      } else if (kind === 'duplicate') {
        assertions.push({ ...first, diagnosticIds: [...first.diagnosticIds] });
      } else if (kind === 'unexpected') {
        assertions[0] = {
          id: 'phase1.unexpected',
          status: 'passed',
          diagnosticIds: ['phase1.assertion.passed'],
        };
      } else if (kind === 'skip') {
        assertions[0] = { ...first, status: 'skipped' as never };
      } else {
        assertions[0] = {
          ...first,
          status: 'failed',
          diagnosticIds: ['phase1.assertion.failed'],
        };
      }

      expect(() =>
        buildSchemaV2PlatformEvidence({
          ...input,
          primaryReport: {
            ...input.primaryReport,
            assertions,
            status: kind === 'fail' ? 'failed' : input.primaryReport.status,
          },
        }),
      ).toThrow();
    },
  );

  test.each(['missing', 'duplicate', 'unexpected', 'skip', 'fail'])(
    'rejects %s observed SDK assertion results',
    async (kind) => {
      const { input } = await fixture();
      const sdk = input.observedAssertions.sdk.map((entry) => ({ ...entry }));
      const first = sdk[0];
      if (first === undefined) {
        throw new Error('SDK observation fixture is empty');
      }
      if (kind === 'missing') {
        sdk.pop();
      } else if (kind === 'duplicate') {
        sdk.push({ ...first });
      } else if (kind === 'unexpected') {
        sdk[0] = { ...first, id: 'sdk.unexpected' };
      } else if (kind === 'skip') {
        sdk[0] = { ...first, result: 'skip' };
      } else {
        sdk[0] = { ...first, result: 'fail' };
      }

      expect(() =>
        buildSchemaV2PlatformEvidence({
          ...input,
          observedAssertions: {
            ...input.observedAssertions,
            sdk,
          },
        }),
      ).toThrow(/observed SDK assertion/iu);
    },
  );

  test.each(['missing', 'duplicate', 'unexpected', 'skip', 'fail'])(
    'rejects %s observed Chat assertion results',
    async (kind) => {
      const { input } = await fixture();
      const chat = input.observedAssertions.chat.map((entry) => ({ ...entry }));
      const first = chat[0];
      if (first === undefined) {
        throw new Error('Chat observation fixture is empty');
      }
      if (kind === 'missing') {
        chat.pop();
      } else if (kind === 'duplicate') {
        chat.push({ ...first });
      } else if (kind === 'unexpected') {
        chat[0] = { ...first, id: 'chat.unexpected' };
      } else if (kind === 'skip') {
        chat[0] = { ...first, result: 'skip' };
      } else {
        chat[0] = { ...first, result: 'fail' };
      }

      expect(() =>
        buildSchemaV2PlatformEvidence({
          ...input,
          observedAssertions: {
            ...input.observedAssertions,
            chat,
          },
        }),
      ).toThrow(/observed Chat assertion/iu);
    },
  );

  test.each([
    ['candidate commit', ['candidate', 'commit']],
    ['candidate tree', ['candidate', 'tree']],
    ['validator commit', ['validator', 'commit']],
    ['validator tree', ['validator', 'tree']],
    ['Cave commit', ['cave', 'commit']],
    ['Coven tree', ['coven', 'tree']],
    ['Chat commit', ['chat', 'commit']],
    ['harness tree', ['harness', 'tree']],
  ])('rejects wrong %s provenance', async (_label, path) => {
    const { input } = await fixture();
    const verified = structuredClone(input.verified) as JsonRecord;
    const [section, field] = path;
    if (typeof section !== 'string' || typeof field !== 'string') {
      throw new Error('invalid provenance mutation fixture');
    }
    (verified[section] as JsonRecord)[field] = '0'.repeat(40);

    expect(() =>
      buildSchemaV2PlatformEvidence({
        ...input,
        verified,
      } as never),
    ).toThrow();
  });

  test.each([
    ['release manifest', ['releaseManifest']],
    ['SDK tarball', ['sdkPackages', 0]],
    ['candidate fixture', ['candidateCaveFiles', 0]],
    ['Cave vector', ['caveAuthorityFiles', 4]],
    ['consumer lock', ['consumerLock']],
    ['Chat vendor tarball', ['chatVendorFiles', 3]],
  ])('rejects %s drift', async (_label, path) => {
    const { input } = await fixture();
    const artifacts = structuredClone(input.verified.artifacts) as JsonRecord;
    const [section, index] = path;
    if (typeof section !== 'string') {
      throw new Error('invalid artifact mutation fixture');
    }
    const target =
      path.length === 1
        ? (artifacts[section] as JsonRecord)
        : ((artifacts[section] as JsonRecord[])[Number(index)] as JsonRecord);
    target.sha256 = '0'.repeat(64);

    expect(() =>
      buildSchemaV2PlatformEvidence({
        ...input,
        verified: {
          ...input.verified,
          artifacts,
        },
      } as never),
    ).toThrow();
  });

  test('rejects platform, backend, availability, and isolation mismatches', async () => {
    const { input } = await fixture();
    expect(() =>
      buildSchemaV2PlatformEvidence({
        ...input,
        verified: {
          ...input.verified,
          environment: {
            ...input.verified.environment,
            arch: 'x64',
          },
        },
      } as never),
    ).toThrow(/platform|environment/u);
    expect(() =>
      buildSchemaV2PlatformEvidence({
        ...input,
        verified: {
          ...input.verified,
          environment: {
            ...input.verified.environment,
            nativeCustody: {
              backend: 'linux-keyring',
              available: true,
            },
          },
        },
      } as never),
    ).toThrow(/backend|environment/u);
    expect(() =>
      buildSchemaV2PlatformEvidence({
        ...input,
        verified: {
          ...input.verified,
          environment: {
            ...input.verified.environment,
            covenIdentity: {
              ...input.verified.environment.covenIdentity,
              available: false,
            },
          },
        },
      } as never),
    ).toThrow(/available|environment/u);
    const isolation = structuredClone(input.verified.isolation);
    const firstState = isolation.operatorState[0];
    if (firstState === undefined) {
      throw new Error('operator state fixture is empty');
    }
    firstState.afterSha256 = '0'.repeat(64);
    expect(() =>
      buildSchemaV2PlatformEvidence({
        ...input,
        verified: {
          ...input.verified,
          isolation,
        },
      }),
    ).toThrow(/operator state|isolation/u);
  });

  test('rejects retained private values through the SDK scanner', async () => {
    const { contract, input } = await fixture();
    const evidence = buildSchemaV2PlatformEvidence(input);
    const firstAssertion = evidence.caveRecord.assertions[0];
    if (firstAssertion === undefined) {
      throw new Error('Cave assertion fixture is empty');
    }
    firstAssertion.detail = '/Users/operator/private.json';

    expect(() =>
      serializeValidatedSchemaV2PlatformEvidence(evidence, {
        contract,
        schema: input.sdkContract.schema,
      }),
    ).toThrow(/private path|private/u);
  });

  test('is canonical and reproducible across input and object key ordering', async () => {
    const { contract, input } = await fixture();
    const first = serializeValidatedSchemaV2PlatformEvidence(buildSchemaV2PlatformEvidence(input), {
      contract,
      schema: input.sdkContract.schema,
    });
    const reordered = reverseObjectKeys(input) as typeof input;
    reordered.observedAssertions.sdk.reverse();
    reordered.observedAssertions.chat.reverse();
    const second = serializeValidatedSchemaV2PlatformEvidence(
      buildSchemaV2PlatformEvidence(reordered),
      {
        contract,
        schema: input.sdkContract.schema,
      },
    );

    expect(second).toBe(first);
  });
});
