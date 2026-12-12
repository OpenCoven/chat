# Recall and the lifetime of a conversation

## Decision

Use a per-familiar native SQLite database with contentless FTS5. At 100,000 synthetic messages, a pinned Node 24.18.1 comparison on macOS arm64 measured 426.2 ms p95 to parse and scan JSON in memory versus 0.060 ms to find a unique ticket token with FTS5 over 50 queries. Building the token index took 2.80 s and 5,898,240 bytes. These are lookup costs on a loaded development host. They exclude evidence reads, native IPC and rendering. The app's ordinary history path loads 64 sessions initially and only reaches four times that limit. Neither a scan of this rendered subset nor increasing its budget provides full discovery.

The session ledger establishes the familiar, workspace, adapter, conversation group and dates. The canonical map selects the current chat. The host follows only captured parent links with Chat origin, matching identity and a visible lifecycle. A legacy migration may link a new Coven Code root to its recorded previous group. A missing or mismatched link stops the walk. Tool activity and attachments stay in the evidence window and are excluded from note extraction.

Each source has a session identifier and SHA-256 digest of its event sequence. Each hit has a first and last event offset. The host checks the source again before returning an excerpt or window. Navigation projects the original events through the same renderer as the current chat. It does not invoke the CLI or write the canonical map. Codex and Claude Code retain their own resume stores. Coven Code retains its engine transcript and existing legacy replay rules.

## Privacy and recovery

The database stores search tokens, labels, source addresses and decisions about memories. Tokens are sensitive even without stored message bodies. Recall reads one familiar at a time. Mentions do not authorize projects. There is no model call, network index, automatic prompt enrichment or browser persistence. An explicitly added quote becomes editable draft text. Sending that draft shares it with the current runtime as usual.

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
