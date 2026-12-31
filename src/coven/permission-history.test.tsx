import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { PermissionLogEntry } from '../lib/coven-runtime';
import { DEFAULT_PREFERENCES } from './preferences';
import { SettingsDialog } from './settings-dialog';

function access(read: () => Promise<PermissionLogEntry[]>) {
  return (
    <SettingsDialog
      section="access"
      onPermissionLog={read}
      familiar={{ name: 'Astra', projectAccess: [] }}
      onSection={vi.fn()}
      onClose={vi.fn()}
      preferences={DEFAULT_PREFERENCES}
      onPreferences={vi.fn()}
      status="Connected"
      connected
      onRefresh={vi.fn()}
      refreshDisabled={false}
    />
  );
}

it('never describes a failed permission log as empty', async () => {
  render(access(vi.fn().mockRejectedValue(new Error('  '))));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not read the permission log.');
  expect(screen.queryByText(/Nothing yet. When a familiar/)).toBeNull();
});
