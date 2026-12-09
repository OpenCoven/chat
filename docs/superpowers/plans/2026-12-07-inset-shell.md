# Inset Shell, Avatar Rail, Disclosures and Icons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Modernise the chat window:
- a darker frame with the chat and details panel in one rounded card;
- an avatar rail when the familiars list is closed;
- the ⋯ menu gone, with archive and delete moved to the details panel;
- "Connection details" gone;
- one shared disclosure control for every expandable section;
- the official Phosphor icons, in the light weight;
- the header's refresh and screen buttons gone, with the screen viewer as a details-panel tab;
- Copy and Expand as icon buttons.

**Architecture:** Most of the look is CSS overrides in `src/coven/chat-app.css` against existing tokens. Three new pieces of markup:
- `Disclosure` in `src/design/familiars-ui.tsx`;
- `AvatarRail` in `src/coven/avatar-rail.tsx`;
- `ChatLifecycleActions` split out of `src/coven/chat-lifecycle.tsx`.

The icon swap stays behind the existing `Icon` API in `src/design/minimal-icons.tsx`.

**Tech Stack:** React 19, TypeScript, Vite, Vitest with Testing Library, Playwright, Biome. The new dependency is `@phosphor-icons/react`.

**Spec:** `docs/superpowers/specs/2026-12-07-inset-shell-design.md`

## Global Constraints

- **Worktree:** work only in `.worktrees/ui-sandbox-polish` (branch `feat/ui-sandbox-polish`).
- **Commits:** sign each one with `git -c gpg.format=ssh -c user.signingkey=~/.ssh/id_ed25519.pub commit -S`.
- **Dependencies and colours:** no Tailwind and no shadcn packages. The only new dependency is `@phosphor-icons/react`. Add no new colour roles. The frame and card alias existing tokens:
  - **Dark:** the frame is `--bg-base` and the card is `--bg-panel`.
  - **Light:** the frame is `--bg-sunken` and the card is `--bg-base`.
- **Layout values:** inset `8px`, card radius `12px`, avatar rail about `60px`, avatars about `32px`.
- **Copy:** user-facing strings carry no internal jargon (CLAUDE.md).
- **Tests:** never weaken an existing layout or accessibility assertion. When a control moves, change the selector and keep the assertion.
- **Lock file:** do not repin `phase1-conformance.lock.json`. Its `consumerLock` is a release snapshot, and past dependency bumps (`ccaa5c17`, `9cbe1016`) left it alone.
- **Check commands:**
  - `corepack pnpm typecheck`
  - `corepack pnpm lint`
  - `corepack pnpm exec vitest run <file>`
  - `corepack pnpm exec playwright test <spec>`

## Review Focus

1. **Many familiars:** with 30 familiars, the avatar rail scrolls vertically and the page never scrolls horizontally. Covered by a test in Task 6.
2. **Missing or broken avatars:** a familiar with no avatar, or with a broken image, shows initials in the rail. `FamiliarAvatar` already falls back; Task 6 asserts it.
3. **Archived chat:** the details panel offers Delete but not Archive, and the header still shows Restore. With no chat yet ("Not started"), the panel shows neither. Covered by tests in Task 4.
4. **Find in page:** when the in-app find reveals a match inside a closed tool group (`REVEAL_EVENT`), the group still opens. The controlled `Disclosure` has to keep that working. Covered by a test in Task 2.
5. **Keyboard:** Enter and Space toggle every disclosure, and focus is visible on the whole row. Covered by tests in Task 1.

---

### Task 1: The shared `Disclosure` control and its rule

**Files:**
- Modify: `src/design/familiars-ui.tsx` (add `Disclosure`)
- Modify: `src/design/familiars-shell.css` (add a `.fr-disclosure` section)
- Create: `src/design/disclosure.test.tsx`
- Create: `src/design/disclosure-rule.test.ts`
- Modify: `docs/design-authority.md` (add a "Disclosures" section with the rule as the user worded it)

**Interfaces:**
- Produces:
  ```ts
  export function Disclosure(props: {
    label: string;              // required, non-empty, visible text
    summary?: string;           // e.g. "Exact values · 2 missions"
    trailing?: ReactNode;       // status chips shown before the chevron
    open?: boolean;             // controlled
    defaultOpen?: boolean;      // uncontrolled
    onOpenChange?: (open: boolean) => void;
    className?: string;
    triggerClassName?: string;
    'aria-label'?: string;      // only to add context, e.g. "Bash tool arguments"
    children: ReactNode;
  }): JSX.Element
  ```
- **Markup:**
  - `<div class="fr-disclosure" data-open>`;
  - the trigger, `<button type="button" class="fr-disclosure-trigger" aria-expanded aria-controls>` holding the label, the summary, the trailing content and a chevron `Icon name="caret-right"` with `aria-hidden`;
  - `<div id class="fr-disclosure-panel" hidden={!open}>`.

- [ ] **Step 1: Write failing tests in `src/design/disclosure.test.tsx`**
  - `renders the label and summary inside one button named by both`: `getByRole('button', { name: 'Raw values Exact values · 2 missions' })`.
  - `starts collapsed, toggles aria-expanded and panel visibility on click`.
  - `toggles with Enter and with Space`: use `userEvent.keyboard`.
  - `honours defaultOpen`.
  - `controlled: calls onOpenChange and follows the open prop`.
  - `throws in development when label is empty or whitespace`.

- [ ] **Step 2: Write the failing rule test `src/design/disclosure-rule.test.ts`**
  - Walk `src/**/*.tsx`, excluding `*.test.tsx`, `src/vendor/**` and `src/design/familiars-ui.tsx`.
  - Assert that no file contains `<details` or `<summary`.
  - The failure message must list each offending file and point to `docs/design-authority.md#disclosures`.

- [ ] **Step 3: Run both tests and watch them fail**

  Run: `corepack pnpm exec vitest run src/design/disclosure.test.tsx src/design/disclosure-rule.test.ts`

  Expected: FAIL. `Disclosure` isn't exported yet. The rule test lists onboarding.tsx, formatted-message.tsx, chat-layout.tsx and updates-panel.tsx.

- [ ] **Step 4: Implement `Disclosure`, its CSS and the docs section**
  - **Ids:** generate the panel id with `useId`.
  - **The whole row is the trigger:** a full-width grid with the label, the muted summary, the trailing content and the chevron.
  - **Chevron:** it rotates 90° when `[aria-expanded="true"]`, unless the user prefers reduced motion.
  - **Focus:** a `:focus-visible` ring using `--ring-focus`, `--ring-width` and `--ring-offset`.
  - **Interface:** the `docs/design-authority.md` section states the rule and points to the component and to the rule test.

- [ ] **Step 5: Run the tests**

  Run: `corepack pnpm exec vitest run src/design/disclosure.test.tsx`

  Expected: PASS. The rule test is still expected to FAIL until Tasks 2 and 3 land, so mark it `it.fails` now and remove that in Task 3.

- [ ] **Step 6: Commit** `feat(design): add the shared Disclosure control and its rule`

### Task 2: Migrate the expandable sections to `Disclosure`

**Files:**
- Modify: `src/onboarding/onboarding.tsx:325-470` (the five `coven-onboarding-manual` sections)
- Modify: `src/coven/updates-panel.tsx:56` ("What's new")
- Modify: `src/coven/formatted-message.tsx:155-260`:
  - `ToolActivity` group, controlled, keeping `REVEAL_EVENT`;
  - each tool row: label is the tool name, summary is the args, trailing is the state and size, `aria-label` is `` `${row.name} tool arguments` ``;
  - the fold button: label is `toolFoldLabel(...)`.
- Modify: the CSS for those classes, removing `summary`, `::-webkit-details-marker` and `›` chevron rules that are now dead.
- Test: `src/coven/updates-panel.test.tsx`, `src/coven/formatted-message.test.tsx`, the onboarding tests, `e2e/app.tauri-mock.spec.ts:930`.

**Interfaces:**
- Consumes: `Disclosure` from Task 1.

- [ ] **Step 1: Add failing tests**
  - In `formatted-message.test.tsx`: `a tool group reveals its rows when REVEAL_EVENT targets a folded row`. Dispatch the event with the row's `data-find-id`, then assert the group trigger has `aria-expanded="true"` and the row is visible.
  - Change any `closest('details')` or `toHaveAttribute('open')` assertions in the touched tests to `aria-expanded` on the trigger.

- [ ] **Step 2: Run them and watch them fail**

  Run: `corepack pnpm exec vitest run src/coven/formatted-message.test.tsx src/coven/updates-panel.test.tsx src/onboarding`

  Expected: FAIL on the new `aria-expanded` assertions.

- [ ] **Step 3: Migrate each site to `<Disclosure>`**
  - Keep the existing class names as `className` and `triggerClassName`, so the surrounding layout CSS keeps applying.
  - The tool group's `TOOL_PIPS` pips go in `trailing`, before its summary text. The `label` is the `toolGroupSummary(...)` text.

- [ ] **Step 4: Run the affected unit tests and the onboarding e2e spec**

  Run: `corepack pnpm exec vitest run src/coven src/onboarding` and `corepack pnpm exec playwright test e2e/app.tauri-mock.spec.ts`

  Expected: PASS. `e2e/app.tauri-mock.spec.ts:930` now clicks `getByRole('button', { name: 'Install it in a terminal instead' })`.

- [ ] **Step 5: Commit** `refactor(ui): move every expandable section onto Disclosure`

### Task 3: Remove "Connection details"; keep "Coven setup required"

**Files:**
- Modify: `src/coven/chat-layout.tsx:1657-1666`:
  - render nothing when `props.ready`;
  - otherwise render `<Disclosure label="Coven setup required" defaultOpen className="coven-connection">` with the status output and the copy button inside.
  - The copy button's label becomes "Copy setup details".
- Modify: `src/coven/chat-app.css:172-185` (`.coven-connection`), dropping the `summary` rules.
- Modify: `scripts/native-acceptance/rows.mjs:103-140` (`verifyCompletionFocus`, Windows fallback).
- Test:
  - `src/coven/chat-layout.test.tsx:393`;
  - `e2e/app.tauri-mock.spec.ts:1483-1485`;
  - `src/native-review-observation.test.ts:76-95`;
  - `src/design/disclosure-rule.test.ts`, removing `it.fails`.

- [ ] **Step 1: Update the tests first**
  - `chat-layout.test.tsx`: when ready with a status, `queryByRole('button', { name: /Connection details/ })` is null. When not ready, the trigger "Coven setup required" has `aria-expanded="true"` and shows the status.
  - `app.tauri-mock.spec.ts:1483`: rewrite the step to the same two facts.
  - `native-review-observation.test.ts`: the Windows fallback reads the first button within `['group', 'Messages']` via `app.all('button', undefined, { within: ['group', 'Messages'] })`, then expects Tab, Shift+Tab, Tab to land on that button's name. Use a fake first control, `'Copy reply'`, plus a negative case where Tab reaches something else.

- [ ] **Step 2: Run them and watch them fail**

  Run: `corepack pnpm exec vitest run src/coven/chat-layout.test.tsx src/native-review-observation.test.ts src/design/disclosure-rule.test.ts`

  Expected: FAIL.

- [ ] **Step 3: Make the change**
  - Implement the layout change.
  - Change `verifyCompletionFocus`'s Windows branch to anchor on `(await app.all('button', undefined, { within: ['group', 'Messages'] }))[0]?.name`. If there is no first button, it must throw a readable error.
  - Update the explanatory comment.
  - Add one line to `docs/verification/` naming the change, and say in the PR that only the Windows native lane can prove it.

- [ ] **Step 4: Run the tests and the e2e spec**

  Run: `corepack pnpm exec vitest run src/coven/chat-layout.test.tsx src/native-review-observation.test.ts src/design/disclosure-rule.test.ts` and `corepack pnpm exec playwright test e2e/app.tauri-mock.spec.ts`

  Expected: PASS.

- [ ] **Step 5: Commit** `feat(chat): drop the ready-state connection disclosure`

### Task 4: Move Archive and Delete into the details panel

**Files:**
- Modify: `src/coven/chat-lifecycle.tsx`:
  - `ChatLifecycleControls` keeps only the "Archived · restore to send" label and **Restore chat**;
  - the dropdown is removed;
  - a new `ChatLifecycleActions` holds the Archive and Delete buttons and owns the delete `<dialog>`.
- Modify: `src/coven/chat-layout.tsx`. The header usage is at `:1533`. Render `ChatLifecycleActions` at the bottom of the Overview panel, after the `fr-row` list near `:2200` and before "Refresh local data", only when a chat exists (`session`).
- Modify: `src/coven/chat-lifecycle.css` (a quiet two-button row; Delete uses the danger colour, text only).
- Modify: `scripts/native-acceptance/retained-attachments.mjs:308,326`. Drop the `press('button', 'Chat actions')` lines and change `press('menuitem', …)` to `press('button', …)`.
- Modify: `scripts/native-acceptance/driver.mjs:117` (comment only).
- Modify: `README.md:394-410`. "Archive chat" and "Delete chat" are now at the bottom of the details panel's Overview.
- Test: `src/coven/chat-lifecycle.test.tsx`, `e2e/chat-lifecycle.spec.ts`.

**Interfaces:**
- Produces:
  ```ts
  export function ChatLifecycleActions(props: {
    id: string; title: string; archived: boolean; disabled: boolean;
    pending: boolean; error: string; onChange: (next: ChatLifecycle) => void;
  }): JSX.Element
  ```
  These are the same props `ChatLifecycleControls` takes today. The dialog's copy, its focus return (now to the Delete button) and the `id`-change reset are kept exactly as they are.

- [ ] **Step 1: Update the tests first**
  - **The header:** `chat-lifecycle.test.tsx` asserts there is no button named "Chat actions".
  - **Active chat:** Archive and Delete are buttons.
  - **Archived chat:** Delete is present, Archive is absent, and Restore is still in the header controls.
  - **The dialog:** Cancel returns focus to the Delete button.
  - **`e2e/chat-lifecycle.spec.ts`:** the same flows, starting from the details panel.
  - **No chat yet:** a test in `chat-layout.test.tsx` that a familiar with no chat shows neither button.

- [ ] **Step 2: Run them and watch them fail**

  Run: `corepack pnpm exec vitest run src/coven/chat-lifecycle.test.tsx src/coven/chat-layout.test.tsx`

  Expected: FAIL.

- [ ] **Step 3: Split the component, place it, and update the README and native scripts**

- [ ] **Step 4: Run the tests and the e2e spec**

  Run: the vitest files above, and `corepack pnpm exec playwright test e2e/chat-lifecycle.spec.ts`

  Expected: PASS.

- [ ] **Step 5: Commit** `feat(chat): move archive and delete to the details panel`

### Task 5: Official Phosphor icons, light weight

**Files:**
- Modify: `package.json` and `pnpm-lock.yaml`. Run `corepack pnpm add @phosphor-icons/react` and pin the exact version, as the other dependencies are pinned.
- Modify: `src/design/minimal-icons.tsx`:
  - keep `IconName`, `IconProps` and `Icon({ name, size })`;
  - map each name to its Phosphor component (`'gear-six'` → `GearSix`, and so on);
  - render it with `weight="light"`, or `weight="fill"` for the names in `FILLED`;
  - keep the `className="mm-icon"`, `aria-hidden` and `focusable="false"` attributes;
  - delete `GLYPHS`;
  - rewrite the header comment: the user chose the official kit on 2026-12-07, which supersedes "ships no icon dependency by choice";
  - import icons by name from `@phosphor-icons/react` so the bundler tree-shakes them, never the whole set.
- Modify: `src/coven/chat-layout.tsx:1324,1562`. Change `icon="gear-six"` to `icon="sliders-horizontal"`.
- Test: `src/design/minimal-icons.test.tsx`.

- [ ] **Step 1: Update `minimal-icons.test.tsx`**
  - Every `IconName` renders an `svg.mm-icon` with `aria-hidden="true"`.
  - The `size` prop sets `width` and `height`.
  - A filled name renders the fill weight.
  - Add to `chat-layout.test.tsx`: the settings buttons render the `sliders-horizontal` icon. Assert via a `data-icon={name}` attribute that `Icon` sets.

- [ ] **Step 2: Run it and watch it fail**

  Run: `corepack pnpm exec vitest run src/design/minimal-icons.test.tsx`

  Expected: FAIL on `data-icon`.

- [ ] **Step 3: Install the kit and swap the implementation**

- [ ] **Step 4: Run the tests and a production build**

  Run: `corepack pnpm exec vitest run src/design/minimal-icons.test.tsx src/coven/chat-layout.test.tsx && corepack pnpm build`

  Expected: PASS. Record the JS bundle size in the PR.

- [ ] **Step 5: Commit** `feat(design): use the official Phosphor icons in the light weight`

### Task 6: The avatar rail for the closed familiars list

**Files:**
- Create: `src/coven/avatar-rail.tsx`
- Create: `src/coven/avatar-rail.test.tsx`
- Modify: `src/coven/chat-layout.tsx:1243,1257-1284`:
  - when `!sidebar && !drawers`, render `AvatarRail` in place of `coven-rail-tab--left`;
  - set `--coven-sidebar-w` to `var(--coven-avatar-rail-w)` in that state;
  - the compact tier (`drawers`) keeps the current tab.
- Modify: `src/coven/chat-app.css` (add `--coven-avatar-rail-w: 60px` and the `.coven-avatar-rail` styles)

**Interfaces:**
- Consumes: `FamiliarAvatar({ name, avatarUrl, size, ring })` from `src/coven/familiar-avatar.tsx`, and `Icon` from Task 5.
- Produces:
  ```ts
  export function AvatarRail(props: {
    familiars: readonly { id: string; name: string; avatarUrl?: string }[];
    selectedId: string | undefined;
    finished: Readonly<Record<string, 'reply' | 'error' | 'unfinished'>>;
    runFamiliarId: string | undefined;   // its finish isn't "unseen"
    onSelect: (id: string) => void;      // props.onFamiliar
    onOpen: () => void;                  // openSidebar
    shortcut: string; hint: string;      // LEFT_RAIL_SHORTCUT, LEFT_RAIL_HINT
  }): JSX.Element
  ```
- **Markup:** `<nav class="coven-avatar-rail" aria-label="Familiars">`, then:
  - **The toggle:** a top button named "Show familiars", with `aria-controls="coven-familiars-sidebar"`, `aria-expanded={false}`, `aria-keyshortcuts={shortcut}` and the `sidebar-simple` icon.
  - **The avatars:** a scrolling list of buttons. Each one's accessible name is the familiar's name, plus `", 1 finished run"` when `finished[id]` is set and `id !== runFamiliarId`. Each has a `title` with the name, and the selected one has `aria-current="true"`.

- [ ] **Step 1: Write failing tests in `avatar-rail.test.tsx`**
  - `renders one button per familiar named by the familiar`.
  - `clicking an avatar calls onSelect with its id`.
  - `marks the selected familiar with aria-current`.
  - `adds the finished-run dot and ", 1 finished run" to the name`.
  - `"Show familiars" calls onOpen`.
  - `falls back to initials when avatarUrl is missing or invalid`.
  - `30 familiars: the list is the scroll container (overflow-y auto) and the rail is 60px wide`. Assert the class and the computed style.
  - Add to `chat-layout.test.tsx`: `closing the sidebar on the wide tier shows the avatar rail; the compact tier still shows the "Show familiars" tab`.

- [ ] **Step 2: Run them and watch them fail**

  Run: `corepack pnpm exec vitest run src/coven/avatar-rail.test.tsx src/coven/chat-layout.test.tsx`

  Expected: FAIL.

- [ ] **Step 3: Implement `AvatarRail` and wire it in**
  - **Avatars:** 32px. The selected one has a 2px `--accent-presence` ring.
  - **Finished-run dot:** an 8px `--accent-presence` dot at the avatar's top-right, with a 2px border in the frame colour.
  - **Focus:** a visible ring on each button.

- [ ] **Step 4: Run the tests**

  Run: the same files.

  Expected: PASS.

- [ ] **Step 5: Commit** `feat(chat): show familiar avatars when the list is closed`

### Task 7: The inset frame and card

**Files:**
- Modify: `src/coven/chat-app.css`. Add an "Inset frame" section after the `.coven-chat` block at line 15. Tier rules go after the existing tier block (about line 780).
- Test: `src/coven/chat-app.css.test.ts` (new), `e2e/responsive-shell.spec.ts`, `src/design/familiars-shell.css.test.ts`.

**Interfaces:**
- **Layout tokens on `.coven-chat`:**
  - `--coven-inset: 8px`;
  - `--coven-card-radius: 12px`;
  - `--coven-frame-bg`: `var(--bg-base)` in dark and `var(--bg-sunken)` in light;
  - `--coven-card-bg`: `var(--bg-panel)` in dark and `var(--bg-base)` in light.
- **Wide tier:**
  - **The shell:** `box-sizing: border-box`, `padding: var(--coven-inset) var(--coven-inset) var(--coven-inset) 0`, background `--coven-frame-bg`.
  - **The familiars list:** a transparent background, with no right border or shadow.
  - **The chat area (`.fr-thread`):** its own background is `--coven-card-bg`, under the existing radial highlight. It has a hairline on the top, bottom and left, the radius on its left corners and a soft shadow.
  - **The details panel (`.fr-inspector`) when open:** its own background is `--coven-card-bg`. It has a hairline on the top, right and bottom, keeps its left divider, and has the radius on its right corners.
  - **`[data-inspector="closed"]`:** the chat area has a hairline all round and the radius on all four corners.
  - **The right rail tab:** it sits on the frame.
- **Medium tier:** the chat area is the whole card, with the radius on all four corners. The drawers are unchanged.
- **Compact tier:** no padding, no radius and no border. This is the current look.

- [ ] **Step 1: Write a failing CSS contract test `src/coven/chat-app.css.test.ts`**
  - Read the stylesheet as text, in the same style as `familiars-shell.css.test.ts`.
  - Assert each token above exists with its exact value in both colour schemes.
  - Assert that no rule in the new section introduces a hex, `rgb(` or `oklch(` colour, apart from shadow alphas.
  - Assert the compact-tier block resets the padding to 0.

- [ ] **Step 2: Run it and watch it fail**

  Run: `corepack pnpm exec vitest run src/coven/chat-app.css.test.ts`

  Expected: FAIL.

- [ ] **Step 3: Implement the CSS**
  - Tune the shadow by eye in the sandbox, in both schemes, with at most `0 1px 2px` at low alpha.

- [ ] **Step 4: Run the contract tests and the responsive spec**

  Run: `corepack pnpm exec vitest run src/coven/chat-app.css.test.ts src/design/familiars-shell.css.test.ts` and `corepack pnpm exec playwright test e2e/responsive-shell.spec.ts`

  Expected: PASS. Its existing assertions are unchanged.

- [ ] **Step 5: Commit** `feat(chat): inset the chat and details panel in one card`

### Task 8: Header cleanup, with the remote screen as a details-panel tab

**Files:**
- Modify: `src/design/familiars-ui.tsx:14,22`:
  - `InspectorTab` gains `'screen'`;
  - `INSPECTOR_TABS` becomes `['overview', 'activity', 'missions', 'screen']`.
- Modify: `src/coven/chat-layout.tsx`:
  - remove the `monitor` and `arrow-clockwise` `FamIconButton`s (`:1551-1575`);
  - move the `ScreenViewer` block (`:1581-1592`) into the inspector panel for `tab === 'screen'`;
  - render it once the Screen tab has been opened for this familiar, and keep it mounted with `hidden` while another tab is showing;
  - keep `key={props.familiarId}`;
  - `screenOpen` now means "the Screen tab has been opened"; the viewer's `onClose` returns to Overview.
- Modify: `src/coven/chat-app.tsx:784,984`. "Refresh Coven" becomes "Refresh local data in the details panel". Change any test that asserts these strings in the same commit.
- Modify: `src/coven/settings-dialog.tsx:884-887`. The hint becomes "The Screen tab in a familiar's details panel opens a remote desktop over VNC. It starts view only."
- Modify: `README.md:143` (**Refresh local data**) and `README.md:555-560` (the Screen tab).
- Modify: `scripts/native-acceptance/{run,portraits,stop-recovery,unavailable-row}.mjs`:
  - **What to click:** `one('button', 'Refresh Coven')` becomes `one('button', 'Refresh local data', { within: ['complementary', …] })`, scoped to the details panel. Settings has a button with the same name.
  - **First, show the panel:** if it is closed, click "Show inspector" before refreshing. Add the helper once, in `rows.mjs`, as `export async function refreshLocalData(app)`.
- Test: `src/coven/chat-layout.test.tsx`, `src/coven/chat-app.test.tsx`, `e2e/app.tauri-mock.spec.ts` (the screen viewer flow), `src/native-unavailable-row.test.ts`.

- [ ] **Step 1: Update the tests first**
  - **The header:** it has no button named "Refresh Coven", "Show screen" or "Hide screen".
  - **The Screen tab:** the details panel has a Screen tab, and selecting it shows the viewer (`#coven-screen-viewer`).
  - **Keeping the connection:** switch to Overview and back. The viewer is the same DOM node, because the connection is kept.
  - **Changing familiar:** the viewer unmounts.
  - **The messages:** the failure copy names "Refresh local data".
  - **The e2e screen flow:** it starts from the Screen tab.

- [ ] **Step 2: Run them and watch them fail**

  Run: `corepack pnpm exec vitest run src/coven/chat-layout.test.tsx src/coven/chat-app.test.tsx src/native-unavailable-row.test.ts`

  Expected: FAIL.

- [ ] **Step 3: Implement the change, the copy, the README and the native script updates**

- [ ] **Step 4: Run the tests and the e2e spec**

  Run: the same files, then `corepack pnpm exec playwright test e2e/app.tauri-mock.spec.ts`

  Expected: PASS.

- [ ] **Step 5: Commit** `feat(chat): move the remote screen into the details panel and drop the header refresh`

### Task 9: Copy and Expand as icon buttons

**Files:**
- Modify: `src/coven/copy-button.tsx`:
  - **Visible:** the icon only. It is `copy` when idle, `check` once copied and `warning-circle-fill` when copying failed.
  - **Hidden text:** the outcome text moves into a `coven-sr-only` `aria-live="polite"` span.
  - **Names and tooltip:** `aria-label` stays as given, and `title` follows the state ("Copied" or "Copy failed").
- Modify: `src/coven/markdown-table.tsx:205-214`. The Expand button renders `Icon name="arrows-out"` (add it to `IconName`, mapped to Phosphor `ArrowsOut`), with the same `aria-label` and `title` and no visible text.
- Modify: the CSS for `.coven-copy` and `.coven-table-expand`. These become square 24px icon buttons with a hover fill and a visible focus ring.
- Test: `src/coven/copy-button.test.tsx` (create one if there isn't one), `src/coven/markdown-table.test.tsx`.

- [ ] **Step 1: Write failing tests**
  - **Copy, idle:** the button has no visible text other than the hidden live region, and its name is the given label.
  - **Copy, succeeded:** the live region reads "Copied" and the check icon shows (`data-icon="check"`).
  - **Copy, failed:** the live region reads "Copy failed".
  - **Expand:** its name is "Expand table" and its `textContent` is empty, apart from the icon.

- [ ] **Step 2: Run them and watch them fail**

  Run: `corepack pnpm exec vitest run src/coven/copy-button.test.tsx src/coven/markdown-table.test.tsx`

  Expected: FAIL.

- [ ] **Step 3: Implement both buttons**

- [ ] **Step 4: Run the tests and every test that queries "Copy" by text**

  Run: `corepack pnpm exec vitest run src/coven` and `corepack pnpm exec playwright test`

  Expected: PASS. Change any `getByText('Copy')` to `getByRole('button', { name })`.

- [ ] **Step 5: Commit** `feat(chat): make copy and expand icon buttons`

### Task 10: Composer surface

**Files:**
- Modify: `src/coven/chat-app.css:1126-1137` (`.coven-chat .coven-compact-composer`). The background becomes `var(--bg-raised)` and the resting border becomes `var(--border-hairline)`. Drop the `color-mix` fill. Keep the focus-within ring and the shadows.
- Test: `src/coven/chat-app.css.test.ts`. Task 7 creates it; extend it.

- [ ] **Step 1: Add a failing test**

  The `.coven-compact-composer` block declares `background: var(--bg-raised)` and contains no `color-mix(`.

- [ ] **Step 2: Run it and watch it fail**

  Run: `corepack pnpm exec vitest run src/coven/chat-app.css.test.ts`

  Expected: FAIL.

- [ ] **Step 3: Change the CSS**

- [ ] **Step 4: Run the tests**

  Run: the same command, plus `src/design/familiars-shell.css.test.ts`.

  Expected: PASS.

- [ ] **Step 5: Commit** `fix(chat): put the composer on the raised card surface`

### Task 11: One clean error card for missions

**Files:**
- Modify: `src/coven/mission-panel.tsx`:
  - the `loadError` block at `:355-361`;
  - the `notice` paragraph at `:504-508`;
  - the list `.catch` at about `:238`, which sets `notice`;
  - its CSS in `src/coven/mission-panel.css`.
- Test: `src/coven/mission-panel.test.tsx`.

**Interfaces:**
- Consumes: `Disclosure` from `src/design/familiars-ui.tsx`, and `CopyButton` from `src/coven/copy-button.tsx`.
- **The card:** a `MissionErrorCard({ heading, detail: string[], onRetry })` local to `mission-panel.tsx`, with `role="alert"`.
  - **Heading:** "Missions aren't available right now" when the check fails, or "Chat couldn't load earlier missions" when only the list fails.
  - **Body:** "Check that Coven is running, then choose Try again."
  - **Try again:** the button retries both loads by bumping `attempt`, which the list effect must also depend on.
  - **Details:** a `Disclosure` labelled "Technical details", holding each raw message in a `<pre>` and a `CopyButton` labelled "Copy technical details".

- [ ] **Step 1: Write failing tests in `mission-panel.test.tsx`**
  - `prepare fails: one alert with the heading, raw text hidden behind "Technical details"`. The raw text is not visible until the disclosure is opened.
  - `prepare and list both fail: exactly one alert, both raw messages under one disclosure`.
  - `only list fails: heading "Chat couldn't load earlier missions"`.
  - `Try again re-runs prepare and list`. Count the calls on the fake.

- [ ] **Step 2: Run them and watch them fail**

  Run: `corepack pnpm exec vitest run src/coven/mission-panel.test.tsx`

  Expected: FAIL.

- [ ] **Step 3: Implement the card**

- [ ] **Step 4: Run the tests**

  Run: the same command, plus `src/design/disclosure-rule.test.ts`.

  Expected: PASS.

- [ ] **Step 5: Commit** `feat(missions): show one clear error card with technical details tucked away`

### Task 12: Whole-branch verification

- [ ] **Step 1: Run the checks**

  Run: `corepack pnpm typecheck && corepack pnpm lint && corepack pnpm exec vitest run && corepack pnpm exec playwright test`

  Expected: PASS, apart from the environmental failures listed in `docs/agents/working-here.md`, which the PR names.

- [ ] **Step 2: Check the sandbox by eye**

  Relaunch `node /private/tmp/claude-501/s/241876517876/scratchpad/ui-sandbox/launch.mts`. Screenshot each case:
  - wide, with both rails open;
  - wide, with the familiars list closed (the avatar rail);
  - wide, with the details panel closed;
  - the medium tier;
  - the compact tier;
  - light and dark, by re-running with `colorScheme` forced.

  Confirm the curves show at the card's four corners, and that the Overview's Archive and Delete buttons are there.

- [ ] **Step 3: Check WebKit**

  Re-run the launcher with `webkit` as the second argument, since the macOS window is WebKit.

- [ ] **Step 4: Commit the screenshots**

  Copy them under `docs/design-audits/2026-12-07-inset-shell/` for the PR, then commit with `docs: record the inset shell rendering`.
