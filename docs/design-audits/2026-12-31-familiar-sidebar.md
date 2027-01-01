# The familiar sidebar, before and after (2026-12-31)

Captures for #1238: the sidebar on `main` at `3ccbf4a8`, and the same states after the bug fixes. The familiars and states come from the browser test fixture, not from a real Coven.

To make them again, run `e2e/design-review/sidebar.review.ts` with `e2e/design-review/playwright.config.ts`. It writes 96 pictures; the sheets here are cropped from those.

| Sheet | What it shows | Before | After |
| --- | --- | --- | --- |
| Rows, dark | Every row state, folded, revealed, pinned and compact; then none, one and long names | [before](2026-12-31-familiar-sidebar/before-rows-dark.png) | [after](2026-12-31-familiar-sidebar/after-rows-dark.png) |
| Rows, light | The same | [before](2026-12-31-familiar-sidebar/before-rows-light.png) | [after](2026-12-31-familiar-sidebar/after-rows-light.png) |
| Forty familiars | Folded, revealed and pinned, and five folded for comparison | [before](2026-12-31-familiar-sidebar/before-forty.png) | [after](2026-12-31-familiar-sidebar/after-forty.png) |
| Whole window | Folded, revealed and pinned at 1680x1000 | [before](2026-12-31-familiar-sidebar/before-window.png) | [after](2026-12-31-familiar-sidebar/after-window.png) |
| Compact, closed | 480x520, dark and light | [before](2026-12-31-familiar-sidebar/before-compact-closed.png) | [after](2026-12-31-familiar-sidebar/after-compact-closed.png) |

| The app | Folded; opened from the keyboard; pinned after a relaunch; a run that failed | | [app](2026-12-31-familiar-sidebar/app.png) |

The look was already on `main`, so the differences are small:

- A list that scrolls fades at the edge where there is more.
- The folded search glyph sits on the avatars' centre line, and each avatar sits in the middle of its ring.
- The pin stands upright while the list is pinned, so it doesn't rely on colour alone.

The other fixes are in behaviour that a still picture can't show; the tests cover those.

The app sheet is the real desktop app at `8cc2a009`, before the pin's turn was fixed, with Coven 0.5.5, in a scratch home with no network and no model sign-in. That is why its run failed.
