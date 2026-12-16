const org = 'https://github.com/OpenCoven/';
const chat = org + 'chat/';
const coven = org + 'coven/';
const upstream = coven + 'blob/e82c076c78338dc34246ff0a41a6abec70cc7088/docs/';
const jobs = chat + 'actions/runs/49128017320/job/';

// Keep run evidence tied to its original revisions even when the manual advances.
export const requirements = [
  {
    title: 'Desktop runtime and access',
    status: 'Implemented',
    owner: 'Chat and Coven',
    behavior:
      'Chat renders the conversation, starts and stops the local CLI through Tauri and shows the events it receives. Coven runs the familiar through its harness. The harness maintains the session and tool results. The desktop runs with your account’s access. A project selection does not restrict file access.',
    verify:
      'Trace a send from the TypeScript bridge through the Rust host to coven run. In a disposable account check Stop, restart and continuation with a saved tool result. Keep permission asking disabled pending owner approval.',
    sources: {
      'Send path': 'src/lib/coven-runtime.ts',
      'Native host': 'src-tauri/src/coven_runtime.rs',
      'Client responsibilities': upstream + 'CLIENT-INTEGRATION.md',
      'Access decision': chat + 'issues/573',
    },
  },
  {
    title: 'Engine compatibility and migration',
    status: 'Migration awaits a decision',
    owner: 'Coven and Chat',
    behavior:
      'Chat v0.1.10 selects Coven 0.5.3 and requires Coven Code 0.9.4 or newer. Existing installations can differ. Coven Code remains supported alongside Codex and Claude Code. Changing the default engine requires an owner decision.',
    verify:
      'Read coven --version and the capabilities reported during setup. Check that both adapter and engine support run-budget v1. Before changing defaults, obtain the runtime decision and test session resumption, permissions and rollback on desktop and paired mobile.',
    sources: {
      'Setup contract': 'README.md',
      'Published runtime': 'docs/verification/2026-12-14-release-v0.1.10.md',
      'Migration plan': 'docs/engine-migration.md',
      'Runtime decision': coven + 'issues/1994',
    },
  },
  {
    title: 'Missions and handoffs',
    status: 'Read-only missions unavailable in v0.1.10',
    owner: 'Chat and Coven',
    behavior:
      'Chat v0.1.10 expects r0-read.1. Coven 0.5.3 offers r0-read.2, so Chat cannot submit a read-only mission. Keep existing records. A receipt alone cannot confirm execution. Handoffs still need owner decisions.',
    verify:
      'Check the installed CLI version and the availability notice. For older submissions, compare the saved mission with the CLI record before retrying. Require upstream identity and restart evidence before treating a recovered request as bound to the intended context.',
    sources: {
      'Format compatibility': chat + 'issues/967',
      'Mission recovery': chat + 'issues/155',
      'Upstream contract': coven + 'issues/1608',
      Handoffs: chat + 'issues/782',
    },
  },
  {
    title: 'Paired iPhone access',
    status: 'Local host implemented, device checks pending',
    owner: 'Chat and Coven',
    behavior:
      'The iPhone companion pairs with a Mac running Chat. The Mac hosts the conversation and invokes Coven. Remote relay, richer media and push notifications remain future work.',
    verify:
      'Record both signed builds. On a physical device check pairing, reconnect, history and recovery. Revoke the pairing and verify the old credential no longer works. Require an authenticated transport from Coven before qualifying relay behavior.',
    sources: {
      'Companion guide': 'docs/iphone-companion.md',
      'Mobile acceptance': chat + 'issues/612',
      'Transport dependency': coven + 'issues/1744',
    },
  },
  {
    title: 'Phase 0 contract canary',
    status: 'Passed on Chat fd31c14d',
    owner: 'Chat, SDK and Cave',
    behavior:
      'The canary checks packed SDK artifacts and the Client v1 fixture against pinned sources. SDK cd10a3fa and Cave ecdcdcf8 were the reviewed inputs. This check does not connect the desktop to a live Cave instance.',
    verify:
      'Use the exact SDK and Cave checkouts in the canary lock. Run the contract canary command in the delivery guide. If a digest differs, inspect the packed files and fixture provenance before proposing any lock change.',
    sources: {
      'Canary lock': 'contract-canary.lock.json',
      'Passing canary job': jobs + '151124261919',
    },
  },
  {
    title: 'Phase 1 packaged conformance',
    status: 'macOS passed on Chat fd31c14d',
    owner: 'Chat, SDK, Cave and Coven',
    behavior:
      'The macOS job exercised the frozen Chat consumer dabcdd47 with harness f86a7950 and pinned upstream components. The protected three-platform run passed on November 9, 2026 at f34022ac. Since then the CI workflow and native files have changed. That older run cannot qualify today’s desktop installer.',
    verify:
      'Compare the independent Phase 1 lock to the job revisions. Use its frozen consumer dependency lock. Follow the platform guide for the launcher and require separate protected evidence for Windows, Linux, macOS and the aggregate result.',
    sources: {
      'Phase 1 lock': 'phase1-conformance.lock.json',
      'Platform guide': 'docs/phase1-conformance.md',
      'Passing macOS job': jobs + '151125716645',
      'Historical matrix': chat + 'actions/runs/42558538262',
    },
  },
  {
    title: 'Upstream phase names',
    status: 'Separate roadmaps',
    owner: 'Coven and Coven Threads',
    behavior:
      'Coven milestone F plans four stages of orchestration covering handoff, routing, multi-instance coordination and audit. Threads has frozen phases 0 through 4. Its phase 5 still needs evidence on one common set of revisions and owner decisions on coherence and freeze.',
    verify:
      'Name the repository and the gate in a report. A Chat conformance result cannot complete a Threads phase or establish that Coven ships an orchestration feature.',
    sources: {
      'Coven milestone F': upstream + 'ROADMAP.md',
      'Threads phases':
        org + 'coven-threads/blob/38e74427c7497ed1024af9bb2721ddc104ff201e/docs/phases.md',
    },
  },
];

export function requirementsGuide(source: (path: string) => string) {
  return requirements.map((row) => ({
    ...row,
    sources: Object.fromEntries(
      Object.entries(row.sources).map(([label, path]) => [
        label,
        path.startsWith('https://') ? path : source(path),
      ]),
    ),
  }));
}
