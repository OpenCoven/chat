# Recall and the lifetime of a conversation

## Decision

Use a per-familiar native SQLite database with contentless FTS5. At 100,000 synthetic messages, a pinned Node 24.18.1 comparison on macOS arm64 measured 426.2 ms p95 to parse and scan JSON in memory versus 0.060 ms to find a unique ticket token with FTS5 over 50 queries. Building the token index took 2.80 s and 5,898,240 bytes. These are lookup costs on a loaded development host. They exclude evidence reads, native IPC and rendering. The app's ordinary history path loads 64 sessions initially and only reaches four times that limit. Neither a scan of this rendered subset nor increasing its budget provides full discovery.

The session ledger establishes the familiar, workspace, adapter, conversation group and dates. The canonical map selects the current chat. The host follows only captured parent links with Chat origin, matching identity and a visible lifecycle. A legacy migration may link a new Coven Code root to its recorded previous group. A missing or mismatched link stops the walk. Tool activity and attachments stay in the evidence window and are excluded from note extraction.

Each source has a session identifier and SHA-256 digest of its event sequence. Each hit has a first and last event offset. The host checks the source again before returning an excerpt or window. Navigation projects the original events through the same renderer as the current chat. If a later indexed fragment continues an earlier displayed reply, Open exchange targets the row that received that fragment. Without search terms it selects the first visible prose block of the event, even when a tool separates the blocks. It does not invoke the CLI or write the canonical map. Codex and Claude Code retain their own resume stores. Coven Code retains its engine transcript and existing legacy replay rules.

## Privacy and recovery

The database stores search tokens, labels, source addresses and decisions about memories. Tokens are sensitive even without stored message bodies. Recall reads one familiar at a time. Mentions do not authorize projects. There is no model call, network index, automatic prompt enrichment or browser persistence. When the host confirms a retraction, the editor and quote preview return to the original exchange, even if refreshing results fails. If the write fails, the editor keeps your changes. An explicitly added quote becomes editable draft text and stays in the draft until you edit or remove it. Sending that draft shares it with the current runtime as usual.

Open Recall to resume indexing. If source files changed, use Refresh local data in Overview, then Local history in Recall to rebuild. Rebuilding clears derived rows and preserves annotations and retractions. It cannot repair missing transcripts. Archive leaves the library with its chat. Delete commits the local deletion record before removing the library and transcript files. It cannot remove CLI, provider or backup copies.

## Verification

Run the Rust tests filtered to `recall`. For a larger disposable corpus run `cargo test --manifest-path src-tauri/Cargo.toml --lib recall_scale -- --ignored --nocapture`. Set `RECALL_SESSIONS=50000` for 200,000 passages. The fixture writes synthetic Chat transcripts under a unique temporary directory and measures native storage separately from the desktop window.

### Scale and interpretation

These debug runs on a shared macOS arm64 development host used four searchable passages per synthetic session. Cold open measures opening the local library after loading the ledger. The 100 historical searches used distinct ticket identifiers and verified the returned session, then loaded the original event window and checked its identity. Process peak memory includes the fixture. Indexing times include contention on this machine.

| Sessions | Messages | Cold open | Initial indexing | Database bytes | Peak RSS bytes | Search p95 | Window p95 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 25,000 | 100,000 | 6.30 ms | 258.44 s | 47,603,712 | 74,317,824 | 2.48 ms | 0.54 ms |
| 50,000 | 200,000 | 7.89 ms | 875.35 s | 100,732,928 | 129,794,048 | 3.62 ms | 1.20 ms |

The smaller run preceded the source stamp optimization. The larger used revision `e8cc570a`. Both predate exchange-wide repository grouping. These samples do not predict broad term latency, CLI enumeration, or time to paint. Ten synthetic labeled questions returned the expected exchange at rank one, beating the initial targets of 90% top-five success and 0.8 mean reciprocal rank on this small set. Most queries contain explicit identifiers or distinctive terms. Semantic paraphrases remain a limitation of lexical search.

### Corrections and scope

The source date on a memory records its evidence. The change time records the last user action. Use a shared subject and type to replace an earlier pin while retaining the previous decision on its historical exchange. Expiry uses the inclusive UTC date. Dismissal and retraction remove note text and retain a suppression record. Rebuilding the search index preserves these choices. A corrected memory is searchable in Memory by its current wording. Timeline still searches the original conversation.

Cross-familiar aggregation would combine potentially unrelated private workspaces, complicate source validation and require an explicit destination for draft quotes. Select a familiar in the sidebar to switch scope. For related repositories, use group refinement to merge aliases. A mention in one exchange never changes where the runtime can work.

### Reproduction and ranking

Run `node scripts/recall-baseline.mjs` with the pinned Node toolchain to compare a JSON scan with contentless lookup on the same synthetic strings. The temporary database is removed on exit. For process peak RSS on macOS, first compile the ignored Rust benchmark with `cargo test --manifest-path src-tauri/Cargo.toml --lib recall_scale --no-run`, then run the emitted test executable with `/usr/bin/time -l <executable> recall_scale --ignored --nocapture`. The single-append measurement starts with the new ledger entry available and ends after committing its derived rows. The window measurement returns the original event array without webview IPC.

Sparse queries use FTS5 relevance with reverse chronological tie breaks. At 256 lexical hits the normal history search changes to newest matching evidence first, so it can stop at a page. Memory searches rank explicit current wording ahead of suggestions. Topic counts accumulate once per exchange in the same transaction as the progress cursor. A manually refined axis uses distinct session counts to avoid double counting when two merged labels occur together.

These choices favor literal names and dates. A repository name in an exchange is an inferred association. Chat does not follow URLs, resolve Git remotes, assume a rename or combine worktrees based on a directory name. Use an explicit merge for aliases and Local history to separate them or restore hidden labels. Results, group dates and memory change times are shown in the reader's local calendar and time, from the ledger's UTC timestamps. Results that arrive newest first sit under Today, Yesterday, This week and then month headings; results ranked by relevance keep their order without headings. Last week and Last month pick the reader's previous local calendar week (Monday to Sunday) and month. The window sends the host the instant the first day starts where the reader is and the instant the day after the last one starts, so Last week, Last month, From and Through match whole local days exactly, including across a clock change. The host compares those instants with the ledger's UTC timestamps; a plain date still means that UTC day. A memory's expiry stays an inclusive UTC date.

### Desktop verification boundary

A macOS debug build used a separate application identifier, disposable runtime homes, original JSONL fixtures and a local CLI double. In the Codex fixture an explicit quote from January continued turn 68. The next draft and the January view survived output through completion of turn 69. A second fixture used the Claude Code adapter with 2,500 rows and an authoritative 999-turn chain. The application stopped with 45 committed sources. After restart the library contained 999 distinct sources and 1,998 passages, its integrity check passed, and the same January evidence opened. Sending from that view continued turn 999 and included only the typed prompt. This exercises the native routing boundary. It does not establish live provider behavior, a change of engines within an existing chat or installed-app acceptance.

### Performance follow-up

At 100,000 messages on `97cad361`, the common word `repository` took 1,676 ms p95. Grouping took 5,010 ms on that run. Materializing counts cut group lookup to 0.38 ms in an intermediate build. An FTS query plan comparison showed that expanding a prefix repeatedly for each candidate still cost 1,372 ms p95 in the native benchmark. The final query uses whole words by default. Add a trailing asterisk for a prefix, such as `arch*`. Broad wildcard searches expand the posting list once.

The standalone lookup comparison rerun measured 360.04 ms p95 for parsing and scanning JSON and 0.033 ms for FTS5. It is a comparison of algorithms. Earlier Chat had no equivalent full-history lookup or direct jump to benchmark. Initial indexing, resident memory and disk amplification are additional costs. The first open of Recall indexes in batches while the app remains usable. Reopening rechecks the chain against the current ledger. A completed parent under an unchanged or appended ledger in the same process permits indexing just the new child.

The debug benchmark on `0b54ad27` used 25,000 sessions and 100,000 passages. Cold database open took 141.50 ms, indexing took 173.01 seconds (578 passages per second), and one incremental append took 62.76 ms. Search p95 was 4.90 ms for unique terms and 42.77 ms for a common word. The historical window took 0.55 ms p95 and the topic list took 0.19 ms. The library used 57,061,376 bytes for 13,456,113 bytes of small source files (4.24×), with peak RSS of 81,297,408 bytes. A separate native migration from version 2 to 3 retained the current head and produced 1,000 unique sources, 2,000 passages and a clean SQLite integrity check.

The same executable at 50,000 sessions and 200,000 passages opened the database in 5.94 ms and indexed in 545.94 seconds (366 passages per second). It used 116,133,888 bytes for 26,956,113 bytes of small source files (4.31×) and peaked at 135,561,216 bytes RSS. Appending one turn took 43.42 ms and loading topics took 15.59 ms. Unique lookup and window p95 were 7.99 ms and 2.46 ms. **Broad search missed the 100 ms target at 290.78 ms p95.** This query matched half of all passages and read original evidence for 20 results. The shared host was also running web tests. The experiment does not isolate the cost of contention. Retain the original target and repeat on an idle machine before making latency guarantees. The benchmark does not measure render latency or a provider round trip.

## When a memory changes

After a pin or correction succeeds, Recall checks the saved results before offering the quote again. The same pause applies to a note the new one may replace under a shared subject and type. You can keep editing while you wait. If the search fails, use **Retry Recall** to refresh those results without submitting the note twice. A refused write leaves the edit in the form and the previous saved evidence available.

A memory stays valid through the selected date in UTC. If Recall is open at midnight, its preview updates. If the computer slept through the change, the first click may refresh the preview. Review it before adding the quote. A superseded or expired memory remains part of the history. Its quote uses the original exchange. Changing a memory never rewrites a quote you already added to the composer.
