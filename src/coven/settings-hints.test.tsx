import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from './preferences';
import { SettingsDialog, type SettingsDialogProps } from './settings-dialog';

function settings(
  section: SettingsDialogProps['section'],
  props: Partial<SettingsDialogProps> = {},
) {
  return (
    <SettingsDialog
      section={section}
      onSection={vi.fn()}
      onClose={vi.fn()}
      preferences={DEFAULT_PREFERENCES}
      onPreferences={vi.fn()}
      status="Coven is available"
      connected
      onRefresh={vi.fn()}
      refreshDisabled={false}
      {...props}
    />
  );
}

test.each([
  ['general', 'Group tool calls', /Fold two or more/],
  ['model', 'Think longer', /deeper reasoning/],
  ['chats', 'Show archived chats', /archived chats/],
] as const)('%s exposes its hint as a description of %s', (section, name, hint) => {
  const changed = vi.fn();
  render(settings(section, { onArchivedFilter: changed, onPreferences: changed }));
  expect(screen.getByRole('checkbox', { name })).toHaveAccessibleDescription(hint);
  fireEvent.click(screen.getByText(name));
  expect(changed).toHaveBeenCalledTimes(1);
});
