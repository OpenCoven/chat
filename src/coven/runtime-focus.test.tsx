import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { RuntimeDetails } from './runtime-details';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../lib/desktop-host', () => ({ canUseTauriCommands: () => true }));

test('a pending version check keeps its retry target without accepting duplicate activations', async () => {
  let reject!: () => void;
  let resolve!: () => void;
  invoke
    .mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = () => fail(new Error('fixture failure'));
      }),
    )
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = () =>
          done({ path: null, support: { state: 'missing', source: 'none', cli: null } });
      }),
    );
  render(
    <>
      <RuntimeDetails label="Version" />
      <button type="button">Other action</button>
    </>,
  );
  const check = screen.getByRole('button', { name: 'Check Coven version' });
  check.focus();
  fireEvent.click(check);
  expect(check).toBeEnabled();
  expect(check).toHaveAttribute('aria-disabled', 'true');
  expect(check).toHaveAttribute('aria-busy', 'true');
  fireEvent.click(check);
  expect(invoke).toHaveBeenCalledOnce();
  await act(async () => reject());
  expect(screen.getByText(/could not check Coven/)).toBeVisible();
  expect(check).toHaveFocus();
  expect(check).not.toHaveAttribute('aria-disabled', 'true');
  expect(check).not.toHaveAttribute('aria-busy', 'true');

  fireEvent.click(check);
  const other = screen.getByRole('button', { name: 'Other action' });
  other.focus();
  await act(async () => resolve());
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/No Coven installation/)).toBeVisible();
  expect(other).toHaveFocus();
});
