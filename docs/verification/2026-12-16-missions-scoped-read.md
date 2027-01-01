# Missions on Coven 0.5.3

Checked on 2026-12-16 on macOS (Apple silicon) with the published Coven 0.5.3, for [#967](https://github.com/OpenCoven/chat/issues/967). Every check used a scratch `HOME` and `COVEN_HOME`. The daemon ran with the network blocked and a made-up API key, so no hosted model was called. This records what Coven and Chat did. It doesn't certify how the read limits are enforced; that is [Coven #1608](https://github.com/OpenCoven/coven/issues/1608).

## What the published binary does

The recordings are in [`coven-0.5.3-missions.json`](../../src-tauri/src/fixtures/coven-0.5.3-missions.json), and [`chat_missions_released_tests.rs`](../../src-tauri/src/chat_missions_released_tests.rs) replays them. Ids and paths in them are from the scratch home.

| Case | Answer |
| --- | --- |
| `missions envelopes` | Only `r0-read.2`, digest `bb98895d…c2a2`. `r0-read.1` and a wrong digest are refused as `CAPABILITY_UNSUPPORTED`. |
| Submit without scopes | Recorded, then settled `unavailable`. It never starts. |
| Scopes | Refused: an empty list, the whole project, a top-level folder with everything in it, `..`, absolute paths, globs, write access and more than 32. Accepted: a missing path and a `.env` file, so Chat checks for both itself. |
| Other refusals | `REVISION_CONFLICT` for a changed familiar, `VALIDATION_FAILED` for an expired request or a project inside Coven's folder, `CONCURRENCY_LIMIT` for a second mission for the same familiar and project. |
| The same request again | `replayed`, with one mission. The same key with other scopes is refused. |
| Starting | Needs Claude Code 2.1.305 for Apple silicon and a saved key. Any other version, or no key, settles `unavailable` with `authority_unavailable`, which doesn't say which was missing. Coven's source also refuses a computer with managed Claude Code settings and a 2.1.305 that isn't the pinned build; neither was recorded. |
| Cancel, time limit, failed run, or a daemon restart while running | `reconciling`, and it stays there. Coven keeps the familiar's place in that project. |
| Store upgraded from 0.5.2 | The `r0-read.1` mission still reads, with its original format. |

Both gaps, the unspecific `authority_unavailable` and the place nothing frees, are reported on [Coven #1313](https://github.com/OpenCoven/coven/issues/1313#issuecomment-7765700985).

## What the app did

`app:dev` ran against that daemon, driven through accessibility actions on its own window.

| Step | Result |
| --- | --- |
| Choose | The list left out `.env`. Changing the project emptied the choices. A project outside the familiar's own asked for typed paths. |
| Review | Showed each file and folder, Anthropic, the bill and the time limit. Coven's mission count didn't change until **Send mission**. |
| Send | *Running* within a second. A second mission in the same project was refused in plain words. |
| Cancel | Asked first, then showed *Outcome unknown*. |
| Coven stopped while running, then started | *Can't check*, with the last known state, then *Outcome unknown* two seconds after Coven returned. |
| Chat restarted | Every unsettled mission came back with its state, project and list. |
| No key, unreadable key, another Claude Code, withdrawn familiar | Each had its own notice and command. |
| Familiar changed after review | Refused, nothing recorded, and Chat asked for another review. |

![Six states of the Missions tab: the review, the cancel confirmation, typed paths, Can't check while Coven is stopped, Outcome unknown after it returns, and a withdrawn familiar](2026-12-16-missions-scoped-read.png)

Driving the app found four bugs that the tests had missed. Each now has a test, except the last, which is a layout fix checked in the app:

- A failed read ended the watch, so a card said *Running* for good after Coven restarted.
- Three saved missions were enough to exceed the host's limit of four calls at once, so the tab always reported that it couldn't load them.
- A withdrawn familiar's notice gave no way back.
- A long title pushed the cards wider than the inspector.

`app:dev` with a scratch `HOME` still lets WebKit write its own files to `~/Library/WebKit/opencoven-chat` and `~/Library/Caches/opencoven-chat`. None of the mission text typed in these checks was in them.

An independent review then found more, each fixed with a test. The main ones: a cancel sent while the run was starting was dropped, because Coven answers `CANCEL_PENDING` and acts only when the same key asks again; a cancel with no answer replaced the mission's card; and a launch Coven refused was described as one that may have run. `CANCEL_PENDING` is in Coven's source and tests, and wasn't seen live.

## Not observed

- A mission that finishes, its report and its usage. This needs a paid run. The owner is [#155](https://github.com/OpenCoven/chat/issues/155).
- A mission that ends as `cancelled` or `failed`. Coven 0.5.3 left every such run `reconciling`.
- Windows, Linux and Intel Macs. Coven starts missions only on Apple silicon.

## Run a mission

Run this from the repository root on an Apple silicon Mac with `jq`. By default it blocks the network and uses a made-up key. It downloads the published Coven and Claude Code 2.1.305 into a disposable home, sends one mission that may read one README, and prints Coven's last view. Expect `"state": "reconciling"` with `"reason": "ambiguous_execution"`.

```bash
(
  set -euo pipefail
  paid=${PAID_MISSION:-no}
  if [ "$paid" = yes ]; then key=$(pbpaste); else key=sk-ant-not-a-real-key; fi
  pin=$(node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { pinFor, pinSource } from './scripts/native-acceptance/installer-pin-source.mjs';
console.log(JSON.stringify(pinFor(readFileSync(pinSource, 'utf8'), process.arch)));
JS
  )
  asset=$(jq -er 'select(.version == "0.5.3") | .asset' <<<"$pin")
  digest=$(jq -er '.sha256' <<<"$pin")
  MISSION_KEY=$key TMPDIR=/private/tmp node scripts/coven-scratch-homes.mjs -- bash -s -- "$asset" "$digest" "$paid" <<'SH'
set -euo pipefail
cd "$HOME"
mkdir -p .local/bin Atlas
echo 'Atlas turns a folder of notes into a small website.' > Atlas/README.md
curl -fsSL --retry 3 -o cli.tar.gz "https://github.com/OpenCoven/coven/releases/download/v0.5.3/$1"
printf '%s  cli.tar.gz\n' "$2" | shasum -a 256 -c -
tar -xzf cli.tar.gz -C .local/bin
isolated() {
  env -i HOME="$HOME" COVEN_HOME="$COVEN_HOME" COVEN_CODE_HOME="$COVEN_CODE_HOME" \
    USER=scratch TMPDIR=/tmp PATH="$HOME/.local/bin:/usr/bin:/bin" "$@"
}
curl -fsSL https://claude.ai/install.sh | isolated bash -s 2.1.305
printf '%s' "$MISSION_KEY" | isolated coven automations api-key set
unset MISSION_KEY
network='(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(deny network-outbound (literal "/private/var/run/mDNSResponder"))'
[ "$3" = yes ] && network='(version 1)(allow default)'
isolated sandbox-exec -p "$network" "$HOME/.local/bin/coven" daemon start
trap 'isolated coven daemon stop; isolated coven automations api-key remove' EXIT
isolated coven familiars create --json -- Finch >/dev/null
isolated coven familiar-ledger register finch --json >/dev/null
root=$(isolated coven familiar-ledger history finch --json | jq -c '.roots[0] | {rootId, revisionId: .revisions[-1].revisionId}')
envelope=$(isolated coven missions envelopes --json | jq -c '.envelopes[] | select(.id == "r0-read.2")')
jq -n --argjson familiar "$root" --argjson envelope "$envelope" --arg cwd "$HOME/Atlas" \
  --arg until "$(date -u -v+9M +%Y-%m-%dT%H:%M:%SZ)" '{
    $familiar, $envelope, project: {$cwd}, limits: {timeoutMinutes: 2}, validUntil: $until,
    task: {statement: "What does Atlas do?", prompt: "Read README.md, then answer in one sentence."},
    scopes: [{kind: "filesystem", root: "project", path: "README.md", access: "read", recursive: false}]
  }' > mission.json
id=$(isolated coven missions submit --json - --adoption-key "check:$(uuidgen)" < mission.json | jq -er '.result.mission.missionId')
for _ in $(seq 1 90); do
  sleep 2
  view=$(isolated coven missions get "$id" --json)
  jq -e '.state | IN("queued", "running") | not' <<<"$view" >/dev/null && break
done
jq . <<<"$view"
SH
)
```

### The paid check

**This hasn't been run. It needs Val's approval with an amount.** Copy an Anthropic API key, then run the same block after `export PAID_MISSION=yes`.

- **Expected result:** `"state": "completed"`, `"terminal": true`, a report that says Atlas turns notes into a small website, and token usage. Any other result is a finding for [#155](https://github.com/OpenCoven/chat/issues/155).
- **Expected cost:** about $0.05 to $0.20. With an API key, Claude Code 2.1.305 chose Claude Opus 5.5 ($4 per million input tokens, $20 per million output). The estimate allows for five requests of up to 8,000 input tokens, and 2,000 output tokens in all.
- **Cost limit:** Coven passes no spending limit to Claude Code, so only the two-minute time limit stops the run. Use a key from a workspace with a low spend limit.
- **Key:** it goes only to the scratch home, and is removed when the block ends.
