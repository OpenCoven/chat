/**
 * Action roles: what a reader is meant to understand about a button, and how
 * it is drawn. Chat has one button, `FamButton` (familiars-ui.tsx, `.fr-btn--*`
 * in familiars-shell.css). The vendored composer calls it through
 * `src/ui/button.tsx`, which keeps OpenCoven/ui's variant names; `shared` is
 * that name. `action-roles.test.ts` checks the table against the code.
 */

import type { ButtonVariant } from './familiars-ui';

export type ActionRole = 'default' | 'emphasized' | 'destructive' | 'quiet' | 'inline';

export type RoleMapping = Readonly<{
  /** One sentence a contributor can pick a role by. */
  means: string;
  /** `FamButton`'s variant, and the `.fr-btn--*` modifier that draws it. */
  shell: ButtonVariant;
  /** The composer's name for it, or null when the composer has no such action. */
  shared: 'presence' | 'outline' | 'ghost' | 'destructive' | null;
}>;

export const ACTION_ROLES: Readonly<Record<ActionRole, RoleMapping>> = {
  default: {
    means: 'An ordinary action: visible as a control, no claim on attention.',
    shell: 'secondary',
    shared: 'outline',
  },
  emphasized: {
    means:
      'The one action a view is leading to. At most one per view; a lavender tint and hairline with ordinary text, never a solid lavender fill.',
    shell: 'primary',
    shared: 'presence',
  },
  destructive: {
    means: 'Removes or stops something the reader may not get back: Delete chat, Stop run.',
    shell: 'danger',
    shared: 'destructive',
  },
  quiet: {
    means: 'Present but secondary: Cancel, toolbar and row actions beside something louder.',
    shell: 'ghost',
    shared: 'ghost',
  },
  inline: {
    means: 'An action that reads as part of a sentence or a line of text.',
    shell: 'link',
    shared: null,
  },
};
