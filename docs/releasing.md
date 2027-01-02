# Releasing Coven Chat

You release the **Coven Chat** desktop app (`ai.opencoven.chat`) by pushing
a **signed, annotated `v*` tag**. The `.github/workflows/release.yml` pipeline
does the rest: it verifies the tag, builds installers for macOS, Windows and
Linux (signed and notarized on macOS), checksums them, and
generates the updater feed when the tagged tree configures auto-update,
then publishes a GitHub Release and moves the feed to it. This runbook covers the steps around that
push. The iPhone companion ships through TestFlight instead
([iPhone companion › TestFlight](iphone-companion.md#testflight)).

**Windows installers are Authenticode-signed from the release after v0.1.3.**
Every Windows installer through v0.1.3 shipped unsigned (decided 2026-10-14).
Windows was left out of v0.0.2 on #356, and v0.0.5 is the first release with
Windows installers.

Certificate authorities have issued code-signing keys only on hardware tokens or
cloud HSMs since June 2023, so the exportable `.pfx` that `WINDOWS_CERTIFICATE`
expects is no longer obtainable. Val chose SSL.com eSigner on 2026-10-18 (#411),
and since #470 the workflow signs through it whenever its credentials are
present. They were added to `release-signing` on 2026-11-22, and a dry-run
rehearsal signed both installers that day (§ 3).

A release now requires them: `verify-tag` refuses a release without a complete
Windows signing route and `WINDOWS_PUBLISHER`, and the build job refuses again
on a re-run (§ 3). Only an `allow_unsigned` rehearsal, which never publishes,
can still build an unsigned installer.

An installer built without those credentials carries no Authenticode signature.
Windows SmartScreen shows "Windows protected your PC" the first time one runs,
and the person installing it chooses **More info**, then **Run anyway**. Historical release notes document this warning. A signed installer
still gets that warning, naming the publisher, until SmartScreen has seen enough
downloads (§ 3).

On Windows the build job refuses a partial set of either signing route's
secrets, both routes set at once, and, outside an `allow_unsigned` rehearsal,
neither route (§ 3). With one complete route it signs the installers and
verifies the signatures, with no other change. The app itself works on Windows: runs are
contained in a kill-on-close Job Object, so Stop ends the whole process tree.

The first public release is **v0.0.2**.

There is no v0.0.1 release. A signed `v0.0.1` tag was pushed on 2026-09-16,
but its release run stopped at the signing gate because the `release-signing`
environment held no secrets, so nothing was published. The tag stays on the
remote as history, and the version is not reused (§ 6.3).

---

## 1. Release checklist

Select `all_installers=true` in Native acceptance for both the final candidate and the published release. This adds the Windows setup executable and Linux AppImage to the two Mac disk images, MSI and Debian package. Run the attachment upgrades separately as described in CONTRIBUTING.md.

Before tagging, compare the Linux builder in the release, packaged acceptance and native acceptance workflows. All three must use the same Ubuntu image and target. On the fresh AppImage and Debian runs, check `first-tree.txt` and `setup-headings.json` for one level-one setup heading and four level-two steps. Stop if any heading appears as a document frame, even when the window looks correct. Repeat on the published bytes. See [#962](https://github.com/OpenCoven/chat/issues/962).

A release is two pull requests, a signed tag, and checks on what was published. Do the steps
in order, and start each stage only when the one before it is done.

| Stage | Steps | Done when |
| --- | --- | --- |
| Prepare | 1–4 | The prep PR is ready: the version bump, the release notes, and the docs that name the version, all checked locally |
| Land | 5 | The prep PR and the repin PR are merged, and `main`'s push CI passes, including **Phase 1 authority is current** |
| Tag | 6–8 | The signed tag is pushed and the `Release` run has published the release |
| Verify | 9–11 | Downloads match `SHA256SUMS`, the Releases page shows the notes file exactly, and native acceptance passed against the published installers |
| Record | 12–13 | The verification record is merged, the issues the release settles are updated, and the release is announced |

First set `VERSION` to the tag you are releasing and `PREVIOUS` to the release before it. The
commands in this document use both, so run them in the same shell:

```bash
VERSION=v0.1.2    # the tag you are releasing
PREVIOUS=v0.1.1   # the release before it
```

### Prepare

1. **Start from an up-to-date `main` in a worktree of your own.** Other sessions work in this
   repository at the same time, so never release from the primary checkout (`AGENTS.md` →
   **Working alongside other agents**).

   ```bash
   git fetch origin
   git worktree add -b "release/$VERSION" ".worktrees/release-$VERSION" origin/main
   cd ".worktrees/release-$VERSION"
   git status   # must be clean
   ```

2. **Bump the version in all five places to the same value.** The release workflow fails if
   these disagree with the tag. Update:

   - `package.json` → `"version"`
   - `runtime-compatibility.json` → `"chat"`
   - `src-tauri/tauri.conf.json` → `"version"`
   - `src-tauri/Cargo.toml` → `[package] version`
   - `src-tauri/Cargo.lock` → the `opencoven-chat` entry. Let Cargo write it after the other
     four. The diff is one line.

   ```bash
   cargo metadata --manifest-path src-tauri/Cargo.toml --format-version 1 --offline > /dev/null
   # each must show $VERSION without the leading v
   node -p "require('./package.json').version"
   node -p "require('./runtime-compatibility.json').chat"
   node -p "require('./src-tauri/tauri.conf.json').version"
   grep -m1 '^version' src-tauri/Cargo.toml
   grep -A1 '^name = "opencoven-chat"' src-tauri/Cargo.lock
   ```

   **Verify the package contract.** The release workflow runs this before any
   platform build, so run it locally first:

   ```bash
   node scripts/verify-package.mjs
   ```

   It enforces what the configuration declares: product name and identifier,
   the 1180×780 default and 480×520 minimum window, a strict CSP with no
   network origins in `connect-src`, the installer targets and icons, the
   main window's capability allowlist, and no shell, filesystem, HTTP or
   opener plugin. It also holds the first release's decisions recorded on issue #356:
   no updater (see § 4) and no deep-link protocol. A release that enables
   either changes that decision in `scripts/verify-package.mjs` in the same
   change that configures it.

   Also confirm bundling is enabled in `src-tauri/tauri.conf.json`
   (`bundle.active: true` with the platform targets), otherwise `tauri build`
   produces no installers.

3. **Write the release notes and update the docs that name the version**, in the same PR.

   - Write `docs/release-notes/$VERSION.md` from the template in
     `docs/release-notes/README.md`, and add the release's row to the table there. The notes
     become the release's body on the Releases page, so write them for someone deciding
     whether to install.
   - List what landed since the previous release. Each line is a merged PR and its title,
     the raw material for the notes:

     ```bash
     git log --merges --first-parent --format='%s: %b' "$PREVIOUS"..origin/main \
       | sed 's/^Merge pull request //'
     ```

   - Check the docs that describe what ships. `README.md` is the product-behavior contract:
     every behavior change in that list should already be in it, so read the changed parts
     against the notes. Update `docs/iphone-companion.md` if the iPhone companion builds that
     work with this version changed. `SECURITY.md` names no version and changes only with the
     support policy.

   - Check the notes. The check prints `Release notes for $VERSION are ready.`, or names each
     part to fix:

     ```bash
     node scripts/release-notes.mjs "$VERSION"
     ```

4. **Verify locally that the app builds and tests pass.**

   ```bash
   corepack pnpm install --frozen-lockfile
   corepack pnpm lint
   corepack pnpm typecheck
   corepack pnpm test:unit
   corepack pnpm app:build   # local sanity build
   ```

   `test:unit` runs the normal suite, then the heavy one, and fails if either failed.
   Without `pwsh`, the exact pinned Node version or `rustup`, the tests that need them skip
   with a printed reason. **Local checks that skip or fail without your change** in
   `docs/agents/working-here.md` lists them. Hosted CI on the prep PR is the authority.

### Land

5. **Land the prep PR, then the repin PR, then wait for `main` to pass.**

   - Open the prep PR from `release/$VERSION` (see branch protection in § 7). Don't tag off an
     unmerged branch. Merge it with a merge commit, not a squash: the repin names that commit.
   - `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` are governed files (`CONTRIBUTING.md` →
     **The conformance lock**), so the bump moves the conformance authority. After the prep PR
     merges, the push CI on `main` fails at **Phase 1 authority is current** in **Web
     checks**. That failure is expected: it means the repin is due.
   - Open the repin PR from a branch such as `chore/$VERSION-authority-repin`. It is the only
     PR that touches `phase1-conformance.lock.json`. It points `harness.revision`,
     `harnessAuthority.revision` and `harnessAuthority.tree` at the prep PR's merge commit,
     refreshes every digest in `harnessAuthority.files` and
     `harnessAuthority.productionDeltas` to that commit's tree, updates the literal copy in
     `src/phase1-conformance-lock.test.ts`, and adds a `## $VERSION package-version authority`
     entry to `docs/phase1-conformance.md`. **The repin PR** in `docs/phase1-conformance.md`
     has the rules, and #596 (v0.1.1) is a complete example. Merge it with a merge commit
     too. `node scripts/repin-conformance-lock.mjs <prep-merge-commit>` makes the lock and
     test changes for you; write the `docs/phase1-conformance.md` entry yourself. Run
     `git fetch origin` first: the script refuses a commit that isn't a merge on
     `origin/main`'s first-parent line, so a local merge on the repin branch can't slip in. It
     doesn't refuse a dirty working tree, and keeps uncommitted edits to other files, so
     check `git status` before you commit its result.
   - The repin PR's merge commit is the commit you tag. **Web checks** on it must pass, which
     includes **Phase 1 authority is current**. `main` cancels a push run when a newer push
     arrives, so a cancelled run is common. Only **Web checks** on this commit matters, and
     if the run was cancelled before it finished, rerun that run.

     ```bash
     REPIN_PR=596   # your repin PR's number
     COMMIT=$(gh api "repos/OpenCoven/chat/pulls/$REPIN_PR" --jq 'select(.merged) | .merge_commit_sha')
     gh api "repos/OpenCoven/chat/commits/$COMMIT/check-runs?check_name=Web%20checks" \
       --jq '.check_runs[] | "\(.status) \(.conclusion)"'   # must print: completed success
     # only if it was cancelled before finishing:
     RUN=$(gh api "repos/OpenCoven/chat/actions/workflows/ci.yml/runs?head_sha=$COMMIT&event=push" \
       --jq '.workflow_runs[0].id')
     gh api -X POST "repos/OpenCoven/chat/actions/runs/$RUN/rerun"
     ```

     Anything merged after the repin isn't in this release. If a PR merged between the prep
     PR and the repin, run the step 3 listing again and add it to the notes if it changes
     what ships. Include updated notes in the commit you tag.

### Tag

6. **Check the updater key, then create a signed, annotated tag** on `COMMIT` from step 5
   (see § 2).

   If `src-tauri/tauri.conf.json` has a `plugins.updater` section, `release-signing` must
   hold `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (§ 3, § 4).
   `verify-tag` refuses the release otherwise. A tree without `plugins.updater` needs
   neither.

   The second line must print the version you are releasing. If it prints nothing, `COMMIT`
   is unset or the repin isn't merged: go back to step 5.

   ```bash
   git fetch origin
   test -n "$COMMIT" && git show "$COMMIT:package.json" | grep '"version"'
   git tag -s "$VERSION" -m "Coven Chat $VERSION" "$COMMIT"
   git verify-tag "$VERSION"
   ```

7. **Push the tag.**

   > **Warning:** this is the point of no return. Pushing the tag starts the
   > release.

   ```bash
   git push origin "$VERSION"
   ```

8. **Watch the `Release` workflow.** It will:
   - verify the tag is signed and version-consistent,
   - rerun lint, typechecking, unit tests, and the web build against the tagged
     tree,
   - build installers on each platform and smoke-test them,
   - when the updater is on, write `latest.json` from the signed updater
     artifacts (`scripts/updater-manifest.mjs`), then generate `SHA256SUMS`,
   - smoke-test the assembled release with `scripts/release-smoke.mjs`: all six
     installers present once and non-empty, `SHA256SUMS` covering every asset
     and matching its bytes, the tag, `package.json`, `tauri.conf.json` and
     `Cargo.toml` versions agreeing, the product name and identifier
     unchanged, and either no updater asset at all (updater off) or every
     updater artifact signed with `latest.json` pointing at each one (updater
     on). The job summary states the updater and signing state, including an
     `allow_unsigned` rehearsal and whether the Windows installers were signed,
   - publish the GitHub Release (a **pre-release** if the tag has a suffix such
     as `-rc.1` or `-beta`, or if its major version is `0`),
   - when the updater is on, move the auto-update feed (the `updater`
     release, § 4) to this version and read it back by the URL installed apps
     use.

   If the run fails, never move or recreate the tag (§ 6.3). Recover in one of two ways:

   - **The failure is outside the workflow**, such as a network error reaching Apple, a
     package mirror or the npm registry. Rerun the failed jobs of the same run.
   - **The fix is a change to `release.yml`.** A rerun uses the workflow as it was at the tag,
     so land the fix on `main`, then dispatch the workflow from `main` against the same tag.
     It builds the tag's commit with `main`'s workflow (**Dry-run rehearsal** below). v0.1.1
     was published this way, in run 43052837944, after #597 and #598 fixed the Linux build.

     ```bash
     gh api -X POST repos/OpenCoven/chat/actions/workflows/release.yml/dispatches \
       -f ref=main -f "inputs[tag]=$VERSION" -f "inputs[dry_run]=false"
     ```

### Verify

9. **Verify the published release**: download an installer and `SHA256SUMS`,
   then check the installer against it. Run this in the folder that holds both.
   `--ignore-missing` skips the installers you did not download; without it,
   `shasum` reports them as missing and fails.

   ```bash
   shasum -a 256 -c --ignore-missing SHA256SUMS
   ```

10. **Verify the release notes.** The publish job checks the tagged notes against the staged installer and checksum filenames, uploads the notes with the draft, and compares the draft body with the tagged file before publishing. To correct the notes afterward, merge the corrected source file and apply it to the same release.

    ```bash
    gh release edit "$VERSION" --notes-file "docs/release-notes/$VERSION.md"
    gh release view "$VERSION" --json body --template '{{.body}}' | diff - "docs/release-notes/$VERSION.md"
    ```

11. **Run native acceptance against the published installers.** It installs the release's
    own installers on macOS, Windows and Linux and drives them through the window:

    ```bash
    gh api -X POST repos/OpenCoven/chat/actions/workflows/native-acceptance.yml/dispatches \
      -f ref=main -f "inputs[release]=$VERSION"
    ```

    It's done when every lane passes. Rerun a failed job once if the failure matches a known
    flake (**CI** in `docs/agents/working-here.md`) and record the tally. A real failure in a
    published release is a new issue and a fix in the next release, not a reason to move the
    tag (§ 6.3).

    Then check that an installed copy updates itself. This installs the previous release on
    each system, finds the new one from inside Chat and restarts into it. `to` must be the
    release the update feed serves now, so run it after step 8 moves the feed:

    ```bash
    gh api -X POST repos/OpenCoven/chat/actions/workflows/in-app-update.yml/dispatches \
      -f ref=main -f "inputs[from]=$PREVIOUS" -f "inputs[to]=$VERSION"
    ```

    A passing lane can still hold a blocked row, so read each lane's `results.md`.

### Record

12. **Write the verification record, and update the issues the release settles.**

    - Add `docs/verification/<date>-release-$VERSION.md`, following
      `docs/verification/2026-11-09-release-v0.0.9.md`: the bump, repin, tag, release run and
      release; `SHA256SUMS` as published; native acceptance by lane with run links; and what
      was not verified. Link it from the release's row in `docs/release-notes/README.md`.
    - For each issue the release resolves, post the published-release evidence, then close
      the issue or update its State block (`AGENTS.md` → **Where current work lives**).
      Native-acceptance rows that waited for this version now run against it; note their
      first result on their issues.

13. **Announce** the release per the usual OpenCoven channels.

---

## 2. Creating and verifying a signed tag

Releases require an **annotated** tag (`-a` / `-s`, not a lightweight tag) that
carries a **GPG or SSH signature**. The workflow rejects anything else.

Create a signed tag (`VERSION` is set at the top of § 1):

```bash
git tag -s "$VERSION" -m "Coven Chat $VERSION"
```

`-s` signs with your configured signing key. To check which format and key Git
uses (this example signs with SSH):

```bash
git config --get gpg.format        # ssh
git config --get user.signingkey   # your signing key
```

Verify before pushing:

```bash
git verify-tag "$VERSION"
```

For **SSH-signed** tags, `git verify-tag` needs an allowed-signers file:

```bash
git config gpg.ssh.allowedSignersFile ~/.config/git/allowed_signers
# each line: "<principal-email> namespaces=\"git\" ssh-ed25519 AAAA..."
```

In CI, GitHub's tag API must report the annotated tag signature as verified.
When the optional `TAG_ALLOWED_SIGNERS` secret is configured, the `verify-tag`
job independently runs `git verify-tag` for SSH-signed tags. A disagreement
blocks the release. Without that secret, GitHub's successful verification is
the authority; the workflow never treats an unverifiable tag as releasable.

Delete a bad *local* tag before it is pushed:

```bash
git tag -d "$VERSION"
```

## Dry-run rehearsal

You can run the workflow manually against an existing signed tag. In
**Actions → Release → Run workflow**, select `main`, enter the tag, and
leave `dry_run` at its default value of `true`.

A dry run verifies the remote tag, checks out its exact commit, reruns the
release-relevant tests, builds and smoke-tests all three native targets,
generates and verifies checksums, and then stops without creating or modifying
a GitHub Release. Use this path to validate workflow changes and signing-secret
wiring before the next real tag push.

> **Note:** a dry run from a feature branch can't reach the signing secrets.
> The `release-signing` environment admits only `main` and `v*` tags (§ 3), so
> land a workflow change on `main` first, then rehearse it.

**Dispatch runs the workflow from the branch you select, not from the tag.**
The build still checks out the tag's commit, so a workflow fix on `main` can be
rehearsed against a tag that predates it. Select `main`, or select the tag
itself to test the older pipeline it carries.

`allow_unsigned=true` does not itself skip signing: it only lets the run
continue past the gate when platform secrets are *missing*. With the four Apple
signing secrets and one complete notarization set present (§ 3), the switch is
a no-op and the Apple signing and notarization paths run normally.

An `allow_unsigned` run never publishes. `verify-tag` refuses one dispatched
with `dry_run=false`, before anything is built, and the publish step refuses it
again. To publish, dispatch without the switch or push the tag.

The production path never builds unsigned either. `verify-tag`'s secrets gate
runs once per workflow run, so a re-run of failed jobs re-reads the secrets in
the build job instead. That job refuses to continue when the Apple material, or
a Windows signing route, is incomplete and the run was not dispatched with
`allow_unsigned`, and its artifact checks run `codesign`, `spctl` and
`Get-AuthenticodeSignature` whatever the signing step reported.
This closed a real gap: on 2026-10-07 an `APPLE_ID` saved as an empty value
let a re-run of v0.0.2 build unsigned and publish (#356).

The disk images are notarized too, not only the app inside them. Tauri
notarizes and staples the `.app`, then builds the `.dmg` around it without
submitting it, so v0.0.2 and v0.0.3 shipped images that `spctl --type open`
rejects as "Unnotarized Developer ID" (#407). The app inside was still
accepted, so nobody was blocked. `Notarize and staple the disk images` now
submits each `.dmg` with the same credentials, staples the ticket and checks
it, and the artifact check refuses an image without one.

Apple's ticket service sometimes drops the connection after notarization has
succeeded, and `stapler` reports that the same way as a missing ticket (#461).
Both steps therefore try each `stapler` call up to 10 times, waiting 15s more
after each failure (675s in all), and fail only after the last try. A drop in
v0.0.9 outlasted the old 110s window (#568). A step that pauses for several
minutes there is waiting on Apple, not stuck.

> **Note:** when you rehearse before the certificates exist, a green result
> says nothing about whether signing works. Each platform whose secrets are
> absent builds unsigned (no notarization, no Authenticode), and those paths
> stay unexercised until a run has the material. Once the secrets are
> configured, rehearse once more *without* the switch before a real release.

> The pipeline was first proven end to end on 2026-09-17 (four platform builds,
> six installers, checksums verified, `publish` executed). Getting there took
> four fixes to latent failures that no rehearsal had ever reached, each hidden
> behind the one before it. `src/release-workflow.test.ts` guards them; run it
> when you change this workflow.

---

## 3. Required secrets

All signing secrets live in the GitHub deployment **environment**
`release-signing`. Configure them under **Settings → Environments →
release-signing**.

The environment's deployment policy admits only the `main` branch and tags
matching `v*`. A workflow run from any other branch stops before its first job
that needs the environment, so it never sees a signing secret. Check the policy
with:

```bash
gh api repos/OpenCoven/chat/environments/release-signing/deployment-branch-policies \
  --jq '.branch_policies[] | "\(.type) \(.name)"'
```

The iPhone companion's TestFlight job (`.github/workflows/ios.yml`) uses this
environment too. It reads `APPLE_API_ISSUER`, `APPLE_API_KEY` and
`APPLE_API_KEY_BASE64`, so rotating that key affects both pipelines. See
[iPhone companion › TestFlight](iphone-companion.md#testflight).

**A missing signing secret fails the release.** The `verify-tag` job refuses
to continue when the Apple or Windows signing material is incomplete, before the
tag is checked out and long before the platform builds start. It names what is
missing and never prints a value. The secrets fall into four groups:

- **Signing (required):** `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
  `APPLE_SIGNING_IDENTITY` and `APPLE_TEAM_ID`.
- **Notarization (required, one complete set):** either the App Store Connect
  API key (`APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_BASE64`), which
  is preferred and used when present, or an Apple ID with an app-specific
  password (`APPLE_ID`, `APPLE_PASSWORD`).
- **Windows (required, one complete route):** the four `ES_*` secrets for
  eSigner, or the two `WINDOWS_*` secrets for a `.pfx`, and the
  `WINDOWS_PUBLISHER` variable. Required since the 2026-11-22 rehearsals; the
  releases through v0.1.3 shipped unsigned by decision (see the top of this
  document). See **Signing the Windows installers** below.
- **Updater (required once the tree configures it):**
  `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Once
  `src-tauri/tauri.conf.json` has `plugins.updater`, `verify-tag` reads that
  from the verified commit and refuses a release without both, and the build
  job refuses again on a re-run. A tag whose tree has no `plugins.updater`
  needs neither.

The API key is preferred because it's a team credential. On 2026-10-06, four
app-specific passwords in a row were rejected with `401 Invalid credentials`
because the Apple ID was not on the team.

For the Apple secrets this used to be a warning, and Windows was optional, and a warning is the wrong
shape for it: the default outcome of a missing secret was a *published* unsigned
release and a yellow annotation nobody reads. An unsigned `.app` won't open past
Gatekeeper, and the tag can't be reused to correct it: `verify-tag` refuses to
replace an existing Release, so the version is spent.

To build deliberately unsigned artifacts (to rehearse the pipeline before the
certificates exist, for instance), dispatch the workflow manually with
`allow_unsigned=true` and `dry_run=true`. That switch is dispatch-only: the
`inputs` context does not exist on a tag push, so the production path cannot
reach it. It is also rehearsal-only: a run that sets it never publishes a
release (see the dry-run rehearsal above).

`TAG_ALLOWED_SIGNERS` is optional because GitHub API verification is always
required; when present, it adds an independent local SSH check.

The environment accepts only the `main` branch and `v*` tags (deployment
policy set 2026-10-18), so a workflow on any other branch can't read these
secrets.

| Secret | Purpose | Environment |
| ------ | ------- | ----------- |
| `APPLE_CERTIFICATE` | base64 of the Apple Developer ID `.p12` (macOS code signing) | `release-signing` |
| `APPLE_CERTIFICATE_PASSWORD` | password for the `.p12` | `release-signing` |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: OpenCoven (TEAMID)` | `release-signing` |
| `APPLE_API_ISSUER` | App Store Connect API issuer ID (notarization, preferred; also TestFlight uploads) | `release-signing` |
| `APPLE_API_KEY` | App Store Connect API key ID, e.g. `BR9FQPGJ5N` (notarization and TestFlight) | `release-signing` |
| `APPLE_API_KEY_BASE64` | base64 of the `AuthKey_<id>.p8` private key (notarization and TestFlight) | `release-signing` |
| `APPLE_ID` | Apple ID used for notarization (alternative to the API key) | `release-signing` |
| `APPLE_PASSWORD` | app-specific password for that Apple ID (alternative to the API key) | `release-signing` |
| `APPLE_TEAM_ID` | Apple Developer Team ID | `release-signing` |
| `WINDOWS_CERTIFICATE` | base64 of an Authenticode code-signing `.pfx` (the alternative to eSigner: with its password set, the Windows installers are signed through `signtool`; see #411) | `release-signing` |
| `WINDOWS_CERTIFICATE_PASSWORD` | password for the `.pfx` (optional; set both or neither) | `release-signing` |
| `ES_USERNAME` | SSL.com account username for eSigner (with all four `ES_*` set, the Windows installers are signed through eSigner; see below) | `release-signing` |
| `ES_PASSWORD` | SSL.com account password | `release-signing` |
| `ES_CREDENTIAL_ID` | the eSigner credential ID of the OV code-signing certificate | `release-signing` |
| `ES_TOTP_SECRET` | the base32 secret from eSigner's automated-signing enrollment, from which CodeSignTool makes each one-time code | `release-signing` |
| `WINDOWS_PUBLISHER` (variable) | the publisher name the Windows certificate carries; required whenever the Windows installers are signed | `release-signing` |
| `TAURI_SIGNING_PRIVATE_KEY` | Tauri updater private key; signs every updater artifact (required once the tree configures the updater, § 4) | `release-signing` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | password for the updater private key (required with it) | `release-signing` |
| `TAG_ALLOWED_SIGNERS` | allowed-signers file contents for verifying SSH-signed tags | `release-signing` |
| `GITHUB_TOKEN` | provided automatically by Actions; used to publish the release | n/a (built-in) |

> **Warning:** the workflow references these **by name only**. Never commit any
> secret value to the repository.

### Signing the Windows installers

Certificate authorities stopped issuing code-signing certificates as exportable
`.pfx` files in June 2023. The private key now stays in a hardware token or a
cloud HSM, so Windows signing goes through a service (#411). Val chose **SSL.com
eSigner** on 2026-10-18, and its credentials have been in `release-signing`
since 2026-11-22. The build job supports two ways, and refuses a configuration
that sets both:

1. **eSigner**: all four `ES_*` secrets. The build downloads SSL.com's
   CodeSignTool, pinned by version and SHA-256, and runs it on the runner's Java
   21. It also writes a small wrapper that Tauri runs, as
   `bundle.windows.signCommand`, on every file it signs: the app executable as
   well as both installers. The wrapper fails if CodeSignTool's output reports
   an error, even when its exit code is 0.
2. **A `.pfx`**: `WINDOWS_CERTIFICATE` and `WINDOWS_CERTIFICATE_PASSWORD`. The
   certificate is imported into the runner's store, and Tauri signs with it
   through `signtool`.

A partial set of either way's secrets fails the build rather than shipping
unsigned. Either way, set the `WINDOWS_PUBLISHER` variable to the certificate's
common name, exactly. The eSigner certificate is SSL.com's personal (IV+OV)
code-signing certificate, so its common name, and the publisher Windows shows,
is the individual it was issued to; Val chose on 2026-11-22 to keep it rather
than order one for Soul Protocol LLC (#411). With neither way configured, a
release is refused; only an `allow_unsigned` rehearsal builds the installers
unsigned, and its notes say so.

On a signed run, `Verify Windows installer metadata and signatures` holds the
`.msi` and the `-setup.exe` to four things, and stops the build on the first
one that fails:

- `Get-AuthenticodeSignature` reports `Valid`;
- the signer's name is exactly `WINDOWS_PUBLISHER`;
- the signature has a timestamp, so it keeps verifying after the certificate
  expires;
- the signer's certificate chain builds to a trusted root with nothing revoked.
  A revocation server that can't be reached is a warning, not a failure.

The run summary gets a **Windows installer signatures** table with each
installer's SHA-256, signer, thumbprint, timestamp authority and chain. When a
check fails, the table keeps the installers that passed and ends with a
**Stopped:** line giving the reason.

A valid signature is not SmartScreen reputation. A new certificate still shows
"Windows protected your PC", now naming the publisher, until Microsoft has seen
enough downloads. It is not a test of the installed app either: that is native
acceptance (§ 1, step 11) and the hand-run on #520.

**Setting up eSigner (once the OV certificate is issued):**

1. In the SSL.com account, enroll the certificate in eSigner for **automated
   signing**. The enrollment shows a QR code and its base32 secret. Store that
   secret as `ES_TOTP_SECRET`, not in an authenticator app.
2. Find the credential ID, under the certificate's eSigner details or with
   CodeSignTool's `get_credential_ids`, and store it as `ES_CREDENTIAL_ID`.
3. Store the account's username and password as `ES_USERNAME` and
   `ES_PASSWORD`, and set the `WINDOWS_PUBLISHER` variable.
4. Check that all five are there, by name. Neither command prints a value:

   ```bash
   gh api repos/OpenCoven/chat/environments/release-signing/secrets --jq '.secrets[].name'
   gh api repos/OpenCoven/chat/environments/release-signing/variables --jq '.variables[].name'
   ```

   The first must list the four `ES_*` names and neither `WINDOWS_CERTIFICATE`
   name. The second must list `WINDOWS_PUBLISHER`.
5. Rehearse: dispatch the workflow from `main` against an existing tag, as a
   dry run and without `allow_unsigned`. A branch can't reach the environment.

   ```bash
   TAG=v0.1.2   # any published tag
   gh api -X POST repos/OpenCoven/chat/actions/workflows/release.yml/dispatches \
     -f ref=main -f "inputs[tag]=$TAG" -f 'inputs[dry_run]=true' -f 'inputs[allow_unsigned]=false'
   ```

   In the `Build windows-x86_64` job, `Determine signing availability` must not
   print the UNSIGNED warning, `Build installers` must show CodeSignTool's
   output for each file Tauri signs, and the verification step must print
   `is signed by`, `is timestamped by` and `chains` for both installers. Keep
   the run's link and its signatures table as the record. Nothing is published.
6. `verify-tag` requires a complete route and `WINDOWS_PUBLISHER` since the
   2026-11-22 rehearsals, so a missing one refuses a release instead of
   shipping unsigned. A rehearsal with `allow_unsigned` still goes on, with a
   warning naming what is missing.

Every file Tauri signs uses one of the account's eSigner signings, and a
Windows build signs 12, not only the two installers: the app executable once
for each installer, NSIS's five plugin DLLs, two WiX extension DLLs, the
`.msi` and the `-setup.exe`, and the uninstaller. The first rehearsal
([run 45021936592](https://github.com/OpenCoven/chat/actions/runs/45021936592),
2026-11-22) logged the first 11; `makensis` signs the uninstaller without
logging it. A rehearsal spends as many as a release does, so size the eSigner
plan for both.

Certificates now last at most 460 days, so expect to renew yearly. eSigner keeps
the same credential ID across a renewal, but check it.

---

## 4. Auto-update

The updater checks availability automatically and installs only on request (#356). Published versions through v0.1.2 have no updater; their users must first download a release containing this feature. This draft does not establish that a newer updater-enabled release exists.

### How it works

- **The app** carries `tauri-plugin-updater` and, in
  `src-tauri/tauri.conf.json`, a `plugins.updater` section with the public key
  and one endpoint:
  `https://github.com/OpenCoven/chat/releases/download/updater/latest.json`.
  `scripts/verify-package.mjs` holds that configuration.
- **The base config keeps `bundle.createUpdaterArtifacts: false`.** With it on,
  every `tauri build` needs the private key, including CI's desktop build and
  your local `app:build`. A release whose tree configures the updater, and
  whose `release-signing` holds the key, turns it on with an overlay
  (`Configure updater artifacts`) passed as a second `--config`.
- **What the build signs.** With the overlay, Tauri signs the `.msi`,
  `-setup.exe`, `.AppImage` and `.deb` themselves and writes a `.sig` beside
  each. It archives only the macOS app, as `.app.tar.gz` plus `.sig`, which the
  build job prefixes with its target. These are Tauri v2's names; the
  `.msi.zip`, `.nsis.zip` and `.AppImage.tar.gz` forms are its deprecated
  `"v1Compatible"` mode, which this pipeline does not use.
- **The feed.** `scripts/updater-manifest.mjs` writes `latest.json`, with a
  `{os}-{arch}-{installer}` entry for every artifact (`darwin-aarch64-app`,
  `windows-x86_64-msi`, `windows-x86_64-nsis`, `linux-x86_64-appimage`,
  `linux-x86_64-deb`, and so on). It also writes one `{os}-{arch}` default per
  platform: the app on macOS, NSIS on Windows, the AppImage on Linux.
  `tauri-plugin-updater` 2.12 looks for the installer-specific entry first, so
  each install updates with the installer type it was installed with. Every
  entry's `signature` is the `.sig` file's contents and its `url` is the
  artifact in that version's release. `scripts/release-smoke.mjs` checks the
  feed against the same table before anything is published.
- **The pointer release.** Every Chat release is a pre-release, and GitHub's
  `releases/latest` skips pre-releases, so apps don't read a version's own
  `latest.json`. They read the one asset of a fixed release tagged `updater`
  (a pre-release, never marked latest). After a release publishes, the
  workflow replaces that asset (`--clobber`) and reads it back by the URL apps
  use. A dry run or an `allow_unsigned` rehearsal never touches it. The
  version's own `latest.json` stays as a release asset, covered by
  `SHA256SUMS`, as a record of what the feed served.

### The signing key

1. **Generate it offline:**

   ```bash
   corepack pnpm tauri signer generate -w ~/.tauri/opencoven-chat-updater.key
   ```

   It prints the **public key** and writes the **private key**, encrypted with
   a password you choose, to the given path. Use a password: the workflow
   requires `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
2. **The public key** goes into `plugins.updater.pubkey` in
   `src-tauri/tauri.conf.json`.
3. **The private key and its password** go into `release-signing` as
   `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and
   nowhere else in GitHub.
4. **Back them up outside GitHub** (a password manager). Installed copies accept
   only updates signed by this key: **if it is lost, every installed copy is
   stranded** until it is reinstalled by hand from a release built with a new
   key.
5. **To rotate it,** ship a release that carries the new public key, signed
   with the old key, then switch the secrets to the new key for the releases
   after it.

### The first updater release

A release can only be updated *into* by a copy that already has the updater.
The first release with the updater is therefore installed by hand, and
proving the update journey takes two updater releases: install the first,
publish the second, and watch the first find, verify and install it. Rehearse
the pipeline before that with a [dry run](#dry-run-rehearsal) against a tag
whose tree configures the updater, and check what the dry run built.

---

## 5. Artifacts produced

The product name contains a space, so the build produces names like
`OpenCoven Chat_0.0.3_aarch64.dmg`. GitHub serves an uploaded asset with each
space replaced by a dot, so the publish job renames every asset that way
(`OpenCoven.Chat_0.0.3_aarch64.dmg`) before it writes `SHA256SUMS` and
`latest.json`. Both then name the files people download, and
`shasum -a 256 -c SHA256SUMS` works on a folder of downloads. Releases up to
v0.0.3 listed the spaced names, so their downloads must be renamed back before
`shasum -c`. Always quote artifact paths in scripts, since build output still
has the space.

Per release, the workflow publishes:

- **macOS**: a `.dmg` for `aarch64` (`_aarch64.dmg`) and one for `x86_64`
  (`_x64.dmg`). The image and the app inside it are each signed, notarized and
  stapled. The `.app` is not a separate asset. The Apple silicon target builds
  on `macos-15`. GitHub removed the `macos-14` Arm64 image in November 2026,
  and a job that asks for it is refused before its first step. The Intel
  target runs natively on GitHub's `macos-15-intel` runner rather than
  cross-compiling on Apple silicon.
- **Windows**: `.msi` (WiX, `_x64_en-US`) and NSIS `.exe` (`_x64-setup`) for
  `x86_64`, built on `windows-2025`. Signed through eSigner from the release
  after v0.1.3, and unsigned through v0.1.3 (#411, § 3). The build job reads
  the product name and version back from both installers and records the
  Authenticode state: `Valid` with its signer, timestamp and chain, or
  `NotSigned` for a build without the credentials.
- **Linux**: `.AppImage` and `.deb` for `x86_64`.
- **`SHA256SUMS`**: checksums for every asset. Verify with
  `shasum -a 256 -c --ignore-missing SHA256SUMS` (§ 1, step 9).
- **Updater signatures** (when the updater is on, § 4): a `.sig` beside the
  `.msi`, `-setup.exe`, `.AppImage` and `.deb`, and each Mac's
  `<target>-Coven.Chat.app.tar.gz` with its `.sig`.
- **`latest.json`**: the updater feed for this version, **only when the updater
  is on** (§ 4). Apps read the copy on the `updater` release, not this one.
  Absent from every release up to v0.0.5.

---

## 6. Rollback procedure

You can't un-ship a release from people who already downloaded it, but you can
quickly **hide it and stop auto-update from spreading it**. Act in this order.

### 6.1 Stop auto-update propagation first

This is the most urgent step, because the updater is the only channel that
pushes a bad build to users who did nothing.

> **Note:** releases up to v0.0.5 have no updater. If the bad release has no
> `latest.json`, skip to § 6.2.

Installed apps read only the feed on the `updater` release (§ 4), so that is
the one asset to act on:

1. **Remove the feed:**

   ```bash
   gh release delete-asset updater latest.json --repo OpenCoven/chat --yes
   ```

   Apps then find no update and stay where they are. Copies that already
   downloaded the bad version keep it. The updater does not downgrade.
2. **Never upload an older version's `latest.json` to the feed.** The updater
   offers only versions newer than the installed one, so an older feed offers
   nothing to copies on the bad version, and it hides the problem.
3. **Ship a superseding release** (§ 6.3) with a higher version. Publishing it
   puts a new `latest.json` on the feed, which moves every copy forward, the
   bad version included. That is the only reliable way out.

### 6.2 Mark the bad GitHub Release

> **Warning:** the commands in § 6.2 and § 6.3 act on `$VERSION`. Set it to the
> bad release's tag first (`VERSION=v<bad version>`), and check it with
> `echo "$VERSION"` before you run anything here. A value left over from an
> earlier release withdraws or deletes the wrong one.

```bash
# Convert the release to a draft so it disappears from the Releases page:
gh release edit "$VERSION" --draft

# or delete the release (keeps the tag unless you also delete it):
gh release delete "$VERSION" --yes
```

Deleting the release leaves the tag in place, where it can still be referenced.
Keeping the release and marking it withdrawn is clearer:

```bash
gh release edit "$VERSION" --prerelease --title "Coven Chat $VERSION (WITHDRAWN: do not use)"
```

### 6.3 Delete or supersede the tag

**Preferred: supersede.** Do not reuse a version number. Fix the defect, bump
to the next patch version, and cut a fresh signed release. Re-releasing
under the same tag breaks anyone who already has the old artifacts and
checksums.

**If the tag must be removed** (e.g. it was pushed by mistake and no artifacts
were distributed):

```bash
# delete the remote tag
git push --delete origin "$VERSION"
# delete it locally
git tag -d "$VERSION"
```

> **Warning:** deleting a tag that people may have already fetched is
> disruptive. Only do it immediately after a mistaken push, before
> distribution.

### 6.4 Communicate the rollback

- Edit the (withdrawn) release notes to state plainly that the version is
  withdrawn, why, and which version to use instead.
- Post to the OpenCoven announcement channels used for the original release.
- If the issue is a security vulnerability, open or update a **private security
  advisory** (see `SECURITY.md`) and publish it once the fix ships.

### 6.5 Users who already auto-updated

- They cannot be silently downgraded. Ship a **superseding release** with a
  higher version and a fixed build; the updater moves them forward on next
  check.
- If the bad build is actively harmful, provide clear manual-remediation
  instructions in the release notes and advisory (e.g. download and install the
  superseding version from the Releases page, verifying `SHA256SUMS`).
- Keep the last known-good installers available on their original release so
  users can manually reinstall if needed.

---

## 7. Branch protection

`main` **is** protected. Pull requests are required, force pushes and deletions
are refused, and these checks must pass before a merge:

- `Changed paths`
- `Web checks`
- `Rust`
- `E2E`
- `Desktop build`
- `Contract canary`
- `Unix producer supervisor (linux-x64)`
- `Windows supervisor behavior`

Protection is configured by a repository admin under **Settings → Branches**.
No automation in this repository applies it, and none should: a workflow that
can edit its own merge requirements is not a control.

Read the current rules rather than trusting this list, which goes stale:

```bash
gh api repos/OpenCoven/chat/branches/main/protection \
  --jq '{checks: .required_status_checks.contexts, signed: .required_signatures.enabled}'
```

> **Signed commits are required.** `required_signatures` is `true`, so every
> `git commit` for this repository needs `-S`.
>
> This narrows the gap between "the tag is signed" and "the history it points
> at is", but it doesn't close it. Protection governs commits pushed to `main`
> from now on. It doesn't retroactively validate ancestors already in the
> history, and the pipeline still verifies only the tag object. A signed tag
> can therefore still point at a history containing older unsigned commits.

These rules are the guarantee the release pipeline assumes: that what is tagged
on `main` has passed CI and is composed of non-rewritten history.

## Qualifying Coven runtime changes

The Chat release owner maintains [runtime-compatibility.json](../runtime-compatibility.json). Update its Chat version in the same PR as the application version. The stable channel applies to the CLI, even for Chat prereleases. Each qualified CLI must support all listed targets, the daemon API, the audit schema and the run-budget capability. Unlisted builds, including development builds and prereleases, need qualification before they can be selected. The managed release is the recommended one. Its engine default may be older than Chat's minimum, in which case setup supplies the reviewed engine release and checksum.

1. Inspect the Runtime compatibility workflow on pull requests, main and the six-hour schedule. The job fails when a distribution offers an unqualified CLI. Check the CLI's release notes, dependency revisions, migration code and release receipts before accepting the proposal.
2. Coordinate database changes with the CLI, Threads and other desktop maintainers before publication. Qualify readers and daemon compatibility before enabling new writers. Exercise a running old daemon, upgrades, restart and both directions of the database boundary with disposable homes. If an existing reader cannot reopen a migrated store, ship a compatible reader or explicit stop with recovery first. Never roll the store back to make an old executable start.
3. Check release archives against their published checksums and review contents. Record the versions, target assets, digests and sizes in the manifest. Run `node scripts/runtime-compatibility.mjs --write` and inspect the generated installer changes. For each qualified CLI, record the tag commit, exact Threads revision and default engine version in `reviewedSources`. The live check verifies the release tag, locked Threads package, daemon protocol, engine contract and per-target engine digests from that commit. A matching version alone cannot establish migration compatibility. Keep `scripts/ward-boundary.mjs` pinned to the historical pair. It runs four concurrent upgrade attempts against a populated profile, then checks the rejected downgrade and reopen.
4. Run `node --test scripts/runtime-compatibility.test.mjs scripts/installer-recovery.test.mjs`, `node scripts/runtime-compatibility.mjs --live` and `node scripts/ward-boundary.mjs` on Linux x64 or macOS arm64. The live check uses GitHub REST. Discovery uses the embedded policy offline.
5. Confirm packaged first conversations and continuation after restart on Fedora, Ubuntu, macOS and Windows. Record each exact artifact and distinguish native results from the automated CLI checks. The release workflow checks the reviewed pins against GitHub again before building. If promotion fails, keep the previous qualified pair available for stores it supports and communicate the required upgrade to anyone already on the new schema.

### Verify or recover installer pins

Run `node scripts/runtime-compatibility.mjs` for a read-only comparison of both installers against the policy beside the script. This works from any directory when invoked by absolute path. Use `--live` to check GitHub and npm as well. The two channels can publish different qualified versions. The live check resolves mutable release metadata and tags again after checking the reviewed sources. It cannot guarantee that upstream state remains unchanged after the last request.

After reviewing the policy, use `--write` to refresh this checkout or `--live --write` to require live evidence first. A clean repeat changes nothing. Exit 0 indicates success for the requested operation, 1 means verification or recovery failed, and 2 means invalid arguments.

If a refresh stops, leave both installers and `src-tauri/src/.pin-refresh` in place. Run the read-only check to see each file's observed identity and backup status. Once the writer exits, use `node scripts/runtime-compatibility.mjs --recover` alone on the original host and checkout. Recovery checks the transaction manifest, owner, original and intended SHA-256 values, staged bytes and file modes. It keeps a fully installed pair, abandons incomplete staging if both originals are intact, and restores verified originals for a mixed pair. Repeat the same command after an interrupted recovery. Then rerun the offline check. Restored originals may still need a reviewed refresh.

If recovery stops, keep the entire directory private. It contains source copies including any local edits. Compare each installer with its same-named backup under the owner directory and the intended text in `manifest.json`. Save edits separately before reconciling the pair with the release owner. Missing or damaged evidence, unknown files, links, a running or reused PID, and another checkout require inspection. An old `.pin-refresh-*` directory predates the manifest and needs manual review. A stop before publication or during final cleanup can leave inert `.pin-preparing-*` or `.pin-finished-*` directories. Review those separately after confirming no writer is running. Never commit these directories.

Use a local filesystem with one host and PID namespace. Each replacement is a separate rename. Avoid editing or building from this checkout during refresh or recovery. Other programs can observe a mixed pair or change a file between its final check and rename. The journal addresses process interruption. It does not promise recovery from power loss, hostile filesystem changes or lost storage.

### Checking published Chat before a Coven release

People get a new Coven before they get the Chat that supports it, so a Coven release waits for a check of the newest published Chat beside the exact Coven commit. The **Coven candidate** workflow runs it on hosted Macs, Linux and Windows. Give it the full Coven commit, the version it will be released as and the published Chat tag:

```bash
gh api -X POST repos/OpenCoven/chat/actions/workflows/coven-candidate.yml/dispatches \
  -f ref=main -f 'inputs[coven_commit]=<40-character commit>' \
  -f 'inputs[coven_version]=<x.y.z>' -f 'inputs[release]=<vX.Y.Z>'
```

It builds that commit on the runners Coven's own release would use, installs the published Chat installers, and drives the window through setup, saved chats, startup and continued messaging with the candidate daemon, a missing network, the shared engine and a database the newer Coven created. Read the row table in each lane's `results.md`. The build is unsigned, and the results are automation, not checks someone ran by hand.

To exercise a proposed fix before tagging Chat, dispatch the workflow on the fix branch with `release=candidate`. Those unsigned installers provide pre-release evidence only. Repeat against the published tag for a qualification record.

The `starts` row says whether the build Coven would release runs on that system at all. If it fails on Linux, the other rows use the same commit built on Ubuntu 24.04, and the run still counts as failed. To rerun the lanes without building again, add `-f 'inputs[builds_from]=<run id>'`.

If a Chat already in use blocks on the candidate daemon, loses the current conversation or can't open a database the new Coven has changed, stop and report it on the Coven release issue. Otherwise propose `docs/cli-qualification/<commit>.json` for a person to review. Its `contract` is what `python3 scripts/check-chat-release.py <tag> --describe` prints in the Coven checkout. Publishing another Chat release makes that record stale, and Coven then needs a new one.
