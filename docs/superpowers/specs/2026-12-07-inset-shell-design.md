# Inset shell and avatar rail

## Intent

Give the window the "inset" look of shadcn/ui's sidebar shell. A darker
frame wraps the window. The chat and the details panel sit on it as one
card with rounded corners and a thin edge, and the frame curves into the
card's corners. When the familiars rail is closed, it shrinks to a slim
column of familiar avatars on that dark frame, instead of the current
vertical "Familiars" tab. Requested as a modernised layout, modelled on
shadcn's `dashboard-01` frame and an icon rail the user supplied as a
reference.

## Goals

### Frame and card

- **The frame** (the familiars rail and the window background) is darker
  than the card, in both colour schemes.
- **On the wide tier with both rails open:** the familiars rail sits
  directly on the frame, with no panel fill and no dividing border. The
  chat and the details panel form one card, inset 8px from the top, right
  and bottom edges of the window. The card has a 12px radius on its outer
  corners, a 1px hairline edge and a very soft shadow. A hairline still
  divides the chat from the details panel. The frame visibly curves around
  the card's corners, as in the reference.
- **With the details panel closed:** its slim tab sits on the frame, and the
  chat card rounds all four corners.
- **On the medium tier:** the details panel is an overlay drawer, so the card
  is the chat alone. The drawers keep their current look.
- **On the compact tier (phones, narrow windows):** no inset. The chat runs
  edge to edge, as now.

### Avatar rail (familiars rail closed; wide and medium tiers)

- **Width:** about 60px, on the frame, replacing the vertical "Familiars"
  tab.
- **Top:** a rail toggle button that reopens the full list. It keeps the
  accessible name "Show familiars" and the existing keyboard shortcut.
- **Avatars:** one circular avatar per familiar, in sidebar order, about
  32px. They use the existing avatar component, falling back to initials,
  and the column scrolls when there are many.
  - **Clicking one** selects that familiar, exactly as its row in the open
    list does.
  - **The selected familiar** has a ring in the accent colour.
  - **A familiar with a finished, unseen run** shows a small accent dot at
    the top-right of its avatar. This replaces today's count badge on the
    tab.
  - **Each avatar is a button** whose accessible name is the familiar's name
    plus any finished run, for example "Astra, 1 finished run". It also has
    a hover tooltip with the name.
- **The compact tier** keeps its current tab and drawer.

### Header and chat actions

- **The header:** remove the ⋯ "Chat actions" menu from the chat header.
  **Restore chat** stays in the header for archived chats, as the README
  describes.
- **Where the actions go:** **Archive chat** and **Delete chat** move to the
  bottom of the details panel's Overview, under the familiar's rows.
- **What stays the same:** the delete confirmation dialog, focus return and
  every lifecycle rule are unchanged. Only where the controls sit moves.
  Update the README's wording to match.

### Header cleanup and the remote screen

- **What stays in the header:** only the settings button (with the sliders
  icon) and, for archived chats, **Restore chat**.
- **Refresh:** the ⟳ **Refresh Coven** button is removed. **Refresh local
  data** at the bottom of the details panel's Overview is the refresh
  control. Every message that says "Refresh Coven" names **Refresh local
  data** instead. This covers `chat-app.tsx:784,984` and the README.
- **The remote screen (VNC):** the header's screen button is removed. The
  viewer moves into the details panel as a **Screen** tab, after Overview,
  Activity and Missions.
  - **Its connection:** switching to another tab keeps it open, because the
    viewer stays mounted and hidden. Changing familiar still tears it down,
    as now.
  - **Copy:** the Settings › Devices "Remote screen" hint and the README's
    "Remote screen (VNC)" section say where the viewer now lives.

### Copy and Expand are icon buttons

- **The look:** the "Copy" and "Expand" text buttons become icon-only
  buttons with a tooltip.
- **Copy:** it swaps its icon to a check after a successful copy, or to a
  warning when copying fails.
- **Accessibility:** the accessible names (for example "Copy reply" and
  "Expand table") are unchanged, and "Copied" or "Copy failed" is still
  announced through a visually hidden live region.
- **Why icon-only is allowed here:** Expand opens a dialog, so it is not a
  disclosure, and the icon-only ban on disclosure triggers does not apply.

### Composer surface

- **The problem:** the composer's fill is
  `color-mix(in oklch, var(--bg-raised) 88%, var(--bg-base))`, a tone that
  matches no other surface. It reads as off-colour in dark mode.
- **The fix:** it uses `--bg-raised`, the same fill as the other raised
  cards (message bubbles and the details panel's cards), with the
  `--border-hairline` edge at rest. The focus ring is unchanged.

### Mission errors

- **The problem:** when Chat can't check whether Coven can take missions,
  the Missions tab shows the raw error inside a sentence ("Chat couldn't
  check whether Coven can take missions. <raw error>"). A failure to list
  missions adds a second raw error line in another style underneath.
- **One card:** both failures render as one error card.
  - **Heading:** a plain-language heading, "Missions aren't available right
    now", or "Chat couldn't load earlier missions" when only the list
    failed.
  - **Explanation:** one sentence saying what the reader can do.
  - **Try again:** retries both the check and the list.
  - **The raw error:** behind a `Disclosure` labelled "Technical details",
    with the copy button inside.
- **When both fail:** the card shows once, and the raw texts are listed
  under the one disclosure.
- **Unavailable reasons:** the copy for those (`unavailableText`) is
  unchanged.

### Connection details

- **The status disclosure:** remove "Connection details", the status
  disclosure at the top of the transcript, when Coven is ready. When Coven
  is *not* ready, the "Coven setup required" status stays, as a shared
  disclosure (below) that starts open.
- **The Windows native acceptance fallback:** the fallback in
  `scripts/native-acceptance/rows.mjs` (`verifyCompletionFocus`) used
  "Connection details" as the transcript's unique first control. It now
  anchors on the transcript's first button by position, whatever its name,
  and asserts that Tab reaches that name. This is checked by
  `src/native-review-observation.test.ts`. It can only be fully proven on
  the Windows native lane, so the PR must say so.

### Icons

- **The kit:** replace the hand-drawn set in `src/design/minimal-icons.tsx`
  with the official `@phosphor-icons/react` kit, in the light weight.
- **The interface stays put:** the current names are Phosphor names, so
  `Icon` keeps its API and every caller keeps working.
- **Settings:** use `sliders-horizontal`, not `gear-six` (the user finds
  the cogs dated).

### Rule: every expandable section uses the shared disclosure control

Add this rule to `docs/design-authority.md` and enforce it with a test.

- **One component:** a `Disclosure` component in
  `src/design/familiars-ui.tsx` is the only way to make an expandable
  section.
- **The trigger is the whole row:** a button with `aria-expanded` and
  `aria-controls`.
  - It has a required, non-empty text label, so icon-only triggers are
    impossible.
  - Keyboard focus is visible.
  - An optional short summary helps the reader decide whether to open it,
    for example "Exact values · 2 missions".
  - It shows one shared chevron that turns when the section opens. There
    are no browser-default triangles.
- **Controlled and uncontrolled:** both modes are supported, so the tool
  activity groups keep their current behaviour.
- **Migrate every current expandable section:**
  - the five onboarding "…in a terminal instead" sections;
  - Updates' "What's new";
  - the tool activity group;
  - each tool row;
  - the tool-row fold button;
  - "Coven setup required".
- **Enforcement:** a unit test fails if `<details>` or `<summary>` appears
  in `src/` outside the component. Menus, comboboxes and panel toggles
  (the context picker, mention completion, rail tabs and the familiar card
  trigger) are not expandable sections, and the rule doesn't cover them.

## Non-goals and anti-goals

- No Tailwind and no shadcn packages. The one new dependency is the
  icon kit.
- No new colour roles (`docs/design-authority.md`). The frame and card
  alias existing tokens:
  - **Dark:** the frame uses `--bg-base` (darkest) and the card uses
    `--bg-panel`.
  - **Light:** the frame uses `--bg-sunken` and the card uses `--bg-base`.
- **No behaviour changes outside the closed rail:** the open list, resize,
  the drawers and the details tab work as now.
- It is a failure if:
  - text contrast drops on any surface;
  - anything overflows horizontally;
  - any existing layout or accessibility test has to be weakened.

## Approaches

1. **Recreate the inset frame in the existing CSS and add the avatar rail
   as a small component in `chat-layout.tsx` (picked).** No new
   dependencies, and it follows the app's own patterns.
2. **Add Tailwind v4 and shadcn's `Sidebar variant="inset"
   collapsible="icon"`.** This comes with these behaviours built in, but it
   puts a second styling system next to about 4,000 lines of CSS and means
   a larger rewrite. Rejected.

## Decided

- Approach 1.
- The details panel goes inside the same card as the chat.
- The closed rail shows familiar avatars in circles.
- The frame is darker than the card, and the curves are visible.
- The demo follows the system colour scheme (dark here).
- Remove the ⋯ menu. Archive chat and Delete chat go to the bottom of the
  details panel.
- Remove "Connection details".
- Use a professional, official icon kit: Phosphor (light) was picked
  because the app already uses its names.
- Every expandable section uses the shared disclosure control, as specified
  above.

## Left to the builder

- **Where the rules live:** `src/coven/chat-app.css`, with layout tokens
  for the inset, the radius and the rail width.
- **Shadow:** tuned by eye in both schemes.
- **Keyboard order inside the avatar rail:** plain Tab is acceptable;
  arrow-key movement to match the open list is preferred if it is cheap.
- **Tests:**
  - unit tests in `chat-layout.test.tsx` for the avatar rail: it renders
    one button per familiar, clicking one selects it, the finished-run dot
    and its label appear, and "Show familiars" still opens the list;
  - then the existing layout tests, `familiars-shell.css.test.ts` and
    `e2e/responsive-shell.spec.ts`;
  - a check in the browser sandbox on every tier.
