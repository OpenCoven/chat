import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from './preferences';
import { SettingsDialog } from './settings-dialog';

function openShortcuts(platform: string) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  render(
    <SettingsDialog
      section="shortcuts"
      onSection={vi.fn()}
      onClose={vi.fn()}
      preferences={DEFAULT_PREFERENCES}
      onPreferences={vi.fn()}
      status="Connected"
      connected
      onRefresh={vi.fn()}
      refreshDisabled={false}
    />,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  ['MacIntel', 'Command', 'Return', ['⌘', '⇧', '\\']],
  ['Win32', 'Control', 'Enter', ['Ctrl', 'Shift', '\\']],
] as const)('spells out the keycaps once for %s', (platform, modifier, enter, keycaps) => {
  openShortcuts(platform);
  const inspector = screen.getByText('Show or hide the details panel');
  expect(inspector).toHaveTextContent(`${modifier} plus Shift plus Backslash`);
  const visual = inspector.parentElement?.querySelector('[aria-hidden="true"]');
  expect(Array.from(visual?.querySelectorAll('kbd') ?? [], (node) => node.textContent)).toEqual(
    keycaps,
  );
  expect(screen.getByText('Previous familiar')).toHaveTextContent(`${modifier} plus Left bracket`);
  expect(screen.getByText('Next familiar')).toHaveTextContent(`${modifier} plus Right bracket`);
  expect(screen.getByText('Open settings')).toHaveTextContent(`${modifier} plus Comma`);
  expect(screen.getByText('Start a new line')).toHaveTextContent(`Shift plus ${enter}`);
});
it('distinguishes message, Find and suggestion keys', () => {
  openShortcuts('Linux');
  expect(screen.getByText('Next match in Find')).toHaveTextContent('Enter');
  expect(screen.getByText('Previous match in Find')).toHaveTextContent('Shift plus Enter');
  expect(
    screen.getByText('Send the message or insert the highlighted suggestion'),
  ).toHaveTextContent('Enter');
  expect(screen.getByText('Previous inline suggestion')).toHaveTextContent('Up arrow');
  expect(screen.getByText('Next inline suggestion')).toHaveTextContent('Down arrow');
  expect(screen.getByText('Insert the highlighted suggestion')).toHaveTextContent('Tab');
  expect(screen.getByText('Dismiss inline suggestions')).toHaveTextContent('Escape');
});
