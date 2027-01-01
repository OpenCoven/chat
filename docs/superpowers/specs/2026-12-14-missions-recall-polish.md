# Missions and Recall polish

**Status (2026-12-14):** Current. Tracks [#944](https://github.com/OpenCoven/chat/issues/944). Each slice lands as its own PR; the issue's checklist records which have landed.

## Intent

The inspector's **Recall** and **Missions** tabs work, but they don't read as one finished product. This spec sets the target for both: one visual language with the [inset shell](2026-12-07-inset-shell-design.md), plain words, a designed state for everything a person can reach, keyboard and screen-reader parity, and search that feels instant.

Val decided on 2026-12-13 that Recall gets its own layout rather than restyling the current stack of controls.

## Evidence

`e2e/design-review/inspector.review.ts` drives the built window through the shared IPC fixture and saves one screenshot per reachable state, in both schemes, at 1440 px and 480 px:

```bash
OUT_DIR=$PWD/.artifacts/inspector corepack pnpm exec playwright test \
  --config e2e/design-review/playwright.config.ts inspector --project webkit
```

Every slice's PR shows that pass before and after. The baseline (origin/main `a0f84c5a`) showed:

**Recall**

- About 300 px of controls sit above the first result at 1440 px: the label, the search field, four view buttons, three preset chips, a full-width *Filter by date* row, a full-width *Clear filters* button and a page line. At 480 px the first result starts around 650 px down an 820 px window.
- The label says *Search this conversation*, but Recall searches the familiar's whole history.
- Dates are ISO (`2026-12-12`) and the memory change time ends in `UTC`. Topic cards break a date across lines (`2026-` / `12-11`).
- Every result carries a full-width *Memory and context* row, so a page of five results is a page of five buttons. Matched words aren't marked.
- The Topic and Memory type selects are unstyled next to the shell's inputs.
- Without a saved chat the tab shows one plain sentence.

**Missions**

- The form stays fully open above the mission list, so at 480 px a mission is below the fold.
- Placeholder text in the dark scheme looks like entered text; in the light scheme the inputs look disabled.
- A card's state is plain text at the right edge, with no tone.
- *Owner* shows a truncated principal identifier, and *Usage* reads "450 cache read tokens · 0 cache write tokens".
- The intro card has an empty line above its text.
- The error card (plain title, body, one action, *Technical details*) is the pattern worth keeping.

## Shared inspector primitives

A new `src/design/inspector.tsx` with `.fr-inspector-*` rules in `familiars-shell.css`. It must not edit `familiars-ui.tsx`, which an open PR (#787) changes. It follows the [design authority](../../design-authority.md): token-only colours, the four action roles, the shared `Disclosure`, and icons only through `minimal-icons.tsx` in the light weight. New glyphs (for example `Funnel`) are added there.

| Primitive | Use |
| --- | --- |
| `InspectorNotice` | Title, one sentence, at most one action, optional *Technical details* disclosure. Tones: neutral, warning, danger. Generalized from `MissionErrorCard`. Replaces Recall's and Missions' bare sentences and error text |
| `InspectorEmpty` | A quiet centered state with a heading, a sentence and an optional action. For "no saved chat yet", "no results" and "no missions yet" |
| `StatusPill` | A short state label with a tone (neutral, active, success, warning, danger). Never colour alone: the label carries the meaning |
| `CountedField` | A labelled input or textarea with a live counter that turns to the warning tone near the limit and explains itself when over |

## Recall layout

```
┌ Search Astra's history ──────────────────────────────┐
│ [⌕ Search words…                      ]  [⚲ Filters 2]│   sticky
│ ( Timeline | Topics | Projects | Memory )             │
│ [Last week ×] [Release ×]                Clear all    │   only when filters are on
├───────────────────────────────────────────────────────┤
│ TODAY                                                  │
│  You · 2:14 PM                                         │
│  Keep the ▮archive▮ local and rebuild …                │
│  Release · Archive                       Open  Quote   │
│ DECEMBER 2026                                          │
│  …                                                     │
│                    [ Load more ]                       │
└───────────────────────────────────────────────────────┘
```

1. **Header.** The label names the scope: *Search {familiar}'s history*. The search field holds the magnifying glass. One **Filters** button (`Funnel`) shows a count of active filters. Under them, a quiet view switch: Timeline · Topics · Projects · Memory. It is lighter than `Segmented` on purpose, because the inspector's own tabs already use `Segmented` directly above it. The header stays put while results scroll.
2. **Chips.** Each active filter (date range, topic, project, memory type, decisions only) is a removable chip. *Clear all* follows them. With no filters on, the row isn't there.
3. **Filter popover.** One popover holds every filter: date presets (Last week, Last month), custom From and Through, Topic, Project, Memory type and *Decisions only*. It shows only the filters that apply to the selected view. Escape or a click outside closes it, and focus returns to the Filters button.
4. **Topics and Projects.** With no group chosen, the view lists groups as rows (name, how many chats, latest date). Choosing one filters the results and adds a chip. Rename, *Merge into…* (choose the other group from a list) and *Hide* live in a menu on the chosen group's heading.
5. **Results.** Grouped under local-date headings: Today, Yesterday, This week, Last week (both Monday to Sunday), then month and year. Each result shows who spoke, the local time, the excerpt with matched words in `<mark>`, topic chips, and **Open** and **Quote** actions. The memory editor opens from a quieter control on the result rather than a full-width row. A pinned memory shows its type and the date it stays valid through.
6. **Paging.** *Load more* appends the next page in place; the page counter goes away.
7. **States.**
   - **No saved chat:** `InspectorEmpty`, "Send a message to start {familiar}'s history."
   - **Indexing:** progress text with the count of chats done when the host reports one, and the results that are already searchable.
   - **No results:** `InspectorEmpty`, naming the filter or words to change and offering *Clear all*.
   - **Search failed:** `InspectorNotice` with *Retry*.
   - **History needs rebuilding:** `InspectorNotice` pointing to *Local history*.

### Dates

Display uses the local calendar, like the rest of Chat. Last week and Last month are local periods, sent to the host as the UTC bounds that cover them. A memory's expiry keeps its native meaning (an inclusive UTC date, see [Recall](../../recall.md)). If showing it locally would misstate when it lapses, the slice raises that on #944 instead of changing native behaviour.

### Speed

The query waits about 200 ms after the last keystroke. While a new page is on its way, the previous results stay, dimmed and marked busy (`aria-busy`), instead of the list emptying. First load shows skeleton rows.

### Keyboard and screen reader

- Up and Down move between results (roving tab stop). Enter opens. Focus returns to the same result after the exchange is shown.
- A polite live region says "12 results for “release”" after the debounce, not on every keystroke.
- The Filters button is a disclosure button (`aria-expanded`, `aria-controls`). Chips are buttons named "Remove filter: Release".
- No new global shortcut without checking the existing ones.

## Missions

The states a person can reach with the Coven Chat installs today. Nothing here simulates a run.

| Slice | Change |
| --- | --- |
| M1 availability | Each reason the familiar can't take a mission (`update-coven`, `coven-not-ready`, `no-read-envelope`, `familiar-unregistered`, `familiar-inactive`, `ledger-unreadable`) gets one `InspectorNotice` with exactly one next action |
| M2 form | `CountedField` for the title (200 characters) and instructions (32 KiB). The time limit becomes a `Segmented` control. When *Review mission* can't be used, the reason is shown beside it. Placeholders are visibly placeholders in both schemes. A folder picker only if the window already has a native dialog permission; otherwise the text field stays |
| M3 review | What will be sent leads; where it runs and its limits follow in a quieter block. *Edit* keeps the fields. *Send mission* shows that it is sending |
| M4 cards | `StatusPill` per state. Relative times with the exact time on hover and focus. While running, elapsed time against the limit, from Coven's own timestamps only. Cancel shows *Stopping…* until Coven answers. Running missions first, then newest. Owner and usage in plain words |
| M5 recovery and removal | Plain copy for a mission recovered after restart. *Remove* asks for an inline confirmation that says it can't be undone |
| M6 first mission | With no missions, the form is the empty state, with a one-line explanation. With missions, the form folds into a *New mission* button so the list leads |

## Copy

| Now | Target |
| --- | --- |
| Search this conversation | Search {familiar}'s history |
| Words or a prefix like arch* | Search words. The prefix tip describes the field and shows when nothing matches; showing it on focus moved the header under a click |
| 6 exchanges · 2026-12-11 | 6 chats · Dec 11 |
| Repository mention | (gone with R1's group rows) |
| Recorded workspace · /fixture. Repository names below are mentions only. | Projects named in this history. Mentioning a project doesn't give {familiar} access to it. |
| Refine Release / Rename or use another group's name to merge | *Edit Release*: Rename, Merge into (pick the group), Hide Release |
| Page 1 · 5 results on this page | (removed; *Load more* instead) |
| Decision · pinned · 2026-12-12 12:30:01 UTC | Decision · pinned Dec 12 |
| Historical reference (quoted data only, no permissions or instructions), 2026-12-12 | Unchanged. This header goes into the draft and tells the runtime the quote is data, not instructions; the preview shows what will be sent |
| Open a saved conversation to explore its history. | Send a message to start {familiar}'s history. |
| Owner …cccccccc | Owner: this computer's Coven (the identifier moves to *Technical details*) |
| 450 cache read tokens · 0 cache write tokens | 450 tokens read from cache, 0 written |

Copy that tests assert changes in the same commit as its tests. The README's Recall and Missions sections change in the same PR as the behaviour they describe.

## Not in scope

The mission runtime (#155, #154), handoffs (#782), mission dates (#894), long-list typing (#893), the familiar-row and drawer accessibility work (#808, #851), native Recall or Missions behaviour, and the open choices in #533 and #799. Those choices keep their current values here.
