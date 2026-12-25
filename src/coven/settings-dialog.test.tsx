import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES, type Preferences } from './preferences';
import { SettingsDialog } from './settings-dialog';

function HarnessSettings({
  initial = DEFAULT_PREFERENCES,
  chatHarness,
}: {
  initial?: Preferences;
  chatHarness?: string;
}) {
  const [preferences, setPreferences] = useState<Preferences>(initial);
  return (
    <SettingsDialog
      section="model"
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
