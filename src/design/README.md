# `src/design`: the design system the app ships

These files render the production UI. They are not a prototype, and nothing
here is optional.

`familiars-shell.css` declares every design token and draws every shared
component. [`docs/design-authority.md`](../../docs/design-authority.md) says
which to use when, and `luxe-guard.test.ts` keeps raw values and raw controls
out of the rest of the app.

These files once lived in a directory named `demo`. That name was untrue in a
way that nearly cost someone real work: deleting the directory would have
removed most of the app's visual language while the type checker reported that
everything was fine. The demo shell itself has since been deleted; these files
stayed because the app is built from them.

| File | What is in it |
| --- | --- |
| `familiars-shell.css` | tokens, then the `.fr-*` components, then the shell's layout |
| `familiars-ui.tsx` | `cx`, buttons, segmented choices and tabs, `ThinkingIndicator`, `Disclosure` |
| `controls.tsx` | fields, selects, checkboxes, radios, switches |
| `dialog.tsx` | the one modal sheet and its header, body and footer |
| `inspector.tsx` | notices, empty states, status pills, limited fields |
| `surfaces.tsx` | popover, section heading, skeleton, chip, key |
| `minimal-icons.tsx` | `Icon`, the Phosphor light kit |

## The dependency rule

Dependencies point **into** this directory, never out of it. `src/design`
imports nothing from `src/coven` or `src/ui`, and its vocabulary (the
inspector tab names) is declared here rather than derived from fixtures or
callers.

## Verifying the rule

The bundle is the authority, not the import graph as read by eye:

```bash
corepack pnpm build   # note the emitted index-*.js / index-*.css hashes
```

Moving a file in or out of this directory must leave those content hashes
unchanged. If a hash moves, the change was not a relocation.

## File names

The filenames are the ones these files were born with, kept so this move stays
a pure rename in `git log --follow`. `familiars-shell.css` is the design
system, not a shell for a familiars page. Renaming them is worth doing, as its
own commit where the diff is legible.
