import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES, type Preferences } from './preferences';
import { SettingsDialog } from './settings-dialog';

function HarnessSettings({
  initial = DEFAULT_PREFERENCES,
  chatHarness,
  section = 'model',
}: {
  initial?: Preferences;
  chatHarness?: string;
  section?: 'model' | 'access';
}) {
  const [preferences, setPreferences] = useState<Preferences>(initial);
  return (
    <SettingsDialog
      section={section}
      familiar={{ name: 'Astra', projectAccess: [] }}
      onSection={vi.fn()}
      onClose={vi.fn()}
      preferences={preferences}
      onPreferences={(patch) => setPreferences((prev) => ({ ...prev, ...patch }))}
      chatHarness={chatHarness}
      status="Connected"
      connected
      onRefresh={vi.fn()}
      refreshDisabled={false}
    />
  );
}

it('keeps focus in a restored custom model field through replacement until a preset is selected', () => {
  render(<HarnessSettings initial={{ ...DEFAULT_PREFERENCES, model: 'provider/saved' }} />);
  const field = screen.getByRole('textbox', { name: 'Custom model ID' });
  field.focus();
  fireEvent.change(field, { target: { value: '' } });
  expect(field).toHaveFocus();
  fireEvent.change(field, { target: { value: 'provider/next' } });
  expect(field).toHaveValue('provider/next');
  fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), {
    target: { value: 'claude-opus-5-5' },
  });
  expect(field).not.toBeInTheDocument();
});

it('leaves a restored custom edit behind when switching to another engine’s preset', () => {
  render(
    <HarnessSettings
      initial={{
        ...DEFAULT_PREFERENCES,
        models: { 'coven-code': 'provider/saved', codex: 'gpt-6-astra' },
      }}
    />,
  );
  const field = screen.getByRole('textbox', { name: 'Custom model ID' });
  expect(field).toHaveValue('provider/saved');
  fireEvent.change(field, { target: { value: 'provider/next' } });
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  expect(screen.queryByRole('textbox', { name: 'Custom model ID' })).toBeNull();
  expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('gpt-6-astra');
  fireEvent.click(screen.getByRole('button', { name: 'Coven Code' }));
  expect(screen.getByRole('textbox', { name: 'Custom model ID' })).toHaveValue('provider/next');
});

describe('Settings › Model with Antigravity', () => {
  it('switches to Antigravity, lists canonical Gemini 4 and Orchestrator presets, and hides Model rounds', () => {
    render(<HarnessSettings />);
    const dialog = screen.getByRole('dialog', { name: 'Settings' });

    // Coven Code starts with Model rounds visible and includes Google (Antigravity CLI) presets.
    expect(within(dialog).getByLabelText('Model rounds')).toBeInTheDocument();
    const picker = within(dialog).getByRole('combobox', { name: 'Model' });
    expect(within(picker).getByRole('option', { name: 'Gemini 4 Neon (High)' })).toHaveValue(
      'antigravity/gemini-4-neon-high',
    );

    // Switch to Antigravity.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Antigravity' }));
    expect(within(dialog).getByRole('button', { name: 'Antigravity' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).queryByLabelText('Model rounds')).not.toBeInTheDocument();

    const options = Array.from(picker.querySelectorAll('optgroup option')).map(
      (option) => (option as HTMLOptionElement).value,
    );
    expect(options).toContain('gemini-4-neon-xhigh');
    expect(options).toContain('gemini-4-carbon-high');
    expect(options).toContain('gemini-helium-medium');
    expect(options).toContain('gemini-4-hydrogen-low');
    expect(options).toContain('gemini-pro-orchestrator-neon');
    expect(options).toContain('gemini-pro-orchestrator');

    fireEvent.change(picker, { target: { value: 'gemini-4-neon-high' } });
    expect(picker).toHaveValue('gemini-4-neon-high');
    expect(dialog).toHaveTextContent(/Gemini 4 Neon, Gemini 4 Carbon, and Orchestrator/);
    expect(dialog).toHaveTextContent(/Antigravity maps it to reasoning effort/);
  });

  // Coven starts Antigravity without permission to run commands, and 0.5.3 also
  // starts every message as a new conversation (#1127).
  it.each([
    ['chosen for new chats', { ...DEFAULT_PREFERENCES, harness: 'agy' as const }, 'coven-code'],
    ['running the open chat', DEFAULT_PREFERENCES, 'agy'],
  ])('says what Antigravity can’t do when it is %s', (_when, initial, chatHarness) => {
    render(<HarnessSettings initial={initial} chatHarness={chatHarness} />);
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(dialog).toHaveTextContent(
      "On Antigravity, a familiar can't run commands. With Coven 0.5.3, it also doesn't remember earlier messages.",
    );
  });

  it('gives the exception beside what Settings › Access says about every other engine', () => {
    const { rerender } = render(<HarnessSettings section="access" chatHarness="agy" />);
    const exception = "On Antigravity, they can change files but can't run commands.";
    expect(screen.getByRole('dialog', { name: 'Settings' })).toHaveTextContent(exception);
    rerender(<HarnessSettings section="access" chatHarness="claude" />);
    expect(screen.getByRole('dialog', { name: 'Settings' })).not.toHaveTextContent(exception);
  });

  it('says nothing about Antigravity’s limits to people who use another engine', () => {
    render(<HarnessSettings chatHarness="claude" />);
    expect(screen.getByRole('dialog', { name: 'Settings' })).not.toHaveTextContent(
      'remember earlier messages',
    );
  });

  it('clears custom-editor state on engine switch while keeping saved models per engine', () => {
    render(<HarnessSettings />);
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    const picker = within(dialog).getByRole('combobox', { name: 'Model' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Antigravity' }));
    fireEvent.change(picker, { target: { value: ':custom' } });
    const customInput = within(dialog).getByLabelText('Custom model ID');
    fireEvent.change(customInput, { target: { value: 'gemini-4-hydrogen' } });
    expect(customInput).toHaveValue('gemini-4-hydrogen');

    // Switching to Claude closes custom input and restores Engine default for Claude.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Claude Code' }));
    expect(within(dialog).queryByLabelText('Custom model ID')).not.toBeInTheDocument();
    expect(picker).toHaveValue('');

    // Switching back to Antigravity restores the saved custom model ID.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Antigravity' }));
    expect(picker).toHaveValue(':custom');
    expect(within(dialog).getByLabelText('Custom model ID')).toHaveValue('gemini-4-hydrogen');
  });

  it('locks the model picker and hides Model rounds for an existing Antigravity chat', () => {
    render(<HarnessSettings chatHarness="agy" />);
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(dialog).toHaveTextContent('This chat uses Antigravity.');
    expect(within(dialog).queryByLabelText('Model rounds')).not.toBeInTheDocument();
    const picker = within(dialog).getByRole('combobox', { name: 'Model' });
    expect(within(picker).getByRole('option', { name: 'Orchestrator (Neon)' })).toHaveValue(
      'gemini-pro-orchestrator-neon',
    );
  });
});

function renderAccessProjects(names: string[] = []) {
  const projectAccess = [
    '/Users/alex/work',
    '/home/lee/work',
    '/Users/alex/notes',
    '/src/a',
    '/src/b',
    '/src/c',
    '/src/d',
  ].map((path, i) => ({
    path,
    name: names[i] ?? (i < 2 ? 'Shared' : i === 2 ? 'Café' : path),
    access: 'read' as const,
  }));
  render(
    <SettingsDialog
      section="access"
      familiar={{ name: 'Astra', projectAccess }}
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
  return screen.getByLabelText('Filter projects');
}

it('finds projects by their displayed and full paths and equivalent name spellings', () => {
  const field = renderAccessProjects();
  for (const value of ['~/notes', '/Users/alex/notes', 'Café']) {
    fireEvent.change(field, { target: { value } });
    expect(screen.getByText('Café')).toBeVisible();
    expect(screen.queryByText('Shared')).not.toBeInTheDocument();
  }
});
it('does not collapse different project roots to the same displayed path', () => {
  const field = renderAccessProjects();
  expect(screen.getByText('/Users/alex/work')).toBeVisible();
  expect(screen.getByText('/home/lee/work')).toBeVisible();
  expect(screen.getByText('~/notes')).toBeVisible();
  fireEvent.change(field, { target: { value: '/home/lee' } });
  expect(screen.getByText('/home/lee/work')).toBeVisible();
});
it('distinguishes copy buttons with the same project name', () => {
  renderAccessProjects();
  expect(screen.getByRole('button', { name: 'Copy Shared path: /Users/alex/work' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Copy Shared path: /home/lee/work' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Copy Café path' })).toBeEnabled();
});
it('announces the filtered count independently of declared totals', () => {
  const field = renderAccessProjects();
  const count = screen.getByLabelText('Project filter results');
  fireEvent.change(field, { target: { value: 'Shared' } });
  expect(count).toHaveTextContent('2 of 7 projects');
  fireEvent.change(field, { target: { value: 'missing' } });
  expect(count).toHaveTextContent('0 of 7 projects');
  fireEvent.change(field, { target: { value: '' } });
  expect(count).toBeEmptyDOMElement();
});
it('distinguishes copy buttons whose names only look the same', () => {
  renderAccessProjects(['Caf\u00e9', 'Cafe\u0301', 'Other']);
  const labels = screen
    .getAllByRole('button', { name: /^Copy Caf/ })
    .map((button) => button.getAttribute('aria-label')?.normalize());
  expect(new Set(labels).size).toBe(2);
});
