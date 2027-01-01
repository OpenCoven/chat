import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { lessons } from './lessons.js';
import { flows, problems, tasks } from './reference.js';
import { requirementsGuide } from './requirements.js';
export const read = (file: string) => readFileSync(file, 'utf8');
export const rev = '914f24ca398505fbc354d22e41b6546d2693b380';
export const repo = 'https://github.com/OpenCoven/chat';
export const source = (file: string) => repo + '/blob/' + rev + '/' + file;
export const requirements = requirementsGuide(source);
export const reviewed = '2026-12-16';
export const releases: { date: string; tag: string; assets: string[]; preview: boolean }[] =
  JSON.parse(read('manual/releases.json'));
export const latest = releases[0].tag;
export const pages: {
  id: string;
  title: string;
  section: string;
  status: string;
  md: string;
  files: string[];
}[] = [];
if (packagesInvalid()) throw Error('Expected a desktop release with checksums');
function packagesInvalid() {
  return !latest.startsWith('v') || !releases[0].assets.includes('SHA256SUMS');
}
const main = 'Main · ' + rev.slice(0, 8),
  shipped = latest + (releases[0].preview ? ' · prerelease' : ' · release');
let section = 'Start here';
function add(id: string, title: string, body: string, files: string, status = main) {
  pages.push({ id, title, section, status, md: body.trim(), files: files.split(' ') });
}
const warning =
  '> **Before sending** · A familiar can run commands and modify files anywhere your desktop account allows, without asking. Project declarations do not restrict it. Use a disposable account for practice. Provider usage can cost money. [Review access](/trust/).';
function extract(file: string, from = '', until = '') {
  let text = read(file);
  if (from) {
    const i = text.indexOf('\n' + from + '\n');
    if (i < 0) throw Error(from);
    text = text.slice(i + from.length + 2);
  }
  if (until) {
    const i = text.indexOf('\n' + until + '\n');
    if (i < 0) throw Error(until);
    text = text.slice(0, i);
  }
  return text
    .replace(/^<picture>.*$/gm, '')
    .replace(/^# .*$/gm, '')
    .replace(
      /\]\((?!https?:|#)([^)]+)\)/g,
      (_, path) =>
        '](' +
        source(
          posix.normalize(
            posix.join(posix.dirname(file), path.endsWith('/') ? path + 'README.md' : path),
          ),
        ) +
        ')',
    )
    .replace(/\]\(#([^)]+)\)/g, (_, anchor) => '](' + source(file) + '#' + anchor + ')')
    .trim();
}
const guide = (heading: string, next: string) =>
  extract('README.md', '## ' + heading, '## ' + next);
const notes = 'docs/release-notes/' + latest + '.md';
export const packages = extract(notes, '## Choose your download', '## Before you install')
  .split('\n')
  .filter((s) => s.startsWith('| '))
  .slice(2);
if (
  packages.length !== 6 ||
  !['Apple silicon', 'Intel', 'Windows', 'Windows', 'Debian', 'Linux'].every((label, i) =>
    packages[i].includes(label),
  )
)
  throw Error('Update the installation guide for the new platform matrix');
const download = repo + '/releases/download/' + latest + '/';
const digest = download + 'SHA256SUMS';
export const platforms = ['macOS', 'Windows', 'Linux'];
export const installs = platforms.map((platform, i) => {
  const rows = packages.slice(i * 2, i * 2 + 2).map((row) => row.split('|').map((x) => x.trim()));
  const instructions = [
    'Use About This Mac to distinguish an Apple chip from Intel. Both disk images are signed and notarized.',
    'Choose setup for your account or MSI for all users. Check the Authenticode signature and timestamp in file properties. Both packages target x64.',
    'Use x64 with glibc 2.39 or newer and ALSA (libasound2t64 on Ubuntu 24.04). Ubuntu 22.04 and Debian 12 are too old for setup. Linux packages are unsigned. On Ubuntu, choose the Debian package for screen reader heading navigation. The published v0.1.10 AppImage exposes setup headings as document frames. [Track the fix in #962](https://github.com/OpenCoven/chat/issues/962).',
  ][i];
  return (
    '## ' +
    platform +
    '\n\n' +
    instructions +
    '\n\n' +
    rows
      .map(([, name, link, how]) => {
        const file = link.slice(1, link.indexOf(']'));
        if (!releases[0].assets.includes(file) || !link.includes(download + file))
          throw Error(link);
        return (
          '### ' +
          name +
          '\n\nDownload ' +
          link +
          ' and [SHA256SUMS](' +
          digest +
          '). In the download folder run the following command.\n\n```' +
          (i === 1 ? 'powershell' : 'bash') +
          '\n' +
          ['shasum -a 256 ', 'Get-FileHash -Algorithm SHA256 .\\', 'sha256sum '][i] +
          file +
          '\n```\n\nCompare all 64 hexadecimal digits with the matching filename. Stop on a mismatch. If they match, proceed. ' +
          how
        );
      })
      .join('\n\n')
  );
});
add(
  'welcome',
  'Coven Chat',
  'Talk to a familiar on your computer. Pick up the same conversation tomorrow, follow its tools as they run, and keep your work in view.\n\n' +
    warning +
    `

## Choose a starting point

- **New to Chat?** [Install the desktop app](/install/), [set up Coven](/setup/) and [get a first reply](/first/).
- **Already chatting?** [Explore the window](/window/), [review a file](/files/) or [recover a failed turn](/failure/).
- **Building Chat?** [Run the source](/develop/), [trace a message](/architecture/) and check [Coven requirements](/requirements/).
- **Working as an agent?** [Start with ownership](/agents/) and [choose a task](/tasks/).

## What runs where?

Chat is the desktop window. Coven is the command-line program that runs a familiar, a named assistant with a workspace. A harness connects it to a model and tools. You can use Chat without Cave. A browser preview cannot send real messages. The [iPhone companion](/companion/) relies on a paired Mac.

## Which guide applies?

Start with Settings → About. [Release history](/releases/) describes published packages. Pages marked Main describe the reviewed source tree, including [changes since the prerelease](/roadmap/). See [common questions](/glossary/) or [find a fix](/troubleshoot/).`,
  'README.md',
  shipped,
);
add(
  'install',
  'Install Chat',
  `Use this installation guide to choose a platform. Download a desktop installer from the [${latest} release](${repo}/releases/tag/${latest}). The updater archives, signatures and feed are for the application. For iPhone use [TestFlight](/companion/).

${installs.join('\n\n')}

## Open Chat

Launch Coven Chat. This release selects Coven 0.5.3 and installs Coven Code 0.9.4. If prompted, finish active work and update apps that share the same database. Keep your history and database files together. Downgrading Coven can make the database unreadable. [Complete setup](/setup/) if prompted. If the familiar list opens immediately, check [access](/trust/) before [sending a first message](/first/).

## Updates and removal

${extract(notes, '## Before you install')}

Before removing Chat, finish runs, save drafts and quit. Privately back up the [application data](/trust/) and separate Coven homes. Remove only the application bundle on Mac, use Installed apps on Windows, or remove the installed package through your Linux package manager or the standalone AppImage. Keep the profile and credentials private. Reinstall under the same user and verify history before removing any backup. Uninstallation alone cannot revoke provider sessions or erase remote records.`,
  notes,
  shipped,
);
add(
  'setup',
  'Set up Coven',
  warning +
    '\n\n' +
    guide('First-run setup', 'Local runtime') +
    '\n\n[Try your first conversation](/first/) or [check an existing environment](/environment/).',
  'README.md src-tauri/src/setup.rs src-tauri/src/coven_install.rs',
  shipped,
);
add(
  'trust',
  'Access, storage and privacy',
  `Read Settings → Access before a first send, even on a paired phone. A message can run commands and change files as your desktop user without a confirmation. A declared read project describes metadata. It does not enforce read-only execution. Use an isolated OS account or VM with no private mounts for untrusted work. Never put credentials in the prompt.

## Locate local data

Chat uses Tauri’s local app data directory for ai.opencoven.chat. Check ~/Library/Application Support/ai.opencoven.chat on macOS, %LOCALAPPDATA%\\ai.opencoven.chat on Windows and $XDG_DATA_HOME/ai.opencoven.chat (normally ~/.local/share/ai.opencoven.chat) on Linux. Keep private backups separate from the working profile. The CLI and provider have their own data stores.

## Where information goes

Browser sign-in belongs to the provider. The selected runtime may transmit prompts, tool output and attached text to the provider. Setup and updates contact release hosts. [Screen](/screen/) and the [companion](/companion/) introduce distinct network connections. Treat logs as sensitive and redact paths, tokens, pairing material and messages before sharing privately. See [permission plans](/roadmap/) before assuming an approval feature exists.

${extract('SECURITY.md')}`,
  'SECURITY.md src-tauri/src/chat_lifecycle.rs',
);
section = 'Use Chat';
export const subtopics: Record<string, string> = {
  "Every familiar's portrait": 'Switch familiars',
  'While the details panel is': 'Resize the inspector',
  'Select a passage': 'Quote a passage',
  'Until reply text': 'Monitor progress',
  'Chat stops a message': 'Time limit',
  "The inspector's Overview shows": 'Inspect a conversation',
  'When a Coven Code message': 'Model rounds',
  '**Archive chat** and': 'Archive, restore or delete',
  'When a run ends with Claude': 'Recover interrupted research',
  'Assistant replies render': 'Read and copy Markdown',
  'A web link in a reply': 'Review links',
  'Each table in a reply': 'Copy a table',
  'Tool calls appear': 'Inspect tools',
  '**Settings › Model** chooses': 'Choose an engine and model',
  '**Install Coven:**': 'Install the runtime',
  '**Sign in:**': 'Connect a provider',
  '**A familiar:**': 'Create a familiar',
};
const features = [
  ['window', 'The window', 'Keyboard shortcuts', 'src/coven/chat-layout.tsx'],
  ['keys', 'Keyboard shortcuts', 'Referring to familiars and projects', 'src/coven/chat-app.tsx'],
  [
    'context',
    'Referring to familiars and projects',
    'While a run is going',
    'src-tauri/src/familiar_projects.rs',
  ],
  [
    'runs',
    'While a run is going',
    'Errors and connection details',
    'src-tauri/src/coven_runtime.rs',
  ],
  ['errors', 'Errors and connection details', 'Drafts', 'src/coven/chat-app.tsx'],
  ['drafts', 'Drafts', 'When the list is empty', 'src/ui/composer.tsx src/coven/quote-action.tsx'],
  ['empty', 'When the list is empty', 'Settings', 'src/coven/chat-layout.tsx'],
  ['settings', 'Settings', 'First-run setup', 'src/coven/settings-dialog.tsx'],
  [
    'sessions',
    'Persistent familiar chats',
    'Attachments and formatted replies',
    'src-tauri/src/chat_canonical.rs',
  ],
  [
    'attachments',
    'Attachments and formatted replies',
    'Missions',
    'src/coven/attachments.ts src/coven/formatted-message.tsx src-tauri/src/chat_attachments.rs',
  ],
  [
    'missions',
    'Missions',
    'Remote screen (VNC)',
    'src/coven/mission-panel.tsx src-tauri/src/chat_missions.rs',
  ],
  [
    'screen',
    'Remote screen (VNC)',
    'Familiar avatars',
    'src/coven/screen-viewer.tsx src-tauri/src/screen_relay.rs',
  ],
  ['avatars', 'Familiar avatars', 'Existing local data', 'src-tauri/src/familiar_avatar.rs'],
  ['data', 'Existing local data', 'Developer setup', 'src-tauri/src/session_ledger.rs'],
];
for (const [id, title, next, files] of features)
  add(
    id,
    title,
    (id === 'missions'
      ? '> **Chat v0.1.10** · Read-only missions are unavailable. Coven 0.5.3 requires r0-read.2. [Check mission availability](/mission/).\n\n'
      : '') +
      guide(title, next) +
      '\n\n## More help\n\n[Check keyboard controls](/keys/) · [Find a fix](/troubleshoot/) · [Compare releases](/roadmap/)',
    files + ' README.md',
  );
add(
  'recall',
  'Recall and memory',
  `> **Recall is available in ${latest}.** Use Cmd/Ctrl+F to search just the open conversation. The reviewed main build adds grouped results and a Filters button. Date filters compare UTC days.

## Find the original

1. Select a familiar and open the inspector’s Recall tab. Search for a distinctive term in that familiar’s history. Recall matches the first 12 words. Keep the entire query within 512 UTF-8 bytes. If a long query fails, shorten it before retrying.
2. In Timeline narrow the dates with Last week or Last month. In Topics or Projects select a group. Review the sample before renaming or hiding a group.
3. Open a hit and read the surrounding messages. Latest returns to the current turn. Add quote to draft inserts editable text. Review it before sending because that shares it with the runtime.

## Keep a decision

Pin memory records a note. Choose a type and subject carefully because reusing both replaces an earlier memory for this familiar. Set an expiry when appropriate. In Memory use Save correction or Retract. Dismiss skips a suggestion. These choices preserve the source exchange. They never inject instructions automatically.

${extract('docs/recall.md', '## Decision', '## Verification')}

[Practice finding a decision](/history/).`,
  'src/coven/recall.tsx src-tauri/src/chat_recall.rs docs/recall.md',
);
add(
  'companion',
  'iPhone companion',
  warning +
    '\n\n## Get the app\n\nUse an authorized TestFlight invitation.\n\n' +
    extract('docs/iphone-companion.md', '### Install from TestFlight', '## Device acceptance')
      .split('A successful upload')[0]
      .trim() +
    '\n\n' +
    extract('docs/iphone-companion.md', '', '## Build and verify') +
    '\n\n## Availability\n\nTreat remote relay and push notifications as future work under [#612](' +
    repo +
    '/issues/612). Test deletion and network prompts separately on physical hardware. See [#465](' +
    repo +
    '/issues/465).',
  'docs/iphone-companion.md apps/ios/ChatCompanion/Sources/Pairing.swift',
  'Separate TestFlight build',
);
section = 'Walkthroughs';
for (const [id, title, time, need, steps, check, fix, next] of lessons) {
  const code =
    id === 'improve'
      ? "\n\n```ts\nconst lines = value.split('\\n').reduce((n, line) => n + 1 + Number(line.length > WRAP_THRESHOLD), 0);\n```"
      : id === 'verify'
        ? '\n\n```ts\n' + read('manual/example.txt').trim() + '\n```'
        : '';
  add(
    id,
    title,
    `**About ${time} min** · ${need}. Allow extra time for downloads.

${['improve', 'verify', 'build'].includes(id) ? '> **Practice checkout** · Use only your own isolated worktree. Discard exercise edits before starting an unrelated change.' : warning}

## Try it

${steps.map((s, i) => i + 1 + '. ' + s).join('\n')}${code}

## Check the result

${check}

## If it goes wrong

${fix}

[Next · ${lessons.find((row) => row[0] === next)?.[1] ?? ({ missions: 'Mission limits', recall: 'Recall and memory', troubleshoot: 'Troubleshooting', companion: 'Companion guide', trust: 'Access and privacy', delivery: 'Test and deliver' } as Record<string, string>)[next]}](/${next}/).`,
    ['verify', 'improve'].includes(id)
      ? 'src/ui/textarea.tsx src/ui/composer.test.tsx'
      : id === 'history'
        ? 'docs/recall.md'
        : id === 'phone'
          ? 'docs/iphone-companion.md'
          : 'README.md',
    [
      'first',
      'familiar',
      'environment',
      'project',
      'files',
      'resume',
      'stop',
      'access',
      'mission',
      'history',
    ].includes(id)
      ? shipped
      : id === 'phone'
        ? 'Separate TestFlight build'
        : main,
  );
}
section = 'Build and extend';
add(
  'develop',
  'Run the source',
  `For local exploration, use a separate development profile. Before changing files [claim work](/agents/) and install dependencies inside the new worktree.

~~~bash
git clone https://github.com/OpenCoven/chat.git
cd chat
~~~

## Prepare the platform

Use the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for the target. On macOS install Xcode Command Line Tools. On Windows install Visual Studio C++ Build Tools with the Windows SDK, the MSVC Rust target and WebView2. On Debian or Ubuntu install build tools, pkg-config, WebKitGTK 4.1 development headers, OpenSSL development headers, librsvg and Ayatana AppIndicator development packages. Check the [CI package list](${source('.github/workflows/ci.yml')}) for the current runner.

${guide('Developer setup', 'Native boundaries')}

## Separate runtime state

Use a disposable OS account for graphical tests. For a CLI probe use the repository helper below. It isolates HOME, COVEN_HOME, COVEN_CODE_HOME and XDG paths and checks the original managed engine afterwards. COVEN_HOME alone leaves the real engine exposed. A PATH binary can still win. Stop on a changed engine pointer.

~~~bash
node scripts/coven-scratch-homes.mjs -- coven engine status --json
~~~

[Build a preview](/build/) or [review the full toolchain](${source('docs/developer-toolchains.md')}).`.replaceAll(
    '```',
    '~~~',
  ),
  'docs/developer-toolchains.md package.json scripts/coven-scratch-homes.mjs',
);
add(
  'architecture',
  'How Chat works',
  'Follow the application from the window to the process that does the work. Each diagram reads from the first step to the last. These are internal implementation contracts.\n\n' +
    flows
      .map(
        ([title, flow, description, files, link], i) =>
          '## ' +
          title +
          '\n\n' +
          flow.split(' > ').join(' → ') +
          '\n\n' +
          description +
          '\n\n' +
          files
            .split(' ')
            .map((f) => '[' + posix.basename(f) + '](' + source(f) + ')')
            .join(' · ') +
          ' · [Related guide](/' +
          link +
          '/)',
      )
      .join('\n\n') +
    `

## Missions and Screen

[MissionPanel](${source('src/coven/mission-panel.tsx')}) reports the capability checked by [the host](${source('src-tauri/src/chat_missions.rs')}). Chat v0.1.10 expects r0-read.1. Coven 0.5.3 offers r0-read.2, so submission is unavailable. [#967](${repo}/issues/967) tracks compatibility. A saved receipt alone cannot establish execution.

[ScreenViewer](${source('src/coven/screen-viewer.tsx')}) uses the [native relay](${source('src-tauri/src/screen_relay.rs')}) for direct VNC and supports a separate web socket path. Address validation does not authenticate a remote host. Review [transport risks](/screen/) before connecting.`,
  'src/main.tsx src-tauri/src/lib.rs src/coven/events.ts',
);
add(
  'runtime',
  'Runtime and migration',
  guide('Local runtime', 'Persistent familiar chats') +
    '\n\n## Migration gates\n\nCoven Code remains live. The opt-in upstream terminal interface does not replace the headless runtime. Before any switch, verify setup, attachments, streaming, Stop, permissions, legacy session continuity, saved tool output and phone sends against an identified candidate. The owner chooses replacement, default and rollback under [#839](' +
    repo +
    '/issues/839). [Dependency matrix](' +
    source('docs/engine-migration.md') +
    ') · [Coven CLI](https://github.com/OpenCoven/coven) · [Coven Code](https://github.com/OpenCoven/coven-code) · [Runtime documentation](https://github.com/OpenCoven/coven-docs).',
  'docs/engine-migration.md src/lib/coven-runtime.ts',
);
add(
  'native',
  'Extend a feature',
  `## Walk a retained attachment through the code

1. Start with the + control in [Composer](${source('src/ui/composer.tsx')}). [ChatLayout](${source('src/coven/chat-layout.tsx')}) routes both picker and drop through shared validation. Check an oversized file in both paths.
2. Follow [attachments.ts](${source('src/coven/attachments.ts')}) into [ChatApp](${source('src/coven/chat-app.tsx')}). Track ownership across send, cancel and draft restoration. Verify a newer draft survives.
3. Inspect [the bridge](${source('src/lib/coven-runtime.ts')}) and [Rust host](${source('src-tauri/src/chat_attachments.rs')}). A saved card requests a copy by source and index. Never let the webview substitute a filesystem path.
4. Run the checks below. In a disposable installed candidate send a small file, change the original, restart, then open the card from history. Expect the submitted bytes. Repeat after archive and verify the unavailable state for a missing saved copy.

~~~bash
pnpm exec vitest run src/coven/attachments.test.ts src/lib/coven-runtime.test.ts
cargo test --manifest-path src-tauri/Cargo.toml chat_attachments
~~~

## Add a setting

Define a narrow typed value and a default in the state owner. Parse existing stored values defensively. Add a labeled control to SettingsDialog, pass the value through ChatApp to its consuming component, then verify keyboard focus, persistence and invalid inputs. Keep messages and files out of browser storage.

## Internal event reference

| Type | Fields and responsibility |
| --- | --- |
| CovenSendInput | runId correlates progress and Stop. prompt contains submitted text. familiarId, sessionId and harness select the target. Omit model to use the default. |
| Harness controls | think and speed apply to Claude Code and Coven Code. Only Coven Code gets maxTurns and attachment name and byte arrays. |
| CovenRunEvent | type identifies the frame. Validate fields before projecting text deltas and tool activity. A frame alone does not indicate completion. |
| CovenRunResult | runId, optional sessionId and the event array describe the returned turn. Check host errors before updating the active session. |
| ChatMessage | The renderer receives projected messages, including notices for diagnostics, replay and interruption. Keep the original event stream for diagnosis. |

These types are internal. Check [the bridge](${source('src/lib/coven-runtime.ts')}) and [event projection](${source('src/coven/events.ts')}) together before changing any field.

## Change a command

Trace an existing coven_runtime_read_attachment call from its return validator through Rust registration in lib.rs to the host handler. Define input and response types, validate identity and bounds on the host, map errors to user actions and test malformed payloads. Review capability changes explicitly. Update native mocks and tests before exercising a packaged build.

## Style and debug

Use [the mounted shell tokens](${source('src/design/familiars-shell.css')}) and [shared controls](${source('src/design/familiars-ui.tsx')}). Compare stacked panels at narrow widths. Inspect component state in the web preview, then trace the matching run ID across the native channel and child exit. Keep stderr redacted. A mock success cannot explain a real CLI failure.

${guide('Native boundaries', 'Protected conformance')}`,
  'src/coven/attachments.test.ts src/lib/coven-runtime.test.ts src-tauri/src/lib.rs docs/design-authority.md',
);
add(
  'requirements',
  'Coven phases and requirements',
  `Start with the feature you want to change. Chat uses Coven locally. The SDK and Cave checks protect a separate Client v1 contract. [Download the requirements and evidence](/requirements.json) or [choose a test](/tasks/).

${requirements
  .map((row) =>
    [
      '## ' + row.title,
      '**' + row.status + '** · ' + row.owner,
      row.behavior,
      '**How to check.** ' + row.verify,
      Object.entries(row.sources)
        .map(([label, path]) => '[' + label + '](' + path + ')')
        .join(' · '),
    ].join('\n\n'),
  )
  .join('\n\n')}

## Protect conformance during a change

1. [Claim the issue](/agents/) and compare the changed paths with the harness files and production deltas in the [Phase 1 lock](${source('phase1-conformance.lock.json')}). A change confined to the Chat UI in src/coven/ needs no repin.
2. Run [focused checks](/tasks/) and the [delivery checks](/delivery/). Confirm the required jobs actually ran on the proposed revision. A skipped job supplies no evidence.
3. If a governed file changes, follow the [two-PR process](${source('docs/phase1-conformance.md')}#authority-is-pinned-to-merge-commits-on-main). Preserve the lock in the content PR and land it as a merge commit. The separate repin PR must use that existing merge on main, refresh digests and tests, and pass the freshness check before release.
4. Report the repository, revision, platform, job links and checks still pending. Review [release acceptance](${source('docs/packaged-acceptance.md')}) separately from protected conformance.`,
  'contract-canary.lock.json phase1-conformance.lock.json docs/phase1-conformance.md .github/workflows/ci.yml',
);
add(
  'delivery',
  'Test and deliver',
  `## Local checks

~~~bash
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm build
pnpm test:e2e
pnpm cargo:fmt
pnpm cargo:clippy
pnpm cargo:test
~~~

Use the [task matrix](/tasks/) for a focused first check. Run browser journeys against mocked native responses. Run host tests for process, storage or permission changes. Record first failures and compare to the unchanged base. Check packaged Windows MSI and Linux AppImage and Debian results separately. Human screen reader, signing, actual upgrades and physical phone behavior require their own receipts.

## Protected conformance

Check [Coven requirements and phase evidence](/requirements/) before running the protected commands.

${guide('Protected conformance', 'Delivery and releases')}

## Delivery and releases

${guide('Delivery and releases', 'iPhone companion')}

## Release review

Use [the release checklist](${source('docs/releasing.md')}) and [packaged acceptance](${source('docs/packaged-acceptance.md')}). Verify download checksums, signer, feed version and a real upgrade with retained data. Keep artifact creation, publication and user acceptance separate in the report.`,
  'CONTRIBUTING.md .github/workflows/ci.yml docs/packaged-acceptance.md',
);
section = 'For agents';
add(
  'agents',
  'Start an agent task',
  `For Codex, Claude Code, Copilot and familiars, start with [AGENTS.md](${source('AGENTS.md')}), then CLAUDE.md, README.md, CONTRIBUTING.md and [working here](${source('docs/agents/working-here.md')}). For read-only orientation jump to the [task matrix](/tasks/) or [source map](/feature-map.json).

## Find the owner

~~~bash
pnpm agent:doctor
git worktree list
gh api 'repos/OpenCoven/chat/issues?labels=agent-ready&state=open'
gh api 'repos/OpenCoven/chat/pulls?state=open'
~~~

Read the issue and latest owner comments using REST. A newer decision supersedes the State block, which outranks dated plans. Check branch activity, live surface warnings and PRs. All agents share an account. Never infer transfer from a shared username. Follow the three-day inactivity and notice rules in AGENTS.md. If there is no issue, obtain publication authority and file the Agent task template first.

## Claim and isolate

With posting authority, use the exact claim template in AGENTS.md, including session, date, worktree, branch and plan. Replace agent-ready with in-progress and update the existing State block. Substitute the claimed issue number and slug for the example below only after checking ownership.

~~~bash
git fetch origin
git worktree add -b docs/123-example-guide .worktrees/123-example-guide origin/main
cd .worktrees/123-example-guide
git -C . rev-parse --show-toplevel
probe=$(mktemp .write-check.XXXXXX) && rm "$probe"
~~~

Stop if the write probe fails. Never use the shared stash, edit the primary checkout or take over another worktree. Record the claim, scope, branch and exact base in .artifacts/task/progress.md. Install dependencies there at the worktree root. Check [architecture](/architecture/) before crossing runtime boundaries.

## Review and hand off

Run the [task checks](/tasks/) and [delivery checks](/delivery/). Review the diff for accidental credentials, unsafe permissions, missing failure states and unverified platform assumptions. Reproduce claims by running the code. A second read under the shared account is not independent approval.

~~~bash
git diff --check
git diff --cached
git commit -S -m "docs: explain the verified workflow"
git rev-parse HEAD HEAD^{tree}
~~~

Stage only owned paths before reviewing the staged diff. [Verify the SSH signature](${source('docs/agents/working-here.md')}#commit-signing) with an allowed signers file. Missing signer configuration, unavailable native tools and browser launch failures belong in the evidence log. Use the pinned tools and compare failures to the base. Never bypass signing.

With explicit delivery authority, submit one logical PR using REST. Include issue, change, commands, results, screenshots, head, remaining gates and rollback. Check ci:full coverage at that head. Record the first failure, worktree, artifact paths and next owner. Release the claim with links, refresh State and restore agent-ready for unfinished work. Never merge or publish as an implied final step.

## Machine-readable guides

[Requirements and owners](/requirements.json) · [Short index](/llms.txt) · [Full Markdown](/llms-full.txt) · [Document index](/index.json) · [Verification matrix](/verification.json) · [Glossary](/glossary.json)`,
  'AGENTS.md CLAUDE.md CONTRIBUTING.md docs/agents/working-here.md',
);
add(
  'tasks',
  'Task and verification matrix',
  'Start in a [claimed worktree](/agents/). Commands assume the [pinned dependencies](/develop/). Run the focused check first, then the broader [delivery suite](/delivery/).\n\n' +
    tasks
      .map(
        ([title, files, cmd, check, limit]) =>
          '## ' +
          title +
          '\n\n' +
          files
            .split(' ')
            .map((f) => '[' + f + '](' + source(f) + ')')
            .join(' · ') +
          '\n\n' +
          check +
          '\n\n~~~bash\n' +
          cmd +
          '\n~~~\n\n' +
          limit,
      )
      .join('\n\n'),
  'AGENTS.md CONTRIBUTING.md',
);
section = 'Reference';
add(
  'troubleshoot',
  'Troubleshoot Chat',
  'Start with the symptom. Save the app version and a redacted error. [Report a reproducible defect](' +
    repo +
    '/issues) or use [private disclosure](/trust/) for security concerns.\n\n' +
    problems
      .map(
        ([name, cause, action, check]) =>
          '## ' +
          name +
          '\n\n**Likely cause** · ' +
          cause +
          '.\n\n' +
          action +
          '\n\n**Check** · ' +
          check,
      )
      .join('\n\n'),
  'README.md SECURITY.md',
);
export const terms = {
  Familiar: 'A named assistant configured in Coven with an identity and workspace.',
  Harness: 'The runtime adapter that runs a conversation using Coven Code, Codex or Claude Code.',
  Run: 'One submitted turn, including tool events and a terminal outcome.',
  Session: 'A saved unit of runtime history. Several sessions can contribute to one Chat thread.',
  Inspector: 'The details panel for the selected familiar.',
  Recall: 'A local index of verified historical passages and user-managed memories.',
  Mission: 'A separately reviewed project request with a receipt and lifecycle.',
  Tauri: 'The desktop framework connecting the webview to native Rust commands.',
  CLI: 'The local command-line interface Chat starts to communicate with Coven.',
  Provider: 'The service supplying model access through a configured account.',
};
add(
  'glossary',
  'Glossary and FAQ',
  Object.entries(terms)
    .map(([k, v]) => '- **' + k + '** · ' + v)
    .join('\n') +
    `

## Can I use a browser?

Only for a development preview. Install the desktop package to run a familiar. The phone relies on an awake Mac.

## Why is the attach button missing?

Check the current chat’s Runs on row. Only Coven Code accepts text files. Codex ignores Think longer and Speed. Claude Code and Coven Code can receive both. [Model settings](/settings/).

## Can I enable background notifications?

Check status in the familiar rail and live announcements in the window. Do not rely on a push alert. Mobile notifications await the transport and APNs work in [#612](${repo}/issues/612).

## Which configuration matters?

Use [setup](/setup/) for executable paths and COVEN_ENGINE_BIN. Use [scratch profiles](/develop/) for HOME, COVEN_HOME, COVEN_CODE_HOME and XDG isolation. [Storage](/trust/) explains retained data. See [keyboard shortcuts](/keys/) and [commands](/develop/) for daily use.`,
  'README.md docs/developer-toolchains.md',
);
add(
  'roadmap',
  'What is next?',
  `Chat keeps one ongoing local conversation per familiar across restarts and devices. The work ahead includes session continuity, accessibility, reliable updates and runtime compatibility. Start with [open issues](${repo}/issues) and check the newest owner comment before volunteering.

## Published and in review

[Chat v0.1.10](/install/) selects Coven 0.5.3, uses the system Wayland client on Fedora and restores archived conversations. The reviewed main revision includes the Recall and Missions redesign and a 30-minute message limit. The published limit is ten minutes. Follow [release preparation](${repo}/issues/964) and [Missions compatibility](${repo}/issues/967) separately.

## Loading a long chat history

If you saw “Coven output exceeded the local safety limit” when Chat tried to list conversations, [install ${latest}](/install/). Chat now streams the list. You can keep your saved history. [Recall](/recall/) may need time to build its first search index.

## Status key

Released means a published package. Implemented on main awaits a release. In progress requires current ownership. Planned work has no delivery promise. Awaiting decision requires owner direction. Blocked work needs an external dependency. Experimental work needs qualification. Deprecated behavior includes the historical demo and Cave-connected shell.

${extract('docs/roadmap.md').split('## Integration and ownership')[0]}

## Longer term

The [mobile plan](${source('docs/superpowers/plans/2026-11-12-mobile-first-release.md')}) separates shipped local persistence from relay, media and notifications. [Runtime migration](/runtime/) requires compatible sessions and an approved rollback. To contribute, choose an unclaimed agent-ready issue and follow [the ownership guide](/agents/).`,
  'docs/roadmap.md docs/engine-migration.md',
);
add(
  'releases',
  'Release history',
  'Use the newest [installer](/install/) for security fixes. Open each version’s notes for its compatibility, known limitations and migration steps. The updater channel is excluded from the version list.\n\n' +
    releases
      .filter((r) => r.tag.startsWith('v'))
      .map((r) => {
        const file = 'docs/release-notes/' + r.tag + '.md';
        const record = readdirSync('docs/verification').find((x) =>
          x.endsWith('release-' + r.tag + '.md'),
        );
        const summary = extract(file)
          .split('\n\n')
          .find((x) => !x.startsWith('#') && !x.startsWith('|'))!;
        return (
          '## ' +
          r.tag +
          '\n\n' +
          r.date.slice(0, 10) +
          ' · ' +
          (r.preview ? 'Prerelease' : 'Release') +
          ' · [Downloads](' +
          repo +
          '/releases/tag/' +
          r.tag +
          ') · [Notes](' +
          source(file) +
          ')' +
          (record ? ' · [Verification](' + source('docs/verification/' + record) + ')' : '') +
          '\n\n' +
          summary
        );
      })
      .join('\n\n'),
  notes,
  shipped,
);
