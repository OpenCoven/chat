import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES, MAX_TURNS, type Preferences } from './preferences';
import { SettingsDialog } from './settings-dialog';

function Budget({ initial = 50 }: { initial?: number }) {
  const [settings, save] = useState<Preferences>({ ...DEFAULT_PREFERENCES, maxTurns: initial });
  return (
    <SettingsDialog
      section="model"
      onSection={vi.fn()}
      onClose={vi.fn()}
      preferences={settings}
      onPreferences={(patch) => save((previous) => ({ ...previous, ...patch }))}
      status="Connected"
      connected
      onRefresh={vi.fn()}
      refreshDisabled={false}
    />
  );
}

it('keeps an oversized budget invalid rather than silently accepting a prefix', () => {
  render(<Budget />);
  const field = screen.getByLabelText('Model rounds');
  expect(field).not.toHaveAttribute('maxlength');
  fireEvent.change(field, { target: { value: '10000000000' } });
  expect(field).toHaveValue('10000000000');
  expect(field).toHaveAccessibleDescription(/too large/);
  fireEvent.change(field, { target: { value: '0000000000' } });
  expect(field).toHaveAccessibleDescription(/whole number/);
  fireEvent.change(field, { target: { value: String(MAX_TURNS) } });
  expect(field).not.toHaveAttribute('aria-invalid');
});
it('reopens an incomplete edit as a blank invalid field instead of displaying NaN', () => {
  render(<Budget initial={Number.NaN} />);
  const field = screen.getByLabelText('Model rounds');
  expect(field).toHaveValue('');
  expect(field).toHaveAttribute('aria-invalid', 'true');
  fireEvent.change(field, { target: { value: '24' } });
  expect(field).toHaveValue('24');
  expect(field).not.toHaveAttribute('aria-invalid');
});
it.each([1e25, 12345678901234567000, Number.POSITIVE_INFINITY])(
  'reopens a number too long to keep (%s) as a blank invalid field, not another number',
  (initial) => {
    render(<Budget initial={initial} />);
    const field = screen.getByLabelText('Model rounds');
    expect(field).toHaveValue('');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(/whole number/);
  },
);
