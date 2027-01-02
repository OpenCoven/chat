# Design authority: which tokens rule the window

This is the one place that says how the OpenCoven Chat window is drawn: which
token fills each role, which component to reach for, and what the tests hold.
It was rewritten in December 2026 (#1095), when Chat adopted the palette Coven
Cave ships and moved to one set of controls. File and token names are the
contract.

## The rule in one paragraph

**`src/design/familiars-shell.css` is the authority.** It declares every
colour, type size, corner, shadow, duration and layer on `:root`, dark first
and light under `@media (prefers-color-scheme: light)`, and then one drawing of
each shared component. Every other stylesheet uses those tokens and declares no
raw value of its own. `src/design/luxe-guard.test.ts` holds that.

## What it should feel like

- **Quiet.** One main action per view. Lavender only for presence and for that
  action. Even, generous spacing.
- **Precise.** Shared edges line up, numbers are tabular, nested corners are
  concentric, and nothing jumps when its state changes.
- **Deep, not decorated.** Surfaces get lighter as they come forward, and a
  hairline separates them. No glow, gradient text, glass or side stripes.
- **Alive.** Motion explains a change and ends. Reduce motion removes it.
- **Considered.** Loading, empty, error, long and offline states are designed,
  and each says what to do next in plain words.

## Tokens

### Surfaces and text

| Role | Token | Dark | Light |
| --- | --- | --- | --- |
| Sunken (fields, code, wells) | `--bg-sunken` | `#111111` | `#edecee` |
| Window base | `--bg-base` | `#131313` | `#f7f6f8` |
| Panel (chat card, rails, sheets) | `--bg-panel` | `#1b1b1b` | `#f0eef2` |
| Raised (cards, replies, the composer) | `--bg-raised` | `#232323` | `#ffffff` |
| Elevated (popovers) | `--bg-elevated` | `#262626` | `#ffffff` |
| Hover and the current choice | `--bg-hover` | `#2c2c2c` | `#e6e1ee` |
| Primary text | `--text-primary` | `#f1eff4` | `#1c1a21` |
| Secondary text | `--text-secondary` | `#c0bbc7` | `#56515d` |
| Muted text | `--text-muted` | `#9c97a4` | `#65606c` |
| Hairline, every boundary | `--border-hairline` | `#333333` | `#dedae3` |
| A floating edge, or a hovered one | `--border-strong` | `#474747` | `#c6c0ce` |
| The outline of something you fill in or tick | `--border-control` | `#747474` | `#8a8493` |
| The current choice in a segmented control | `--segment-bg` | `#333333` | `#ffffff` |

These are Cave's values (`coven-cave/src/styles/globals/foundations.css`).
Two are Chat's own: `--bg-elevated` in the dark, a step between Cave's second
and third surfaces, and `--border-strong`, because Cave's strong border is a
control outline and Chat also needs a softer edge for popovers.

### Accent and status

| Role | Token | Dark | Light |
| --- | --- | --- | --- |
| Lavender | `--accent-presence` | `#b3a7e6` | `#5d4d9f` |
| Text on solid lavender (a tick, a switch) | `--accent-presence-foreground` | `#17141f` | `#ffffff` |
| Focus ring | `--ring-focus` | `#c9bff2` | `#5d4d9f` |
| Success | `--color-success` | `#93e0b0` | `#17683a` |
| Warning | `--color-warning` | `#f3cd7c` | `#6e4a00` |
| Danger | `--color-danger` | `#ffb1a8` | `#8a1c1c` |

`--action-*`, `--danger-*`, `--warning-*` and `--selected-bg` are the tints
made from them: a 6 to 18% fill, a 30 to 45% hairline, and solid text.

`familiars-shell.css.test.ts` checks every text and status colour on every
surface at 4.5:1, and the control outline at 3:1, in both schemes.

### Scales, the same in both schemes

| Scale | Tokens |
| --- | --- |
| Type | `--type-caption` 11, `-small` 12, `-body` 13, `-lead` 14, `-prose` 16, `-title` 20, `-display` 28. Weights 400, 500 and 600. |
| Space | Gaps, padding and margins use 2, 4, 6, 8, 12, 16, 20, 24, 32 and 48px. |
| Corners | `--radius-xs` 4, `-sm` 6, `-md` 8 (controls), `-lg` 12 (cards, sheets), `-xl` 20, `-pill` |
| Depth | `--shadow-inset`, `-raised`, `-floating`, `-modal` |
| Motion | `--duration-fast` 120ms, `-base` 180ms, `-slow` 260ms, `--ease-standard`. The left rail keeps its own. |
| Layers | `--layer-raised`, `-sticky`, `-scrim`, `-drawer`, `-popover` |
| Faces | `--font-inter`, `--font-jetbrains-mono` (code, paths and identifiers only) |
| Display face | `--font-display`, EB Garamond, for three titles only: setup, an empty chat, and the name on the portrait card (`src/design/display-type.css`) |

Message text is `--type-prose` times the reader's Text size.

## What lavender means

Presence and the one main action, told apart by strength:

1. **Solid, small, and a signal.** Focus rings, links, the live dot, the line
   under the current tab, a ticked box. "This is alive, or this is where you
   are."
2. **A tint, for the one action a view leads to.** `.fr-btn--primary` is a
   lavender wash and hairline under ordinary text. Never a solid block.

If a second thing on a view wants lavender, one of them is wrong.

## Which component to use

Everything here is in `src/design`, which imports nothing from `src/coven` or
`src/ui`. Outside it, raw `<button>`, `<select>`, `<dialog>` and `<textarea>`
fail the guard.

| Need | Component | File |
| --- | --- | --- |
| A button | `FamButton`: `primary`, `secondary`, `ghost`, `danger`, `link`; `sm` 28px, `md` 32px; `busy` | `familiars-ui.tsx` |
| An icon alone | `FamIconButton`: `xs` 24px, `sm` 28px, `md` 32px; always a `label` | `familiars-ui.tsx` |
| A whole pressable row or card | `RowButton`, with the caller's layout class | `familiars-ui.tsx` |
| Two to four exclusive choices | `Segmented` | `familiars-ui.tsx` |
| Switching a panel's contents | `Segmented variant="tabs"` | `familiars-ui.tsx` |
| An expandable section | `Disclosure` | `familiars-ui.tsx` |
| Work under way | `ThinkingIndicator`; `Skeleton` for content about to appear | `familiars-ui.tsx`, `surfaces.tsx` |
| A field | `Field` around `TextInput`, `TextArea` or `Select`; `SearchField`; `CountedField` for a limit | `controls.tsx`, `inspector.tsx` |
| A choice | `Checkbox`, `Radio`; `Switch` when it takes effect at once | `controls.tsx` |
| A modal | `Dialog` with `DialogHeader`, `DialogBody`, `DialogFooter` | `dialog.tsx` |
| A floating panel | `Popover`; menus use `src/ui/dropdown-menu.tsx` | `surfaces.tsx` |
| Something to tell the reader | `Notice`: neutral, warning or danger, with at most one action | `inspector.tsx` |
| Nothing here yet | `EmptyState`: `panel` or `page` | `inspector.tsx` |
| A state in a word | `StatusPill` | `inspector.tsx` |
| A fact, a key, a group's name | `Chip`, `Kbd`, `SectionHeading` | `surfaces.tsx` |
| A card, a labelled row | `.fr-card`; `.fr-rows` and `.fr-row` | `familiars-shell.css` |
| Copying | `CopyButton` | `src/coven/copy-button.tsx` |
| A familiar's face | `FamiliarAvatar` | `src/coven/familiar-avatar.tsx` |

Notes that save a wrong turn:

- **Dialogs are presentation only.** Each caller opens, closes and returns focus
  itself (`src/coven/modal.ts`), because those rules differ on purpose.
- **Fields wrap the browser's own controls.** A `Switch` is still a checkbox, and
  a `Select` still opens the platform's menu.
- **Tooltips are the platform's**, through `title`. `FamIconButton` sets it from
  its label. A drawn tooltip would add a portal and a second name to keep right.

### Button roles

`src/design/action-roles.ts` says what each variant means, and its test checks
the table. The vendored composer reaches the same button through
`src/ui/button.tsx`, which translates OpenCoven/ui's names.

| Role | `FamButton` | Composer's name |
| --- | --- | --- |
| default | `secondary` | `outline` |
| emphasized | `primary` | `presence` |
| destructive | `danger` | `destructive` |
| quiet | `ghost` | `ghost` |
| inline | `link` | none |

## The guard

`src/design/luxe-guard.test.ts` fails on a raw colour, gradient, type size,
weight, corner, shadow, layer, off-scale gap or uppercase label outside the
token file; on a raw control outside `src/design`; and on a token nobody
declares. `luxe-guard.pending.json` counts what each file still has to move
over. Counts only go down. A lasting exception goes in the test's `EXCEPTIONS`
with its reason.

## Portals and the top layer

Tokens are on `:root`, so a `<dialog>` in the top layer and a panel portalled to
`document.body` both resolve them, and follow a change of scheme.

## The vendored composer

`src/ui` keeps OpenCoven/ui's file names, props and `data-slot` hooks, styled in
`src/ui/ui.css` with the tokens above at `:where()` specificity, so
`.coven-chat` can tune them. It has no button styles and adds no token.

`src/styles.css` holds page-wide resets and reduced motion. It declares no
colour. The August 2026 foundation it used to carry, with cyan focus and its own
violet, is gone; its specification
(`docs/superpowers/specs/2026-08-10-opencoven-chat-design.md`) is history.

## Chat's own tokens

`src/coven/chat-app.css` declares layout tokens on `.coven-chat`:

- `--coven-rail-tab-w`, the compact tier's 28px drawer tabs;
- `--coven-avatar-rail-w`, the 60px avatar column the familiar list folds
  to on the wide and medium tiers.

It also rebinds the shell's `--fr-sidebar-w` and `--fr-inspector-w` to values
`chat-layout.tsx` sets inline.

The inset frame adds five more on `.coven-chat`, and the light
scheme redeclares the frame and card values:

- `--coven-inset`, the 8px gap between the window edge and the card;
- `--coven-card-radius`, the card's 12px corner radius;
- `--coven-frame-bg`, the frame behind the card: `--bg-base` in dark,
  `--bg-sunken` in light;
- `--coven-card-bg`, the chat and details card: `--bg-panel` in dark,
  `--bg-base` in light;
- `--coven-card-shadow`, the card's one-pixel lift: `--shadow-raised`.

The layered left rail (the section `layered left rail`, at the end of the
file) adds its own on `.coven-chat`:

- `--coven-reveal-w`, the 272px the list reveals to, and the track it takes
  when pinned; `REVEAL_WIDTH` in `sidebar/use-reveal.ts` must match it;
- `--coven-layer-bg` and `--coven-layer-shadow`, the revealed list's and the
  details panel's surface: `--bg-sunken` in dark, `--bg-panel` in light;
- `--coven-ease-out`, `--coven-ease-in` and `--coven-ease-spring`, and the
  durations `--coven-dur-open` (340ms), `--coven-dur-close` (200ms) and
  `--coven-dur-layout` (380ms). Openings ease out on the longer duration and
  closings ease in on the shorter one.

The familiar sidebar is its own component in `src/coven/sidebar/`, in the parts
shadcn/ui's Sidebar has: `sidebar-header`, `sidebar-search`, `sidebar-content`,
`sidebar-menu-item`, `sidebar-badge` and `sidebar-empty`, put together by
`familiar-sidebar.tsx`. Its rules are all in `sidebar.css`, one section per part,
drawn with the tokens above. `chat-layout.tsx` imports that file after the shell's
and the window's own styles, because it refines them at equal weight.

Motion in the rail animates `clip-path`, `opacity` and `transform` only; the
grid tracks reflow once per open or close. `src/coven/chat-app.css.test.ts` and
`src/coven/sidebar/sidebar.css.test.ts` hold that, the avatar alignment on the
60px column, and the reduced-motion blocks. `src/design/design-system.test.ts` keeps icons on the Phosphor light
kit through `minimal-icons.tsx` and type on Inter's optical-size build.

These size and place the chat. The frame and card colours alias the shell's
existing roles rather than adding new ones, so the rail tabs' fills remain the
only colours Chat declares itself. Any new colour role belongs in the shell.

## Disclosures

Use the shared disclosure control for every expandable section. Give the entire row a clear label, visible keyboard focus, and an expanded or collapsed state. Show a short summary when it helps users decide whether to open it, such as Exact values · 2 missions. Hide browser-default triangles and prohibit icon-only disclosure triggers. Build every disclosure with the shared `Disclosure`: its trigger is a `<button>` with `aria-expanded` and `aria-controls` pointing at the panel. Don't use `<details>` and `<summary>`.

The control is `Disclosure` in `src/design/familiars-ui.tsx` (styles: `.fr-disclosure*` in `src/design/familiars-shell.css`). The rule is enforced by `src/design/disclosure-rule.test.ts`, which fails when a component outside the design system uses raw `<details>` or `<summary>`.
