# Coven Chat manual

Start in the repository root with Node 24.18.1 and pnpm 10.34.0 through Corepack. The manual reuses Chat’s locked React Markdown, GFM, Inter, JetBrains Mono, TypeScript and Playwright dependencies. It has no runtime dependency on a Next.js server or the separate Coven runtime documentation checkout.

```bash
corepack enable
pnpm install:clean
node manual/run.mjs --serve
```

Open [the local manual](http://127.0.0.1:4380/). Stop with Ctrl+C. Rebuild after edits. The generated site in `manual/dist/` expects the site root. Serve its `404.html` for missing pages. Leave generated output untracked.

| Goal | Command |
| --- | --- |
| Type-check, validate content and build static HTML, Markdown and indexes | `node manual/run.mjs` |
| Install the two test browsers when missing | `pnpm exec playwright install chromium webkit` |
| Build and check both engines, themes and layouts | `node manual/run.mjs --test` |
| Build and validate remote references with authenticated GitHub REST and curl | `node manual/run.mjs --links` |

The browser check starts an ephemeral loopback server. Screenshots and the outbound link list go in `.artifacts/manual/`. The link checker compares release assets to GitHub metadata, source paths to the pinned Git tree, issue comments to REST records and the Tauri link to an HTTP response. It does not run installers or prove account-specific access.

## Change a feature

1. Confirm the latest issue decision, release tag, main revision and executable behavior. Start with the repository [coordination rules](../AGENTS.md).
2. Edit the authoritative product paragraph in [README](../README.md), [security policy](../SECURITY.md) or the appropriate [guide](../docs/README.md). Preserve section boundaries used by `book.ts`. The build fails if a named boundary goes missing.
3. In `book.ts` add one unique, permanent lowercase slug, title, status, body and space-separated source paths under its reader section. The order controls the sidebar, previous/next links and exports. Use a second-level heading for each searchable task. Keep prose paragraphs on one source line. Preserve existing routes when renaming a title.
4. Review trust warnings, supported versions, accessibility, platform differences, failure recovery and verification. Update the corresponding walkthrough in `lessons.ts`, flow or task in `reference.ts` and related links. Keep the diagrams’ text equivalents and files in the same record.
5. Run the checks above. Verify the generated Markdown, search, keyboard navigation, light and dark screenshots and relevant application tests. Log unavailable OS or device evidence separately.

## Refresh releases and plans

Save public release metadata in a temporary file and inspect the diff before replacing the snapshot. Keep newest packages first and exclude drafts.

```bash
gh api 'repos/OpenCoven/chat/releases?per_page=100' --jq '[.[]|select(.draft==false)|{tag:.tag_name,date:.published_at,preview:.prerelease,assets:[.assets[].name]}]' > .artifacts/manual/releases.json
git diff --no-index manual/releases.json .artifacts/manual/releases.json
```

If there is another page, paginate and combine the arrays. Review the newest tag’s installer names, signing, OS prerequisites, checksums and migration advice against its release notes. Check the download table order in `book.ts`. Update the product contract, dated [roadmap](../docs/roadmap.md) and the short main-versus-release summary after comparing GitHub owner comments, merged PRs and tags. Update `reviewed` and `rev` only after verification. Each generated page, source link and agent export reads those values. Keep old release notes and verification records intact.

## Recapture Chat

Run `pnpm build` and `node manual/capture.mjs` with Chromium installed. Port 4361 must be free. This uses the production web frontend with the repository’s synthetic runtime. Inspect `.artifacts/manual/window.png` for private paths, real conversations, keys, QR codes and clipping before copying it to `manual/window.png`. Preserve the fixture caption, update the alternative text and rebuild. Never photograph a live profile for this guide.

## Design and accessibility

The display serif and violet links follow the Coven documentation site. The dark shell, type, brand mark and focus treatment come from [Chat’s design system](../docs/design-authority.md). For visual changes inspect 390, 820 and 1440 px with both color preferences. Test the skip link, mobile menu, Cmd/Ctrl+K, empty results, keyboard selection, installer buttons, heading links, code copying and focus visibility. Test assistive technology separately from automated semantic checks.
