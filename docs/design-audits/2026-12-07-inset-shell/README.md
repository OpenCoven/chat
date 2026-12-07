# Inset shell rendering, 2026-12-07

Screenshots of the inset shell branch (`feat/ui-sandbox-polish`) for the PR.
They check the layout against
`docs/superpowers/specs/2026-12-07-inset-shell-design.md`.

**How they were taken:** headless Playwright drove the Vite dev server with
the e2e runtime fixture (`e2e/fixtures/runtime.ts`). Three seeded familiars
(Astra, Rook and Moth) were added. The full set was captured in Chromium and
in WebKit, the macOS window's engine, in light and dark, at a device scale of 1,
and reviewed locally. Only the Chromium shots below are kept here, to keep the
repository small.

**Names:** each file is `chromium-<scheme>-<case>.png`.

| Case | Viewport | Kept | What it shows |
| --- | --- | --- | --- |
| `a-wide-both-open` | 1440×900 | dark, light | Wide tier with both rails open. The familiars list sits on the darker frame. The chat and the details panel form one card, inset 8px with a 12px radius. The header holds only the familiar card trigger and Settings. |
| `b-wide-familiars-closed` | 1440×900 | dark, light | The familiars list is closed, so the 60px avatar rail shows on the frame. The selected familiar has an accent ring. |
| `d-medium` | 1000×800 | dark | Medium tier. The details panel is an overlay drawer, so the card is the chat alone. |
| `e-compact` | 420×860 | dark, light | Compact tier. There is no inset, and the chat runs edge to edge between the two drawer tabs. |
| `f-overview-actions` | 1440×900, panel crop | dark | The details panel's Overview, with Archive chat, Delete chat and Refresh local data at the bottom. |
| `h-missions-error` | 1440×900 | dark | Missions with both the check and the list failing. One error card shows, with Technical details open and both raw errors under it. The socket path in the error is a placeholder. |

**Corner zooms:** `chromium-corners-zoom.png` holds 3× clips of the card's
four corners, in the order top-left, top-right, bottom-left, bottom-right. The rows are:

1. light, both rails open;
2. light, details panel closed;
3. dark, both rails open;
4. dark, details panel closed.

The frame curves into all four corners in every row.

**Measured in every capture:**

- The page never scrolls horizontally: `scrollWidth` equals the viewport
  width.
- The frame is darker than the card:
  - light: frame `rgb(235, 235, 239)`, card `rgb(247, 247, 249)`;
  - dark: frame `rgb(12, 12, 14)`, card `rgb(20, 20, 22)`.
- The chat header's buttons are only the familiar card trigger and
  "Open settings".
