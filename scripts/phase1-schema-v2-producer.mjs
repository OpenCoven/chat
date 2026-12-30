#!/usr/bin/env node

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  closeSync,
  existsSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { devNull, homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, resolve, win32 as windowsPath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

import { FROZEN_PACKED_CONSUMER_STAGES } from './contract-canary.mjs';
import {
  APPROVED_PHASE1_DIAGNOSTIC_IDS,
  REQUIRED_PHASE1_ASSERTION_IDS,
  scanPhase1Artifacts,
  scanPhase1ArtifactText,
  validatePhase1SanitizedReport,
} from './phase1-artifact-secret-scan.mjs';
import {
  assertCleanPhase1Checkout,
  assertCleanPhase1Checkouts,
  assertPhase1CheckoutHeads,
  assertPhase1ProducerAuthority,
  createGitCheckoutEnvironment,
  createGitEnvironment,
  gitNullDevice,
  readPhase1CheckoutIdentity,
  requirePhase1HarnessAuthorityVerification,
  resolveLocalGitDirectory,
  toGitSafeDirectoryPath,
} from './phase1-conformance-lock.mjs';
import {
  buildIsolationEvidence,
  captureOperatorFilesystemState,
} from './phase1-evidence-runtime.mjs';
import { curateLinuxSecretServiceEnvironment } from './phase1-linux-secret-service.mjs';
import { prepareMacosKeychainSession } from './phase1-macos-keychain.mjs';
import {
  assertSdkContractMatchesPhase1Lock,
  buildSchemaV2PlatformEvidence,
  CANONICAL_PLATFORM_ENVIRONMENTS,
  collectFrozenEvidenceArtifacts,
  createObservedAssertionRecorder,
  loadSdkEvidenceContract,
  PHASE1_SCHEMA_V2_HARNESS_VERSION,
  serializeValidatedSchemaV2PlatformEvidence,
  verifySchemaV2ProducerCheckout,
} from './phase1-schema-v2-evidence.mjs';
import {
  createProcessOwnedArtifactRoot,
  PROCESS_CLEANUP_FAILURE_CATEGORIES,
  processCleanupFailureCategory,
} from './process-owned-artifact-root.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultRetainedReport = resolve(
  projectRoot,
  'test-results',
  'phase1-conformance',
  'report.json',
);
const commandOutputLimit = 16 * 1024 * 1024;
const revocationConfirmationDelayMs = 550;
const commandTimeoutMs = 20 * 60_000;
export const cargoBuildTimeoutMs = 45 * 60_000;
const rpcTimeoutMs = 10_000;
export function caveLaunchRpcTimeoutForPlatform(_platform = process.platform) {
  // Preserve the reviewed native readiness deadline plus the RPC transport budget.
  return 30_000 + rpcTimeoutMs;
}
const caveLaunchRpcTimeoutMs = caveLaunchRpcTimeoutForPlatform();
const caveConformanceTimeoutMs = 15 * 60_000;
const caveBuildNodeOptions = '--max-old-space-size=6144';
const caveBuildReportedCpuTotal = '2';
const ownedProcessGroupsSupported = process.platform !== 'win32';
const cavePublicationCategories = Object.freeze([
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
]);
const cavePublisherCodes = new Set(cavePublicationCategories.slice(2));
export const NATIVE_LAUNCH_PUBLICATION_DIAGNOSTICS = Object.freeze(
  [...cavePublicationCategories, 'drain-timeout', 'drain-unavailable'].map(
    (category) => `phase1.native-scenarios.launch.discovery-not-found.publication.${category}`,
  ),
);
const nativeLaunchPublicationFailures = new WeakMap();
const nativeRpcFailureCategories = new WeakMap();
const nativeInstallationResponseCategories = new Map([
  ['secure_store_unavailable', 'secure-store-unavailable'],
  ['installation_custody_unsupported', 'custody-unsupported'],
  ['installation_lock_unavailable', 'lock-unavailable'],
  ['installation_entry_unavailable', 'entry-unavailable'],
  ['installation_read_unavailable', 'read-unavailable'],
  ['installation_write_unavailable', 'write-unavailable'],
  ['installation_persistence_unavailable', 'persistence-unavailable'],
  ['keychain_failure', 'keychain-failure'],
  ['credential_missing', 'credential-missing'],
]);

function nativeRpcFailure(message, category) {
  const failure = new Error(message);
  nativeRpcFailureCategories.set(failure, category);
  return failure;
}

const nativeLaunchPublicationResponses = new WeakMap();
export const CAVE_STARTUP_EXIT_DIAGNOSTICS = Object.freeze(
  ['zero', 'nonzero', 'signal', 'windows-crash', 'unknown'].flatMap((exit) =>
    [
      'not-observed',
      'output-limit',
      'address-in-use',
      'access-denied',
      'out-of-memory',
      'module-not-found',
      'other',
    ].map((stderr) => `phase1.cave-authority.startup.exit.status.${exit}.stderr.${stderr}`),
  ),
);
const caveStartupExitDiagnosticSet = new Set(CAVE_STARTUP_EXIT_DIAGNOSTICS);
export const CAVE_DISCOVERY_FAILURE_DIAGNOSTICS = Object.freeze(
  [
    'not-found',
    'access-denied',
    'operation-not-permitted',
    'not-directory',
    'other-read-error',
    'invalid-json',
    'invalid-shape',
  ].flatMap((read) =>
    cavePublicationCategories.map(
      (publication) =>
        `phase1.cave-authority.startup.discovery.missing.read.${read}.publication.${publication}`,
    ),
  ),
);
const caveDiscoveryFailureDiagnosticSet = new Set(CAVE_DISCOVERY_FAILURE_DIAGNOSTICS);
const approvedDiagnosticSet = new Set(APPROVED_PHASE1_DIAGNOSTIC_IDS);
const schemaV2NativeFailureStages = new Set([
  'fixture-daemon',
  'fixture',
  'rpc-start',
  'native-preflight',
  'native-preflight-custody-rpc',
  'native-preflight-custody-proof',
  'native-preflight-installation-rpc',
  'native-preflight-installation-secure-store-unavailable',
  'native-preflight-installation-custody-unsupported',
  'native-preflight-installation-lock-unavailable',
  'native-preflight-installation-entry-unavailable',
  'native-preflight-installation-read-unavailable',
  'native-preflight-installation-write-unavailable',
  'native-preflight-installation-persistence-unavailable',
  'native-preflight-installation-keychain-failure',
  'native-preflight-installation-credential-missing',
  'native-preflight-installation-response-rejected',
  'native-preflight-installation-timeout',
  'native-preflight-installation-transport-closed',
  'native-preflight-installation-input-failed',
  'native-preflight-installation-unexpected-type-error',
  'native-preflight-installation-unexpected-error',
  'native-preflight-installation-unexpected-value',
  'native-preflight-installation-id',
  'launch',
  'pairing',
  'pairing-recovery',
  'pairing-denial',
  'restart',
  'restart-launch',
  'restart-discovery',
  'restart-health',
  'restart-status',
  'reads',
  'reconciliation',
  'revocation',
  'revocation-delete',
  'revocation-initial-status',
  'revocation-rediscovery',
  'revocation-health',
  'revocation-status',
  'revocation-repair',
  'stale-discovery',
  'cleanup',
  'cleanup-grant',
  'cleanup-custody',
  'cleanup-rpc',
  'cleanup-fixture-daemon',
  'missing-keychain',
  'isolation-proof',
]);
export const SCHEMA_V2_NATIVE_FAILURE_DIAGNOSTICS = Object.freeze(
  [...schemaV2NativeFailureStages].map((stage) => `phase1.native-scenarios.${stage}`),
);
const boundedSpawnErrorCodes = ['ENOENT', 'EACCES', 'EPERM', 'EINVAL', 'E2BIG', 'ENOMEM'];
const cargoBuildFailureCategories = [
  'timeout',
  'output-limit',
  'spawn',
  'supervisor',
  'native-dependency',
  'dependency-fetch',
  'resource.memory',
  'resource.disk',
  'resource.killed',
  'process.crash',
  'no-output',
  'linker',
  'build-script',
  'compile',
  'unknown',
];
const covenRustObservationDiagnostics = new Map([
  [
    'discovery::tests::legacy_v1_case_check_rejects_sensitive_or_unverifiable_ancestors',
    'legacy-case',
  ],
  [
    'discovery::tests::recorded_windows_pipe_candidates_accept_only_coven_stable_or_legacy_shapes',
    'pipe-shapes',
  ],
  [
    'discovery::tests::recorded_daemon_status_rejects_a_stable_pipe_for_another_profile',
    'profile-pipe',
  ],
  [
    'discovery::tests::windows_security_inspection_waits_are_finite_and_preserve_submillisecond_budget',
    'inspection-wait',
  ],
  [
    'discovery::tests::status_file_reader_allows_an_atomic_status_replacement',
    'status-replacement',
  ],
]);
const cleanupGrantFailureCategories = [
  'service-unavailable',
  'process-secret-unavailable',
  'random-unavailable',
  'marker-home-unavailable',
  'marker-directory-unavailable',
  'marker-directory-create-unavailable',
  'marker-directory-open-unavailable',
  'marker-directory-metadata-unavailable',
  'marker-directory-trust-unavailable',
  'marker-sync-unavailable',
  'marker-identity-unavailable',
  'marker-publish-unavailable',
  'collision-exhausted',
  'secure-store-unavailable',
  'keychain-failure',
  'cleanup-grant-rejected',
  'invalid-native-input',
  'timeout',
  'process',
  'response',
  'unknown',
];
const pairingRpcFailureCodes = new Set([
  'invalid_request',
  'unauthorized',
  'scope_denied',
  'not_found',
  'conflict',
  'rate_limited',
  'pairing_pending',
  'pairing_denied',
  'pairing_expired',
  'incompatible_version',
  'service_unavailable',
  'reconcile_required',
  'internal_error',
  'invalid_response',
  'timeout',
  'stale_discovery_handle',
  'invalid_native_response',
  'invalid_native_input',
  'secure_store_unavailable',
  'keychain_failure',
]);
const pairingMessageCategories = new Map([
  ['native RPC closed before responding', 'rpc-closed'],
  ['no native authority handle', 'authority-handle'],
  ['native pairing creation omitted its request ID', 'creation-response'],
  ['native pairing did not begin pending', 'pending-status'],
  ['native pairing was not approved', 'approved-status'],
  ['native pairing exchange returned an unsafe result', 'exchange-response'],
]);
const pairingFailureCategories = [
  ...pairingMessageCategories.values(),
  ...['create', 'poll', 'exchange'].flatMap((operation) =>
    [...pairingRpcFailureCodes].map((code) => `${operation}.${code.replaceAll('_', '-')}`),
  ),
  'admin-http-3xx',
  'admin-http-4xx',
  'admin-http-5xx',
  'unknown',
];
const launchFailureBoundaries = new Set(['initial-discovery', 'launch-rpc', 'discovery', 'health']);
const launchRpcFailureCodes = new Set([
  'connection_state_unavailable',
  'cave_launch_in_progress',
  'stale_connection_attempt',
  'cave_exited',
  'invalid_native_response',
  'reconcile_required',
]);
const launchStageFailureCodes = new Set([
  'cave_launch_spawn_timeout',
  'cave_launch_worker_unavailable',
  'cave_launch_worker_closed',
  'cave_launch_discovery_not_found',
  'cave_launch_discovery_unavailable',
  'cave_launch_discovery_rejected',
  'cave_launch_health_unavailable',
  'cave_launch_revalidation_unavailable',
]);
const launchFailureCategories = [
  'service-unavailable',
  ...[...launchStageFailureCodes].map((code) =>
    code.replace(/^cave_launch_/u, '').replaceAll('_', '-'),
  ),
  ...[...launchRpcFailureCodes].map((code) => `rpc-${code.replaceAll('_', '-')}`),
  ...[...launchFailureBoundaries].map((boundary) => `${boundary}-unknown`),
  'initial-discovery-timeout',
  'discovery-rpc-timeout',
  'not-installed',
  'configuration-invalid',
  'process',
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
];
const cleanupCustodyFailureCategories = [
  'secure-store-unavailable',
  'keychain-failure',
  'cleanup-grant-rejected',
  'backend-unavailable',
  'lock-unavailable',
  'lock-process-unavailable',
  'lock-path-unavailable',
  'lock-file-unavailable',
  'lock-contended',
  'installation-delete-unavailable',
  'credential-delete-unavailable',
  'invalid-native-input',
  'timeout',
  'process',
  'proof',
  'unknown',
];
export const SCHEMA_V2_FINALIZATION_OPERATIONS = Object.freeze([
  'failure-assertions',
  'native-cleanup-assertions',
  'required-assertions',
  'execution-cleanup-assertions',
]);
const finalizationOperationSet = new Set(SCHEMA_V2_FINALIZATION_OPERATIONS);
const finalizationDiagnostic = (operation) =>
  `phase1.stage.schema-v2-production.operation.${operation}`;
// A required Phase 1 assertion that does not pass leaves the primary report in a
// non-passing state, which the evidence builder rejects only as the opaque
// `phase1.stage.evidence-authority.build.failed`. Windows reached that stage for
// the first time in protected run 35704479061 and the category named no cause
// (OpenCoven/chat#219). Name the assertion instead. Both halves come from frozen
// sets - the required assertion IDs and the report's two non-passing statuses -
// so the category stays bounded and carries no free text.
const primaryReportAssertionKeys = new Map(
  REQUIRED_PHASE1_ASSERTION_IDS.map((id) => [id, id.slice('phase1.'.length)]),
);
const primaryReportAssertionDiagnostics = Object.freeze([
  ...['failed', 'blocked'].flatMap((status) =>
    [...primaryReportAssertionKeys.values()].map(
      (key) => `phase1.stage.evidence-authority.report.assertions.${status}.${key}`,
    ),
  ),
  'phase1.stage.evidence-authority.report.assertions.unknown',
]);

// The non-schema-v2 runner already tracks this scenario by stage, and
// `runtimeScenarioFailureDiagnostic` already prefers a stage-specific
// `phase1.coven-identity.<stage>` when the assertion carries one. The schema-v2
// scenario recorded only the flat `phase1.integration.coven-identity-failed`,
// so protected run 35752778995 named the failing assertion but not the step of
// the daemon handshake that failed (OpenCoven/chat#219). These are the stages
// this scenario can reach; a test pins them to the runner's classifier.
const covenIdentityScenarioStages = Object.freeze([
  'daemon-ready',
  'rpc-start',
  'unavailable-health',
  'result',
]);
const covenIdentityScenarioStageSet = new Set(covenIdentityScenarioStages);
// Recorded assertion diagnostics specific enough to name instead of the
// assertion. Generic ones such as `phase1.assertion.failed` stay out: they say
// less than the assertion name does.
const preferredAssertionDiagnostics = new Set([
  ...covenIdentityScenarioStages.map((stage) => `phase1.coven-identity.${stage}`),
  'phase1.coven-identity.unknown',
]);
export const covenIdentityScenarioDiagnostic = (stage) =>
  covenIdentityScenarioStageSet.has(stage)
    ? `phase1.coven-identity.${stage}`
    : 'phase1.coven-identity.unknown';

const publicFailureDiagnosticSet = new Set([
  ...SCHEMA_V2_FINALIZATION_OPERATIONS.map(finalizationDiagnostic),
  'phase1.stage.schema-v2-production.operation.invalid',
  ...APPROVED_PHASE1_DIAGNOSTIC_IDS,
  'phase1.stage.invocation.windows-executable-path',
  'phase1.stage.invocation.windows-path-extensions',
  'phase1.operator-fingerprint.failed',
  'phase1.stage.schema-v2-production.failed',
  'phase1.stage.schema-v2-production.authorization-scrub',
  'phase1.stage.schema-v2-production.lock-version',
  'phase1.stage.schema-v2-production.platform',
  'phase1.stage.execution-root.failed',
  'phase1.stage.environment.failed',
  'phase1.stage.checkouts.failed',
  'phase1.stage.checkouts.chat.failed',
  'phase1.stage.checkouts.sdk.failed',
  'phase1.stage.checkouts.cave.failed',
  'phase1.stage.checkouts.coven.failed',
  'phase1.stage.checkouts.integrity.failed',
  'phase1.stage.checkouts.validator.failed',
  'phase1.stage.checkouts.producer.failed',
  'phase1.stage.evidence-authority.failed',
  'phase1.stage.evidence-authority.producer',
  'phase1.stage.evidence-authority.validator',
  'phase1.stage.evidence-authority.compatibility',
  'phase1.stage.evidence-authority.lock',
  'phase1.stage.evidence-authority.checkout',
  'phase1.stage.evidence-authority.artifacts',
  'phase1.stage.evidence-authority.identities',
  'phase1.stage.evidence-authority.report.failed',
  'phase1.stage.evidence-authority.operator-state.failed',
  'phase1.stage.evidence-authority.isolation.failed',
  'phase1.stage.evidence-authority.isolation.opaque-ids.invalid',
  'phase1.stage.evidence-authority.isolation.opaque-ids.duplicate',
  'phase1.stage.evidence-authority.isolation.native-credential-store.invalid',
  'phase1.stage.evidence-authority.isolation.native-credential-store.changed',
  'phase1.stage.evidence-authority.isolation.operator.cave-home.invalid',
  'phase1.stage.evidence-authority.isolation.operator.cave-home.path',
  'phase1.stage.evidence-authority.isolation.operator.cave-home.changed',
  'phase1.stage.evidence-authority.isolation.operator.coven-home.invalid',
  'phase1.stage.evidence-authority.isolation.operator.coven-home.path',
  'phase1.stage.evidence-authority.isolation.operator.coven-home.changed',
  'phase1.stage.evidence-authority.isolation.operator.projects.invalid',
  'phase1.stage.evidence-authority.isolation.operator.projects.path',
  'phase1.stage.evidence-authority.isolation.operator.projects.changed',
  'phase1.stage.evidence-authority.assertions.failed',
  ...primaryReportAssertionDiagnostics,
  'phase1.stage.evidence-authority.build.failed',
  'phase1.stage.evidence-authority.build.environment',
  'phase1.stage.evidence-authority.build.cave-record',
  'phase1.stage.evidence-authority.build.cave-record.identity.platform',
  'phase1.stage.evidence-authority.build.cave-record.identity.commit',
  'phase1.stage.evidence-authority.build.cave-record.identity.cave-version',
  'phase1.stage.evidence-authority.build.cave-record.identity.node-version',
  'phase1.stage.evidence-authority.build.cave-record.timing.invalid',
  'phase1.stage.evidence-authority.build.cave-record.timing.before-run',
  'phase1.stage.evidence-authority.build.cave-record.timing.after-run',
  'phase1.stage.evidence-authority.build.cave-record.assertions.shape',
  'phase1.stage.evidence-authority.build.cave-record.assertions.count',
  'phase1.stage.evidence-authority.build.cave-record.assertions.unexpected',
  'phase1.stage.evidence-authority.build.cave-record.assertions.duplicate',
  'phase1.stage.evidence-authority.build.cave-record.assertions.result',
  'phase1.stage.evidence-authority.build.cave-record.assertions.detail',
  'phase1.stage.evidence-authority.build.isolation',
  'phase1.stage.evidence-authority.build.assertions',
  'phase1.stage.evidence-authority.serialize.failed',
  'phase1.stage.evidence-authority.scan.failed',
  'phase1.stage.evidence-authority.retain.failed',
  'phase1.stage.toolchain.failed',
  'phase1.stage.toolchain.pnpm',
  'phase1.stage.toolchain.rust',
  'phase1.stage.toolchain.tauri',
  'phase1.stage.toolchain.metadata',
  'phase1.stage.packaging.failed',
  'phase1.packaging.frozen-consumer.failed',
  ...FROZEN_PACKED_CONSUMER_STAGES.map(
    (stage) => `phase1.packaging.frozen-consumer.${stage}.failed`,
  ),
  'phase1.packaging.cave-install.failed',
  'phase1.packaging.cave-build.failed',
  'phase1.packaging.cave-build.exit-nonzero',
  'phase1.packaging.cave-build.timeout',
  'phase1.packaging.cave-build.output-limit',
  'phase1.packaging.cave-build.spawn',
  'phase1.packaging.cave-build.supervisor',
  'phase1.packaging.cave-build.phase.prebuild',
  'phase1.packaging.cave-build.phase.conformance-wrapper',
  'phase1.packaging.cave-build.phase.next-build',
  'phase1.packaging.cave-build.phase.next-build.resource',
  'phase1.packaging.cave-build.phase.next-build.resource.spawn',
  'phase1.packaging.cave-build.phase.next-build.resource.memory',
  'phase1.packaging.cave-build.phase.next-build.resource.memory.heap',
  'phase1.packaging.cave-build.phase.next-build.resource.memory.allocation',
  'phase1.packaging.cave-build.phase.next-build.resource.killed',
  'phase1.packaging.cave-build.phase.next-build.compile',
  'phase1.packaging.cave-build.phase.next-build.compile.permission',
  'phase1.packaging.cave-build.phase.next-build.compile.font-fetch',
  'phase1.packaging.cave-build.phase.next-build.compile.module-resolution',
  'phase1.packaging.cave-build.phase.next-build.compile.native-module',
  'phase1.packaging.cave-build.phase.next-build.compile.plugin',
  'phase1.packaging.cave-build.phase.next-build.compile.plugin.syntax',
  'phase1.packaging.cave-build.phase.next-build.compile.plugin.type',
  'phase1.packaging.cave-build.phase.next-build.compile.plugin.reference',
  'phase1.packaging.cave-build.phase.next-build.compile.plugin.range',
  'phase1.packaging.cave-build.phase.next-build.typescript',
  'phase1.packaging.cave-build.phase.next-build.page-data',
  'phase1.packaging.cave-build.phase.next-build.static-pages',
  'phase1.packaging.cave-build.phase.next-build.finalization',
  'phase1.packaging.cave-build.phase.server-bundle',
  'phase1.packaging.cave-build.phase.postbuild',
  'phase1.packaging.cave-build.phase.unknown',
  'phase1.packaging.chat-install.failed',
  'phase1.packaging.chat-web-build.failed',
  'phase1.packaging.chat-native-build.failed',
  'phase1.packaging.coven-build.failed',
  ...['phase1.packaging.chat-native-build', 'phase1.packaging.coven-build'].flatMap((base) =>
    cargoBuildFailureCategories.map((category) => `${base}.${category}`),
  ),
  'phase1.packaging.outputs.failed',
  'phase1.stage.runtime-assertions.failed',
  'phase1.runtime-observations.sdk-install.failed',
  'phase1.runtime-observations.chat-install.failed',
  'phase1.runtime-observations.sdk-tests.failed',
  'phase1.runtime-observations.sdk-tests.command.spawn',
  'phase1.runtime-observations.sdk-tests.command.tracking',
  'phase1.runtime-observations.sdk-tests.command.timeout',
  'phase1.runtime-observations.sdk-tests.command.output-limit',
  'phase1.runtime-observations.sdk-tests.command.signal',
  'phase1.runtime-observations.sdk-tests.unknown',
  'phase1.runtime-observations.sdk-tests.command.spawn.enoent',
  'phase1.runtime-observations.sdk-tests.command.spawn.eacces',
  'phase1.runtime-observations.sdk-tests.command.spawn.eperm',
  'phase1.runtime-observations.sdk-tests.command.spawn.einval',
  'phase1.runtime-observations.sdk-tests.command.spawn.e2big',
  'phase1.runtime-observations.sdk-tests.command.spawn.enomem',
  'phase1.runtime-observations.sdk-tests.report.missing',
  'phase1.runtime-observations.sdk-tests.report.unreadable',
  'phase1.runtime-observations.sdk-tests.report.unsafe-file',
  'phase1.runtime-observations.sdk-tests.report.oversize',
  'phase1.runtime-observations.sdk-tests.report.invalid-json',
  'phase1.runtime-observations.sdk-tests.report.malformed',
  'phase1.runtime-observations.sdk-tests.report.empty',
  'phase1.runtime-observations.sdk-tests.report.not-successful',
  'phase1.runtime-observations.sdk-tests.report.claims-success',
  'phase1.runtime-observations.sdk-tests.report.failed.cave-discovery-pairing',
  'phase1.runtime-observations.sdk-tests.report.failed.cave-canonical-reads',
  'phase1.runtime-observations.sdk-tests.report.failed.cave-hpke-bound-v1',
  'phase1.runtime-observations.sdk-tests.report.failed.cave-managed-native',
  'phase1.runtime-observations.sdk-tests.report.failed.cave-managed-native-staged',
  'phase1.runtime-observations.sdk-tests.report.failed.coven-discovery',
  'phase1.runtime-observations.sdk-tests.report.failed.health-validation',
  'phase1.runtime-observations.sdk-tests.report.failed.client-contract',
  'phase1.runtime-observations.sdk-tests.report.failed.native-secret-store',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.missing',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.unreadable',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.unsafe-file',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.oversize',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.invalid-json',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.malformed',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.empty',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.not-successful',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.claims-success',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.cave-discovery-pairing',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.cave-canonical-reads',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.cave-hpke-bound-v1',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.cave-managed-native',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.cave-managed-native-staged',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.coven-discovery',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.health-validation',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.client-contract',
  'phase1.runtime-observations.sdk-tests.command.nonzero.report.failed.native-secret-store',

  'phase1.runtime-observations.chat-tests.failed',
  'phase1.runtime-observations.chat-rust-tests.failed',
  'phase1.runtime-observations.coven-rust-tests.failed',
  ...[...covenRustObservationDiagnostics.values()].flatMap((test) =>
    [
      ...cargoBuildFailureCategories,
      ...boundedSpawnErrorCodes.map((code) => `spawn.${code.toLowerCase()}`),
      'tracking',
      'test-failed',
      'not-observed',
    ].map((category) => `phase1.runtime-observations.coven-rust-tests.${test}.${category}`),
  ),
  ...[
    'setup',
    'reader-open',
    'early-result',
    'result-timeout',
    'result-disconnected',
    'writer-error',
    'writer-error.access-denied',
    'writer-error.sharing-violation',
    'writer-error.privilege-not-held',
    'writer-error.invalid-owner',
    'writer-error.file-not-found',
    'writer-error.path-not-found',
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
        'file-not-found',
        'path-not-found',
        'access-denied',
        'sharing-violation',
        'invalid-owner',
        'privilege-not-held',
      ].map((category) => `writer-error.${operation}.${category}`),
    ),
    'writer-join',
    'readback',
    'content',
    'cleanup',
  ].map(
    (category) =>
      `phase1.runtime-observations.coven-rust-tests.status-replacement.assertion.${category}`,
  ),
  'phase1.runtime-observations.cleanup.failed',
  'phase1.stage.cave-authority.failed',
  'phase1.cave-authority.timeout',
  'phase1.cave-authority.output-limit',
  'phase1.cave-authority.spawn',
  'phase1.cave-authority.supervisor',
  'phase1.cave-authority.signal',
  'phase1.cave-authority.exit-nonzero',
  'phase1.cave-authority.cleanup',
  'phase1.cave-authority.startup',
  'phase1.cave-authority.startup.timeout',
  'phase1.cave-authority.startup.exit',
  ...CAVE_STARTUP_EXIT_DIAGNOSTICS,
  'phase1.cave-authority.startup.health',
  'phase1.cave-authority.startup.discovery.missing',
  ...CAVE_DISCOVERY_FAILURE_DIAGNOSTICS,
  'phase1.cave-authority.startup.discovery.endpoint',
  'phase1.cave-authority.startup.discovery.pid',
  'phase1.cave-authority.pairing',
  'phase1.cave-authority.reads',
  'phase1.cave-authority.request',
  'phase1.cave-authority.phase.setup',
  'phase1.cave-authority.phase.unconfigured',
  'phase1.cave-authority.phase.configured',
  'phase1.cave-authority.output.invalid',
  'phase1.cave-authority.record.read',
  'phase1.cave-authority.record.invalid',
  'phase1.cave-authority.assertion.admin',
  'phase1.cave-authority.assertion.discovery',
  'phase1.cave-authority.assertion.health',
  'phase1.cave-authority.assertion.ingress',
  'phase1.cave-authority.assertion.pairing',
  'phase1.cave-authority.assertion.reads',
  'phase1.cave-authority.assertion.revocation',
  'phase1.cave-authority.assertion.takeover',
  'phase1.cave-authority.assertion.harness',
  'phase1.cave-authority.assertion.hpke',
  'phase1.cave-authority.assertion.multiple',
  'phase1.cave-authority.assertion.unknown',
  'phase1.stage.native-scenarios.failed',
  ...SCHEMA_V2_NATIVE_FAILURE_DIAGNOSTICS,
  ...pairingFailureCategories.map((category) => `phase1.native-scenarios.pairing.${category}`),
  ...launchFailureCategories.map((category) => `phase1.native-scenarios.launch.${category}`),
  ...NATIVE_LAUNCH_PUBLICATION_DIAGNOSTICS,
  ...cleanupGrantFailureCategories.map(
    (category) => `phase1.native-scenarios.cleanup-grant.${category}`,
  ),
  ...cleanupCustodyFailureCategories.map(
    (category) => `phase1.native-scenarios.cleanup-custody.${category}`,
  ),
  'phase1.stage.coven-identity.failed',
  'phase1.stage.isolation.failed',
  'phase1.stage.execution-root-cleanup.failed',
  ...PROCESS_CLEANUP_FAILURE_CATEGORIES.map(
    (category) => `phase1.stage.execution-root-cleanup.${category}`,
  ),
]);
const requiredAssertionSet = new Set(REQUIRED_PHASE1_ASSERTION_IDS);
const approvedCommandFailureReasons = new Set([
  'compile-failed',
  'compile-font-fetch',
  'compile-module-resolution',
  'compile-native-module',
  'compile-permission',
  'compile-plugin',
  'compile-plugin-syntax',
  'compile-plugin-type',
  'compile-plugin-reference',
  'compile-plugin-range',
  'compiler-crash',
  'disk-exhausted',
  'memory-exhausted',
  'page-data-failed',
  'process-killed',
  'spawn',
  'tracking',
  'stdout-limit',
  'stderr-limit',
  'timeout',
  'turbopack-plugin-timeout',
  'worker-exited',
]);
const evidenceAuthorizationVariables = new Set([
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_URL',
  'GH_TOKEN',
  'GITHUB_TOKEN',
]);

export function scrubEvidenceAuthorizationEnvironment(environment = process.env) {
  for (const key of Object.keys(environment)) {
    if (evidenceAuthorizationVariables.has(key.toUpperCase())) {
      delete environment[key];
    }
  }
  return environment;
}

// The frozen Cave loads its fonts through `next/font/google`, so `next build`
// downloads roughly ninety font files from Google Fonts. When a font file
// cannot be downloaded after Turbopack's own retries, the build fails with
// "Module not found: Can't resolve '@vercel/turbopack-next/internal/font/google/font'",
// and when the stylesheet request fails it reports "Failed to fetch <family>
// from Google Fonts". Both were reproduced against frozen Cave ecdcdcf8a by
// refusing the Google Fonts hosts through a proxy. Before this pattern the
// first read as `compile.module-resolution`, indistinguishable from a real
// missing module, and was seen intermittently on Windows and macOS.
const fontModule =
  /(?:Error: )?(?:module not found:[ \t]*)?can't resolve '@vercel\/turbopack-next\/internal\/font\/google\/font'/giu;
const fontStylesheet =
  /^(?:Error: next\/font: error:\r?\n)?failed to fetch [^\r\n]+ from google fonts\.?$/gimu;

export function withoutCaveFontModuleErrors(output) {
  return output.replace(fontModule, '');
}

// CI and the protected producer have distinct command error types. Each
// accepts only its own bounded font diagnostic. Keep the second call outside
// the try so its original error always reaches the packaging reporter.
export async function retryCaveBuildOnceOnFontFetch(
  build,
  isFontFailure = (error) =>
    error instanceof CommandExecutionError && error.result?.reason === 'compile-font-fetch',
) {
  try {
    return await build();
  } catch (error) {
    if (!isFontFailure(error)) throw error;
  }
  // A fresh minute after failure covers an outage starting at the first
  // request, plus five seconds of margin. Normal process cancellation applies.
  await new Promise((resolveWait) => setTimeout(resolveWait, 65_000));
  return build();
}

export function schemaV2CaveBuildEnvironment(
  environment = process.env,
  platform = process.platform,
) {
  const pathApi = platform === 'win32' ? windowsPath : { resolve, isAbsolute };
  const home = environment.HOME;
  if (typeof home !== 'string' || home.includes('\0') || !pathApi.isAbsolute(home)) {
    throw new Error('Cave build requires an absolute execution home.');
  }
  // Windows os.homedir() can select USERPROFILE instead of the isolated HOME.
  // Keep native profile authority intact and explicitly isolate build-time state.
  const covenHome = pathApi.resolve(home, '.coven');
  return {
    ...environment,
    COVEN_HOME: covenHome,
    COVEN_CAVE_HOME: pathApi.resolve(covenHome, 'cave'),
    NODE_OPTIONS: caveBuildNodeOptions,
    CIRCLE_NODE_TOTAL: caveBuildReportedCpuTotal,
    COVEN_CAVE_CLIENT_V1_COMPATIBILITY_CONTROL: '1',
  };
}

export function schemaV2NativeBuildEnvironment(environment, platform = process.platform) {
  if (platform !== 'win32') {
    return environment;
  }
  return {
    ...environment,
    // These one-shot builds retain dev runtime checks, not debugger or rebuild data.
    CARGO_PROFILE_DEV_DEBUG: '0',
    CARGO_INCREMENTAL: '0',
  };
}

export function caveAuthorityEnvironment(environment, platform = process.platform) {
  if (platform !== 'win32' || environment.OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP === undefined) {
    return environment;
  }
  const temp = environment.OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP;
  return { ...environment, TMPDIR: temp, TMP: temp, TEMP: temp };
}

export function bindMacosKeychainSessionEnvironment(environment, session) {
  environment.OPENCOVEN_PHASE1_TEST_KEYCHAIN_ISOLATED = '1';
  environment.PHASE1_TEST_KEYCHAIN = session.keychainPath;
  return environment;
}

export function windowsJobBindingEnvironment(
  environment = process.env,
  platform = process.platform,
) {
  if (platform !== 'win32') {
    return {};
  }
  const required = environment.OPENCOVEN_WINDOWS_JOB_REQUIRED;
  const nonce = environment.OPENCOVEN_WINDOWS_JOB_NONCE;
  const name = environment.OPENCOVEN_WINDOWS_JOB_NAME;
  const systemPwsh = environment.OPENCOVEN_WINDOWS_SYSTEM_PWSH;
  const bootstrapRoot = environment.OPENCOVEN_WINDOWS_BOOTSTRAP_ROOT;
  const caveConformanceTemp = environment.OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP;
  const statusStagingDirectory = environment.COVEN_WINDOWS_STATUS_STAGING_DIR;
  const statusStagingSupervisorSid = environment.COVEN_WINDOWS_STATUS_STAGING_SUPERVISOR_SID;
  const statusStagingSidComponents =
    typeof statusStagingSupervisorSid === 'string' &&
    statusStagingSupervisorSid.length <= 184 &&
    /^S-1-[0-9]+(?:-[0-9]+){1,15}$/u.test(statusStagingSupervisorSid)
      ? statusStagingSupervisorSid.split('-').slice(2).map(BigInt)
      : null;
  const workspace = environment.OPENCOVEN_WINDOWS_WORKSPACE;
  const artifactDirectory = environment.OPENCOVEN_WINDOWS_ARTIFACT_DIRECTORY;
  const sourceRecord = environment.OPENCOVEN_WINDOWS_SOURCE_RECORD;
  const pnpmCli = environment.OPENCOVEN_WINDOWS_PNPM_CLI;
  const systemRoot = environment.SYSTEMROOT;
  const windowsDirectory = environment.WINDIR;
  const commandProcessor = environment.COMSPEC;
  const temporaryDirectory = environment.TEMP;
  const secondaryTemporaryDirectory = environment.TMP;
  const profileRoot = environment.OPENCOVEN_WINDOWS_PROFILE_ROOT;
  const userProfile = environment.USERPROFILE;
  const executablePath = environment.PATH;
  const pathExtensions = environment.PATHEXT;
  const compilerLibraryPath = environment.LIB;
  const compilerIncludePath = environment.INCLUDE;
  if (required !== '1') {
    throw new Error('phase1.stage.invocation.windows-job-required');
  }
  if (
    typeof nonce !== 'string' ||
    !/^[0-9a-f]{32}$/u.test(nonce) ||
    statusStagingSidComponents === null ||
    statusStagingSidComponents[0] > 0xffff_ffff_ffffn ||
    statusStagingSidComponents.slice(1).some((component) => component > 0xffff_ffffn) ||
    name !== `Local\\OpenCoven.Chat.Conformance.${nonce}`
  ) {
    throw new Error('phase1.stage.invocation.windows-job-identity');
  }
  if (
    typeof systemPwsh !== 'string' ||
    systemPwsh.toLowerCase() !== 'c:\\program files\\powershell\\7\\pwsh.exe'
  ) {
    throw new Error('phase1.stage.invocation.windows-powershell');
  }
  for (const value of [compilerLibraryPath, compilerIncludePath]) {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.includes('\n') ||
      value.includes('\r') ||
      value.split(';').some((path) => {
        const lower = path.toLowerCase();
        return (
          !/^[a-z]:\\/u.test(lower) ||
          lower.includes('\\..\\') ||
          (!lower.startsWith(
            'c:\\program files\\microsoft visual studio\\18\\enterprise\\vc\\tools\\msvc\\14.',
          ) &&
            !lower.startsWith('c:\\program files (x86)\\windows kits\\10\\'))
        );
      })
    ) {
      throw new Error('phase1.stage.invocation.windows-toolchain-path');
    }
  }
  const requireCanonicalWindowsPath = (value) => {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.includes('\0') ||
      value.includes('\n') ||
      value.includes('\r') ||
      !windowsPath.isAbsolute(value) ||
      windowsPath.normalize(value) !== value
    ) {
      throw new Error('phase1.stage.invocation.windows-path');
    }
    return value;
  };
  const requireDescendant = (root, candidate) => {
    const relativePath = windowsPath.relative(root, candidate);
    if (
      relativePath.length === 0 ||
      relativePath === '..' ||
      relativePath.startsWith(`..${windowsPath.sep}`) ||
      windowsPath.isAbsolute(relativePath)
    ) {
      throw new Error('phase1.stage.invocation.windows-artifact-binding');
    }
  };
  const canonicalBootstrapRoot = requireCanonicalWindowsPath(bootstrapRoot);
  const canonicalCaveConformanceTemp = requireCanonicalWindowsPath(caveConformanceTemp);
  const canonicalWorkspace = requireCanonicalWindowsPath(workspace);
  const canonicalStatusStagingDirectory = requireCanonicalWindowsPath(statusStagingDirectory);
  const canonicalArtifactDirectory = requireCanonicalWindowsPath(artifactDirectory);
  const canonicalSourceRecord = requireCanonicalWindowsPath(sourceRecord);
  const canonicalPnpmCli = requireCanonicalWindowsPath(pnpmCli);
  const canonicalTemporaryDirectory = requireCanonicalWindowsPath(temporaryDirectory);
  const canonicalSecondaryTemporaryDirectory = requireCanonicalWindowsPath(
    secondaryTemporaryDirectory,
  );
  let canonicalProfileRoot;
  let canonicalUserProfile;
  try {
    canonicalProfileRoot = requireCanonicalWindowsPath(profileRoot);
    canonicalUserProfile = requireCanonicalWindowsPath(userProfile);
  } catch {
    throw new Error('phase1.stage.invocation.windows-profile');
  }
  requireDescendant(canonicalBootstrapRoot, canonicalWorkspace);
  requireDescendant(canonicalBootstrapRoot, canonicalCaveConformanceTemp);
  requireDescendant(canonicalBootstrapRoot, canonicalStatusStagingDirectory);
  requireDescendant(canonicalBootstrapRoot, canonicalTemporaryDirectory);
  requireDescendant(canonicalBootstrapRoot, canonicalPnpmCli);
  if (
    windowsPath.basename(canonicalBootstrapRoot).toLowerCase() !== `oc${nonce.slice(0, 8)}` ||
    canonicalCaveConformanceTemp.toLowerCase() !==
      windowsPath.join(canonicalBootstrapRoot, 'cave-conformance-temp').toLowerCase() ||
    canonicalStatusStagingDirectory.toLowerCase() !==
      windowsPath.join(canonicalBootstrapRoot, 'status-staging').toLowerCase() ||
    canonicalWorkspace.toLowerCase() !==
      windowsPath.join(canonicalBootstrapRoot, 'workspace').toLowerCase() ||
    canonicalTemporaryDirectory.toLowerCase() !==
      windowsPath.join(canonicalBootstrapRoot, 'temp').toLowerCase() ||
    canonicalSecondaryTemporaryDirectory.toLowerCase() !==
      canonicalTemporaryDirectory.toLowerCase() ||
    canonicalArtifactDirectory.toLowerCase() !==
      windowsPath.join(canonicalWorkspace, '.artifacts').toLowerCase() ||
    canonicalSourceRecord.toLowerCase() !==
      windowsPath
        .join(canonicalArtifactDirectory, 'client-v1-conformance-win32-x64.json')
        .toLowerCase() ||
    existsSync(canonicalSourceRecord)
  ) {
    throw new Error('phase1.stage.invocation.windows-artifact-binding');
  }
  if (
    typeof systemRoot !== 'string' ||
    typeof windowsDirectory !== 'string' ||
    systemRoot.toLowerCase() !== 'c:\\windows' ||
    windowsDirectory.toLowerCase() !== 'c:\\windows' ||
    typeof commandProcessor !== 'string' ||
    commandProcessor.toLowerCase() !== 'c:\\windows\\system32\\cmd.exe'
  ) {
    throw new Error('phase1.stage.invocation.windows-os-environment');
  }
  if (
    typeof executablePath !== 'string' ||
    executablePath.length === 0 ||
    executablePath.includes('\0') ||
    executablePath.includes('\n') ||
    executablePath.includes('\r')
  ) {
    throw new Error('phase1.stage.invocation.windows-executable-path');
  }
  if (pathExtensions !== '.COM;.EXE;.BAT;.CMD') {
    throw new Error('phase1.stage.invocation.windows-path-extensions');
  }
  return {
    OPENCOVEN_WINDOWS_JOB_REQUIRED: required,
    OPENCOVEN_WINDOWS_JOB_NONCE: nonce,
    OPENCOVEN_WINDOWS_JOB_NAME: name,
    OPENCOVEN_WINDOWS_SYSTEM_PWSH: systemPwsh,
    OPENCOVEN_WINDOWS_BOOTSTRAP_ROOT: canonicalBootstrapRoot,
    OPENCOVEN_WINDOWS_CAVE_CONFORMANCE_TEMP: canonicalCaveConformanceTemp,
    COVEN_WINDOWS_STATUS_STAGING_DIR: canonicalStatusStagingDirectory,
    COVEN_WINDOWS_STATUS_STAGING_SUPERVISOR_SID: statusStagingSupervisorSid,
    OPENCOVEN_WINDOWS_WORKSPACE: canonicalWorkspace,
    OPENCOVEN_WINDOWS_ARTIFACT_DIRECTORY: canonicalArtifactDirectory,
    OPENCOVEN_WINDOWS_SOURCE_RECORD: canonicalSourceRecord,
    OPENCOVEN_WINDOWS_PNPM_CLI: canonicalPnpmCli,
    OPENCOVEN_WINDOWS_PROFILE_ROOT: canonicalProfileRoot,
    USERPROFILE: canonicalUserProfile,
    SYSTEMROOT: systemRoot,
    WINDIR: windowsDirectory,
    COMSPEC: commandProcessor,
    TEMP: canonicalTemporaryDirectory,
    TMP: canonicalSecondaryTemporaryDirectory,
    PATH: executablePath,
    PATHEXT: pathExtensions,
    LIB: compilerLibraryPath,
    INCLUDE: compilerIncludePath,
  };
}

export function unixProducerBindingEnvironment(
  environment = process.env,
  platform = process.platform,
  architecture = process.arch,
  currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined,
  cgroupMembership = platform === 'linux' ? readFileSync('/proc/self/cgroup', 'utf8') : '',
) {
  if (platform === 'win32') {
    return {};
  }
  const fail = () => {
    throw new Error('Unix schema-v2 evidence requires trusted distinct-UID containment.');
  };
  if ((platform !== 'linux' && platform !== 'darwin') || currentUid === undefined) {
    fail();
  }
  const required = environment.OPENCOVEN_UNIX_PRODUCER_REQUIRED;
  const evidencePlatform = environment.OPENCOVEN_UNIX_PRODUCER_PLATFORM;
  const producerUidText = environment.OPENCOVEN_UNIX_PRODUCER_UID;
  const producerName = environment.OPENCOVEN_UNIX_PRODUCER_NAME;
  const brokerUidText = environment.OPENCOVEN_UNIX_BROKER_UID;
  const containment = environment.OPENCOVEN_UNIX_CONTAINMENT;
  const cgroupPath = environment.OPENCOVEN_UNIX_CGROUP_PATH;
  const workspace = environment.OPENCOVEN_UNIX_WORKSPACE;
  const artifactDirectory = environment.OPENCOVEN_UNIX_ARTIFACT_DIRECTORY;
  const sourceRecord = environment.OPENCOVEN_UNIX_SOURCE_RECORD;
  const nativeLockRoot = environment.OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT;
  const canonicalUid = /^(?:0|[1-9][0-9]{0,9})$/u;
  if (
    required !== '1' ||
    typeof producerUidText !== 'string' ||
    typeof brokerUidText !== 'string' ||
    !canonicalUid.test(producerUidText) ||
    !canonicalUid.test(brokerUidText) ||
    Number(producerUidText) !== currentUid ||
    producerUidText === brokerUidText ||
    Number(producerUidText) === 0 ||
    Number(brokerUidText) === 0 ||
    evidencePlatform !== `${platform}-${architecture}` ||
    typeof producerName !== 'string' ||
    !/^ocv[0-9a-f]{16}$/u.test(producerName)
  ) {
    fail();
  }
  const requireCanonicalDirectory = (path) => {
    if (
      typeof path !== 'string' ||
      path.length === 0 ||
      path.includes('\0') ||
      path.includes('\n') ||
      path.includes('\r') ||
      !isAbsolute(path) ||
      resolve(path) !== path
    ) {
      fail();
    }
    let stats;
    try {
      stats = lstatSync(path);
      if (stats.isSymbolicLink() || !stats.isDirectory() || realpathSync(path) !== path) {
        fail();
      }
    } catch {
      fail();
    }
    return stats;
  };
  requireCanonicalDirectory(workspace);
  const artifactStats = requireCanonicalDirectory(artifactDirectory);
  const nativeLockStats = requireCanonicalDirectory(nativeLockRoot);
  const expectedArtifactDirectory = resolve(
    dirname(workspace),
    'producer',
    'workspace',
    '.artifacts',
  );
  const expectedNativeLockRoot = resolve(dirname(workspace), 'producer', 'native-credential-lock');
  const expectedSourceRecord = resolve(
    artifactDirectory,
    `client-v1-conformance-${evidencePlatform}.json`,
  );
  if (
    artifactDirectory !== expectedArtifactDirectory ||
    nativeLockRoot !== expectedNativeLockRoot ||
    sourceRecord !== expectedSourceRecord ||
    existsSync(sourceRecord) ||
    artifactStats.uid !== currentUid ||
    (artifactStats.mode & 0o077) !== 0 ||
    nativeLockStats.uid !== currentUid ||
    (nativeLockStats.mode & 0o777) !== 0o700
  ) {
    fail();
  }
  const binding = {
    OPENCOVEN_UNIX_PRODUCER_REQUIRED: required,
    OPENCOVEN_UNIX_PRODUCER_PLATFORM: evidencePlatform,
    OPENCOVEN_UNIX_PRODUCER_UID: producerUidText,
    OPENCOVEN_UNIX_PRODUCER_NAME: producerName,
    OPENCOVEN_UNIX_BROKER_UID: brokerUidText,
    OPENCOVEN_UNIX_CONTAINMENT: containment,
    OPENCOVEN_UNIX_WORKSPACE: workspace,
    OPENCOVEN_UNIX_ARTIFACT_DIRECTORY: artifactDirectory,
    OPENCOVEN_UNIX_SOURCE_RECORD: sourceRecord,
    OPENCOVEN_PHASE1_CONFORMANCE_LOCK_ROOT: nativeLockRoot,
  };
  if (platform === 'linux') {
    const producerNonce = producerName.slice(3);
    if (
      containment !== 'linux-cgroup-v2' ||
      typeof cgroupPath !== 'string' ||
      !/^\/(?:[A-Za-z0-9_.-]+\/)*opencoven-chat-[0-9a-f]{16}$/u.test(cgroupPath) ||
      !cgroupPath.endsWith(`/opencoven-chat-${producerNonce}`) ||
      !cgroupMembership.split(/\r?\n/u).includes(`0::${cgroupPath}`)
    ) {
      fail();
    }
    return {
      ...binding,
      OPENCOVEN_UNIX_CGROUP_PATH: cgroupPath,
    };
  }
  if (containment !== 'macos-uid' || cgroupPath !== undefined) {
    fail();
  }
  return binding;
}

export function schemaV2SupervisorEnvironment(
  environment = process.env,
  platform = process.platform,
  architecture = process.arch,
  currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined,
  cgroupMembership = platform === 'linux' ? readFileSync('/proc/self/cgroup', 'utf8') : '',
) {
  return platform === 'win32'
    ? windowsJobBindingEnvironment(environment, platform)
    : unixProducerBindingEnvironment(
        environment,
        platform,
        architecture,
        currentUid,
        cgroupMembership,
      );
}

export function supervisorArtifactOutputPath(binding, platform = process.platform) {
  const path =
    platform === 'win32'
      ? binding.OPENCOVEN_WINDOWS_SOURCE_RECORD
      : binding.OPENCOVEN_UNIX_SOURCE_RECORD;
  if (typeof path !== 'string' || path.length === 0) {
    throw new Error('Schema-v2 evidence supervisor artifact path is unavailable.');
  }
  return path;
}

export function runPowerShellCommandWithArgs(
  executable,
  script,
  args,
  { cwd = projectRoot, env = {}, timeout = 15_000 } = {},
) {
  if (
    typeof executable !== 'string' ||
    executable.length === 0 ||
    typeof script !== 'string' ||
    script.length === 0 ||
    !Array.isArray(args) ||
    args.some((argument) => typeof argument !== 'string' || argument.includes('\0')) ||
    !Number.isSafeInteger(timeout) ||
    timeout <= 0
  ) {
    throw new Error('PowerShell command-with-arguments invocation is invalid.');
  }
  return execFileSync(
    executable,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-CommandWithArgs', script, ...args],
    {
      cwd,
      encoding: 'utf8',
      env,
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
      windowsHide: true,
    },
  );
}

function assertWindowsJobMembership(binding) {
  if (Object.keys(binding).length === 0) {
    return;
  }
  const script = `
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class OpenCovenExpectedJobMembership {
    private const uint JOB_OBJECT_QUERY = 0x0004;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsProcessInJob(
        IntPtr process,
        IntPtr job,
        [MarshalAs(UnmanagedType.Bool)] out bool result);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);
    public static void Require(string name, uint processId) {
        IntPtr job = OpenJobObjectW(JOB_OBJECT_QUERY, false, name);
        if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
        if (process == IntPtr.Zero) {
            CloseHandle(job);
            throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        try {
            bool member;
            if (!IsProcessInJob(process, job, out member) || !member) {
                throw new InvalidOperationException("Harness process is outside the expected Job Object.");
            }
        } finally {
            CloseHandle(process);
            CloseHandle(job);
        }
    }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
[OpenCovenExpectedJobMembership]::Require($args[0], [uint32]$args[1])
`;
  const output = runPowerShellCommandWithArgs(
    binding.OPENCOVEN_WINDOWS_SYSTEM_PWSH,
    script,
    [binding.OPENCOVEN_WINDOWS_JOB_NAME, String(process.pid)],
    {
      cwd: projectRoot,
      env: {
        SYSTEMROOT: binding.SYSTEMROOT,
        WINDIR: binding.WINDIR,
        COMSPEC: binding.COMSPEC,
        PATH: binding.PATH,
        PATHEXT: binding.PATHEXT,
        TEMP: binding.TEMP,
        TMP: binding.TMP,
      },
      timeout: 15_000,
    },
  );
  if (output.trim() !== '') {
    throw new Error('Windows Job Object membership probe returned unexpected output.');
  }
}

function killUntrackedOwnedChild(child) {
  if (ownedProcessGroupsSupported && child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // Fall through to the direct child handle if the group is already gone.
    }
  }
  child.kill('SIGKILL');
}

function configuredSourceRoot(environmentName) {
  if (process.env[environmentName] !== undefined) {
    return resolve(process.env[environmentName]);
  }
  return undefined;
}

function resolveRepositoryLayout() {
  const gitCommonDirectory = resolve(
    projectRoot,
    execFileSync(
      'git',
      [
        '-c',
        `safe.directory=${toGitSafeDirectoryPath(projectRoot)}`,
        'rev-parse',
        '--git-common-dir',
      ],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
        killSignal: 'SIGKILL',
      },
    ).trim(),
  );
  const chatRepositoryRoot = dirname(gitCommonDirectory);
  return {
    chatRepositoryRoot,
    repositoriesParent: dirname(chatRepositoryRoot),
  };
}

function resolveDefaultSourceRoots(options, repositoryLayout) {
  const source = { ...options };
  for (const [optionName, repositoryName] of [
    ['sdkSourceRoot', 'sdk'],
    ['sdkValidatorSourceRoot', 'sdk'],
    ['caveSourceRoot', 'coven-cave'],
    ['covenSourceRoot', 'coven'],
  ]) {
    if (source[optionName] === undefined) {
      const candidate = resolve(repositoryLayout.repositoriesParent, repositoryName);
      source[optionName] = existsSync(candidate) ? candidate : undefined;
    }
  }
  return source;
}

export class CommandExecutionError extends Error {
  constructor(label, result, cause) {
    const reason = approvedCommandFailureReasons.has(result?.reason) ? ` (${result.reason})` : '';
    super(`${label} failed${reason}.`, cause === undefined ? undefined : { cause });
    this.label = label;
    this.result = result;
  }
}

export function classifyCavePluginEvaluationFailure(output) {
  const text = stripVTControlCharacters(output);
  const marker = /error evaluating node\.js code/iu.exec(text);
  if (marker === null) {
    return undefined;
  }
  const classes = new Set(
    [
      ...text
        .slice(marker.index + marker[0].length)
        .matchAll(/^[\t ]*([A-Za-z][A-Za-z0-9]{0,63}Error|Error)(?: \[ERR_[A-Z_]+\])?:/gmu),
    ].map((match) => match[1]),
  );
  if (classes.size !== 1) {
    return undefined;
  }
  return new Map([
    ['SyntaxError', 'syntax'],
    ['TypeError', 'type'],
    ['ReferenceError', 'reference'],
    ['RangeError', 'range'],
  ]).get([...classes][0]);
}

export function classifyCavePackageFailure(result) {
  if (result?.signal || result?.reason) return undefined;
  const output = stripVTControlCharacters(`${result?.stdout ?? ''}\n${result?.stderr ?? ''}`);
  if (
    !output.includes('Creating an optimized production build') ||
    /^> coven-cave@\d+\.\d+\.\d+ (?:build:server|postbuild)(?:\s+.+)?$/mu.test(output) ||
    [
      'Compiled successfully',
      'Collecting page data',
      'Generating static pages',
      'Finalizing page optimization',
    ].some((marker) => output.includes(marker))
  ) {
    return undefined;
  }
  const classifications = [
    [/timeout while receiving message from process/iu, 'turbopack-plugin-timeout'],
    [
      /heap out of memory|allocation failed|javascript heap|fatal process out of memory|\bENOMEM\b/iu,
      'memory-exhausted',
    ],
    [/no space left on device|\bENOSPC\b/u, 'disk-exhausted'],
    [/\b(?:SIGKILL|SIGTERM|SIGINT|Killed: 9|signal 9)\b/u, 'process-killed'],
    [/\b(?:TurbopackInternalError|panic|segmentation fault|bus error)\b/iu, 'compiler-crash'],
    [/\b(?:static|build) worker exited\b/iu, 'worker-exited'],
    [/failed to collect page data/iu, 'page-data-failed'],
    [/\b(?:EACCES|EPERM)\b|permission denied|operation not permitted/iu, 'compile-permission'],
    [
      /module not found|can't resolve|cannot find (?:module|package)/iu,
      'compile-module-resolution',
    ],
    [
      /failed to load external module|\bdlopen\(|mach-o.*(?:incompatible|not found)|image not found/iu,
      'compile-native-module',
    ],
    [/error evaluating node\.js code|turbopack.*plugin.*(?:failed|error)/iu, 'compile-plugin'],
    [
      /failed to compile|(?:syntax|type|reference) ?error:|parsing ecmascript source code failed|export .+ doesn't exist in target module/iu,
      'compile-failed',
    ],
  ];
  // Remove only the synthetic module error. An independent compile error
  // in the same output must win over either font signature.
  const remaining = withoutCaveFontModuleErrors(output).replace(fontStylesheet, '');
  const reason = classifications.find(([pattern]) => pattern.test(remaining))?.[1];
  if (reason === undefined && remaining !== output) {
    // Preserve the resource diagnostics shared with the ordinary build.
    if (/\b(?:EAGAIN|Killed)\b/u.test(remaining)) return undefined;
    if (
      /\b(?:EMFILE|ENFILE|uncaughtException|unhandledRejection)\b|\b\w+Error:/iu.test(remaining)
    ) {
      return 'compile-failed';
    }
    // Turbopack can report unrelated errors in the same batch. Require
    // every reported error to be accounted for, even for unknown diagnostics.
    const summary = /^Error: Turbopack build failed with (\d+) errors?:/imu;
    const count = summary.exec(output)?.[1];
    if (count !== undefined) {
      const fonts =
        (output.match(fontModule)?.length ?? 0) + (output.match(fontStylesheet)?.length ?? 0);
      if (fonts !== Number(count)) return 'compile-failed';
    }
    return /^[ \t]*Error:/imu.test(remaining.replace(summary, ''))
      ? 'compile-failed'
      : 'compile-font-fetch';
  }
  const pluginClass =
    reason === 'compile-plugin' ? classifyCavePluginEvaluationFailure(output) : undefined;
  return pluginClass === undefined ? reason : `compile-plugin-${pluginClass}`;
}

const caveBuildDiagnosticByFailureReason = new Map([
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
]);

function classifyCaveBuildFailureDiagnostic(error) {
  if (!(error instanceof CommandExecutionError)) {
    return 'phase1.packaging.cave-build.failed';
  }
  const reason = error.result?.reason;
  if (reason === 'timeout') {
    return 'phase1.packaging.cave-build.timeout';
  }
  if (reason === 'stdout-limit' || reason === 'stderr-limit') {
    return 'phase1.packaging.cave-build.output-limit';
  }
  if (reason === 'spawn' || reason === 'tracking') {
    return 'phase1.packaging.cave-build.spawn';
  }
  const classifiedDiagnostic = caveBuildDiagnosticByFailureReason.get(reason);
  if (classifiedDiagnostic !== undefined) {
    return classifiedDiagnostic;
  }
  if (typeof error.result?.code !== 'number' || error.result.code === 0) {
    return 'phase1.packaging.cave-build.failed';
  }
  const output = stripVTControlCharacters(
    `${error.result.stdout ?? ''}\n${error.result.stderr ?? ''}`,
  ).replaceAll('\r\n', '\n');
  let phase = 'unknown';
  if (/^> coven-cave@\d+\.\d+\.\d+ postbuild(?:\s+.+)?$/mu.test(output)) {
    phase = 'postbuild';
  } else if (/^> coven-cave@\d+\.\d+\.\d+ build:server(?:\s+.+)?$/mu.test(output)) {
    phase = 'server-bundle';
  } else if (output.includes('Creating an optimized production build')) {
    phase = /\bEAGAIN\b/u.test(output)
      ? 'next-build.resource.spawn'
      : /\bheap out of memory\b/iu.test(output)
        ? 'next-build.resource.memory.heap'
        : /\bENOMEM\b/u.test(output)
          ? 'next-build.resource.memory.allocation'
          : /\b(?:Killed(?:: 9)?|SIGKILL)\b/u.test(output)
            ? 'next-build.resource.killed'
            : output.includes('Finalizing page optimization')
              ? 'next-build.finalization'
              : output.includes('Generating static pages')
                ? 'next-build.static-pages'
                : output.includes('Collecting page data')
                  ? 'next-build.page-data'
                  : output.includes('Compiled successfully')
                    ? 'next-build.typescript'
                    : 'next-build.compile';
  } else if (/^> coven-cave@\d+\.\d+\.\d+ prebuild(?:\s+.+)?$/mu.test(output)) {
    phase = 'prebuild';
  } else if (/^> coven-cave@\d+\.\d+\.\d+ build(?::conformance)?(?:\s+.+)?$/mu.test(output)) {
    phase = 'conformance-wrapper';
  }
  return `phase1.packaging.cave-build.phase.${phase}`;
}

export function classifyCargoBuildFailureDiagnostic(baseId, error, platform = process.platform) {
  if (!(error instanceof CommandExecutionError)) {
    return `${baseId}.unknown`;
  }
  const reason = error.result?.reason;
  if (reason === 'timeout') {
    return `${baseId}.timeout`;
  }
  if (reason === 'stdout-limit' || reason === 'stderr-limit') {
    return `${baseId}.output-limit`;
  }
  if (reason === 'spawn' || reason === 'tracking') {
    return `${baseId}.spawn`;
  }
  if (reason === 'supervisor-termination' || reason === 'termination') {
    return `${baseId}.supervisor`;
  }

  const output = stripVTControlCharacters(
    `${error.result?.stdout ?? ''}\n${error.result?.stderr ?? ''}`,
  ).toLowerCase();
  const exitCode = error.result?.code;
  const signal = error.result?.signal;
  if (signal === 'SIGKILL') {
    return `${baseId}.resource.killed`;
  }
  if (typeof signal === 'string' && signal.length > 0) {
    return `${baseId}.process.crash`;
  }
  if (typeof exitCode === 'number' && (exitCode < 0 || exitCode >= 0x80000000)) {
    return `${baseId}.process.crash`;
  }
  if (output.trim().length === 0) {
    return `${baseId}.no-output`;
  }
  if (
    output.includes('out of memory') ||
    output.includes('failed to allocate memory') ||
    output.includes('cannot allocate memory') ||
    output.includes('enomem')
  ) {
    return `${baseId}.resource.memory`;
  }
  if (
    output.includes('no space left on device') ||
    output.includes('not enough space on the disk') ||
    (platform === 'win32' && output.includes('os error 112')) ||
    output.includes('enospc')
  ) {
    return `${baseId}.resource.disk`;
  }
  if (
    /system library .* required by crate .* was not found/u.test(output) ||
    output.includes('pkg-config exited with status code') ||
    /\.pc\b.*(?:not found|needs to be installed)/u.test(output)
  ) {
    return `${baseId}.native-dependency`;
  }
  if (
    /failed to get .* as a dependency/u.test(output) ||
    output.includes('failed to download') ||
    output.includes('download of ') ||
    output.includes('failed to fetch') ||
    output.includes('could not resolve host')
  ) {
    return `${baseId}.dependency-fetch`;
  }
  if (output.includes('killed: 9') || /signal: 9\b/u.test(output)) {
    return `${baseId}.resource.killed`;
  }
  if (/linking with .* failed/u.test(output) || output.includes('linker command failed')) {
    return `${baseId}.linker`;
  }
  if (output.includes('failed to run custom build command for')) {
    return `${baseId}.build-script`;
  }
  if (/^error\[e\d{4}\]:/mu.test(output) || /^error: could not compile(?:\s|$)/mu.test(output)) {
    return `${baseId}.compile`;
  }
  return `${baseId}.unknown`;
}

export function classifyCavePreAssertionFailure(output) {
  const text = stripVTControlCharacters(output);
  const messages = text
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('client-v1-conformance: '))
    .map((line) => line.slice('client-v1-conformance: '.length));
  const startupDiagnostics = [
    ['Cave readiness timed out after 120 seconds.', 'startup.timeout'],
    ['Cave exited before readiness.', 'startup.exit'],
    ['Cave health is not ready.', 'startup.health'],
    ['Client v1 discovery record is not published.', 'startup.discovery.missing'],
    [
      'Client v1 discovery endpoint does not match the listening Cave.',
      'startup.discovery.endpoint',
    ],
    ['Client v1 discovery pid does not match the launched Cave.', 'startup.discovery.pid'],
  ];
  for (const message of messages) {
    const startup = startupDiagnostics.find(([prefix]) => message.startsWith(prefix));
    if (startup !== undefined) {
      if (startup[1] === 'startup.exit') {
        const detail =
          /^Cave exited before readiness\. \[exit=([a-z-]+); stderr=([a-z-]+)\]$/u.exec(message);
        if (detail) {
          const diagnostic = `phase1.cave-authority.startup.exit.status.${detail[1]}.stderr.${detail[2]}`;
          if (caveStartupExitDiagnosticSet.has(diagnostic)) return diagnostic;
        }
      }
      if (startup[1] === 'startup.discovery.missing') {
        const detail =
          /^Client v1 discovery record is not published\. \[read=([a-z-]+); publication=([a-z-]+)\]$/u.exec(
            message,
          );
        if (detail) {
          const diagnostic = `phase1.cave-authority.startup.discovery.missing.read.${detail[1]}.publication.${detail[2]}`;
          if (caveDiscoveryFailureDiagnosticSet.has(diagnostic)) return diagnostic;
        }
      }
      return `phase1.cave-authority.${startup[1]}`;
    }
  }
  if (
    messages.some((message) =>
      [
        'pairing creation stayed rate limited across two attempts',
        'pairing creation answered ',
        'approval answered ',
        'exchange answered ',
      ].some((prefix) => message.startsWith(prefix)),
    )
  ) {
    return 'phase1.cave-authority.pairing';
  }
  if (messages.some((message) => message.startsWith('paging '))) {
    return 'phase1.cave-authority.reads';
  }
  if (
    messages.some(
      (message) =>
        message === 'request timed out' ||
        /^(?:connect|read|write) (?:ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT)(?: |$)/u.test(message),
    )
  ) {
    return 'phase1.cave-authority.request';
  }
  if (
    messages.some((message) =>
      /^(?:EACCES|EBUSY|EPERM): [^,\r\n]+, (?:rmdir|unlink) /u.test(message),
    )
  ) {
    return 'phase1.cave-authority.cleanup';
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].startsWith('phase B (admin token configured) on ')) {
      return 'phase1.cave-authority.phase.configured';
    }
    if (messages[index].startsWith('phase A (no admin token) on ')) {
      return 'phase1.cave-authority.phase.unconfigured';
    }
  }
  return 'phase1.cave-authority.phase.setup';
}

export function schemaV2FailureDiagnostic(error, activeStage) {
  if (activeStage === 'phase1.stage.execution-root-cleanup.failed') {
    return `phase1.stage.execution-root-cleanup.${processCleanupFailureCategory(error)}`;
  }
  if (
    error !== null &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string' &&
    publicFailureDiagnosticSet.has(error.message)
  ) {
    return error.message;
  }
  if (activeStage === 'phase1.runtime-observations.coven-rust-tests.failed') {
    for (const [name, test] of covenRustObservationDiagnostics) {
      const base = `phase1.runtime-observations.coven-rust-tests.${test}`;
      if (
        error instanceof Error &&
        error.message === `Coven native trust observation tests did not execute ${name}.`
      ) {
        return `${base}.not-observed`;
      }
      if (
        error instanceof CommandExecutionError &&
        error.label === `Coven native trust observation tests ${name}`
      ) {
        if (error.result?.reason === 'tracking') {
          return `${base}.tracking`;
        }
        if (
          error.result?.reason === 'spawn' &&
          boundedSpawnErrorCodes.includes(error.result?.spawnCode)
        ) {
          return `${base}.spawn.${error.result.spawnCode.toLowerCase()}`;
        }
        const category = classifyCargoBuildFailureDiagnostic(base, error);
        if (
          category === `${base}.unknown` &&
          error.result?.reason === undefined &&
          typeof error.result?.code === 'number' &&
          error.result.code !== 0 &&
          stripVTControlCharacters(error.result?.stdout ?? '')
            .split(/\r?\n/u)
            .some((line) => line.trim() === `test ${name} ... FAILED`)
        ) {
          if (test === 'status-replacement') {
            const lines = stripVTControlCharacters(error.result.stdout ?? '').split(/\r?\n/u);
            const panic = lines.findIndex(
              (line) =>
                line.startsWith(`thread '${name}' `) &&
                /panicked at .*discovery\.rs:\d+:\d+:$/u.test(line),
            );
            const message = panic < 0 ? '' : (lines[panic + 1] ?? '');
            // Inspect only the structured OS code at the start of this exact writer error.
            // The localized message and any private trailing output never become diagnostics.
            const writerRecord =
              /^replace status after reader closes: Io \{ operation: "failed to write owner-only Windows daemon status(?:: (create-temporary-file|write-contents|write-newline|sync-temporary-file|convert-security-descriptor|open-process-token|read-process-token|apply-owner-only-security|replace-status-file))?", source: Os \{ code: (2|3|5|32|1307|1314), kind: [A-Za-z]+, message: "((?:[^"\\\r\n]|\\(?:[\\"nrt0]|x[0-7][0-9a-fA-F]|u\{[0-9a-fA-F]{1,6}\}))*)" \} \}$/u.exec(
                message,
              );
            const writerOperation = writerRecord?.[1];
            const writerCode = writerRecord?.[2];
            // Scan complete escape tokens so a literal backslash before "u" is not
            // mistaken for a Unicode escape. Rust strings exclude surrogate scalars.
            const validScalars =
              writerRecord &&
              [
                ...writerRecord[3].matchAll(
                  /\\(?:[\\"nrt0]|x[0-7][0-9a-fA-F]|u\{([0-9a-fA-F]{1,6})\})/gu,
                ),
              ].every((escapeToken) => {
                if (!escapeToken[1]) return true;
                const scalar = Number.parseInt(escapeToken[1], 16);
                return scalar <= 0x10ffff && (scalar < 0xd800 || scalar > 0xdfff);
              });
            const writerCategories = {
              2: 'file-not-found',
              3: 'path-not-found',
              5: 'access-denied',
              32: 'sharing-violation',
              1307: 'invalid-owner',
              1314: 'privilege-not-held',
            };
            if (writerCode && validScalars) {
              const operation = writerOperation ? `${writerOperation}.` : '';
              return `${base}.assertion.writer-error.${operation}${writerCategories[writerCode]}`;
            }
            const categories = [
              [/^(?:create status replacement home|write current status):/u, 'setup'],
              [/^assertion `left != right` failed: open status reader$/u, 'reader-open'],
              [/^status replacement should wait for the active reader$/u, 'early-result'],
              [/^status replacement result: Timeout$/u, 'result-timeout'],
              [/^status replacement result: Disconnected$/u, 'result-disconnected'],
              [/^replace status after reader closes:/u, 'writer-error'],
              [/^status replacement thread:/u, 'writer-join'],
              [/^read replaced status:/u, 'readback'],
              [/^assertion `left == right` failed$/u, 'content'],
              [/^remove status replacement home:/u, 'cleanup'],
            ];
            const match = categories.find(([pattern]) => pattern.test(message));
            if (match) return `${base}.assertion.${match[1]}`;
          }
          return `${base}.test-failed`;
        }
        return category;
      }
    }
    return activeStage;
  }
  if (
    activeStage === 'phase1.stage.cave-authority.failed' &&
    error instanceof CommandExecutionError
  ) {
    const result = error.result;
    if (result?.reason === 'timeout') return 'phase1.cave-authority.timeout';
    if (['stdout-limit', 'stderr-limit'].includes(result?.reason))
      return 'phase1.cave-authority.output-limit';
    if (['spawn', 'tracking'].includes(result?.reason)) return 'phase1.cave-authority.spawn';
    if (['supervisor-termination', 'termination'].includes(result?.reason))
      return 'phase1.cave-authority.supervisor';
    if (typeof result?.signal === 'string' && result.signal.length > 0)
      return 'phase1.cave-authority.signal';
    if (typeof result?.code === 'number' && result.code !== 0) {
      let assertions;
      try {
        assertions = parseCaveConformanceOutput(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
      } catch {
        return 'phase1.cave-authority.output.invalid';
      }
      const failed = [...assertions.entries()].filter(([, status]) => status === 'failed');
      const categories = new Set(failed.map(([id]) => id.split(/[./]/u, 1)[0]));
      const allowed = [
        'admin',
        'discovery',
        'health',
        'ingress',
        'pairing',
        'reads',
        'revocation',
        'takeover',
        'harness',
        'hpke',
      ];
      if ([...categories].some((category) => !allowed.includes(category)))
        return 'phase1.cave-authority.assertion.unknown';
      if (categories.size > 1) return 'phase1.cave-authority.assertion.multiple';
      if (categories.size === 1) return `phase1.cave-authority.assertion.${[...categories][0]}`;
      if (assertions.size === 0) {
        return classifyCavePreAssertionFailure(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
      }
      return 'phase1.cave-authority.exit-nonzero';
    }
  }
  if (activeStage === 'phase1.packaging.cave-build.failed') {
    return classifyCaveBuildFailureDiagnostic(error);
  }
  if (activeStage === 'phase1.stage.evidence-authority.build.failed') {
    const message =
      error !== null &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string'
        ? error.message
        : '';
    if (message.startsWith('Verified environment does not match')) {
      return 'phase1.stage.evidence-authority.build.environment';
    }
    if (message.startsWith('Cave evidence record')) {
      return 'phase1.stage.evidence-authority.build.cave-record';
    }
    if (message.startsWith('Verified isolation')) {
      return 'phase1.stage.evidence-authority.build.isolation';
    }
    if (message.startsWith('Observed ')) {
      return 'phase1.stage.evidence-authority.build.assertions';
    }
  }
  if (activeStage === 'phase1.stage.toolchain.failed') {
    if (error instanceof CommandExecutionError) {
      if (error.label === 'pnpm version verification') {
        return 'phase1.stage.toolchain.pnpm';
      }
      if (error.label === 'Rust version verification') {
        return 'phase1.stage.toolchain.rust';
      }
      if (error.label === 'Tauri version verification') {
        return 'phase1.stage.toolchain.tauri';
      }
    }
    if (
      error !== null &&
      typeof error === 'object' &&
      'message' in error &&
      error.message === 'Observed toolchain does not match the SDK frozen contract.'
    ) {
      return 'phase1.stage.toolchain.metadata';
    }
  }
  if (
    activeStage === 'phase1.packaging.chat-native-build.failed' ||
    activeStage === 'phase1.packaging.coven-build.failed'
  ) {
    return classifyCargoBuildFailureDiagnostic(activeStage.slice(0, -'.failed'.length), error);
  }
  return activeStage;
}

// Bookkeeping can fail while unwinding an already classified production error.
// Preserve that first failure and keep only fixed operation IDs public; private
// causes remain attached in memory, never copied into the retained report.
export function runSchemaV2FinalizationOperation(operation, action, primaryFailure) {
  if (!finalizationOperationSet.has(operation)) {
    throw new Error('phase1.stage.schema-v2-production.operation.invalid');
  }
  try {
    return action();
  } catch (cause) {
    const diagnostic = finalizationDiagnostic(operation);
    const failure = new Error(diagnostic, { cause });
    if (primaryFailure !== undefined) {
      throw new AggregateError(
        [primaryFailure, failure],
        schemaV2FailureDiagnostic(primaryFailure, diagnostic),
      );
    }
    throw failure;
  }
}

export function runSchemaV2PreflightStage(stage, action) {
  try {
    return action();
  } catch (error) {
    throw new Error(schemaV2FailureDiagnostic(error, stage), { cause: error });
  }
}

export async function runSchemaV2StageAsync(stage, action) {
  try {
    return await action();
  } catch (error) {
    throw new Error(schemaV2FailureDiagnostic(error, stage), { cause: error });
  }
}

export async function observeInitialDiscoverySafety(rpc, outcome, platform) {
  if (outcome !== 'unsafe' || platform !== 'win32') {
    return null;
  }
  try {
    return classifyDiscoverySafetyProbe(await rpc.ok('conformance_discovery_safety'));
  } catch {
    // Preserve the original failure; never publish the probe's raw error.
    return 'unknown';
  }
}

export function classifyDiscoverySafetyProbe(response) {
  const directories = response?.directories;
  if (!Array.isArray(directories) || directories.length < 1 || directories.length > 3) {
    return 'unknown';
  }
  const scopes = ['profile', 'coven', 'cave'];
  const categories = [
    'type',
    'reparse',
    'owner',
    'owner-acl',
    'owner-acl-unavailable',
    'acl',
    'missing',
    'unavailable',
  ];
  for (let index = 0; index < directories.length; index += 1) {
    const entry = directories[index];
    if (!Array.isArray(entry) || entry.length !== 2 || entry[0] !== scopes[index]) {
      return 'unknown';
    }
    if (entry[1] !== 'safe') {
      return index === directories.length - 1 && categories.includes(entry[1])
        ? `${scopes[index]}-${entry[1]}`
        : 'unknown';
    }
  }
  return directories.length === 3 ? 'directories-safe' : 'unknown';
}

export function classifyInitialDiscoveryOutcome(response) {
  if (response?.ok === true) {
    return 'present';
  }
  const code = response?.ok === false ? response.error?.code : undefined;
  if (code === 'cave_discovery_not_found') {
    return null;
  }
  switch (code) {
    case 'cave_discovery_unavailable':
      return 'unavailable';
    case 'unsafe_discovery_record':
      return 'unsafe';
    case 'invalid_discovery_record':
      return 'invalid';
    case 'discovery_body_limit':
      return 'body-limit';
    case 'service_unavailable':
      return 'service';
    default:
      return 'unknown';
  }
}

export function schemaV2NativeFailureDiagnostic(stage, error, launchBoundary) {
  if (stage === 'pairing') {
    if (error === undefined) return 'phase1.native-scenarios.pairing';
    const message =
      error !== null &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string'
        ? error.message
        : '';
    let category = pairingMessageCategories.get(message) ?? 'unknown';
    const rpc = /^native RPC cave_pairing_(create|poll|exchange) failed with ([a-z_]+)$/u.exec(
      message,
    );
    const timeout = /^native RPC timed out for cave_pairing_(create|poll|exchange)$/u.exec(message);
    const admin = /^Cave admin mutation failed with HTTP ([345])[0-9]{2}$/u.exec(message);
    if (rpc !== null && pairingRpcFailureCodes.has(rpc[2])) {
      category = `${rpc[1]}.${rpc[2].replaceAll('_', '-')}`;
    } else if (timeout !== null) {
      category = `${timeout[1]}.timeout`;
    } else if (admin !== null) {
      category = `admin-http-${admin[1]}xx`;
    }
    return `phase1.native-scenarios.pairing.${category}`;
  }
  if (stage === 'launch') {
    if (error === undefined) {
      return 'phase1.native-scenarios.launch';
    }
    const message =
      error !== null &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string'
        ? error.message
        : '';
    const launchFailure =
      /^native RPC cave_launch failed with (cave_not_installed|cave_launch_configuration_invalid|cave_launch_failed)$/u.exec(
        message,
      );
    if (launchFailure !== null) {
      return `phase1.native-scenarios.launch.${
        {
          cave_not_installed: 'not-installed',
          cave_launch_configuration_invalid: 'configuration-invalid',
          cave_launch_failed: 'process',
        }[launchFailure[1]]
      }`;
    }
    if (message === 'native RPC cave_launch failed with service_unavailable') {
      return 'phase1.native-scenarios.launch.service-unavailable';
    }
    const nativeLaunchFailure = /^native RPC cave_launch failed with ([a-z_]+)$/u.exec(message);
    if (nativeLaunchFailure !== null && launchStageFailureCodes.has(nativeLaunchFailure[1])) {
      const publication = nativeLaunchPublicationFailures.get(error);
      if (
        nativeLaunchFailure[1] === 'cave_launch_discovery_not_found' &&
        publication !== undefined
      ) {
        return `phase1.native-scenarios.launch.discovery-not-found.publication.${publication}`;
      }
      return `phase1.native-scenarios.launch.${nativeLaunchFailure[1]
        .replace(/^cave_launch_/u, '')
        .replaceAll('_', '-')}`;
    }
    if (nativeLaunchFailure !== null && launchRpcFailureCodes.has(nativeLaunchFailure[1])) {
      return `phase1.native-scenarios.launch.rpc-${nativeLaunchFailure[1].replaceAll('_', '-')}`;
    }
    if (message === 'native RPC timed out for cave_launch') {
      return 'phase1.native-scenarios.launch.timeout';
    }
    if (message === 'native RPC closed before responding') {
      return 'phase1.native-scenarios.launch.rpc-closed';
    }
    if (message === 'native RPC cave_read_discovery did not return cave_discovery_not_found') {
      return 'phase1.native-scenarios.launch.initial-discovery';
    }
    const safetyProbeFailure =
      /^native RPC initial unsafe follow-up probe ((?:profile|coven|cave)-(?:type|reparse|owner|owner-acl|owner-acl-unavailable|acl|missing|unavailable)|directories-safe|unknown)$/u.exec(
        message,
      );
    if (safetyProbeFailure !== null) {
      return `phase1.native-scenarios.launch.initial-unsafe-probe-${safetyProbeFailure[1]}`;
    }
    const initialDiscoveryFailure =
      /^native RPC cave_read_discovery initial outcome (present|unavailable|unsafe|invalid|body-limit|service|unknown)$/u.exec(
        message,
      );
    if (initialDiscoveryFailure !== null) {
      return `phase1.native-scenarios.launch.initial-${initialDiscoveryFailure[1]}`;
    }
    if (message === 'native RPC did not discover the launched Cave') {
      return 'phase1.native-scenarios.launch.discovery-timeout';
    }

    if (
      message === 'native RPC timed out for cave_health' ||
      /^native RPC cave_health failed with (invalid_request|unauthorized|scope_denied|not_found|conflict|rate_limited|pairing_denied|pairing_expired|incompatible_version|service_unavailable|reconcile_required|internal_error|invalid_response|timeout|stale_discovery_handle|invalid_native_response)$/u.test(
        message,
      )
    ) {
      return 'phase1.native-scenarios.launch.health';
    }
    if (message === 'launched Cave returned an invalid health envelope') {
      return 'phase1.native-scenarios.launch.health-envelope';
    }
    if (message === 'native RPC timed out for cave_read_discovery') {
      if (launchBoundary === 'initial-discovery') {
        return 'phase1.native-scenarios.launch.initial-discovery-timeout';
      }
      if (launchBoundary === 'discovery') {
        return 'phase1.native-scenarios.launch.discovery-rpc-timeout';
      }
    }
    return launchFailureBoundaries.has(launchBoundary)
      ? `phase1.native-scenarios.launch.${launchBoundary}-unknown`
      : 'phase1.native-scenarios.launch.unknown';
  }
  if (stage === 'cleanup-grant') {
    if (error === undefined) {
      return 'phase1.native-scenarios.cleanup-grant';
    }
    const message =
      error !== null &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string'
        ? error.message
        : '';
    const rpcFailure =
      /^native RPC conformance_issue_native_custody_cleanup failed with (cleanup_grant_service_unavailable|cleanup_grant_process_secret_unavailable|cleanup_grant_random_unavailable|cleanup_grant_marker_home_unavailable|cleanup_grant_marker_directory_unavailable|cleanup_grant_marker_directory_create_unavailable|cleanup_grant_marker_directory_open_unavailable|cleanup_grant_marker_directory_metadata_unavailable|cleanup_grant_marker_directory_trust_unavailable|cleanup_grant_marker_sync_unavailable|cleanup_grant_marker_identity_unavailable|cleanup_grant_marker_publish_unavailable|cleanup_grant_collision_exhausted|secure_store_unavailable|keychain_failure|cleanup_grant_rejected|invalid_native_input)$/u.exec(
        message,
      );
    if (rpcFailure !== null) {
      const category =
        rpcFailure[1] === 'cleanup_grant_rejected'
          ? rpcFailure[1]
          : rpcFailure[1].replace(/^cleanup_grant_/u, '');
      return `phase1.native-scenarios.cleanup-grant.${category.replaceAll('_', '-')}`;
    }
    if (message === 'native RPC timed out for conformance_issue_native_custody_cleanup') {
      return 'phase1.native-scenarios.cleanup-grant.timeout';
    }
    if (message === 'native RPC closed before responding') {
      return 'phase1.native-scenarios.cleanup-grant.process';
    }
    if (message === 'Native custody cleanup grant was not canonical.') {
      return 'phase1.native-scenarios.cleanup-grant.response';
    }
    return 'phase1.native-scenarios.cleanup-grant.unknown';
  }
  if (stage === 'cleanup-custody') {
    if (error === undefined) {
      return 'phase1.native-scenarios.cleanup-custody';
    }
    const message =
      error !== null &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string'
        ? error.message
        : '';
    const cleanupBoundaryFailure =
      /^native RPC conformance_cleanup_native_custody failed with cleanup_(backend_unavailable|lock_unavailable|lock_process_unavailable|lock_path_unavailable|lock_file_unavailable|lock_contended|installation_delete_unavailable|credential_delete_unavailable)$/u.exec(
        message,
      );
    if (cleanupBoundaryFailure !== null) {
      return `phase1.native-scenarios.cleanup-custody.${cleanupBoundaryFailure[1].replaceAll('_', '-')}`;
    }
    const rpcFailure =
      /^native RPC conformance_cleanup_native_custody failed with (secure_store_unavailable|keychain_failure|cleanup_grant_rejected|invalid_native_input)$/u.exec(
        message,
      );
    if (rpcFailure !== null) {
      return `phase1.native-scenarios.cleanup-custody.${rpcFailure[1].replaceAll('_', '-')}`;
    }
    if (message === 'native RPC timed out for conformance_cleanup_native_custody') {
      return 'phase1.native-scenarios.cleanup-custody.timeout';
    }
    if (message === 'native RPC closed before responding') {
      return 'phase1.native-scenarios.cleanup-custody.process';
    }
    if (
      /^Native custody cleanup did not prove an empty available [a-z0-9-]+ backend$/u.test(message)
    ) {
      return 'phase1.native-scenarios.cleanup-custody.proof';
    }
    return 'phase1.native-scenarios.cleanup-custody.unknown';
  }
  return schemaV2NativeFailureStages.has(stage)
    ? `phase1.native-scenarios.${stage}`
    : 'phase1.stage.native-scenarios.failed';
}

export function retainSchemaV2NativeFailure(existingFailure, stage, error, launchBoundary) {
  return (
    existingFailure ??
    new Error(schemaV2NativeFailureDiagnostic(stage, error, launchBoundary), {
      cause: error,
    })
  );
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value;
}

export function parseArgs(argv, runtime = {}) {
  const runtimeEnvironment = runtime.environment ?? process.env;
  const runtimePlatform = runtime.platform ?? process.platform;
  const runtimeArchitecture = runtime.architecture ?? process.arch;
  const runtimeCurrentUid = Object.hasOwn(runtime, 'currentUid')
    ? runtime.currentUid
    : typeof process.getuid === 'function'
      ? process.getuid()
      : undefined;
  const runtimeCgroupMembership = Object.hasOwn(runtime, 'cgroupMembership')
    ? runtime.cgroupMembership
    : runtimePlatform === 'linux'
      ? readFileSync('/proc/self/cgroup', 'utf8')
      : '';
  const options = {
    lockPath: resolve(projectRoot, 'phase1-conformance.lock.json'),
    scenario: 'all',
    retainSanitizedReport: defaultRetainedReport,
    platform: undefined,
    outputPath: undefined,
    validatorRevision: undefined,
    chatSourceRoot: resolve(process.env.OPENCOVEN_CHAT_ROOT ?? projectRoot),
    sdkSourceRoot: configuredSourceRoot('OPENCOVEN_SDK_ROOT'),
    sdkValidatorSourceRoot: configuredSourceRoot('OPENCOVEN_SDK_VALIDATOR_ROOT'),
    caveSourceRoot: configuredSourceRoot('OPENCOVEN_CAVE_ROOT'),
    covenSourceRoot: configuredSourceRoot('OPENCOVEN_COVEN_ROOT'),
  };
  let retainedReportWasSet = false;
  let validatorRevisionWasSet = false;

  const pathFlags = new Map([
    ['--lock', 'lockPath'],
    ['--retain-sanitized-report', 'retainSanitizedReport'],
    ['--chat-root', 'chatSourceRoot'],
    ['--sdk-root', 'sdkSourceRoot'],
    ['--validator-root', 'sdkValidatorSourceRoot'],
    ['--cave-root', 'caveSourceRoot'],
    ['--coven-root', 'covenSourceRoot'],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--') {
      continue;
    }
    if (argument === '--scenario') {
      const scenario = requireString(argv[index + 1], '--scenario');
      if (scenario !== 'all') {
        throw new Error('only --scenario all is supported by Phase 1 conformance.');
      }
      options.scenario = scenario;
      index += 1;
      continue;
    }
    if (argument === '--platform') {
      const platform = requireString(argv[index + 1], '--platform');
      if (!Object.hasOwn(CANONICAL_PLATFORM_ENVIRONMENTS, platform)) {
        throw new Error(`unsupported schema-v2 platform ${platform}.`);
      }
      options.platform = platform;
      index += 1;
      continue;
    }
    if (argument === '--validator-revision') {
      if (validatorRevisionWasSet) {
        throw new Error('schema-v2 --validator-revision may be supplied only once.');
      }
      const revision = requireString(argv[index + 1], '--validator-revision');
      if (!/^[0-9a-f]{40}$/u.test(revision)) {
        throw new Error(
          '--validator-revision must be a lowercase immutable 40-character commit SHA.',
        );
      }
      options.validatorRevision = revision;
      validatorRevisionWasSet = true;
      index += 1;
      continue;
    }
    if (argument === '--output') {
      const output = requireString(argv[index + 1], '--output');
      options.outputPath =
        runtimePlatform === 'win32' ? windowsPath.resolve(output) : resolve(output);
      index += 1;
      continue;
    }
    const optionName = pathFlags.get(argument);
    if (optionName !== undefined) {
      options[optionName] = resolve(requireString(argv[index + 1], argument));
      if (argument === '--retain-sanitized-report') {
        retainedReportWasSet = true;
      }
      index += 1;
      continue;
    }
    throw new Error(`phase1-conformance: unknown option: ${argument}`);
  }

  if ((options.platform === undefined) !== (options.outputPath === undefined)) {
    throw new Error('schema-v2 --platform requires --output and vice versa.');
  }
  if (options.platform !== undefined) {
    if (options.validatorRevision === undefined) {
      throw new Error('schema-v2 --platform requires --validator-revision.');
    }
    if (retainedReportWasSet) {
      throw new Error(
        'schema-v2 --platform/--output cannot combine with --retain-sanitized-report.',
      );
    }
    if (options.platform !== `${runtimePlatform}-${runtimeArchitecture}`) {
      throw new Error('schema-v2 --platform must match the supervised native host.');
    }
    const supervisorEnvironment = schemaV2SupervisorEnvironment(
      runtimeEnvironment,
      runtimePlatform,
      runtimeArchitecture,
      runtimeCurrentUid,
      runtimeCgroupMembership,
    );
    const expectedOutput = supervisorArtifactOutputPath(supervisorEnvironment, runtimePlatform);
    if (options.outputPath !== expectedOutput) {
      throw new Error('schema-v2 --output must match the supervisor artifact path.');
    }
  } else if (options.validatorRevision !== undefined) {
    throw new Error('--validator-revision is only valid with schema-v2 --platform/--output.');
  }

  return options;
}

export function assertExactAssertionResults(assertions) {
  if (!Array.isArray(assertions)) {
    throw new Error('Phase 1 conformance assertions must be an array.');
  }

  const seen = new Set();
  for (const assertion of assertions) {
    if (assertion === null || typeof assertion !== 'object' || typeof assertion.id !== 'string') {
      throw new Error('Phase 1 conformance contains an invalid assertion result.');
    }
    if (!requiredAssertionSet.has(assertion.id)) {
      throw new Error(`Phase 1 conformance contains unexpected assertion ID ${assertion.id}.`);
    }
    if (seen.has(assertion.id)) {
      throw new Error(`Phase 1 conformance contains duplicate assertion ID ${assertion.id}.`);
    }
    if (assertion.status === 'skipped') {
      throw new Error(`Phase 1 conformance contains skipped assertion ${assertion.id}.`);
    }
    if (!['passed', 'failed', 'blocked'].includes(assertion.status)) {
      throw new Error(`Phase 1 conformance assertion ${assertion.id} has an invalid status.`);
    }
    if (
      !Array.isArray(assertion.diagnosticIds) ||
      assertion.diagnosticIds.some((id) => !approvedDiagnosticSet.has(id))
    ) {
      throw new Error(`Phase 1 conformance assertion ${assertion.id} has an invalid diagnostic.`);
    }
    seen.add(assertion.id);
  }

  for (const id of REQUIRED_PHASE1_ASSERTION_IDS) {
    if (!seen.has(id)) {
      throw new Error(`Phase 1 conformance is missing required assertion ID ${id}.`);
    }
  }

  return assertions;
}

export function buildPhase1Report({ assertions, revisions, artifactDigests, versions }) {
  assertExactAssertionResults(assertions);
  const orderedAssertions = REQUIRED_PHASE1_ASSERTION_IDS.map((id) =>
    assertions.find((assertion) => assertion.id === id),
  );
  const summary = {
    required: REQUIRED_PHASE1_ASSERTION_IDS.length,
    passed: orderedAssertions.filter((assertion) => assertion.status === 'passed').length,
    failed: orderedAssertions.filter((assertion) => assertion.status === 'failed').length,
    blocked: orderedAssertions.filter((assertion) => assertion.status === 'blocked').length,
    skipped: 0,
  };
  const status = summary.failed > 0 ? 'failed' : summary.blocked > 0 ? 'blocked' : 'passed';
  const report = {
    schemaVersion: 1,
    completed: true,
    status,
    platform: {
      os: process.platform,
      arch: process.arch,
    },
    versions,
    revisions,
    artifactDigests,
    assertions: orderedAssertions,
    summary,
    diagnosticIds: [`phase1.conformance.${status}`],
  };
  validatePhase1SanitizedReport(report);
  return report;
}

export function parseCaveConformanceOutput(output) {
  const assertions = new Map();
  for (const line of output.split(/\r?\n/u)) {
    const match = /^(ok|FAIL|skip) ([a-z0-9./:-]+)(?:\s|$)/u.exec(line);
    if (match === null) {
      continue;
    }
    const [, marker, id] = match;
    if (assertions.has(id)) {
      throw new Error(`Cave conformance emitted duplicate assertion ID ${id}.`);
    }
    assertions.set(id, marker === 'ok' ? 'passed' : marker === 'FAIL' ? 'failed' : 'skipped');
  }
  return assertions;
}

export function assertPairingStatus(value, expectedStatus) {
  const status = value?.status;
  if (status !== expectedStatus) {
    throw new Error(`pairing status was ${status ?? 'missing'} instead of ${expectedStatus}`);
  }
  return value;
}

export function assertCompatibilityFailure(error, preset) {
  const code =
    error !== null && typeof error === 'object'
      ? Object.getOwnPropertyDescriptor(error, 'code')?.value
      : undefined;
  if (code !== 'incompatible_version') {
    throw new Error(`${preset} preset did not produce incompatible_version`);
  }
  return { code };
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalJson);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalJson(value[key])]),
    );
  }
  return value;
}

export function assertNativeMissingKeychainResponses(responses) {
  const expected = [
    {
      id: 'installation',
      ok: false,
      error: { code: 'secure_store_unavailable', retryable: true },
    },
    {
      id: 'shutdown',
      ok: true,
      result: { status: 'shutting_down' },
    },
  ];
  if (JSON.stringify(canonicalJson(responses)) !== JSON.stringify(canonicalJson(expected))) {
    throw new Error('native missing-keychain-trust preset returned an unsafe response');
  }
  return responses;
}

function makeAssertion(id, status, diagnosticId) {
  return {
    id,
    status,
    diagnosticIds: [diagnosticId],
  };
}

function addAssertion(results, id, status, diagnosticId) {
  if (results.has(id)) {
    throw new Error(`Phase 1 conformance attempted to record ${id} more than once.`);
  }
  results.set(id, makeAssertion(id, status, diagnosticId));
}

function requirePassedAssertions(assertions, ids) {
  return ids.every((id) => assertions.get(id) === 'passed');
}

export function safeEnvironment(rootPath, extra = {}, resolvedCargoPath) {
  const home = resolve(rootPath, 'home');
  const temp = resolve(rootPath, 'tmp');
  const cache = resolve(rootPath, 'cache');
  const config = resolve(home, '.config');
  const data = resolve(rootPath, 'data');
  const pnpmStore = resolve(rootPath, 'pnpm-store');
  const cargoHome = resolve(rootPath, 'cargo-home');
  const cargoPath = realpathSync(
    resolvedCargoPath ??
      execFileSync('rustup', ['which', 'cargo'], {
        cwd: projectRoot,
        encoding: 'utf8',
      }).trim(),
  );
  const rustToolchainBin = dirname(cargoPath);
  for (const path of [home, temp, cache, config, data, pnpmStore, cargoHome]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
  }

  const inheritedPath = extra.PATH ?? process.env.PATH ?? '';
  const environment = {
    LANG: process.env.LANG ?? 'C.UTF-8',
    LC_ALL: process.env.LC_ALL ?? '',
    HOME: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    XDG_CACHE_HOME: cache,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: data,
    NPM_CONFIG_USERCONFIG: devNull,
    NPM_CONFIG_PROXY: '',
    NPM_CONFIG_HTTPS_PROXY: '',
    PNPM_STORE_DIR: pnpmStore,
    CARGO_HOME: cargoHome,
    RUSTC: resolve(rustToolchainBin, 'rustc'),
    RUSTDOC: resolve(rustToolchainBin, 'rustdoc'),
    CI: '1',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_GLOBAL: gitNullDevice,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    HTTP_PROXY: '',
    HTTPS_PROXY: '',
    ALL_PROXY: '',
    http_proxy: '',
    https_proxy: '',
    all_proxy: '',
    ...extra,
    // Supervisor PATH overrides must not restore Rustup shims ahead of the resolved toolchain.
    PATH: inheritedPath ? `${rustToolchainBin}${delimiter}${inheritedPath}` : rustToolchainBin,
  };
  for (const name of ['SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT']) {
    if (process.env[name] !== undefined) {
      environment[name] = process.env[name];
    }
  }
  return environment;
}

export function nativeScenarioHomes(artifactRootPath, environment, platform = process.platform) {
  const pathApi = platform === 'win32' ? windowsPath : { resolve };
  if (platform !== 'win32') {
    const isolatedHome = pathApi.resolve(artifactRootPath, 'native-authority-home');
    const covenHome = pathApi.resolve(isolatedHome, 'coven');
    return {
      isolatedHome,
      covenHome,
      caveHome: pathApi.resolve(covenHome, 'cave'),
    };
  }
  const profileRoot = environment.OPENCOVEN_WINDOWS_PROFILE_ROOT;
  if (
    typeof profileRoot !== 'string' ||
    profileRoot.length === 0 ||
    profileRoot.includes('\0') ||
    !windowsPath.isAbsolute(profileRoot) ||
    windowsPath.normalize(profileRoot) !== profileRoot
  ) {
    throw new Error('phase1.native-scenarios.profile-home');
  }
  const covenHome = windowsPath.join(profileRoot, '.coven');
  return {
    isolatedHome: profileRoot,
    covenHome,
    caveHome: windowsPath.join(covenHome, 'cave'),
  };
}

function runCommand(
  artifactRoot,
  label,
  command,
  args,
  { cwd, env, timeoutMs = commandTimeoutMs } = {},
) {
  const invocation =
    command === 'pnpm'
      ? pnpmInvocation(args, {
          pnpmCli: (env ?? process.env).OPENCOVEN_WINDOWS_PNPM_CLI,
        })
      : { command, args };
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd,
      env,
      detached: ownedProcessGroupsSupported,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timer;

    const fail = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      rejectRun(new CommandExecutionError(label, result));
    };

    const terminateAndFail = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      void artifactRoot.terminateChild(child).then(
        () => rejectRun(new CommandExecutionError(label, result)),
        () =>
          rejectRun(
            new CommandExecutionError(label, {
              code: null,
              signal: null,
              stdout: '',
              stderr: '',
              reason: 'tracking',
            }),
          ),
      );
    };

    child.once('spawn', () => {
      try {
        artifactRoot.trackChild(child, { processGroup: ownedProcessGroupsSupported });
      } catch {
        killUntrackedOwnedChild(child);
        fail({ code: null, signal: 'SIGKILL', stdout: '', stderr: '', reason: 'tracking' });
      }
    });
    child.once('error', (error) => {
      fail({
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        reason: 'spawn',
        spawnCode: boundedSpawnErrorCodes.includes(error.code) ? error.code : undefined,
      });
    });
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > commandOutputLimit) {
        terminateAndFail({
          code: null,
          signal: 'SIGKILL',
          stdout: '',
          stderr: '',
          reason: 'stdout-limit',
        });
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes > commandOutputLimit) {
        terminateAndFail({
          code: null,
          signal: 'SIGKILL',
          stdout: '',
          stderr: '',
          reason: 'stderr-limit',
        });
        return;
      }
      stderr.push(chunk);
    });
    child.once('close', (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      const result = {
        code,
        signal,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      };
      if (code === 0) {
        resolveRun(result);
      } else {
        if (label === 'Cave conformance package') {
          result.reason = classifyCavePackageFailure(result);
        }
        rejectRun(new CommandExecutionError(label, result));
      }
    });
    timer = setTimeout(() => {
      terminateAndFail({
        code: null,
        signal: 'SIGKILL',
        stdout: '',
        stderr: '',
        reason: 'timeout',
      });
    }, timeoutMs);
  });
}

export function runSchemaV2CommandForTest(artifactRoot, command, args, options) {
  return runCommand(artifactRoot, 'Schema-v2 test command', command, args, options);
}

const sdkObservationFiles = [
  'cave-discovery-pairing',
  'cave-canonical-reads',
  'cave-hpke-bound-v1',
  'cave-managed-native',
  'cave-managed-native-staged',
  'coven-discovery',
  'health-validation',
  'client-contract',
  'native-secret-store',
];

function diagnoseSdkObservationReport(path, rootPath) {
  let descriptor;
  let report;
  try {
    const before = lstatSync(path);
    if (before.isSymbolicLink() || !before.isFile()) return 'unsafe-file';
    const limit = 4 * 1024 * 1024;
    if (before.size > limit) return 'oversize';
    descriptor = openSync(
      path,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || before.dev !== opened.dev || before.ino !== opened.ino) {
      return 'unsafe-file';
    }
    if (opened.size > limit) return 'oversize';
    const bytes = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(descriptor, bytes, count, bytes.length - count, null);
      if (read === 0) break;
      count += read;
    }
    if (count > limit) return 'oversize';
    try {
      report = JSON.parse(bytes.subarray(0, count).toString('utf8'));
    } catch {
      return 'invalid-json';
    }
  } catch (error) {
    return error?.code === 'ENOENT' ? 'missing' : 'unreadable';
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
  if (
    !report ||
    typeof report !== 'object' ||
    Array.isArray(report) ||
    typeof report.success !== 'boolean' ||
    !Array.isArray(report.testResults)
  )
    return 'malformed';
  if (report.testResults.length === 0) return 'empty';
  if (
    report.testResults.some(
      (file) =>
        !file ||
        typeof file !== 'object' ||
        typeof file.name !== 'string' ||
        !Array.isArray(file.assertionResults) ||
        typeof file.status !== 'string',
    )
  )
    return 'malformed';
  const normalize = (value) => value.replaceAll('\\', '/');
  for (const id of sdkObservationFiles) {
    const expected = normalize(resolve(rootPath, `tests/${id}.spec.ts`));
    if (
      report.testResults.some(
        (file) =>
          normalize(file.name) === expected &&
          (file.status === 'failed' || file.assertionResults.some((a) => a?.status === 'failed')),
      )
    ) {
      return `failed.${id}`;
    }
  }
  return report.success ? 'claims-success' : 'not-successful';
}

export function classifySdkObservationFailure(error, reportPath, rootPath) {
  let prefix = 'report';
  if (error instanceof CommandExecutionError) {
    const { reason, signal, code, spawnCode } = error.result ?? {};
    if (reason === 'spawn') {
      return boundedSpawnErrorCodes.includes(spawnCode)
        ? `command.spawn.${spawnCode.toLowerCase()}`
        : 'command.spawn';
    }
    if (reason === 'tracking' || reason === 'timeout') return `command.${reason}`;
    if (reason === 'stdout-limit' || reason === 'stderr-limit') return 'command.output-limit';
    if (signal) return 'command.signal';
    if (reason || !Number.isInteger(code) || code === 0) return 'unknown';
    prefix = 'command.nonzero.report';
  }
  try {
    return `${prefix}.${diagnoseSdkObservationReport(reportPath, rootPath)}`;
  } catch {
    return `${prefix}.unreadable`;
  }
}

function parseVitestObservationReport(path, label) {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink() || !stats.isFile() || stats.size > 4 * 1024 * 1024) {
    throw new Error(`${label} report is not a bounded regular file.`);
  }
  const report = JSON.parse(readFileSync(path, 'utf8'));
  if (
    report?.success !== true ||
    !Array.isArray(report.testResults) ||
    report.testResults.length === 0
  ) {
    throw new Error(`${label} did not report a complete passing test run.`);
  }
  const passed = new Set();
  for (const file of report.testResults) {
    if (!Array.isArray(file.assertionResults)) {
      throw new Error(`${label} contained malformed test results.`);
    }
    for (const assertion of file.assertionResults) {
      if (
        assertion.status !== 'passed' ||
        !Array.isArray(assertion.ancestorTitles) ||
        typeof assertion.title !== 'string'
      ) {
        continue;
      }
      passed.add([...assertion.ancestorTitles, assertion.title].join(' > '));
    }
  }
  return passed;
}

export async function runVitestObservationSuite(
  { artifactRoot, rootPath, environment, label, files, outputName },
  executeCommand = runCommand,
) {
  const outputPath = resolve(artifactRoot.rootPath, outputName);
  try {
    await executeCommand(
      artifactRoot,
      label,
      'pnpm',
      [
        '--ignore-workspace',
        'exec',
        'vitest',
        'run',
        ...files,
        '--reporter=json',
        `--outputFile=${outputPath}`,
      ],
      {
        cwd: rootPath,
        env: environment,
      },
    );
    return parseVitestObservationReport(outputPath, label);
  } catch (error) {
    if (label !== 'SDK schema-v2 observation tests') throw error;
    const category = classifySdkObservationFailure(error, outputPath, rootPath);
    throw new Error(`phase1.runtime-observations.sdk-tests.${category}`, { cause: error });
  }
}

function parseCargoPassedTests(output) {
  const passed = new Set();
  for (const line of output.split(/\r?\n/u)) {
    const match = /^test ([A-Za-z0-9_:]+) \.\.\. ok$/u.exec(line.trim());
    if (match !== null) {
      passed.add(match[1]);
    }
  }
  return passed;
}

async function runExactCargoObservationTests({
  artifactRoot,
  rootPath,
  environment,
  label,
  tests,
}) {
  const passed = new Set();
  for (const test of tests) {
    const result = await runCommand(
      artifactRoot,
      `${label} ${test.name}`,
      'cargo',
      [...test.args, test.name, '--', '--exact'],
      {
        cwd: rootPath,
        env: environment,
        timeoutMs: cargoBuildTimeoutMs,
      },
    );
    const observed = parseCargoPassedTests(result.stdout);
    if (!observed.has(test.name)) {
      throw new Error(`${label} did not execute ${test.name}.`);
    }
    passed.add(test.name);
  }
  return passed;
}

export function normalizeSchemaV2ObservationTests(value) {
  const keys = ['chat', 'chatRust', 'covenRust', 'sdk'];
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join('\0') !== keys.join('\0') ||
    keys.some((key) => !(value[key] instanceof Set))
  ) {
    throw new Error('Schema-v2 observation test results are incomplete or malformed.');
  }
  return Object.freeze({
    sdk: value.sdk,
    chat: value.chat,
    chatRust: value.chatRust,
    covenRust: value.covenRust,
  });
}

export async function runSchemaV2ObservationSuites(
  artifactRoot,
  roots,
  environment,
  platform,
  onStage = () => {},
) {
  const shortRoot =
    process.platform === 'win32'
      ? undefined
      : createProcessOwnedArtifactRoot({ prefix: 'p1ot', shortPath: true });
  const observationEnvironment = {
    ...schemaV2NativeBuildEnvironment(environment),
    CARGO_TARGET_DIR: resolve(artifactRoot.rootPath, 'build', 'observation-target'),
  };
  const testEnvironment =
    shortRoot === undefined
      ? observationEnvironment
      : {
          ...observationEnvironment,
          TMPDIR: shortRoot.rootPath,
          TMP: shortRoot.rootPath,
          TEMP: shortRoot.rootPath,
        };
  let observations;
  let observationFailure;
  try {
    onStage('phase1.runtime-observations.sdk-install.failed');
    await installPnpm(artifactRoot, roots.sdkRoot, environment, 'SDK observation');
    onStage('phase1.runtime-observations.chat-install.failed');
    await installPnpm(artifactRoot, roots.producerRoot, environment, 'Chat observation');
    onStage('phase1.runtime-observations.sdk-tests.failed');
    const sdkTests = await runVitestObservationSuite({
      artifactRoot,
      rootPath: roots.sdkRoot,
      environment: testEnvironment,
      label: 'SDK schema-v2 observation tests',
      files: [
        'tests/cave-discovery-pairing.spec.ts',
        'tests/cave-canonical-reads.spec.ts',
        'tests/cave-hpke-bound-v1.spec.ts',
        'tests/cave-managed-native.spec.ts',
        'tests/cave-managed-native-staged.spec.ts',
        'tests/coven-discovery.spec.ts',
        'tests/health-validation.spec.ts',
        'tests/client-contract.spec.ts',
        'tests/native-secret-store.spec.ts',
      ],
      outputName: 'sdk-observation-tests.json',
    });
    onStage('phase1.runtime-observations.chat-tests.failed');
    const chatTests = await runVitestObservationSuite({
      artifactRoot,
      rootPath: roots.producerRoot,
      environment: testEnvironment,
      label: 'Chat schema-v2 observation tests',
      files: [
        'src/lib/sdk/native-boundary.test.ts',
        'src/lib/sdk/connection-controller.test.ts',
        'src/lib/sdk/query-adapter.test.ts',
        'src/lib/sdk/managed-credential-status.e2e.test.ts',
      ],
      outputName: 'chat-observation-tests.json',
    });
    const chatCargoArgs = [
      'test',
      '--locked',
      '--manifest-path',
      resolve(roots.producerRoot, 'src-tauri', 'Cargo.toml'),
      '--features',
      'phase1-conformance',
      '--lib',
    ];
    onStage('phase1.runtime-observations.chat-rust-tests.failed');
    const chatRustTests = await runExactCargoObservationTests({
      artifactRoot,
      rootPath: roots.producerRoot,
      environment: testEnvironment,
      label: 'Chat native schema-v2 observation tests',
      tests: [
        {
          args: chatCargoArgs,
          name: 'transport::tests::pairing_exchange_empty_post_declares_zero_content_length',
        },
        {
          args: chatCargoArgs,
          name: 'coven::tests::maps_client_failures_to_bounded_diagnostics_without_leaking_details',
        },
      ],
    });
    onStage('phase1.runtime-observations.coven-rust-tests.failed');
    const covenLibraryTests =
      platform === 'win32-x64'
        ? [
            'discovery::tests::legacy_v1_case_check_rejects_sensitive_or_unverifiable_ancestors',
            'discovery::tests::recorded_windows_pipe_candidates_accept_only_coven_stable_or_legacy_shapes',
            'discovery::tests::recorded_daemon_status_rejects_a_stable_pipe_for_another_profile',
            'discovery::tests::windows_security_inspection_waits_are_finite_and_preserve_submillisecond_budget',
            'discovery::tests::status_file_reader_allows_an_atomic_status_replacement',
          ]
        : [
            'transport::unix::tests::platform_peer_credentials_report_the_connected_process_uid',
            'transport::unix::tests::connected_peer_uid_must_match_discovered_and_current_owner',
          ];
    const covenRustTests = await runExactCargoObservationTests({
      artifactRoot,
      rootPath: roots.covenRoot,
      environment: testEnvironment,
      label: 'Coven native trust observation tests',
      tests: [
        ...covenLibraryTests.map((name) => ({
          args: ['test', '--locked', '-p', 'coven-client', '--lib'],
          name,
        })),
        ...(platform === 'win32-x64'
          ? []
          : [
              {
                args: ['test', '--locked', '-p', 'coven-client', '--test', 'health'],
                name: 'discovers_only_an_owner_local_unix_socket',
              },
              {
                args: ['test', '--locked', '-p', 'coven-client', '--test', 'health'],
                name: 'a_mutation_is_not_sent_to_a_replacement_before_that_peer_is_negotiated',
              },
            ]),
      ],
    });
    observations = normalizeSchemaV2ObservationTests({
      sdk: sdkTests,
      chat: chatTests,
      chatRust: chatRustTests,
      covenRust: covenRustTests,
    });
  } catch (error) {
    observationFailure = error;
  }
  if (shortRoot !== undefined) {
    if (observationFailure === undefined) {
      onStage('phase1.runtime-observations.cleanup.failed');
    }
    try {
      await shortRoot.cleanup();
    } catch (cleanupError) {
      if (observationFailure !== undefined) {
        throw new AggregateError(
          [observationFailure, cleanupError],
          'Schema-v2 observation suite and temporary-root cleanup failed.',
        );
      }
      throw cleanupError;
    }
  }
  if (observationFailure !== undefined) {
    throw observationFailure;
  }
  return observations;
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function verifiedCheckoutIdentity(lock, key, rootPath) {
  const identity = readPhase1CheckoutIdentity(rootPath, `${key} checkout`);
  return {
    repository: lock[key].repository,
    commit: identity.revision,
    tree: identity.tree,
  };
}

function resolveOperatorHomes() {
  const operatorHome = process.env.HOME ?? process.env.USERPROFILE ?? homedir();
  if (typeof operatorHome !== 'string' || operatorHome.length === 0 || !isAbsolute(operatorHome)) {
    throw new Error('Schema-v2 evidence requires an absolute operator home.');
  }
  const covenHome = process.env.COVEN_HOME ?? resolve(operatorHome, '.coven');
  const caveHome = process.env.COVEN_CAVE_HOME ?? resolve(covenHome, 'cave');
  if (!isAbsolute(covenHome) || !isAbsolute(caveHome)) {
    throw new Error('Schema-v2 evidence requires absolute operator Cave and Coven homes.');
  }
  return { caveHome, covenHome };
}

export function pnpmInvocation(
  args,
  {
    platform = process.platform,
    nodePath = process.execPath,
    pnpmCli = process.env.OPENCOVEN_WINDOWS_PNPM_CLI,
  } = {},
) {
  return platform === 'win32'
    ? { command: nodePath, args: [pnpmCli, ...args] }
    : { command: 'pnpm', args };
}

async function collectToolchainMetadata(artifactRoot, environment, expected, toolchainRoot) {
  const pnpmCommand = pnpmInvocation(['--version'], {
    pnpmCli: environment.OPENCOVEN_WINDOWS_PNPM_CLI,
  });
  const pnpm = await runCommand(
    artifactRoot,
    'pnpm version verification',
    pnpmCommand.command,
    pnpmCommand.args,
    {
      cwd: projectRoot,
      env: environment,
      timeoutMs: 30_000,
    },
  );
  const tauriCommand = pnpmInvocation(['--ignore-workspace', 'exec', 'tauri', '--version'], {
    pnpmCli: environment.OPENCOVEN_WINDOWS_PNPM_CLI,
  });
  const rust = await runCommand(artifactRoot, 'Rust version verification', 'rustc', ['--version'], {
    cwd: projectRoot,
    env: environment,
    timeoutMs: 30_000,
  });
  const tauri = await runCommand(
    artifactRoot,
    'Tauri version verification',
    tauriCommand.command,
    tauriCommand.args,
    {
      cwd: toolchainRoot,
      env: environment,
      timeoutMs: 30_000,
    },
  );
  const metadata = {
    nodeVersion: process.version,
    pnpmVersion: `pnpm@${pnpm.stdout.trim()}`,
    rustVersion: /^rustc (\d+\.\d+\.\d+) /u.exec(rust.stdout.trim())?.[1],
    tauriVersion: /^tauri-cli (\d+\.\d+\.\d+)$/u.exec(tauri.stdout.trim())?.[1],
  };
  if (JSON.stringify(metadata) !== JSON.stringify(expected)) {
    throw new Error('Observed toolchain does not match the SDK frozen contract.');
  }
  return metadata;
}

function sha256Tree(rootPath) {
  const digest = createHash('sha256');
  const visit = (directoryPath, relativeRoot = '') => {
    for (const entry of readdirSync(directoryPath, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const relativePath = relativeRoot.length === 0 ? entry.name : `${relativeRoot}/${entry.name}`;
      const entryPath = resolve(directoryPath, entry.name);
      const stats = lstatSync(entryPath);
      if (stats.isSymbolicLink()) {
        throw new Error('Packaged artifact tree contains a symlink.');
      }
      if (stats.isDirectory()) {
        visit(entryPath, relativePath);
      } else if (stats.isFile()) {
        digest.update(relativePath);
        digest.update('\0');
        digest.update(readFileSync(entryPath));
        digest.update('\0');
      } else {
        throw new Error('Packaged artifact tree contains a non-regular entry.');
      }
    }
  };
  visit(rootPath);
  return digest.digest('hex');
}

export async function cloneExactCheckout({
  artifactRoot,
  sourceRoot,
  destinationRoot,
  repository,
  revision,
  environment,
  label,
}) {
  const localSource =
    typeof sourceRoot === 'string' && existsSync(sourceRoot) && statSync(sourceRoot).isDirectory()
      ? sourceRoot
      : undefined;
  const localSourceSafeDirectory =
    localSource === undefined ? undefined : realpathSync(localSource);
  const localGitDirectory =
    localSource === undefined ? undefined : resolveLocalGitDirectory(localSource);
  const source = localSource ?? `https://github.com/${repository}.git`;
  const checkoutEnvironment = createGitCheckoutEnvironment(environment);
  if (localSource !== undefined) {
    await runCommand(
      artifactRoot,
      `${label} local clone`,
      'git',
      [
        '-c',
        `core.hooksPath=${devNull}`,
        '-c',
        `safe.directory=${toGitSafeDirectoryPath(localSourceSafeDirectory)}`,
        '-c',
        `safe.directory=${toGitSafeDirectoryPath(localGitDirectory)}`,
        'clone',
        '--local',
        '--no-hardlinks',
        '--no-checkout',
        '--quiet',
        localSource,
        destinationRoot,
      ],
      {
        cwd: projectRoot,
        env: {
          ...checkoutEnvironment,
          GIT_ALLOW_PROTOCOL: 'file',
        },
      },
    );
  } else {
    mkdirSync(destinationRoot, { mode: 0o700 });
    await runCommand(
      artifactRoot,
      `${label} repository initialization`,
      'git',
      ['-c', `core.hooksPath=${devNull}`, 'init', '--quiet'],
      {
        cwd: destinationRoot,
        env: checkoutEnvironment,
      },
    );
    await runCommand(
      artifactRoot,
      `${label} origin configuration`,
      'git',
      ['-c', `core.hooksPath=${devNull}`, 'remote', 'add', 'origin', source],
      {
        cwd: destinationRoot,
        env: checkoutEnvironment,
      },
    );
    await runCommand(
      artifactRoot,
      `${label} fetch`,
      'git',
      [
        '-c',
        'credential.helper=',
        '-c',
        `core.hooksPath=${devNull}`,
        '-c',
        'protocol.https.allow=always',
        'fetch',
        '--quiet',
        '--no-tags',
        '--depth=1',
        'origin',
        revision,
      ],
      {
        cwd: destinationRoot,
        env: {
          ...checkoutEnvironment,
          GIT_ALLOW_PROTOCOL: 'https',
        },
      },
    );
  }
  await runCommand(
    artifactRoot,
    `${label} checkout`,
    'git',
    [
      '-c',
      `core.hooksPath=${devNull}`,
      'checkout',
      '--detach',
      '--force',
      localSource === undefined ? 'FETCH_HEAD' : revision,
    ],
    { cwd: destinationRoot, env: checkoutEnvironment },
  );
}

export function readSchemaV2ProducerIdentity(sourceRoot) {
  const environment = createGitEnvironment(process.env);
  const run = (value) =>
    execFileSync(
      'git',
      [
        '-c',
        `safe.directory=${toGitSafeDirectoryPath(sourceRoot)}`,
        '-C',
        sourceRoot,
        'rev-parse',
        value,
      ],
      {
        encoding: 'utf8',
        env: environment,
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
        killSignal: 'SIGKILL',
      },
    ).trim();
  return {
    revision: run('HEAD'),
    tree: run('HEAD^{tree}'),
  };
}

async function cloneProducerCheckout(artifactRoot, sourceRoot, environment) {
  const identity = readSchemaV2ProducerIdentity(sourceRoot);
  const producerRoot = resolve(artifactRoot.rootPath, 'checkouts', 'producer');
  await cloneExactCheckout({
    artifactRoot,
    sourceRoot,
    destinationRoot: producerRoot,
    repository: 'OpenCoven/chat',
    revision: identity.revision,
    environment,
    label: 'Chat evidence producer',
  });
  assertCleanPhase1Checkout(producerRoot, 'Chat evidence producer checkout');
  const cloned = readPhase1CheckoutIdentity(producerRoot, 'Chat evidence producer checkout');
  if (cloned.revision !== identity.revision || cloned.tree !== identity.tree) {
    throw new Error('Chat evidence producer checkout identity changed during cloning.');
  }
  return { producerRoot, producerIdentity: cloned };
}

export function validateSchemaV2AuthorityCheckouts({
  lock,
  harnessRoot,
  producerRoot,
  producerIdentity,
}) {
  assertPhase1ProducerAuthority(lock, harnessRoot);
  assertCleanPhase1Checkout(producerRoot, 'Chat evidence producer checkout');
  const harness = readPhase1CheckoutIdentity(harnessRoot, 'Historical Chat harness checkout');
  const producer = readPhase1CheckoutIdentity(producerRoot, 'Chat evidence producer checkout');
  if (
    producerIdentity === null ||
    typeof producerIdentity !== 'object' ||
    !/^[0-9a-f]{40}$/u.test(producerIdentity.revision ?? '') ||
    !/^[0-9a-f]{40}$/u.test(producerIdentity.tree ?? '') ||
    producer.revision !== producerIdentity.revision ||
    producer.tree !== producerIdentity.tree
  ) {
    throw new Error('Chat evidence producer checkout identity changed after cloning.');
  }
  if (
    realpathSync(harnessRoot) === realpathSync(producerRoot) ||
    harness.revision !== lock.harnessAuthority.revision ||
    harness.tree !== lock.harnessAuthority.tree ||
    producer.revision === harness.revision ||
    producer.tree === harness.tree
  ) {
    throw new Error('Schema-v2 producer and historical harness authorities are not distinct.');
  }
  return Object.freeze({
    harness: Object.freeze(harness),
    producer: Object.freeze(producer),
  });
}

async function createExactCheckouts(artifactRoot, options, lock, environment) {
  const checkoutsRoot = resolve(artifactRoot.rootPath, 'checkouts');
  mkdirSync(checkoutsRoot, { mode: 0o700 });
  const roots = {
    chatRoot: resolve(checkoutsRoot, 'chat'),
    sdkRoot: resolve(checkoutsRoot, 'sdk'),
    caveRoot: resolve(checkoutsRoot, 'cave'),
    covenRoot: resolve(checkoutsRoot, 'coven'),
  };
  await runSchemaV2StageAsync('phase1.stage.checkouts.chat.failed', () =>
    cloneExactCheckout({
      artifactRoot,
      sourceRoot: options.chatSourceRoot,
      destinationRoot: roots.chatRoot,
      repository: lock.chat.repository,
      revision: lock.chat.revision,
      environment,
      label: 'Chat',
    }),
  );
  await runSchemaV2StageAsync('phase1.stage.checkouts.sdk.failed', () =>
    cloneExactCheckout({
      artifactRoot,
      sourceRoot: options.sdkSourceRoot,
      destinationRoot: roots.sdkRoot,
      repository: lock.sdk.repository,
      revision: lock.sdk.revision,
      environment,
      label: 'SDK',
    }),
  );
  await runSchemaV2StageAsync('phase1.stage.checkouts.cave.failed', () =>
    cloneExactCheckout({
      artifactRoot,
      sourceRoot: options.caveSourceRoot,
      destinationRoot: roots.caveRoot,
      repository: lock.cave.repository,
      revision: lock.cave.revision,
      environment,
      label: 'Cave',
    }),
  );
  await runSchemaV2StageAsync('phase1.stage.checkouts.coven.failed', () =>
    cloneExactCheckout({
      artifactRoot,
      sourceRoot: options.covenSourceRoot,
      destinationRoot: roots.covenRoot,
      repository: lock.coven.repository,
      revision: lock.coven.revision,
      environment,
      label: 'Coven',
    }),
  );
  runSchemaV2PreflightStage('phase1.stage.checkouts.integrity.failed', () => {
    assertCleanPhase1Checkouts(roots);
    assertPhase1CheckoutHeads(lock, roots);
  });
  if (options.platform !== undefined) {
    roots.validatorRoot = resolve(checkoutsRoot, 'validator');
    roots.validatorIdentity = await runSchemaV2StageAsync(
      'phase1.stage.checkouts.validator.failed',
      async () => {
        await cloneExactCheckout({
          artifactRoot,
          sourceRoot: options.sdkValidatorSourceRoot,
          destinationRoot: roots.validatorRoot,
          repository: 'OpenCoven/sdk',
          revision: options.validatorRevision,
          environment,
          label: 'SDK validator',
        });
        assertCleanPhase1Checkout(roots.validatorRoot, 'SDK validator checkout');
        const validatorIdentity = readPhase1CheckoutIdentity(
          roots.validatorRoot,
          'SDK validator checkout',
        );
        if (validatorIdentity.revision !== options.validatorRevision) {
          throw new Error('SDK validator checkout does not match the selected revision.');
        }
        return validatorIdentity;
      },
    );
    Object.assign(
      roots,
      await runSchemaV2StageAsync('phase1.stage.checkouts.producer.failed', () =>
        cloneProducerCheckout(artifactRoot, options.chatSourceRoot, environment),
      ),
    );
  }
  return roots;
}

async function installPnpm(artifactRoot, rootPath, environment, label) {
  await runCommand(
    artifactRoot,
    `${label} dependency install`,
    'pnpm',
    ['install', '--frozen-lockfile', `--config.store-dir=${environment.PNPM_STORE_DIR}`],
    { cwd: rootPath, env: environment },
  );
}

async function packageLockedArtifacts(
  artifactRoot,
  roots,
  environment,
  { schemaV2 = false, onStage = () => {} } = {},
) {
  let packedConsumerObservations;
  if (schemaV2) {
    onStage('phase1.packaging.frozen-consumer.failed');
    const verifierPath = resolve(artifactRoot.rootPath, 'verify-frozen-consumer.mjs');
    const verifierResultPath = resolve(artifactRoot.rootPath, 'verify-frozen-consumer-result.json');
    const verifierFailurePath = resolve(
      artifactRoot.rootPath,
      'verify-frozen-consumer-failure.json',
    );
    writeFileSync(
      verifierPath,
      [
        `import { writeFileSync } from 'node:fs';`,
        `import { FROZEN_PACKED_CONSUMER_STAGES, verifyFrozenPackedConsumer } from ${JSON.stringify(
          pathToFileURL(resolve(projectRoot, 'scripts', 'contract-canary.mjs')).href,
        )};`,
        `let activeStage = FROZEN_PACKED_CONSUMER_STAGES[0];`,
        `try {`,
        `  const result = verifyFrozenPackedConsumer({`,
        `    ...${JSON.stringify({
          chatRoot: roots.producerRoot,
          sdkRoot: roots.sdkRoot,
          caveRoot: roots.caveRoot,
        })},`,
        `    onStage(stage) {`,
        `      if (!FROZEN_PACKED_CONSUMER_STAGES.includes(stage)) {`,
        `        throw new Error('Frozen packed consumer reported an unknown stage.');`,
        `      }`,
        `      activeStage = stage;`,
        `    },`,
        `  });`,
        `  writeFileSync(${JSON.stringify(verifierResultPath)}, JSON.stringify(result));`,
        `} catch (error) {`,
        `  writeFileSync(${JSON.stringify(
          verifierFailurePath,
        )}, JSON.stringify({ stage: activeStage }));`,
        `  throw error;`,
        `}`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    try {
      await runCommand(
        artifactRoot,
        'Frozen packed SDK consumer verification',
        process.execPath,
        [verifierPath],
        {
          cwd: projectRoot,
          env: environment,
          timeoutMs: commandTimeoutMs,
        },
      );
    } catch (cause) {
      let failure;
      try {
        failure = JSON.parse(readFileSync(verifierFailurePath, 'utf8'));
      } catch {
        throw cause;
      }
      if (
        failure === null ||
        typeof failure !== 'object' ||
        Array.isArray(failure) ||
        Object.keys(failure).length !== 1 ||
        !FROZEN_PACKED_CONSUMER_STAGES.includes(failure.stage)
      ) {
        throw cause;
      }
      throw new Error(`phase1.packaging.frozen-consumer.${failure.stage}.failed`, { cause });
    }
    packedConsumerObservations = JSON.parse(
      readFileSync(verifierResultPath, 'utf8'),
    ).observedAssertions;
  }
  onStage('phase1.packaging.cave-install.failed');
  await installPnpm(artifactRoot, roots.caveRoot, environment, 'Cave');
  onStage('phase1.packaging.cave-build.failed');
  await retryCaveBuildOnceOnFontFetch(() =>
    runCommand(artifactRoot, 'Cave conformance package', 'pnpm', ['build'], {
      cwd: roots.caveRoot,
      env: schemaV2CaveBuildEnvironment(environment),
    }),
  );

  onStage('phase1.packaging.chat-install.failed');
  await installPnpm(artifactRoot, roots.chatRoot, environment, 'Chat');
  onStage('phase1.packaging.chat-web-build.failed');
  await runCommand(artifactRoot, 'Chat web package', 'pnpm', ['build'], {
    cwd: roots.chatRoot,
    env: environment,
  });

  const packageNames = {
    core: 'sdk-core-0.0.1.tgz',
    cave: 'cave-client-0.0.1.tgz',
    coven: 'coven-client-0.0.1.tgz',
    sdk: 'sdk-0.0.1.tgz',
  };
  const frozenTarballs = Object.fromEntries(
    Object.entries(packageNames).map(([key, name]) => [
      key,
      resolve(roots.chatRoot, 'vendor', 'opencoven-sdk', name),
    ]),
  );
  if (!schemaV2) {
    await installPnpm(artifactRoot, roots.sdkRoot, environment, 'SDK');
    const sdkTarballsRoot = resolve(artifactRoot.rootPath, 'packages', 'sdk');
    mkdirSync(sdkTarballsRoot, { recursive: true, mode: 0o700 });
    const sdkPackResult = resolve(artifactRoot.rootPath, 'sdk-pack-result.json');
    const sdkPackWrapper = resolve(artifactRoot.rootPath, 'pack-sdk.mjs');
    writeFileSync(
      sdkPackWrapper,
      [
        `import { writeFileSync } from 'node:fs';`,
        `import { packPublicPackages } from ${JSON.stringify(
          pathToFileURL(resolve(roots.sdkRoot, 'scripts', 'package-artifacts.mjs')).href,
        )};`,
        `const tarballs = packPublicPackages({ root: ${JSON.stringify(
          roots.sdkRoot,
        )}, destinationRoot: ${JSON.stringify(sdkTarballsRoot)}, build: true });`,
        `writeFileSync(${JSON.stringify(sdkPackResult)}, JSON.stringify(tarballs));`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    await runCommand(artifactRoot, 'SDK package build', process.execPath, [sdkPackWrapper], {
      cwd: roots.sdkRoot,
      env: environment,
    });
    const packedTarballs = JSON.parse(readFileSync(sdkPackResult, 'utf8'));
    const compareWrapper = resolve(artifactRoot.rootPath, 'compare-sdk.mjs');
    writeFileSync(
      compareWrapper,
      [
        `import { assertPackedPackageContentsMatch } from ${JSON.stringify(
          pathToFileURL(resolve(roots.chatRoot, 'scripts', 'contract-canary.mjs')).href,
        )};`,
        `assertPackedPackageContentsMatch(${JSON.stringify(
          packedTarballs,
        )}, ${JSON.stringify(frozenTarballs)}, ${JSON.stringify(
          resolve(artifactRoot.rootPath, 'sdk-compare'),
        )});`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    await runCommand(
      artifactRoot,
      'SDK packed artifact comparison',
      process.execPath,
      [compareWrapper],
      {
        cwd: roots.chatRoot,
        env: environment,
      },
    );
  }

  const nativeBuildEnvironment = schemaV2
    ? schemaV2NativeBuildEnvironment(environment)
    : environment;
  onStage('phase1.packaging.chat-native-build.failed');
  const chatTarget = resolve(artifactRoot.rootPath, 'build', 'chat-target');
  mkdirSync(chatTarget, { recursive: true, mode: 0o700 });
  await runCommand(
    artifactRoot,
    'Chat native RPC package',
    'cargo',
    [
      'build',
      '--locked',
      '--manifest-path',
      resolve(schemaV2 ? roots.producerRoot : roots.chatRoot, 'src-tauri', 'Cargo.toml'),
      '--features',
      'phase1-conformance',
      '--bin',
      'phase1-native-rpc',
    ],
    {
      cwd: schemaV2 ? roots.producerRoot : roots.chatRoot,
      env: { ...nativeBuildEnvironment, CARGO_TARGET_DIR: chatTarget },
      timeoutMs: cargoBuildTimeoutMs,
    },
  );
  const executableSuffix = process.platform === 'win32' ? '.exe' : '';
  const nativeBinRoot = resolve(artifactRoot.rootPath, 'bin');
  mkdirSync(nativeBinRoot, { recursive: true, mode: 0o700 });
  const nativeRpcPath = resolve(nativeBinRoot, `phase1-native-rpc${executableSuffix}`);
  const builtNativeRpcPath = resolve(chatTarget, 'debug', `phase1-native-rpc${executableSuffix}`);
  const nativeRpcStats = lstatSync(builtNativeRpcPath);
  if (nativeRpcStats.isSymbolicLink() || !nativeRpcStats.isFile()) {
    throw new Error('Chat native RPC package is not a regular file.');
  }
  renameSync(builtNativeRpcPath, nativeRpcPath);
  rmSync(chatTarget, { recursive: true });

  onStage('phase1.packaging.coven-build.failed');
  const covenTarget = resolve(artifactRoot.rootPath, 'build', 'coven-target');
  mkdirSync(covenTarget, { recursive: true, mode: 0o700 });
  await runCommand(
    artifactRoot,
    'Coven CLI package',
    'cargo',
    ['build', '--locked', '--package', 'coven-cli', '--bin', 'coven'],
    {
      cwd: roots.covenRoot,
      env: { ...nativeBuildEnvironment, CARGO_TARGET_DIR: covenTarget },
      timeoutMs: cargoBuildTimeoutMs,
    },
  );

  const covenBinaryPath = resolve(nativeBinRoot, `coven${executableSuffix}`);
  const builtCovenBinaryPath = resolve(covenTarget, 'debug', `coven${executableSuffix}`);
  const covenBinaryStats = lstatSync(builtCovenBinaryPath);
  if (covenBinaryStats.isSymbolicLink() || !covenBinaryStats.isFile()) {
    throw new Error('Coven CLI package is not a regular file.');
  }
  renameSync(builtCovenBinaryPath, covenBinaryPath);
  rmSync(covenTarget, { recursive: true });

  onStage('phase1.packaging.outputs.failed');
  for (const [label, path] of [
    ['Chat native RPC', nativeRpcPath],
    ['Coven CLI', covenBinaryPath],
  ]) {
    const stats = lstatSync(path);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error(`${label} package is not a regular file.`);
    }
  }

  return {
    nativeRpcPath,
    covenBinaryPath,
    packedConsumerObservations,
    artifactDigests: {
      'chat-web-bundle': sha256Tree(resolve(roots.chatRoot, 'dist')),
      'chat-native-rpc': sha256File(nativeRpcPath),
      'sdk-core': sha256File(frozenTarballs.core),
      'sdk-cave': sha256File(frozenTarballs.cave),
      'sdk-coven': sha256File(frozenTarballs.coven),
      'sdk-root': sha256File(frozenTarballs.sdk),
      'cave-server': sha256File(resolve(roots.caveRoot, 'server.mjs')),
      'coven-cli': sha256File(covenBinaryPath),
    },
  };
}

export function readCaveAuthorityRecord(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error('phase1.cave-authority.record.read', { cause: error });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error('phase1.cave-authority.record.invalid', { cause: error });
  }
}

async function runCaveAuthorityMatrix(artifactRoot, caveRoot, environment) {
  const caveRecordPath = resolve(artifactRoot.rootPath, 'cave-authority-record.json');
  const result = await runCommand(
    artifactRoot,
    'Cave real-authority conformance',
    process.execPath,
    [
      resolve(caveRoot, 'scripts', 'client-v1-conformance.mjs'),
      '--out',
      caveRecordPath,
      '--include-ttl',
      '--include-authority-takeover',
    ],
    {
      cwd: caveRoot,
      env: caveAuthorityEnvironment(environment),
      timeoutMs: caveConformanceTimeoutMs,
    },
  );
  const caveRecord = readCaveAuthorityRecord(caveRecordPath);
  let assertions;
  try {
    assertions = parseCaveConformanceOutput(result.stdout);
  } catch (error) {
    throw new Error('phase1.cave-authority.output.invalid', { cause: error });
  }
  return {
    assertions,
    caveRecord,
  };
}

function requestJson(origin, { method = 'GET', path, headers = {}, body }) {
  return new Promise((resolveRequest, rejectRequest) => {
    const endpoint = new URL(path, origin);
    const request = httpRequest(
      {
        hostname: endpoint.hostname,
        port: endpoint.port,
        method,
        path: `${endpoint.pathname}${endpoint.search}`,
        headers: {
          ...headers,
          ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }),
        },
      },
      (response) => {
        const chunks = [];
        let total = 0;
        response.on('data', (chunk) => {
          total += chunk.length;
          if (total > 4 * 1024 * 1024) {
            response.destroy(new Error('response-size-limit'));
            return;
          }
          chunks.push(chunk);
        });
        response.once('error', rejectRequest);
        response.once('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            rejectRequest(new Error('invalid-json-response'));
            return;
          }
          resolveRequest({
            status: response.statusCode ?? 0,
            headers: response.headers,
            json,
          });
        });
      },
    );
    request.once('error', rejectRequest);
    request.setTimeout(rpcTimeoutMs, () => request.destroy(new Error('request-timeout')));
    if (body !== undefined) {
      request.write(body);
    }
    request.end();
  });
}

async function reserveLoopbackPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = address.port;
  await new Promise((resolveClose, rejectClose) =>
    server.close((error) => (error ? rejectClose(error) : resolveClose())),
  );
  return port;
}

function drainBoundedChildOutput(artifactRoot, child) {
  const state = {
    terminationReason: undefined,
    terminationError: undefined,
    terminationPromise: undefined,
  };
  const terminate = (reason) => {
    state.terminationReason ??= reason;
    state.terminationPromise ??= artifactRoot.terminateChild(child).catch((error) => {
      state.terminationError = error;
    });
  };
  for (const stream of [child.stdout, child.stderr]) {
    let bytes = 0;
    stream.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > commandOutputLimit) {
        terminate('output-limit');
      }
    });
  }
  return state;
}

async function startCompatibilityCave({ artifactRoot, roots, environment, preset }) {
  const compatibilityRoot = resolve(artifactRoot.rootPath, `compatibility-${preset}`);
  const covenHome = resolve(compatibilityRoot, 'coven');
  const caveHome = resolve(covenHome, 'cave');
  mkdirSync(caveHome, { recursive: true, mode: 0o700 });
  const port = await reserveLoopbackPort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [resolve(roots.caveRoot, 'server.mjs')], {
    cwd: roots.caveRoot,
    env: {
      ...environment,
      COVEN_HOME: covenHome,
      COVEN_CAVE_HOME: caveHome,
      COVEN_CAVE_PORT: String(port),
      COVEN_CAVE_CLIENT_V1_AUTHORITY_MODE: 'off',
      COVEN_CAVE_CLIENT_V1_COMPATIBILITY_PRESET: preset,
      COVEN_CAVE_HEAP_MONITOR: '0',
      NODE_ENV: 'production',
    },
    detached: ownedProcessGroupsSupported,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    artifactRoot.trackChild(child, { processGroup: ownedProcessGroupsSupported });
  } catch (error) {
    killUntrackedOwnedChild(child);
    throw error;
  }
  const outputState = drainBoundedChildOutput(artifactRoot, child);
  await once(child, 'spawn');

  const deadline = Date.now() + rpcTimeoutMs;
  while (Date.now() < deadline) {
    if (outputState.terminationError !== undefined) {
      throw outputState.terminationError;
    }
    if (outputState.terminationReason !== undefined) {
      await outputState.terminationPromise;
      throw new Error(`${preset} compatibility Cave exceeded its output limit`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${preset} compatibility Cave exited before readiness`);
    }
    try {
      const response = await requestJson(origin, {
        path: '/api/client/v1/health',
      });
      if (response.status >= 200 && response.status < 300) {
        return origin;
      }
    } catch {
      // The packaged Cave may not have bound its loopback port yet.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`${preset} compatibility Cave did not become ready`);
}

async function runPackedSdkCompatibilityCheck({
  artifactRoot,
  roots,
  environment,
  origin,
  preset,
}) {
  const caveClientEntry = resolve(
    roots.chatRoot,
    'node_modules',
    '@opencoven',
    'cave-client',
    'dist',
    'index.js',
  );
  const wrapperPath = resolve(artifactRoot.rootPath, `compatibility-sdk-${preset}.mjs`);
  writeFileSync(
    wrapperPath,
    [
      `import { CaveClient } from ${JSON.stringify(pathToFileURL(caveClientEntry).href)};`,
      `const origin = ${JSON.stringify(origin)};`,
      `const client = new CaveClient({`,
      `  transport: {`,
      `    async health() {`,
      `      const response = await fetch(new URL('/api/client/v1/health', origin), {`,
      `        cache: 'no-store',`,
      `        credentials: 'omit',`,
      `        redirect: 'error',`,
      `      });`,
      `      if (!response.ok) throw new Error('compatibility health request failed');`,
      `      return response.json();`,
      `    },`,
      `  },`,
      `});`,
      `const failure = await client.health().then(() => undefined, (error) => error);`,
      `const code = failure && typeof failure === 'object'`,
      `  ? Object.getOwnPropertyDescriptor(failure, 'code')?.value`,
      `  : undefined;`,
      `if (code !== 'incompatible_version') {`,
      `  throw new Error(${JSON.stringify(
        `${preset} preset did not produce incompatible_version`,
      )});`,
      `}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  await runCommand(
    artifactRoot,
    `Cave ${preset} packed SDK compatibility`,
    process.execPath,
    [wrapperPath],
    {
      cwd: roots.chatRoot,
      env: environment,
    },
  );
}

async function runCompatibilityScenarios({ artifactRoot, roots, environment, results }) {
  try {
    for (const preset of ['api-major', 'minimum-client']) {
      const origin = await startCompatibilityCave({
        artifactRoot,
        roots,
        environment,
        preset,
      });
      await runPackedSdkCompatibilityCheck({
        artifactRoot,
        roots,
        environment,
        origin,
        preset,
      });
    }
    addAssertion(
      results,
      'phase1.compat.api-major-min-client',
      'passed',
      'phase1.assertion.passed',
    );
  } catch {
    addAssertion(
      results,
      'phase1.compat.api-major-min-client',
      'failed',
      'phase1.assertion.failed',
    );
  }
}

function startFixtureDaemon(roster) {
  const server = createServer((request, response) => {
    if (request.url === '/api/v1/familiars') {
      const body = JSON.stringify(roster);
      response.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      });
      response.end(body);
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{"error":"not_found"}');
  });
  return new Promise((resolveServer, rejectServer) => {
    server.once('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolveServer({
        url: `http://127.0.0.1:${address.port}`,
        async close() {
          await new Promise((resolveClose, rejectClose) =>
            server.close((error) => (error ? rejectClose(error) : resolveClose())),
          );
        },
      });
    });
  });
}

function writeNativeFixture(caveHome, covenHome, daemonUrl) {
  mkdirSync(caveHome, { recursive: true, mode: 0o700 });
  mkdirSync(covenHome, { recursive: true, mode: 0o700 });
  writeFileSync(
    resolve(caveHome, 'config.json'),
    `${JSON.stringify({
      version: 1,
      multiHost: { mode: 'hub', hubUrl: daemonUrl, executorUrls: [] },
    })}\n`,
    { mode: 0o600 },
  );
  writeFileSync(
    resolve(caveHome, 'projects.json'),
    `${JSON.stringify({
      version: 1,
      projects: [
        {
          id: 'project-01',
          name: 'Fixture 01',
          root: '/phase1/project-01',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-02-01T00:00:00.000Z',
        },
        {
          id: 'project-02',
          name: 'Fixture 02',
          root: '/phase1/project-02',
          createdAt: '2026-01-02T00:00:00.000Z',
          updatedAt: '2026-02-02T00:00:00.000Z',
        },
        {
          id: 'project-03',
          name: 'Fixture 03',
          root: '/phase1/project-03',
          createdAt: '2026-01-03T00:00:00.000Z',
          updatedAt: '2026-02-03T00:00:00.000Z',
        },
      ],
    })}\n`,
    { mode: 0o600 },
  );
  const conversations = resolve(caveHome, 'conversations');
  mkdirSync(conversations, { mode: 0o700 });
  for (const conversation of [
    {
      sessionId: 'conversation-01',
      familiarId: 'archivist',
      createdAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
      turns: [
        {
          id: 'c1-root',
          parentId: null,
          role: 'user',
          text: 'synthetic prompt',
          createdAt: '2026-03-01T00:00:00.000Z',
        },
      ],
      activeLeafId: 'c1-root',
    },
    {
      sessionId: 'branched',
      familiarId: 'archivist',
      createdAt: '2026-03-02T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      turns: [
        {
          id: 'b-root',
          parentId: null,
          role: 'user',
          text: 'synthetic root',
          createdAt: '2026-03-02T00:00:00.000Z',
        },
        {
          id: 'b-active',
          parentId: 'b-root',
          role: 'assistant',
          text: 'synthetic active',
          createdAt: '2026-03-02T00:01:00.000Z',
        },
        {
          id: 'b-other',
          parentId: 'b-root',
          role: 'assistant',
          text: 'synthetic alternate',
          createdAt: '2026-03-02T00:02:00.000Z',
        },
        {
          id: 'b-active-tail',
          parentId: 'b-active',
          role: 'user',
          text: 'synthetic active continuation',
          createdAt: '2026-03-02T00:03:00.000Z',
        },
      ],
      activeLeafId: 'b-active-tail',
    },
  ]) {
    writeFileSync(
      resolve(conversations, `${conversation.sessionId}.json`),
      `${JSON.stringify(conversation)}\n`,
      { mode: 0o600 },
    );
  }
}

export async function triggerAndWaitForChildClose(
  child,
  trigger,
  timeoutMs = rpcTimeoutMs,
  acceptedExitCode = 0,
) {
  const closed = once(child, 'close');
  await trigger();
  let timer;
  try {
    const [code, signal] = await Promise.race([
      closed,
      new Promise((_, rejectTimeout) => {
        timer = setTimeout(() => rejectTimeout(new Error('child shutdown timed out')), timeoutMs);
      }),
    ]);
    assertSuccessfulChildExit(code, signal, acceptedExitCode);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

// On Windows, `coven daemon stop` verifies the daemon's identity and then ends
// it with TerminateProcess(handle, 1) (coven-client transport/windows.rs at the
// frozen Coven revision), so a daemon stopped that way always exits with 1. On
// Unix the same command performs an authenticated graceful shutdown and the
// daemon exits with 0. Requiring 0 everywhere failed the Coven same-user
// identity assertion on every Windows run at its `result` stage
// (OpenCoven/chat#219). The code is accepted only as the result of that
// command having succeeded, and no other nonzero code is.
export const covenVerifiedStopExitCode = process.platform === 'win32' ? 1 : 0;

function assertSuccessfulChildExit(code, signal, acceptedExitCode = 0) {
  if (code !== acceptedExitCode || signal !== null) {
    throw new Error(
      signal === null
        ? `child shutdown failed with exit code ${code}`
        : `child shutdown failed with signal ${signal}`,
    );
  }
}

function createCavePublicationObservation(requestId) {
  const limit = 8 * 1024;
  const maximumLineBytes = 256;
  let observedBytes = 0;
  let pending = Buffer.alloc(0);
  let lineOverflow = false;
  let lineWithinLimit = true;
  let accepted;
  let completed;
  const checkpoint = `[chat] native launch stderr checkpoint: ${createHash('sha256').update(requestId).digest('hex')}`;
  const result = () => {
    if (completed === undefined) return undefined;
    if (completed === 'drain-timeout' || completed === 'drain-unavailable') return completed;
    return accepted ?? (observedBytes > limit ? 'output-limit' : completed);
  };
  const appendPending = (bytes) => {
    if (bytes.length === 0) return;
    if (pending.length + bytes.length <= maximumLineBytes) {
      pending = Buffer.concat([pending, bytes]);
      return;
    }
    lineOverflow = true;
    if (bytes.length >= maximumLineBytes) {
      pending = bytes.subarray(bytes.length - maximumLineBytes);
      return;
    }
    pending = Buffer.concat([
      pending.subarray(pending.length - (maximumLineBytes - bytes.length)),
      bytes,
    ]);
  };
  return {
    observe(chunk) {
      if (completed !== undefined) return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      let remaining = Math.max(0, limit - observedBytes);
      let offset = 0;
      while (offset < bytes.length) {
        const newline = bytes.indexOf(10, offset);
        if (newline === -1) {
          const trailing = bytes.subarray(offset);
          appendPending(trailing);
          if (trailing.length > remaining) lineWithinLimit = false;
          observedBytes = Math.min(limit + 1, observedBytes + trailing.length);
          break;
        }
        const lineBytes = bytes.subarray(offset, newline);
        appendPending(lineBytes);
        if (lineBytes.length > remaining) lineWithinLimit = false;
        observedBytes = Math.min(limit + 1, observedBytes + lineBytes.length);
        remaining = Math.max(0, limit - observedBytes);
        if (remaining === 0) {
          lineWithinLimit = false;
        } else {
          observedBytes = Math.min(limit + 1, observedBytes + 1);
          remaining -= 1;
        }
        const line = pending.toString('utf8').replace(/\r$/u, '');
        pending = Buffer.alloc(0);
        // A checkpoint can follow an unterminated private line; it must not turn
        // that prefix into a complete publisher refusal.
        if (line.endsWith(checkpoint)) {
          completed = 'not-observed';
          lineOverflow = false;
          lineWithinLimit = true;
          return bytes.subarray(newline + 1);
        }
        if (!lineOverflow && lineWithinLimit && accepted === undefined) {
          const match = /^\[cave\] client-v1 discovery publication refused: ([a-z-]+)$/u.exec(line);
          if (match !== null && cavePublisherCodes.has(match[1])) {
            accepted = match[1];
          }
        }
        lineOverflow = false;
        lineWithinLimit = true;
        offset = newline + 1;
      }
      return Buffer.alloc(0);
    },
    finish(reason) {
      if (completed === undefined) completed = reason;
      pending = Buffer.alloc(0);
      lineOverflow = false;
      lineWithinLimit = true;
    },
    result,
    closed() {
      return completed !== undefined;
    },
  };
}

export class NativeRpcClient {
  constructor(
    child,
    {
      shutdownTimeoutMs = rpcTimeoutMs,
      requestTimeoutMs = rpcTimeoutMs,
      caveLaunchTimeoutMs = caveLaunchRpcTimeoutMs,
    } = {},
  ) {
    this.child = child;
    this.shutdownTimeoutMs = shutdownTimeoutMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.caveLaunchTimeoutMs = caveLaunchTimeoutMs;
    this.closed = child.exitCode != null || child.signalCode != null;
    this.pending = new Map();
    this.launchPublications = [];
    this.launchPublicationFailure = undefined;
    this.commandCounts = new Map();
    this.secretFreeResponses = true;
    this.sequence = 0;
    this.buffer = '';
    this.stderrCompletion = child.stderr
      ? child.stderr.readableEnded
        ? 'not-observed'
        : child.stderr.destroyed
          ? 'drain-unavailable'
          : undefined
      : 'drain-unavailable';
    // Drain all stderr, retaining only bounded, complete publisher refusal categories.
    child.stderr?.on('data', (chunk) => {
      let remaining = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      while (remaining.length > 0 && this.launchPublications.length > 0) {
        const current = this.launchPublications[0];
        remaining = current.publication.observe(remaining);
        const pending = this.pending.get(current.id);
        if (pending !== undefined) this.resolveResponse(current.id, pending);
        if (!current.publication.closed()) break;
        this.launchPublications.shift();
        clearTimeout(current.checkpointTimer);
      }
    });
    const finishStderr = (reason) => {
      this.stderrCompletion = reason;
      for (const current of this.launchPublications) {
        clearTimeout(current.checkpointTimer);
        current.publication.finish(reason);
      }
      this.launchPublications = [];
      for (const [id, pending] of this.pending) {
        pending.publication?.finish(reason);
        this.resolveResponse(id, pending);
      }
    };
    child.stderr?.once('end', () => finishStderr('not-observed'));
    child.stderr?.once('close', () => {
      if (this.stderrCompletion === undefined) finishStderr('drain-unavailable');
    });
    child.stdin?.on?.('error', () => this.failInput());
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      while (true) {
        const newline = this.buffer.indexOf('\n');
        if (newline === -1) {
          break;
        }
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        let response;
        try {
          response = JSON.parse(line);
        } catch {
          continue;
        }
        if (/"(?:bearer|pairingSecret|pairing_secret|pairing-secret)"\s*:/iu.test(line)) {
          this.secretFreeResponses = false;
        }
        const pending = this.pending.get(response.id);
        if (pending !== undefined && pending.response === undefined) {
          pending.response = response;
          this.resolveResponse(response.id, pending);
        }
      }
    });
    child.once('close', () => {
      this.closed = true;
      for (const [id, pending] of this.pending) {
        if (pending.response !== undefined) {
          pending.publication?.finish(this.stderrCompletion ?? 'drain-unavailable');
          this.resolveResponse(id, pending);
          continue;
        }
        clearTimeout(pending.timer);
        pending.reject(nativeRpcFailure('native RPC closed before responding', 'transport-closed'));
      }
      this.pending.clear();
      for (const current of this.launchPublications) {
        clearTimeout(current.checkpointTimer);
      }
      this.launchPublications = [];
    });
  }

  failInput() {
    if (this.closed) return;
    this.closed = true;
    this.poisonLaunchPublications('drain-unavailable');
    for (const [id, pending] of [...this.pending]) {
      if (!this.pending.has(id)) continue;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(nativeRpcFailure('native RPC input failed', 'input-failed'));
    }
  }

  poisonLaunchPublications(reason) {
    if (this.launchPublicationFailure !== undefined || this.stderrCompletion !== undefined) return;
    this.launchPublicationFailure = reason;
    const publications = this.launchPublications;
    this.launchPublications = [];
    for (const current of publications) {
      clearTimeout(current.checkpointTimer);
      current.publication.finish(reason);
      const pending = this.pending.get(current.id);
      if (pending !== undefined) this.resolveResponse(current.id, pending);
    }
  }

  resolveResponse(id, pending) {
    if (pending.response === undefined) return;
    if (pending.publication !== undefined) {
      if (
        pending.response.ok === false &&
        pending.response.error?.code === 'cave_launch_discovery_not_found'
      ) {
        const category = pending.publication.result();
        if (category === undefined) return;
        nativeLaunchPublicationResponses.set(pending.response, category);
      }
    }
    this.pending.delete(id);
    clearTimeout(pending.timer);
    pending.resolve(pending.response);
  }

  operation() {
    this.sequence += 1;
    return {
      attemptId: `op1-1787900000000-${this.sequence}-${String(this.sequence).padStart(32, '0')}`,
      timeoutMs: 5_000,
    };
  }

  request(command, args) {
    if (this.closed) {
      return Promise.reject(nativeRpcFailure('native RPC transport closed', 'transport-closed'));
    }
    this.commandCounts.set(command, (this.commandCounts.get(command) ?? 0) + 1);
    this.sequence += 1;
    const id = `request-${this.sequence}${command === 'cave_launch' ? `-${randomBytes(16).toString('hex')}` : ''}`;
    const request = { id, command, ...(args === undefined ? {} : { args }) };
    const timeoutMs = command === 'cave_launch' ? this.caveLaunchTimeoutMs : this.requestTimeoutMs;
    return new Promise((resolveRequest, rejectRequest) => {
      const publication =
        command === 'cave_launch' ? createCavePublicationObservation(id) : undefined;
      const unavailableReason = this.launchPublicationFailure ?? this.stderrCompletion;
      if (unavailableReason !== undefined) publication?.finish(unavailableReason);
      if (publication !== undefined && unavailableReason === undefined) {
        const entry = { id, publication, checkpointTimer: undefined };
        entry.checkpointTimer = setTimeout(
          () => this.poisonLaunchPublications('drain-timeout'),
          timeoutMs,
        );
        this.launchPublications.push(entry);
      }
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        if (pending.response !== undefined) {
          this.poisonLaunchPublications('drain-timeout');
          this.resolveResponse(id, pending);
          return;
        }
        if (publication !== undefined && !publication.closed()) {
          this.poisonLaunchPublications('drain-timeout');
        }
        this.pending.delete(id);
        rejectRequest(nativeRpcFailure(`native RPC timed out for ${command}`, 'timeout'));
      }, timeoutMs);
      const pending = { resolve: resolveRequest, reject: rejectRequest, timer, publication };
      this.pending.set(id, pending);
      try {
        this.child.stdin.write(`${JSON.stringify(request)}\n`, (error) => {
          if (error !== undefined && error !== null) this.failInput();
        });
      } catch {
        this.failInput();
      }
    });
  }

  commandCount(command) {
    return this.commandCounts.get(command) ?? 0;
  }

  responsesContainNoSecrets() {
    return this.secretFreeResponses;
  }

  async ok(command, args) {
    const response = await this.request(command, args);
    if (response.ok !== true) {
      const responseCode = response.error?.code;
      const diagnosticCode =
        command === 'app_installation_id' && typeof responseCode !== 'string'
          ? 'unknown'
          : (responseCode ?? 'unknown');
      const failure = new Error(`native RPC ${command} failed with ${diagnosticCode}`);
      if (command === 'app_installation_id') {
        nativeRpcFailureCategories.set(
          failure,
          nativeInstallationResponseCategories.get(response.error?.code) ?? 'response-rejected',
        );
      }
      if (command === 'cave_launch' && response.error?.code === 'cave_launch_discovery_not_found') {
        nativeLaunchPublicationFailures.set(
          failure,
          nativeLaunchPublicationResponses.get(response),
        );
      }
      throw failure;
    }
    return response.result;
  }

  async error(command, args, expectedCode) {
    const response = await this.request(command, args);
    if (response.ok !== false || response.error?.code !== expectedCode) {
      throw new Error(`native RPC ${command} did not return ${expectedCode}`);
    }
    return response.error;
  }

  async close() {
    if (this.child.exitCode != null || this.child.signalCode != null) {
      assertSuccessfulChildExit(this.child.exitCode, this.child.signalCode);
      return;
    }
    if (this.closed) {
      throw new Error('native RPC transport closed');
    }
    await triggerAndWaitForChildClose(
      this.child,
      () => this.ok('conformance_shutdown'),
      this.shutdownTimeoutMs,
    );
  }
}

export async function withFixtureDaemon(fixtureDaemon, action) {
  try {
    return await action();
  } finally {
    await fixtureDaemon.close();
  }
}

export async function withOwnedArtifactRoot(ownedRoot, action) {
  let result;
  let actionFailure;
  let actionFailed = false;
  try {
    result = await action();
  } catch (error) {
    actionFailure = error;
    actionFailed = true;
  }
  let cleanupFailure;
  let cleanupFailed = false;
  try {
    await ownedRoot.cleanup();
  } catch (error) {
    cleanupFailure = error;
    cleanupFailed = true;
  }
  if (actionFailed && cleanupFailed) {
    throw new AggregateError(
      [actionFailure, cleanupFailure],
      schemaV2FailureDiagnostic(actionFailure, 'Owned artifact action and cleanup both failed.'),
    );
  }
  if (actionFailed) {
    throw actionFailure;
  }
  if (cleanupFailed) {
    throw cleanupFailure;
  }
  return result;
}

async function startNativeRpc(artifactRoot, binaryPath, environment, cwd) {
  const child = spawn(binaryPath, [], {
    cwd,
    env: environment,
    detached: ownedProcessGroupsSupported,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  await once(child, 'spawn');
  artifactRoot.trackChild(child, { processGroup: ownedProcessGroupsSupported });
  return new NativeRpcClient(child);
}

async function runNativeMissingKeychainTrustScenario(
  artifactRoot,
  nativeRpcPath,
  environment,
  results,
) {
  const trustHome = resolve(artifactRoot.rootPath, 'native-missing-keychain-trust-home');
  mkdirSync(trustHome, { recursive: true, mode: 0o700 });
  const beforeEntries = readdirSync(trustHome);
  const canary = 'native-keychain-canary-must-not-escape';
  const child = spawn(nativeRpcPath, [], {
    cwd: artifactRoot.rootPath,
    env: {
      ...environment,
      HOME: trustHome,
      COVEN_HOME: resolve(trustHome, 'coven'),
      COVEN_CAVE_HOME: resolve(trustHome, 'coven', 'cave'),
      COVEN_CAVE_AUTH_TOKEN: canary,
      OPENCOVEN_PHASE1_CONFORMANCE_NATIVE_PROVIDER_PRESET: 'missing-keychain-trust',
      OPENCOVEN_PHASE1_CONFORMANCE_KEYRING_SERVICE: `ai.opencoven.chat.phase1.${randomBytes(16).toString('hex')}`,
    },
    detached: ownedProcessGroupsSupported,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  await once(child, 'spawn');
  artifactRoot.trackChild(child, { processGroup: ownedProcessGroupsSupported });
  const stdout = [];
  const stderr = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let terminationReason;
  let terminationPromise;
  let killError;
  let processError;
  let closed = false;
  const closePromise = new Promise((resolveClose) => {
    child.once('close', (code, signal) => {
      closed = true;
      resolveClose([code, signal]);
    });
  });
  const requestKill = (reason) => {
    terminationReason ??= reason;
    if (closed || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    terminationPromise ??= artifactRoot.terminateChild(child).catch((error) => {
      killError =
        error instanceof Error
          ? error
          : new Error(`native missing-keychain-trust child could not be killed (${reason})`);
    });
  };
  child.once('error', (error) => {
    processError = error;
    requestKill('process-error');
  });
  const capture = (target, bytes, chunk, stream) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const nextBytes = bytes + buffer.length;
    if (nextBytes > commandOutputLimit) {
      requestKill(`${stream}-limit`);
      return bytes;
    }
    target.push(buffer);
    return nextBytes;
  };
  child.stdout.on('data', (chunk) => {
    stdoutBytes = capture(stdout, stdoutBytes, chunk, 'stdout');
  });
  child.stderr.on('data', (chunk) => {
    stderrBytes = capture(stderr, stderrBytes, chunk, 'stderr');
  });
  child.stdin.end(
    `${JSON.stringify({ id: 'installation', command: 'app_installation_id' })}\n` +
      `${JSON.stringify({ id: 'shutdown', command: 'conformance_shutdown' })}\n`,
  );
  let timeoutHandle;
  const timeout = new Promise((resolveTimeout) => {
    timeoutHandle = setTimeout(() => {
      requestKill('timeout');
      resolveTimeout();
    }, rpcTimeoutMs);
  });
  const firstResult = await Promise.race([
    closePromise.then((result) => ({ closed: true, result })),
    timeout.then(() => ({ closed: false })),
  ]);
  let closeResult;
  if (firstResult.closed) {
    closeResult = firstResult.result;
  } else {
    let reapTimeoutHandle;
    const reapTimeout = new Promise((resolveReapTimeout) => {
      reapTimeoutHandle = setTimeout(resolveReapTimeout, rpcTimeoutMs, null);
    });
    closeResult = await Promise.race([closePromise, reapTimeout]);
    clearTimeout(reapTimeoutHandle);
  }
  clearTimeout(timeoutHandle);
  if (terminationPromise !== undefined) {
    await terminationPromise;
  }
  if (closeResult === null) {
    throw new Error('native missing-keychain-trust child could not be reaped');
  }
  const [code, signal] = closeResult;
  const stdoutText = Buffer.concat(stdout).toString('utf8');
  const stderrText = Buffer.concat(stderr).toString('utf8');
  const responses = stdoutText
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const unchanged = JSON.stringify(readdirSync(trustHome)) === JSON.stringify(beforeEntries);
  let responsesValid = true;
  try {
    assertNativeMissingKeychainResponses(responses);
  } catch {
    responsesValid = false;
  }
  if (
    terminationReason !== undefined ||
    killError !== undefined ||
    processError !== undefined ||
    code !== 0 ||
    signal !== null ||
    stderrText.includes(canary) ||
    stdoutText.includes(canary) ||
    !unchanged ||
    !responsesValid
  ) {
    throw new Error(
      `native missing-keychain-trust preset returned an unsafe result${
        terminationReason === undefined ? '' : ` (${terminationReason})`
      }`,
    );
  }

  addAssertion(
    results,
    'phase1.native.missing-keychain-trust',
    'passed',
    'phase1.assertion.passed',
  );
}

async function runNativeMissingCovenTrustScenario(artifactRoot, nativeRpcPath, environment) {
  const trustRoot = resolve(artifactRoot.rootPath, 'native-missing-coven-trust-home');
  mkdirSync(trustRoot, { recursive: true, mode: 0o700 });
  const rpc = await startNativeRpc(
    artifactRoot,
    nativeRpcPath,
    {
      ...environment,
      HOME: trustRoot,
      COVEN_HOME: '',
    },
    trustRoot,
  );
  try {
    await rpc.error('coven_health', { operation: rpc.operation() }, 'service_unavailable');
    return true;
  } finally {
    await rpc.close();
  }
}

async function waitForDiscovery(rpc) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const response = await rpc.request('cave_read_discovery', {
      operation: rpc.operation(),
    });
    if (response.ok === true) {
      return response.result;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error('native RPC did not discover the launched Cave');
}

async function adminMutation(origin, adminToken, method, path, body) {
  const response = await requestJson(origin, {
    method,
    path: `/api/client/v1${path}`,
    headers: {
      'x-coven-cave-token': adminToken,
      origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!(response.status >= 200 && response.status < 300)) {
    throw new Error(`Cave admin mutation failed with HTTP ${response.status}`);
  }
  return response.json;
}

async function pairNative(rpc, handle, origin, adminToken, installationId) {
  const created = await rpc.ok('cave_pairing_create', {
    handle,
    request: {
      appName: 'OpenCoven Chat',
      installationId,
      scopes: ['chat:read'],
    },
    operation: rpc.operation(),
  });
  const requestId = created.requestId;
  if (typeof requestId !== 'string' || /"(?:secret|bearer)"\s*:/iu.test(JSON.stringify(created))) {
    throw new Error('native pairing creation omitted its request ID');
  }
  const pending = await rpc.ok('cave_pairing_poll', {
    handle,
    requestId,
    operation: rpc.operation(),
  });
  if (pending.status !== 'pending') {
    throw new Error('native pairing did not begin pending');
  }
  await adminMutation(origin, adminToken, 'POST', `/admin/pairing-requests/${requestId}/decision`, {
    decision: 'approved',
  });
  const approved = await rpc.ok('cave_pairing_poll', {
    handle,
    requestId,
    operation: rpc.operation(),
  });
  if (approved.status !== 'approved') {
    throw new Error('native pairing was not approved');
  }
  const exchanged = await rpc.ok('cave_pairing_exchange', {
    handle,
    requestId,
    operation: rpc.operation(),
  });
  const credentialId = exchanged.credential?.id;
  if (typeof credentialId !== 'string' || JSON.stringify(exchanged).includes('bearer')) {
    throw new Error('native pairing exchange returned an unsafe result');
  }
  return {
    requestId,
    credentialId,
    pairingSecretNative: true,
    bearerNative: true,
  };
}

function collection(result, name) {
  const items = result?.data?.[name];
  if (!Array.isArray(items)) {
    throw new Error(`native canonical read omitted ${name}`);
  }
  return items;
}

function validateNativeCustodyProof(value, expectedBackend, label) {
  if (
    value?.backend !== expectedBackend ||
    value?.available !== true ||
    value?.empty !== true ||
    typeof value?.stateSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(value.stateSha256)
  ) {
    throw new Error(`${label} did not prove an empty available ${expectedBackend} backend`);
  }
  return value;
}

export async function runNativePreflight(rpc, expectedBackend, onStage) {
  onStage('native-preflight-custody-rpc');
  const proof = await rpc.ok('conformance_native_custody_state', { instanceIds: [] });
  onStage('native-preflight-custody-proof');
  const nativeStateBefore = validateNativeCustodyProof(
    proof,
    expectedBackend,
    'Native custody preflight',
  );
  onStage('native-preflight-installation-rpc');
  let installationId;
  try {
    installationId = await rpc.ok('app_installation_id');
  } catch (error) {
    const category =
      nativeRpcFailureCategories.get(error) ??
      (error instanceof TypeError
        ? 'unexpected-type-error'
        : error instanceof Error
          ? 'unexpected-error'
          : 'unexpected-value');
    onStage(`native-preflight-installation-${category}`);
    throw error;
  }
  onStage('native-preflight-installation-id');
  if (
    typeof installationId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(installationId)
  ) {
    throw new Error('native custody returned a non-canonical installation ID');
  }
  return { nativeStateBefore, installationId };
}

async function runNativeScenarios({
  artifactRoot,
  roots,
  nativeRpcPath,
  environment,
  results,
  platform,
  compatibilityPassed,
}) {
  const { isolatedHome, covenHome, caveHome } = nativeScenarioHomes(
    artifactRoot.rootPath,
    environment,
  );
  let activeNativeStage = 'fixture-daemon';
  let fixtureDaemon;
  try {
    fixtureDaemon = await startFixtureDaemon([
      {
        id: 'archivist',
        display_name: 'Archivist',
        role: 'Keeper',
        description: 'Synthetic roster entry.',
      },
    ]);
  } catch (error) {
    throw new Error(schemaV2NativeFailureDiagnostic(activeNativeStage, error), { cause: error });
  }
  let rpc;
  let handle;
  let credentialId;
  const nativeInstanceIds = new Set();
  const platformEnvironment =
    platform === undefined ? undefined : CANONICAL_PLATFORM_ENVIRONMENTS[platform];
  const nativeServiceOpaqueId =
    platformEnvironment === undefined ? undefined : randomBytes(16).toString('hex');
  let nativeStateBefore;
  let nativeStateAfter;
  const observations = {
    backend: platformEnvironment?.nativeCustody,
    compatibilityBeforePairing: compatibilityPassed === true,
    releaseDiscovery: false,
    compatibleHealth: false,
    pairingCreate: false,
    pairingPending: false,
    pairingExchange: false,
    pairingDenied: false,
    pairingSecretNative: false,
    bearerNative: false,
    bearerNeverCrossedBoundary: false,
    nativeStoreRoundtrip: false,
    restartCredentialReused: false,
    noAutomaticRepairing: false,
    staleStateRefused: false,
    reads: {
      familiars: false,
      projects: false,
      conversations: false,
      conversation: false,
      messages: false,
    },
    reconcileRequired: false,
    reconcileDidNotPair: false,
    revocationTransition: false,
    revokedReads: {
      familiars: false,
      projects: false,
      conversations: false,
      conversation: false,
      messages: false,
    },
    allRevokedReadsRefused: false,
    keychainUnavailable: false,
  };
  let scenarioFailure;
  try {
    activeNativeStage = 'fixture';
    writeNativeFixture(caveHome, covenHome, fixtureDaemon.url);
    const portServer = createServer();
    portServer.listen(0, '127.0.0.1');
    await once(portServer, 'listening');
    const port = portServer.address().port;
    await new Promise((resolveClose, rejectClose) =>
      portServer.close((error) => (error ? rejectClose(error) : resolveClose())),
    );
    const origin = `http://127.0.0.1:${port}`;
    const adminToken = `phase1-${randomUUID()}`;
    const rpcEnvironment = {
      ...environment,
      OPENCOVEN_PHASE1_CONFORMANCE_CLEANUP_HOME: isolatedHome,
      COVEN_HOME: covenHome,
      COVEN_CAVE_HOME: caveHome,
      COVEN_CAVE_PORT: String(port),
      COVEN_CAVE_AUTH_TOKEN: adminToken,
      COVEN_CAVE_CLIENT_V1_AUTHORITY_MODE: 'enforce',
      COVEN_CAVE_HEAP_MONITOR: '0',
      OPENCOVEN_PHASE1_CONFORMANCE_NODE_PATH: realpathSync(process.execPath),
      OPENCOVEN_PHASE1_CONFORMANCE_CAVE_SERVER_PATH: resolve(roots.caveRoot, 'server.mjs'),
      NODE_ENV: 'production',
      ...(platformEnvironment === undefined
        ? {}
        : {
            OPENCOVEN_PHASE1_CONFORMANCE_NATIVE_PROVIDER_PRESET: 'system-native',
            OPENCOVEN_PHASE1_CONFORMANCE_KEYRING_SERVICE: `ai.opencoven.chat.phase1.${nativeServiceOpaqueId}`,
          }),
    };
    activeNativeStage = 'rpc-start';
    rpc = await startNativeRpc(artifactRoot, nativeRpcPath, rpcEnvironment, roots.caveRoot);
    let installationId = 'phase1-installation-1';
    if (platformEnvironment !== undefined) {
      activeNativeStage = 'native-preflight';
      ({ nativeStateBefore, installationId } = await runNativePreflight(
        rpc,
        platformEnvironment.nativeCustody,
        (stage) => {
          activeNativeStage = stage;
        },
      ));
    }

    activeNativeStage = 'launch';
    let activeLaunchBoundary = 'initial-discovery';
    try {
      const initialDiscoveryOutcome = classifyInitialDiscoveryOutcome(
        await rpc.request('cave_read_discovery', { operation: rpc.operation() }),
      );
      const safetyCategory = await observeInitialDiscoverySafety(
        rpc,
        initialDiscoveryOutcome,
        process.platform,
      );
      if (safetyCategory !== null) {
        throw new Error(`native RPC initial unsafe follow-up probe ${safetyCategory}`);
      }
      if (initialDiscoveryOutcome !== null) {
        throw new Error(
          `native RPC cave_read_discovery initial outcome ${initialDiscoveryOutcome}`,
        );
      }
      activeLaunchBoundary = 'launch-rpc';
      await rpc.ok('cave_launch');
      activeLaunchBoundary = 'discovery';
      const discovery = await waitForDiscovery(rpc);
      handle = discovery.handle;
      activeLaunchBoundary = 'health';
      const health = await rpc.ok('cave_health', {
        handle,
        operation: rpc.operation(),
      });
      if (health.apiVersion !== '1.0' || health.data?.pairingRequired !== true) {
        throw new Error('launched Cave returned an invalid health envelope');
      }
      observations.releaseDiscovery = true;
      observations.compatibleHealth = true;
      if (typeof health.data.instanceId === 'string') {
        nativeInstanceIds.add(health.data.instanceId);
      }
      addAssertion(
        results,
        'phase1.missing-cave.validated-launch',
        'passed',
        'phase1.assertion.passed',
      );
    } catch (error) {
      scenarioFailure = retainSchemaV2NativeFailure(
        scenarioFailure,
        activeNativeStage,
        error,
        activeLaunchBoundary,
      );
      process.stderr.write(
        `phase1-conformance: phase1.missing-cave.validated-launch failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
      );
      addAssertion(
        results,
        'phase1.missing-cave.validated-launch',
        'failed',
        'phase1.assertion.failed',
      );
    }

    activeNativeStage = 'pairing';
    try {
      if (typeof handle !== 'string') {
        throw new Error('no native authority handle');
      }
      const paired = await pairNative(rpc, handle, origin, adminToken, installationId);
      credentialId = paired.credentialId;
      observations.pairingCreate = true;
      observations.pairingPending = true;
      observations.pairingExchange = true;
      observations.pairingSecretNative = paired.pairingSecretNative;
      observations.bearerNative = paired.bearerNative;
      observations.bearerNeverCrossedBoundary = rpc.responsesContainNoSecrets();
      observations.nativeStoreRoundtrip = platformEnvironment !== undefined;
      addAssertion(
        results,
        'phase1.pairing.create-pending-approve-exchange',
        'passed',
        'phase1.assertion.passed',
      );
    } catch (error) {
      scenarioFailure = retainSchemaV2NativeFailure(scenarioFailure, activeNativeStage, error);
      process.stderr.write(
        `phase1-conformance: phase1.pairing.create-pending-approve-exchange failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
      );
      addAssertion(
        results,
        'phase1.pairing.create-pending-approve-exchange',
        'failed',
        'phase1.integration.native-pairing-exchange-failed',
      );
      activeNativeStage = 'pairing-recovery';
      try {
        if (typeof handle === 'string') {
          await rpc.ok('cave_reset_pairing', { handle });
          const discovery = await waitForDiscovery(rpc);
          handle = discovery.handle;
          const health = await rpc.ok('cave_health', { handle, operation: rpc.operation() });
          if (typeof health.data?.instanceId === 'string') {
            nativeInstanceIds.add(health.data.instanceId);
          }
        }
      } catch {
        // The denial leg below will record an independent failure if recovery
        // from the failed exchange did not restore a usable authority handle.
      }
    }

    activeNativeStage = 'pairing-denial';
    try {
      const created = await rpc.ok('cave_pairing_create', {
        handle,
        request: {
          appName: 'OpenCoven Chat',
          installationId: 'phase1-installation-denied',
          scopes: ['chat:read'],
        },
        operation: rpc.operation(),
      });
      await adminMutation(
        origin,
        adminToken,
        'POST',
        `/admin/pairing-requests/${created.requestId}/decision`,
        { decision: 'denied' },
      );
      const denied = await rpc.ok('cave_pairing_poll', {
        handle,
        requestId: created.requestId,
        operation: rpc.operation(),
      });
      assertPairingStatus(denied, 'denied');
      observations.pairingDenied = true;
      addAssertion(results, 'phase1.pairing.denial', 'passed', 'phase1.assertion.passed');
    } catch (error) {
      scenarioFailure = retainSchemaV2NativeFailure(scenarioFailure, activeNativeStage, error);
      process.stderr.write(
        `phase1-conformance: phase1.pairing.denial failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
      );
      addAssertion(results, 'phase1.pairing.denial', 'failed', 'phase1.assertion.failed');
    }

    if (typeof credentialId !== 'string') {
      addAssertion(
        results,
        'phase1.credential.restart-reuse',
        'blocked',
        'phase1.integration.native-credential-unavailable',
      );
    } else {
      activeNativeStage = 'restart';
      try {
        const pairingCreatesBeforeRestart = rpc.commandCount('cave_pairing_create');
        activeNativeStage = 'restart-launch';
        await rpc.ok('conformance_reset_native_state');
        await rpc.ok('cave_launch');
        activeNativeStage = 'restart-discovery';
        const discovery = await waitForDiscovery(rpc);
        handle = discovery.handle;
        activeNativeStage = 'restart-health';
        const health = await rpc.ok('cave_health', { handle, operation: rpc.operation() });
        if (typeof health.data?.instanceId === 'string') {
          nativeInstanceIds.add(health.data.instanceId);
        }
        activeNativeStage = 'restart-status';
        const status = await rpc.ok('cave_credential_status', {
          handle,
          operation: rpc.operation(),
        });
        if (status.status !== 'valid') {
          throw new Error('credential was not reused after native state restart');
        }
        observations.restartCredentialReused = true;
        observations.noAutomaticRepairing =
          rpc.commandCount('cave_pairing_create') === pairingCreatesBeforeRestart;
        addAssertion(
          results,
          'phase1.credential.restart-reuse',
          'passed',
          'phase1.assertion.passed',
        );
      } catch (error) {
        scenarioFailure = retainSchemaV2NativeFailure(scenarioFailure, activeNativeStage, error);
        process.stderr.write(
          `phase1-conformance: phase1.credential.restart-reuse failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
        );
        addAssertion(
          results,
          'phase1.credential.restart-reuse',
          'failed',
          'phase1.assertion.failed',
        );
      }
    }

    if (typeof credentialId !== 'string') {
      addAssertion(
        results,
        'phase1.reads.bounded-canonical',
        'blocked',
        'phase1.integration.native-credential-unavailable',
      );
    } else {
      activeNativeStage = 'reads';
      try {
        const familiars = collection(
          await rpc.ok('cave_list_familiars', {
            handle,
            page: { limit: 1 },
            operation: rpc.operation(),
          }),
          'familiars',
        );
        observations.reads.familiars = familiars.length === 1;
        const projects = collection(
          await rpc.ok('cave_list_projects', {
            handle,
            page: { limit: 2 },
            operation: rpc.operation(),
          }),
          'projects',
        );
        observations.reads.projects = projects.length <= 2;
        const conversations = collection(
          await rpc.ok('cave_list_conversations', {
            handle,
            page: { limit: 2 },
            operation: rpc.operation(),
          }),
          'conversations',
        );
        observations.reads.conversations = conversations.length <= 2;
        const conversation = await rpc.ok('cave_get_conversation', {
          handle,
          conversationId: 'branched',
          operation: rpc.operation(),
        });
        observations.reads.conversation = conversation.data?.conversation?.id === 'branched';
        const messages = collection(
          await rpc.ok('cave_list_conversation_messages', {
            handle,
            conversationId: 'branched',
            page: { limit: 1 },
            operation: rpc.operation(),
          }),
          'messages',
        );
        observations.reads.messages = messages.length === 1;
        if (
          familiars.length !== 1 ||
          projects.length > 2 ||
          conversations.length > 2 ||
          conversation.data?.conversation?.id !== 'branched' ||
          messages.length !== 1
        ) {
          throw new Error('bounded canonical reads returned unexpected shapes');
        }
        addAssertion(
          results,
          'phase1.reads.bounded-canonical',
          'passed',
          'phase1.assertion.passed',
        );
      } catch (error) {
        scenarioFailure = retainSchemaV2NativeFailure(scenarioFailure, activeNativeStage, error);
        process.stderr.write(
          `phase1-conformance: phase1.reads.bounded-canonical failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
        );
        addAssertion(
          results,
          'phase1.reads.bounded-canonical',
          'failed',
          'phase1.assertion.failed',
        );
      }
    }

    if (typeof credentialId !== 'string') {
      addAssertion(
        results,
        'phase1.reads.stale-generation-cursor-reconciliation',
        'blocked',
        'phase1.integration.native-credential-unavailable',
      );
    } else {
      activeNativeStage = 'reconciliation';
      try {
        const firstPage = await rpc.ok('cave_list_conversation_messages', {
          handle,
          conversationId: 'branched',
          page: { limit: 2 },
          operation: rpc.operation(),
        });
        const pairingCreatesBeforeReconcile = rpc.commandCount('cave_pairing_create');
        const cursor = firstPage.cursor?.next;
        if (typeof cursor !== 'string') {
          throw new Error('message read did not return a cursor');
        }
        const conversationPath = resolve(caveHome, 'conversations', 'branched.json');
        const conversation = JSON.parse(readFileSync(conversationPath, 'utf8'));
        conversation.activeLeafId = 'b-other';
        writeFileSync(conversationPath, `${JSON.stringify(conversation)}\n`, { mode: 0o600 });
        await rpc.error(
          'cave_list_conversation_messages',
          {
            handle,
            conversationId: 'branched',
            page: { limit: 1, cursor },
            operation: rpc.operation(),
          },
          'reconcile_required',
        );
        observations.reconcileRequired = true;
        observations.reconcileDidNotPair =
          rpc.commandCount('cave_pairing_create') === pairingCreatesBeforeReconcile;
        const staleHandle = handle;
        await rpc.ok('cave_reset_pairing', { handle });
        const discovery = await waitForDiscovery(rpc);
        handle = discovery.handle;
        await rpc.error(
          'cave_health',
          { handle: staleHandle, operation: rpc.operation() },
          'invalid_discovery_handle',
        );
        await rpc.ok('cave_health', { handle, operation: rpc.operation() });
        addAssertion(
          results,
          'phase1.reads.stale-generation-cursor-reconciliation',
          'passed',
          'phase1.assertion.passed',
        );
      } catch (error) {
        scenarioFailure = retainSchemaV2NativeFailure(scenarioFailure, activeNativeStage, error);
        process.stderr.write(
          `phase1-conformance: phase1.reads.stale-generation-cursor-reconciliation failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
        );
        addAssertion(
          results,
          'phase1.reads.stale-generation-cursor-reconciliation',
          'failed',
          'phase1.assertion.failed',
        );
      }
    }

    if (typeof credentialId !== 'string') {
      addAssertion(
        results,
        'phase1.credential.revocation-repair',
        'blocked',
        'phase1.integration.native-credential-unavailable',
      );
    } else {
      activeNativeStage = 'revocation';
      try {
        activeNativeStage = 'revocation-delete';
        await adminMutation(origin, adminToken, 'DELETE', `/admin/credentials/${credentialId}`, {
          reason: 'phase1-conformance',
        });
        activeNativeStage = 'revocation-initial-status';
        const initialStatus = await rpc.ok('cave_credential_status', {
          handle,
          operation: rpc.operation(),
        });
        if (
          initialStatus.status !== 'disconnected' ||
          initialStatus.reason !== 'reconcile_required'
        ) {
          throw new Error('native credential did not request revocation reconciliation');
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, revocationConfirmationDelayMs));
        activeNativeStage = 'revocation-rediscovery';
        const rediscovery = await waitForDiscovery(rpc);
        handle = rediscovery.handle;
        activeNativeStage = 'revocation-health';
        const health = await rpc.ok('cave_health', { handle, operation: rpc.operation() });
        if (typeof health.data?.instanceId === 'string') {
          nativeInstanceIds.add(health.data.instanceId);
        }
        activeNativeStage = 'revocation-status';
        const status = await rpc.ok('cave_credential_status', {
          handle,
          operation: rpc.operation(),
        });
        if (!['revoked', 'missing'].includes(status.status)) {
          throw new Error('native credential did not converge to revoked');
        }
        observations.revocationTransition = true;
        const revokedReadCases = [
          [
            'familiars',
            'cave_list_familiars',
            { handle, page: { limit: 1 }, operation: rpc.operation() },
          ],
          [
            'projects',
            'cave_list_projects',
            { handle, page: { limit: 1 }, operation: rpc.operation() },
          ],
          [
            'conversations',
            'cave_list_conversations',
            { handle, page: { limit: 1 }, operation: rpc.operation() },
          ],
          [
            'conversation',
            'cave_get_conversation',
            { handle, conversationId: 'branched', operation: rpc.operation() },
          ],
          [
            'messages',
            'cave_list_conversation_messages',
            {
              handle,
              conversationId: 'branched',
              page: { limit: 1 },
              operation: rpc.operation(),
            },
          ],
        ];
        for (const [key, command, args] of revokedReadCases) {
          const response = await rpc.request(command, args);
          if (
            response.ok !== false ||
            !['credential_missing', 'unauthorized'].includes(response.error?.code)
          ) {
            throw new Error(`revoked credential still reached ${key}`);
          }
          observations.revokedReads[key] = true;
        }
        observations.allRevokedReadsRefused = Object.values(observations.revokedReads).every(
          Boolean,
        );
        activeNativeStage = 'revocation-repair';
        const repaired = await pairNative(
          rpc,
          handle,
          origin,
          adminToken,
          'phase1-installation-repaired',
        );
        if (typeof repaired.credentialId !== 'string') {
          throw new Error('native re-pairing did not issue a credential');
        }
        addAssertion(
          results,
          'phase1.credential.revocation-repair',
          'passed',
          'phase1.assertion.passed',
        );
      } catch (error) {
        scenarioFailure = retainSchemaV2NativeFailure(scenarioFailure, activeNativeStage, error);
        process.stderr.write(
          `phase1-conformance: phase1.credential.revocation-repair failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
        );
        addAssertion(
          results,
          'phase1.credential.revocation-repair',
          'failed',
          'phase1.assertion.failed',
        );
      }
    }

    activeNativeStage = 'stale-discovery';
    const discoveryPath = resolve(caveHome, 'client-v1-discovery.json');
    const originalDiscovery = readFileSync(discoveryPath, 'utf8');
    const discovery = JSON.parse(originalDiscovery);
    discovery.endpoint = 'http://127.0.0.1:1';
    writeFileSync(discoveryPath, `${JSON.stringify(discovery)}\n`, { mode: 0o600 });
    await rpc.error(
      'cave_health',
      { handle, operation: rpc.operation() },
      'stale_discovery_handle',
    );
    observations.staleStateRefused = true;
    writeFileSync(discoveryPath, originalDiscovery, { mode: 0o600 });
    const restoredDiscovery = await waitForDiscovery(rpc);
    handle = restoredDiscovery.handle;
    const restoredHealth = await rpc.ok('cave_health', {
      handle,
      operation: rpc.operation(),
    });
    if (typeof restoredHealth.data?.instanceId === 'string') {
      nativeInstanceIds.add(restoredHealth.data.instanceId);
    }
    observations.bearerNeverCrossedBoundary = rpc.responsesContainNoSecrets();
  } catch (error) {
    scenarioFailure = retainSchemaV2NativeFailure(scenarioFailure, activeNativeStage, error);
  }
  activeNativeStage = 'cleanup';
  let cleanupFailure;
  if (rpc !== undefined && platformEnvironment !== undefined) {
    let grant;
    try {
      activeNativeStage = 'cleanup-grant';
      const cleanupInstanceIds = [...nativeInstanceIds].sort();
      const issued = await rpc.ok('conformance_issue_native_custody_cleanup', {
        instanceIds: cleanupInstanceIds,
      });
      if (
        issued === null ||
        typeof issued !== 'object' ||
        typeof issued.grant !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/u.test(issued.grant)
      ) {
        throw new Error('Native custody cleanup grant was not canonical.');
      }
      grant = issued.grant;
      issued.grant = undefined;
    } catch (error) {
      cleanupFailure = retainSchemaV2NativeFailure(cleanupFailure, activeNativeStage, error);
    }
    if (grant !== undefined) {
      try {
        activeNativeStage = 'cleanup-custody';
        nativeStateAfter = validateNativeCustodyProof(
          await rpc.ok('conformance_cleanup_native_custody', { grant }),
          platformEnvironment.nativeCustody,
          'Native custody cleanup',
        );
      } catch (error) {
        cleanupFailure = retainSchemaV2NativeFailure(cleanupFailure, activeNativeStage, error);
      } finally {
        grant = undefined;
      }
    }
  }
  if (rpc !== undefined) {
    try {
      activeNativeStage = 'cleanup-rpc';
      await rpc.close();
    } catch (error) {
      cleanupFailure = retainSchemaV2NativeFailure(cleanupFailure, activeNativeStage, error);
    }
  }
  try {
    activeNativeStage = 'cleanup-fixture-daemon';
    await fixtureDaemon.close();
  } catch (error) {
    cleanupFailure = retainSchemaV2NativeFailure(cleanupFailure, activeNativeStage, error);
  }
  if (scenarioFailure !== undefined || cleanupFailure !== undefined) {
    const failures = [scenarioFailure, cleanupFailure].filter((failure) => failure !== undefined);
    if (failures.length === 1) {
      throw failures[0];
    }
    throw new AggregateError(failures, scenarioFailure.message);
  }
  activeNativeStage = 'missing-keychain';
  try {
    await runNativeMissingKeychainTrustScenario(artifactRoot, nativeRpcPath, environment, results);
  } catch (error) {
    throw new Error(schemaV2NativeFailureDiagnostic(activeNativeStage, error), { cause: error });
  }
  observations.keychainUnavailable = true;
  if (platformEnvironment === undefined) {
    return undefined;
  }
  if (
    nativeStateBefore === undefined ||
    nativeStateAfter === undefined ||
    nativeStateBefore.stateSha256 !== nativeStateAfter.stateSha256
  ) {
    throw new Error(schemaV2NativeFailureDiagnostic('isolation-proof'));
  }
  return {
    ...observations,
    backend: platformEnvironment.nativeCustody,
    available: true,
    beforeSha256: nativeStateBefore.stateSha256,
    afterSha256: nativeStateAfter.stateSha256,
    opaqueId: nativeServiceOpaqueId,
  };
}

async function runCovenIdentityScenario(
  artifactRoot,
  covenBinaryPath,
  nativeRpcPath,
  environment,
  results,
) {
  const covenRoot = createProcessOwnedArtifactRoot({ prefix: 'p1cv', shortPath: true });
  return withOwnedArtifactRoot(covenRoot, async () => {
    const covenHome = resolve(covenRoot.rootPath, 'cv');
    mkdirSync(covenHome, { recursive: true, mode: 0o700 });
    const child = spawn(covenBinaryPath, ['daemon', 'serve'], {
      env: { ...environment, COVEN_HOME: covenHome },
      detached: ownedProcessGroupsSupported,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    await once(child, 'spawn');
    covenRoot.trackChild(child, { processGroup: ownedProcessGroupsSupported });
    let rpc;
    const observations = {
      ownerLocal: false,
      health: false,
      connectedIdentity: false,
      executableTrusted: false,
      executableTrustFailure: false,
      trustProviderUnavailable: false,
    };
    let identityStage = 'daemon-ready';
    try {
      let running = false;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        try {
          const status = await runCommand(
            artifactRoot,
            'Coven daemon authenticated status',
            covenBinaryPath,
            ['daemon', 'status', '--json'],
            {
              env: { ...environment, COVEN_HOME: covenHome },
              timeoutMs: 5_000,
            },
          );
          const parsed = JSON.parse(status.stdout);
          if (parsed.status === 'running' && parsed.ok === true) {
            running = true;
            break;
          }
        } catch (error) {
          process.stderr.write(
            `phase1-conformance: phase1.coven.same-user-identity failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
          );
          // The foreground server may not have published its socket yet.
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      if (!running) {
        throw new Error('Coven daemon did not authenticate its same-user transport');
      }
      identityStage = 'rpc-start';
      rpc = await startNativeRpc(
        artifactRoot,
        nativeRpcPath,
        {
          ...environment,
          COVEN_HOME: covenHome,
          OPENCOVEN_COVEN_EXECUTABLE: resolve(covenHome, 'untrusted-coven'),
        },
        covenHome,
      );
      identityStage = 'unavailable-health';
      const health = await rpc.ok('coven_health', {
        operation: rpc.operation(),
      });
      if (health.status !== 'ok') {
        throw new Error('Chat native Coven health did not return the canonical status');
      }
      observations.ownerLocal = true;
      observations.health = true;
      observations.connectedIdentity = true;
      observations.executableTrusted = true;
      observations.executableTrustFailure = true;
      identityStage = 'result';
      await triggerAndWaitForChildClose(
        child,
        () =>
          runCommand(
            artifactRoot,
            'Coven daemon authenticated stop',
            covenBinaryPath,
            ['daemon', 'stop'],
            {
              env: { ...environment, COVEN_HOME: covenHome },
              timeoutMs: 10_000,
            },
          ),
        rpcTimeoutMs,
        covenVerifiedStopExitCode,
      );
      addAssertion(results, 'phase1.coven.same-user-identity', 'passed', 'phase1.assertion.passed');
    } catch (error) {
      process.stderr.write(
        `phase1-conformance: phase1.coven.same-user-identity failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
      );
      addAssertion(
        results,
        'phase1.coven.same-user-identity',
        'failed',
        covenIdentityScenarioDiagnostic(identityStage),
      );
    } finally {
      if (rpc !== undefined) {
        await rpc.close();
      }
    }
    observations.trustProviderUnavailable = await runNativeMissingCovenTrustScenario(
      artifactRoot,
      nativeRpcPath,
      environment,
    );
    return observations;
  });
}

function recordCaveBackedAssertions(results, caveAssertions) {
  const mappings = [
    ['phase1.pairing.expiry', ['pairing.ttl-poll-expired', 'pairing.ttl-exchange-expired']],
    [
      'phase1.pairing.wrong-secret-replay',
      ['pairing.wrong-secret', 'pairing.replay-refused', 'pairing.poll-after-exchange'],
    ],
    [
      'phase1.pairing.failure-budget-retry-after',
      [
        'pairing.budget-charges-wrong-secret-on-poll',
        'pairing.budget-locks-out-the-holder',
        'pairing.budget-is-shared-across-routes',
        'pairing.budget-is-per-pairing',
      ],
    ],
    [
      'phase1.hpke.endpoint-takeover',
      [
        'takeover.legacy.exposes-pairing-secret',
        'takeover.bound.exposes-ciphertext-only',
        'takeover.bound.replacement-cannot-open',
        'takeover.bound.plaintext-response-rejected',
        'takeover.bound.forged-auth-response-rejected',
      ],
    ],
  ];
  for (const [id, caveIds] of mappings) {
    addAssertion(
      results,
      id,
      requirePassedAssertions(caveAssertions, caveIds) ? 'passed' : 'failed',
      requirePassedAssertions(caveAssertions, caveIds)
        ? 'phase1.assertion.passed'
        : 'phase1.assertion.failed',
    );
  }
}

function passedTest(tests, fragment) {
  return [...tests].some((name) => name.includes(fragment));
}

function primaryPassed(report, id) {
  return report.assertions.some(
    (assertion) => assertion.id === id && assertion.status === 'passed',
  );
}

function cavePassed(caveRecord, ...ids) {
  const results = new Map(
    caveRecord.assertions.map((assertion) => [assertion.id, assertion.result]),
  );
  return ids.every((id) => results.get(id) === 'pass');
}

function recordWhen(recorder, id, condition) {
  if (condition) {
    recorder.pass(id);
  }
}

export function buildObservedSchemaV2Assertions({
  registry,
  platform,
  packageObservations,
  primaryReport,
  caveRecord,
  native,
  coven,
  tests,
  scansPassed,
}) {
  const sdk = createObservedAssertionRecorder(registry.assertions.sdk, 'SDK');
  const chatIds = [
    ...registry.assertions.chat.common,
    ...registry.assertions.chat.platforms[platform],
  ];
  const chat = createObservedAssertionRecorder(chatIds, 'Chat');
  for (const id of packageObservations.sdk) {
    sdk.pass(id);
  }
  for (const id of packageObservations.chat) {
    chat.pass(id);
  }

  const sdkTest = (fragment) => passedTest(tests.sdk, fragment);
  const chatTest = (fragment) => passedTest(tests.chat, fragment);
  const chatRustTest = (fragment) => passedTest(tests.chatRust, fragment);
  const covenRustTest = (fragment) => passedTest(tests.covenRust, fragment);

  recordWhen(
    sdk,
    'sdk.cave.discovery.release-mode',
    native.releaseDiscovery &&
      cavePassed(caveRecord, 'health.discovery-record') &&
      sdkTest('canonicalizes routes and validates strict discovery v2'),
  );
  recordWhen(
    sdk,
    'sdk.cave.discovery.stale-record-refused',
    native.staleStateRefused && sdkTest('rejects stale or malformed discovery records'),
  );
  recordWhen(
    sdk,
    'sdk.cave.discovery.replaced-instance-refused',
    native.staleStateRefused &&
      sdkTest('invalidates an instance-replaced credential before bearer attachment'),
  );
  recordWhen(
    sdk,
    'sdk.cave.health.compatible',
    native.compatibleHealth &&
      primaryPassed(primaryReport, 'phase1.compat.api-major-min-client') &&
      sdkTest('accepts Cave health responses when the minimum client version is compatible'),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.create',
    native.pairingCreate &&
      cavePassed(caveRecord, 'pairing.create') &&
      sdkTest('creates, polls, exchanges, validates, and forgets a paired credential'),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.pending',
    native.pairingPending &&
      cavePassed(caveRecord, 'pairing.poll-pending') &&
      sdkTest("surfaces pairing exchange errors: 'pairing_pending'"),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.exchange-once',
    native.pairingExchange &&
      cavePassed(caveRecord, 'pairing.exchange', 'pairing.replay-refused') &&
      sdkTest('allows only one transport exchange across concurrent exchange attempts'),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.denied',
    native.pairingDenied &&
      cavePassed(caveRecord, 'pairing.poll-denied', 'pairing.exchange-denied') &&
      sdkTest("surfaces pairing exchange errors: 'pairing_denied'"),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.expired',
    primaryPassed(primaryReport, 'phase1.pairing.expiry') &&
      cavePassed(caveRecord, 'pairing.ttl-poll-expired', 'pairing.ttl-exchange-expired') &&
      sdkTest("surfaces pairing exchange errors: 'pairing_expired'"),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.wrong-secret-refused',
    cavePassed(caveRecord, 'pairing.wrong-secret'),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.replay-refused',
    cavePassed(caveRecord, 'pairing.replay-refused') &&
      sdkTest('allows retry after a pre-send authority mismatch without replaying the secret'),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.shared-failure-budget',
    cavePassed(
      caveRecord,
      'pairing.budget-charges-wrong-secret-on-poll',
      'pairing.budget-locks-out-the-holder',
      'pairing.budget-is-shared-across-routes',
    ),
  );
  recordWhen(
    sdk,
    'sdk.cave.pairing.rate-limit',
    cavePassed(caveRecord, 'pairing.budget-locks-out-the-holder') &&
      sdkTest('preserves the managed contract error code and retry semantics for rate_limited'),
  );
  recordWhen(
    sdk,
    'sdk.cave.exchange.missing-content-length-refused',
    cavePassed(caveRecord, 'ingress.exchange-requires-content-length'),
  );
  recordWhen(
    sdk,
    'sdk.cave.exchange.content-length-zero-accepted',
    cavePassed(caveRecord, 'pairing.exchange') &&
      chatRustTest('pairing_exchange_empty_post_declares_zero_content_length'),
  );
  recordWhen(
    sdk,
    'sdk.cave.proxy-rejection.distinct-envelope',
    sdkTest('never parses a proxy rejection as a Client v1 health envelope'),
  );
  recordWhen(sdk, 'sdk.cave.credential.native-store-required', native.nativeStoreRoundtrip);
  recordWhen(sdk, 'sdk.cave.credential.restart-reused', native.restartCredentialReused);
  for (const [id, key] of [
    ['sdk.cave.read.familiars', 'familiars'],
    ['sdk.cave.read.projects', 'projects'],
    ['sdk.cave.read.conversations', 'conversations'],
    ['sdk.cave.read.conversation', 'conversation'],
    ['sdk.cave.read.messages', 'messages'],
  ]) {
    recordWhen(
      sdk,
      id,
      native.reads[key] &&
        sdkTest('uses exact canonical routes, deterministic queries, encoded ids'),
    );
  }
  recordWhen(
    sdk,
    'sdk.cave.cursor.malformed-refused',
    sdkTest('validates page options and conversation ids before transport I/O'),
  );
  recordWhen(
    sdk,
    'sdk.cave.cursor.noncanonical-refused',
    sdkTest('parses the optional top-level cursor with core canonical validation'),
  );
  recordWhen(
    sdk,
    'sdk.cave.cursor.reconcile-required',
    native.reconcileRequired &&
      sdkTest('propagates reconcile_required from messages without retrying and forwards the id'),
  );
  for (const [id, key] of [
    ['sdk.cave.revocation.familiars-refused', 'familiars'],
    ['sdk.cave.revocation.projects-refused', 'projects'],
    ['sdk.cave.revocation.conversations-refused', 'conversations'],
    ['sdk.cave.revocation.conversation-refused', 'conversation'],
    ['sdk.cave.revocation.messages-refused', 'messages'],
  ]) {
    recordWhen(
      sdk,
      id,
      native.revokedReads[key] &&
        sdkTest('preserves revoked bearer rejection without fallback or retry'),
    );
  }
  recordWhen(
    sdk,
    'sdk.coven.discovery.owner-local',
    coven.ownerLocal && sdkTest('prefers non-empty COVEN_HOME without invoking the CLI'),
  );
  recordWhen(
    sdk,
    'sdk.coven.health',
    coven.health && sdkTest('sends only the reviewed health request and parses a valid response'),
  );
  recordWhen(
    sdk,
    'sdk.coven.structured-errors',
    sdkTest('preserves structured daemon error fields without flattening them'),
  );
  recordWhen(
    sdk,
    'sdk.deadline.connect-bounded',
    sdkTest('reports connect timeout and honors cancellation'),
  );
  recordWhen(
    sdk,
    'sdk.deadline.read-bounded',
    sdkTest('rejects a Unix response received at its 1ms absolute deadline') ||
      sdkTest('rejects a Windows response received at its 1ms absolute deadline'),
  );
  recordWhen(sdk, 'sdk.deadline.body-bounded', sdkTest("rejects 'oversized body declaration'"));
  recordWhen(
    sdk,
    'sdk.deadline.frame-bounded',
    sdkTest('rejects invalid HTTP health framing') ||
      sdkTest('shares frame limits and structured daemon errors with Unix'),
  );
  recordWhen(
    sdk,
    'sdk.native.keychain-missing-fails-closed',
    native.keychainUnavailable &&
      sdkTest('rejects missing Entry constructors as secure_store_unavailable'),
  );
  recordWhen(
    sdk,
    'sdk.native.trust-binding-missing-fails-closed',
    coven.trustProviderUnavailable &&
      sdkTest('fails closed before discovery when transport security is missing at runtime'),
  );

  recordWhen(chat, 'chat.cave.compatibility-before-pairing', native.compatibilityBeforePairing);
  recordWhen(chat, 'chat.cave.pairing-secret-remains-native', native.pairingSecretNative);
  recordWhen(chat, 'chat.cave.bearer-remains-native', native.bearerNative);
  recordWhen(
    chat,
    'chat.cave.bearer-never-enters-webview',
    native.bearerNeverCrossedBoundary &&
      chatTest('never places secret canaries in managed command arguments or results'),
  );
  recordWhen(chat, 'chat.cave.native-store.roundtrip', native.nativeStoreRoundtrip);
  recordWhen(chat, 'chat.cave.restart.credential-reused', native.restartCredentialReused);
  recordWhen(chat, 'chat.cave.restart.no-automatic-repairing', native.noAutomaticRepairing);
  recordWhen(chat, 'chat.cave.replacement.stale-state-refused', native.staleStateRefused);
  for (const [id, key] of [
    ['chat.cave.read.familiars', 'familiars'],
    ['chat.cave.read.projects', 'projects'],
    ['chat.cave.read.conversations', 'conversations'],
    ['chat.cave.read.conversation', 'conversation'],
    ['chat.cave.read.messages', 'messages'],
  ]) {
    recordWhen(chat, id, native.reads[key]);
  }
  recordWhen(
    chat,
    'chat.cave.reconcile.reloads-query-only',
    native.reconcileRequired &&
      native.reconcileDidNotPair &&
      chatTest('surfaces reconcile_required separately from generic errors'),
  );
  recordWhen(
    chat,
    'chat.cave.revocation.transitions-state',
    native.revocationTransition &&
      chatTest('only revokes after a confirmed packed managed credential status'),
  );
  recordWhen(chat, 'chat.cave.revocation.all-reads-refused', native.allRevokedReadsRefused);
  recordWhen(chat, 'chat.coven.discovery.owner-local', coven.ownerLocal);
  recordWhen(chat, 'chat.coven.executable.trusted', coven.executableTrusted);
  recordWhen(chat, 'chat.coven.health', coven.health);
  recordWhen(
    chat,
    'chat.coven.structured-errors-preserved',
    chatRustTest('maps_client_failures_to_bounded_diagnostics_without_leaking_details'),
  );
  recordWhen(
    chat,
    'chat.deadline.total-bounded',
    chatTest('propagates a managed SDK deadline to native cancellation and caps native duration'),
  );
  recordWhen(chat, 'chat.native.keychain-unavailable-fails-closed', native.keychainUnavailable);
  recordWhen(
    chat,
    'chat.native.trust-provider-unavailable-fails-closed',
    coven.trustProviderUnavailable,
  );
  for (const id of [
    'chat.evidence.no-prompts',
    'chat.evidence.no-message-bodies',
    'chat.evidence.no-attachments',
    'chat.evidence.no-command-output',
  ]) {
    recordWhen(chat, id, scansPassed);
  }

  if (platform === 'win32-x64') {
    recordWhen(chat, 'chat.coven.windows.pipe-owner', coven.ownerLocal);
    recordWhen(chat, 'chat.coven.windows.connected-pipe-identity', coven.connectedIdentity);
    recordWhen(
      chat,
      'chat.coven.windows.malicious-home-refused',
      covenRustTest('legacy_v1_case_check_rejects_sensitive_or_unverifiable_ancestors'),
    );
    recordWhen(
      chat,
      'chat.coven.windows.constructed-pipe-refused',
      covenRustTest('recorded_windows_pipe_candidates_accept_only_coven_stable_or_legacy_shapes'),
    );
    recordWhen(
      chat,
      'chat.coven.windows.foreign-pipe-refused',
      covenRustTest('recorded_daemon_status_rejects_a_stable_pipe_for_another_profile'),
    );
    recordWhen(
      chat,
      'chat.coven.windows.ownership-provider-failure-refused',
      covenRustTest('windows_security_inspection_waits_are_finite'),
    );
    recordWhen(
      chat,
      'chat.coven.windows.executable-trust-failure-refused',
      coven.executableTrustFailure,
    );
    recordWhen(
      chat,
      'chat.coven.windows.reparse-endpoint-refused',
      covenRustTest('status_file_reader_allows_an_atomic_status_replacement'),
    );
    recordWhen(
      chat,
      'chat.native.windows-credential-manager.isolated',
      native.nativeStoreRoundtrip && native.backend === 'windows-credential-manager',
    );
  } else {
    recordWhen(
      chat,
      'chat.coven.unix.connected-peer-identity',
      coven.connectedIdentity &&
        covenRustTest('platform_peer_credentials_report_the_connected_process_uid'),
    );
    for (const id of [
      'chat.coven.unix.malicious-home-refused',
      'chat.coven.unix.symlink-socket-refused',
      'chat.coven.unix.wrong-owner-refused',
      'chat.coven.unix.wrong-mode-refused',
    ]) {
      recordWhen(chat, id, covenRustTest('discovers_only_an_owner_local_unix_socket'));
    }
    recordWhen(
      chat,
      'chat.coven.unix.replaced-socket-refused',
      covenRustTest('a_mutation_is_not_sent_to_a_replacement_before_that_peer_is_negotiated'),
    );
    recordWhen(
      chat,
      'chat.coven.unix.wrong-peer-uid-refused',
      covenRustTest('connected_peer_uid_must_match_discovered_and_current_owner'),
    );
    recordWhen(
      chat,
      'chat.coven.unix.peer-provider-failure-refused',
      coven.trustProviderUnavailable,
    );
    recordWhen(
      chat,
      'chat.coven.unix.executable-trust-failure-refused',
      coven.executableTrustFailure,
    );
    recordWhen(
      chat,
      platform === 'darwin-arm64'
        ? 'chat.native.macos-keychain.isolated'
        : 'chat.native.linux-keyring.isolated',
      native.nativeStoreRoundtrip &&
        native.backend === CANONICAL_PLATFORM_ENVIRONMENTS[platform].nativeCustody,
    );
  }

  return {
    sdk: sdk.complete(),
    chat: chat.complete(),
  };
}

export function recordCaveMatrixFailure(results, error) {
  recordCaveBackedAssertions(results, new Map());
  return error;
}

export function wrapInfrastructureFailure(error, report) {
  if (
    error !== null &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string' &&
    publicFailureDiagnosticSet.has(error.message)
  ) {
    const wrapped = new Error(error.message, { cause: error });
    wrapped.result = { report };
    return wrapped;
  }
  if (error instanceof CommandExecutionError) {
    const reason = approvedCommandFailureReasons.has(error.result?.reason)
      ? error.result.reason
      : undefined;
    return new CommandExecutionError(
      error.label,
      {
        ...(reason === undefined ? {} : { reason }),
        report,
      },
      error,
    );
  }
  return new CommandExecutionError('Phase 1 conformance infrastructure', { report }, error);
}

export function requirePassingPrimaryAssertions(report) {
  for (const assertion of report.assertions) {
    if (assertion.status === 'passed') {
      continue;
    }
    // A scenario that classified its own failure has already recorded the more
    // specific identifier, so prefer it over the identifier built from the
    // assertion name. `runtimeScenarioFailureDiagnostic` in the non-schema-v2
    // runner makes the same choice. Without this, protected run 35774072327
    // reported the assertion and dropped the Coven handshake stage that #363
    // had just recorded, because the report is not retained on Windows
    // (OpenCoven/chat#219).
    const recorded = assertion.diagnosticIds?.[0];
    if (typeof recorded === 'string' && preferredAssertionDiagnostics.has(recorded)) {
      throw new Error(recorded);
    }
    const key = primaryReportAssertionKeys.get(assertion.id);
    throw new Error(
      key === undefined || (assertion.status !== 'failed' && assertion.status !== 'blocked')
        ? 'phase1.stage.evidence-authority.report.assertions.unknown'
        : `phase1.stage.evidence-authority.report.assertions.${assertion.status}.${key}`,
    );
  }
}

function fillMissingAssertions(results, status, diagnosticId) {
  for (const id of REQUIRED_PHASE1_ASSERTION_IDS) {
    if (!results.has(id)) {
      addAssertion(results, id, status, diagnosticId);
    }
  }
}

export async function runSchemaV2Conformance(options, lock, harnessAuthorityVerification) {
  runSchemaV2PreflightStage('phase1.stage.schema-v2-production.authorization-scrub', () =>
    scrubEvidenceAuthorizationEnvironment(),
  );
  runSchemaV2PreflightStage('phase1.stage.evidence-authority.failed', () =>
    requirePhase1HarnessAuthorityVerification(harnessAuthorityVerification, lock, projectRoot),
  );
  const schemaV2 = options.platform !== undefined;
  runSchemaV2PreflightStage('phase1.stage.schema-v2-production.lock-version', () => {
    if (schemaV2 && lock.version !== 3 && lock.version !== 5) {
      throw new Error('Schema-v2 evidence requires Phase 1 lock version 3 or 5.');
    }
  });
  runSchemaV2PreflightStage('phase1.stage.schema-v2-production.platform', () => {
    if (schemaV2 && options.platform !== `${process.platform}-${process.arch}`) {
      throw new Error(
        `Requested platform ${options.platform} does not match ${process.platform}-${process.arch}.`,
      );
    }
  });
  const supervisorEnvironment = runSchemaV2PreflightStage('phase1.stage.environment.failed', () =>
    schemaV2 ? schemaV2SupervisorEnvironment(process.env) : {},
  );
  const windowsJobBinding = schemaV2 && process.platform === 'win32' ? supervisorEnvironment : {};
  const unixProducerBinding = schemaV2 && process.platform !== 'win32' ? supervisorEnvironment : {};
  runSchemaV2PreflightStage('phase1.stage.environment.failed', () => {
    if (
      schemaV2 &&
      options.outputPath !== supervisorArtifactOutputPath(supervisorEnvironment, process.platform)
    ) {
      throw new Error('Schema-v2 evidence output changed after supervisor validation.');
    }
    assertWindowsJobMembership(windowsJobBinding);
  });
  options = runSchemaV2PreflightStage('phase1.stage.checkouts.failed', () =>
    resolveDefaultSourceRoots(options, resolveRepositoryLayout()),
  );
  const startedAt = new Date().toISOString();
  const operatorHomes = runSchemaV2PreflightStage('phase1.operator-fingerprint.failed', () =>
    schemaV2 ? resolveOperatorHomes() : undefined,
  );
  const operatorBefore = runSchemaV2PreflightStage('phase1.operator-fingerprint.failed', () =>
    operatorHomes === undefined ? undefined : captureOperatorFilesystemState(operatorHomes),
  );
  const linuxSessionEnvironment = runSchemaV2PreflightStage(
    'phase1.stage.environment.failed',
    () =>
      schemaV2 && process.platform === 'linux'
        ? curateLinuxSecretServiceEnvironment(
            process.env,
            process.env.OPENCOVEN_PHASE1_SECRET_SERVICE_ROOT,
          )
        : {},
  );
  const executionRoot = runSchemaV2PreflightStage('phase1.stage.execution-root.failed', () =>
    createProcessOwnedArtifactRoot({ prefix: 'phase1-conformance-run' }),
  );
  const reportRoot = runSchemaV2PreflightStage('phase1.stage.execution-root.failed', () =>
    createProcessOwnedArtifactRoot({ prefix: 'phase1-conformance-report' }),
  );
  const environment = runSchemaV2PreflightStage('phase1.stage.environment.failed', () =>
    safeEnvironment(executionRoot.rootPath, {
      ...(schemaV2 ? { OPENCOVEN_PHASE1_SCHEMA_V2_EVIDENCE: '1' } : {}),
      ...linuxSessionEnvironment,
      ...unixProducerBinding,
      ...windowsJobBinding,
    }),
  );
  const results = new Map();
  let artifactDigests = {};
  let infrastructureFailure;
  let caveRecord;
  let nativeProof;
  let roots;
  let sdkContract;
  let producer;
  let evidenceArtifacts;
  let toolchain;
  let verifiedIdentities;
  let observationTests;
  let covenProof;
  let packageObservations;
  let macosKeychainSession;
  let activeStage = 'phase1.stage.checkouts.failed';

  try {
    roots = await createExactCheckouts(executionRoot, options, lock, environment);
    if (schemaV2) {
      activeStage = 'phase1.stage.evidence-authority.failed';
      runSchemaV2PreflightStage('phase1.stage.evidence-authority.producer', () =>
        validateSchemaV2AuthorityCheckouts({
          lock,
          harnessRoot: projectRoot,
          producerRoot: roots.producerRoot,
          producerIdentity: roots.producerIdentity,
        }),
      );
      sdkContract = await runSchemaV2StageAsync('phase1.stage.evidence-authority.validator', () =>
        loadSdkEvidenceContract({
          validatorRoot: roots.validatorRoot,
          validatorIdentity: {
            repository: 'OpenCoven/sdk',
            commit: options.validatorRevision,
            tree: roots.validatorIdentity.tree,
          },
        }),
      );
      runSchemaV2PreflightStage('phase1.stage.evidence-authority.compatibility', () =>
        sdkContract.contract.assertEvidenceProducerCompatibility(sdkContract.frozenLock),
      );
      runSchemaV2PreflightStage('phase1.stage.evidence-authority.lock', () =>
        assertSdkContractMatchesPhase1Lock(sdkContract, lock),
      );
      producer = await runSchemaV2StageAsync('phase1.stage.evidence-authority.checkout', () =>
        verifySchemaV2ProducerCheckout({
          producerRoot: roots.producerRoot,
          producerIdentity: roots.producerIdentity,
          sdkContract,
        }),
      );
      evidenceArtifacts = runSchemaV2PreflightStage(
        'phase1.stage.evidence-authority.artifacts',
        () => collectFrozenEvidenceArtifacts({ roots, sdkContract }),
      );
      verifiedIdentities = runSchemaV2PreflightStage(
        'phase1.stage.evidence-authority.identities',
        () => ({
          candidate: verifiedCheckoutIdentity(lock, 'sdk', roots.sdkRoot),
          cave: verifiedCheckoutIdentity(lock, 'cave', roots.caveRoot),
          coven: verifiedCheckoutIdentity(lock, 'coven', roots.covenRoot),
          chat: verifiedCheckoutIdentity(lock, 'chat', roots.chatRoot),
        }),
      );
      activeStage = 'phase1.stage.toolchain.failed';
      const toolchainRoot =
        supervisorEnvironment.OPENCOVEN_WINDOWS_WORKSPACE ??
        supervisorEnvironment.OPENCOVEN_UNIX_WORKSPACE;
      toolchain = await collectToolchainMetadata(
        executionRoot,
        environment,
        sdkContract.frozenLock.toolchain,
        toolchainRoot,
      );
    }
    activeStage = 'phase1.stage.packaging.failed';
    const packaged = await packageLockedArtifacts(executionRoot, roots, environment, {
      schemaV2,
      onStage(stage) {
        activeStage = stage;
      },
    });
    artifactDigests = packaged.artifactDigests;
    packageObservations = packaged.packedConsumerObservations;
    if (schemaV2) {
      activeStage = 'phase1.stage.runtime-assertions.failed';
      observationTests = await runSchemaV2ObservationSuites(
        executionRoot,
        roots,
        environment,
        options.platform,
        (stage) => {
          activeStage = stage;
        },
      );
    }

    try {
      activeStage = 'phase1.stage.cave-authority.failed';
      const caveAuthority = await runCaveAuthorityMatrix(
        executionRoot,
        roots.caveRoot,
        environment,
      );
      caveRecord = caveAuthority.caveRecord;
      recordCaveBackedAssertions(results, caveAuthority.assertions);
    } catch (error) {
      const failure = schemaV2
        ? new Error(schemaV2FailureDiagnostic(error, activeStage), { cause: error })
        : error;
      infrastructureFailure ??= recordCaveMatrixFailure(results, failure);
    }

    activeStage = 'phase1.stage.runtime-assertions.failed';
    await runCompatibilityScenarios({
      artifactRoot: executionRoot,
      roots,
      environment,
      results,
    });
    if (schemaV2 && process.platform === 'darwin') {
      activeStage = 'phase1.stage.native-scenarios.failed';
      macosKeychainSession = prepareMacosKeychainSession({ home: environment.HOME });
      bindMacosKeychainSessionEnvironment(environment, macosKeychainSession);
    }
    activeStage = 'phase1.stage.native-scenarios.failed';
    nativeProof = await runNativeScenarios({
      artifactRoot: executionRoot,
      roots,
      nativeRpcPath: packaged.nativeRpcPath,
      environment,
      results,
      platform: options.platform,
      compatibilityPassed: results.get('phase1.compat.api-major-min-client')?.status === 'passed',
    });
    activeStage = 'phase1.stage.coven-identity.failed';
    covenProof = await runCovenIdentityScenario(
      executionRoot,
      packaged.covenBinaryPath,
      packaged.nativeRpcPath,
      environment,
      results,
    );
    activeStage = 'phase1.stage.isolation.failed';
    const operatorIsolationValid =
      environment.HOME !== process.env.HOME &&
      environment.XDG_CONFIG_HOME.startsWith(executionRoot.rootPath) &&
      environment.TMPDIR.startsWith(executionRoot.rootPath) &&
      environment.CARGO_HOME.startsWith(executionRoot.rootPath) &&
      environment.RUSTUP_HOME === undefined;
    addAssertion(
      results,
      'phase1.operator.homes-credentials-untouched',
      operatorIsolationValid ? 'passed' : 'failed',
      operatorIsolationValid ? 'phase1.assertion.passed' : 'phase1.assertion.failed',
    );
  } catch (error) {
    infrastructureFailure ??= schemaV2
      ? new Error(schemaV2FailureDiagnostic(error, activeStage), { cause: error })
      : error;
    runSchemaV2FinalizationOperation(
      'failure-assertions',
      () => fillMissingAssertions(results, 'failed', 'phase1.assertion.failed'),
      infrastructureFailure,
    );
  }

  if (macosKeychainSession !== undefined) {
    try {
      macosKeychainSession.close();
    } catch (error) {
      infrastructureFailure ??= schemaV2
        ? new Error(schemaV2FailureDiagnostic(error, 'phase1.stage.native-scenarios.failed'), {
            cause: error,
          })
        : error;
      runSchemaV2FinalizationOperation(
        'native-cleanup-assertions',
        () => {
          for (const [id, assertion] of results) {
            if (assertion.status === 'passed') {
              results.set(id, makeAssertion(id, 'failed', 'phase1.assertion.failed'));
            }
          }
        },
        infrastructureFailure,
      );
    }
  }

  runSchemaV2FinalizationOperation(
    'required-assertions',
    () => {
      if (!results.has('phase1.native.missing-keychain-trust')) {
        addAssertion(
          results,
          'phase1.native.missing-keychain-trust',
          'blocked',
          'phase1.producer.native-trust-fixture-unavailable',
        );
      }
      if (!results.has('phase1.compat.api-major-min-client')) {
        addAssertion(
          results,
          'phase1.compat.api-major-min-client',
          'failed',
          'phase1.assertion.failed',
        );
      }
      fillMissingAssertions(results, 'blocked', 'phase1.assertion.blocked');
    },
    infrastructureFailure,
  );

  try {
    await executionRoot.cleanup();
  } catch (error) {
    infrastructureFailure ??= schemaV2
      ? new Error(schemaV2FailureDiagnostic(error, 'phase1.stage.execution-root-cleanup.failed'), {
          cause: error,
        })
      : error;
    runSchemaV2FinalizationOperation(
      'execution-cleanup-assertions',
      () => {
        for (const [id, assertion] of results) {
          if (assertion.status === 'passed') {
            results.set(id, makeAssertion(id, 'failed', 'phase1.assertion.failed'));
          }
        }
      },
      infrastructureFailure,
    );
  }

  const report = await runSchemaV2StageAsync('phase1.stage.evidence-authority.failed', () =>
    withOwnedArtifactRoot(reportRoot, async () => {
      const completedReport = runSchemaV2PreflightStage(
        'phase1.stage.evidence-authority.report.failed',
        () =>
          buildPhase1Report({
            assertions: [...results.values()],
            revisions: {
              chat: lock.chat.revision,
              sdk: lock.sdk.revision,
              cave: lock.cave.revision,
              coven: lock.coven.revision,
            },
            artifactDigests,
            versions: {
              harness: schemaV2 ? PHASE1_SCHEMA_V2_HARNESS_VERSION : '1.0.0',
              node: process.versions.node,
              ...(schemaV2 && toolchain !== undefined
                ? {
                    rust: toolchain.rustVersion,
                    tauri: toolchain.tauriVersion,
                  }
                : {}),
            },
          }),
      );
      runSchemaV2PreflightStage('phase1.stage.evidence-authority.scan.failed', () =>
        scanPhase1ArtifactText(`${JSON.stringify(completedReport)}\n`),
      );

      if (schemaV2) {
        if (
          infrastructureFailure !== undefined ||
          sdkContract === undefined ||
          producer === undefined ||
          evidenceArtifacts === undefined ||
          toolchain === undefined ||
          observationTests === undefined ||
          covenProof === undefined ||
          packageObservations === undefined ||
          caveRecord === undefined ||
          nativeProof === undefined ||
          roots === undefined ||
          verifiedIdentities === undefined ||
          operatorBefore === undefined ||
          operatorHomes === undefined
        ) {
          throw wrapInfrastructureFailure(
            infrastructureFailure ?? new Error('Schema-v2 evidence prerequisites were incomplete.'),
            completedReport,
          );
        }
        // Placed after the infrastructure guard above so a genuine
        // infrastructure failure keeps its own attribution instead of surfacing
        // as the assertions its cleanup flipped to failed.
        requirePassingPrimaryAssertions(completedReport);
        const operatorAfter = runSchemaV2PreflightStage(
          'phase1.stage.evidence-authority.operator-state.failed',
          () => captureOperatorFilesystemState(operatorHomes),
        );
        const isolation = runSchemaV2PreflightStage(
          'phase1.stage.evidence-authority.isolation.failed',
          () =>
            buildIsolationEvidence({
              operatorBefore,
              operatorAfter,
              nativeBeforeSha256: nativeProof.beforeSha256,
              nativeAfterSha256: nativeProof.afterSha256,
              opaqueIds: [
                randomBytes(16).toString('hex'),
                randomBytes(16).toString('hex'),
                randomBytes(16).toString('hex'),
                nativeProof.opaqueId,
              ],
            }),
        );
        const observedAssertions = runSchemaV2PreflightStage(
          'phase1.stage.evidence-authority.assertions.failed',
          () =>
            buildObservedSchemaV2Assertions({
              registry: sdkContract.registry,
              platform: options.platform,
              packageObservations,
              primaryReport: completedReport,
              caveRecord,
              native: nativeProof,
              coven: covenProof,
              tests: observationTests,
              scansPassed: true,
            }),
        );
        const evidence = runSchemaV2PreflightStage(
          'phase1.stage.evidence-authority.build.failed',
          () =>
            buildSchemaV2PlatformEvidence({
              primaryReport: completedReport,
              caveRecord,
              platform: options.platform,
              timing: {
                startedAt,
                completedAt: new Date().toISOString(),
              },
              sdkContract,
              observedAssertions,
              verified: {
                validator: sdkContract.validator,
                ...verifiedIdentities,
                harness: {
                  ...producer.harness,
                  invocationId: randomUUID(),
                },
                artifacts: evidenceArtifacts,
                environment: {
                  os: process.platform,
                  arch: process.arch,
                  ...toolchain,
                  nativeCustody: {
                    backend: nativeProof.backend,
                    available: true,
                  },
                  covenIdentity: {
                    backend: CANONICAL_PLATFORM_ENVIRONMENTS[options.platform].covenIdentity,
                    available: true,
                  },
                },
                isolation,
              },
            }),
        );
        const canonical = runSchemaV2PreflightStage(
          'phase1.stage.evidence-authority.serialize.failed',
          () =>
            serializeValidatedSchemaV2PlatformEvidence(evidence, {
              contract: sdkContract.contract,
              schema: sdkContract.schema,
            }),
        );
        runSchemaV2PreflightStage('phase1.stage.evidence-authority.scan.failed', () =>
          scanPhase1ArtifactText(canonical, {
            validateReport(_value, contents) {
              sdkContract.contract.parsePlatformEvidence(
                contents,
                'Chat retained schema-v2 platform evidence',
                sdkContract.schema,
              );
            },
          }),
        );
        const reportPath = resolve(reportRoot.rootPath, 'record.json');
        await runSchemaV2StageAsync('phase1.stage.evidence-authority.retain.failed', async () => {
          writeFileSync(reportPath, canonical, { mode: 0o600 });
          await reportRoot.retainSanitizedJsonReport({
            reportPath,
            destinationPath: options.outputPath,
            validateReport(_value, bytes) {
              sdkContract.contract.parsePlatformEvidence(
                bytes.toString('utf8'),
                'Chat retained schema-v2 platform evidence',
                sdkContract.schema,
              );
            },
            secretScan: ({ reportPath: scannedPath }) => {
              const contents = readFileSync(scannedPath, 'utf8');
              scanPhase1ArtifactText(contents, {
                validateReport() {
                  sdkContract.contract.parsePlatformEvidence(
                    contents,
                    'Chat retained schema-v2 platform evidence',
                    sdkContract.schema,
                  );
                },
              });
            },
          });
        });
        return evidence;
      }

      const reportPath = resolve(reportRoot.rootPath, 'report.json');
      writeFileSync(reportPath, `${JSON.stringify(completedReport, null, 2)}\n`, { mode: 0o600 });
      await reportRoot.retainSanitizedJsonReport({
        reportPath,
        destinationPath: options.retainSanitizedReport,
        secretScan: ({ artifactRoot }) => scanPhase1Artifacts({ artifactRoot }),
      });
      return completedReport;
    }),
  );

  if (infrastructureFailure !== undefined) {
    throw wrapInfrastructureFailure(infrastructureFailure, report);
  }
  return report;
}
