import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  canAttach,
  DEFAULT_PREFERENCES,
  isValidModel,
  PREFERENCES_KEY,
  readPreferences,
  runOptions,
  sendOptions,
  useStoredPreferences,
} from './preferences';

describe('stored run preferences', () => {
  beforeEach(() => localStorage.clear());

  it('keeps invalid edits in memory without persisting them in either model field', () => {
    const { result } = renderHook(useStoredPreferences);
    const invalid = 'pasted text';
    act(() =>
      result.current[1]({ model: invalid, models: { codex: 'gpt-6-astra', claude: invalid } }),
    );
    expect(runOptions(result.current[0], 'claude').model).toBe(invalid);
    expect(localStorage.getItem(PREFERENCES_KEY)).not.toContain(invalid);
    expect(readPreferences().models).toEqual({ codex: 'gpt-6-astra' });
    act(() => result.current[1]({ model: 'custom', models: { claude: 'custom', codex: '' } }));
    expect(readPreferences()).toMatchObject({
      model: 'custom',
      models: { claude: 'custom', codex: '' },
    });
  });

  it('uses Engine default on reopen after an unfinished invalid replacement', () => {
    const editor = renderHook(useStoredPreferences);
    const saved = 'provider/saved';
    act(() => editor.result.current[1]({ model: saved, models: { 'coven-code': saved } }));
    expect(runOptions(readPreferences()).model).toBe(saved);
    const invalid = 'm'.repeat(201);
    act(() => editor.result.current[1]({ model: invalid, models: { 'coven-code': invalid } }));
    expect(runOptions(editor.result.current[0]).model).toBe(invalid);
    editor.unmount();

    const reopened = renderHook(useStoredPreferences);
    const options = runOptions(reopened.result.current[0]);
    expect(options.model).toBe('');
    expect(sendOptions(options)).not.toHaveProperty('model');
  });

  it('never revives a valid legacy ID when the only per-engine ID is malformed', () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ harness: 'codex', model: 'gpt-6-astra', models: { codex: 'bad value' } }),
    );
    const preferences = readPreferences();
    expect(preferences.model).toBe('gpt-6-astra');
    expect(sendOptions(runOptions(preferences))).toEqual({ harness: 'codex' });
  });

  it('starts every chat on Coven Code with a finite round allowance', () => {
    expect(readPreferences()).toEqual(DEFAULT_PREFERENCES);
    expect(runOptions(DEFAULT_PREFERENCES)).toEqual({
      harness: 'coven-code',
      model: '',
      think: false,
      speed: 'default',
      maxTurns: 50,
    });
  });

  it('keeps valid choices and drops anything malformed, field by field', () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ harness: 'claude', model: 'anthropic/claude-sonnet-5-5', think: true }),
    );
    expect(readPreferences()).toMatchObject({
      harness: 'claude',
      model: 'anthropic/claude-sonnet-5-5',
      think: true,
      speed: 'default',
    });
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ harness: 'copilot', model: '-rf', think: 'yes', speed: 'turbo' }),
    );
    expect(readPreferences()).toMatchObject({
      harness: 'coven-code',
      model: '',
      think: false,
      speed: 'default',
    });
  });
});

describe('the familiar list pin', () => {
  beforeEach(() => localStorage.clear());

  it('starts unpinned, and keeps only a real yes or no', () => {
    expect(readPreferences().sidebarPinned).toBe(false);
    for (const [stored, read] of [
      [true, true],
      [false, false],
      ['true', false],
      [1, false],
      [null, false],
    ]) {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ sidebarPinned: stored }));
      expect(readPreferences().sidebarPinned, String(stored)).toBe(read);
    }
  });
});

describe('model ids', () => {
  it('accepts empty and provider-qualified ids only', () => {
    for (const ok of [
      '',
      'openai/gpt-5.5',
      'anthropic/claude-opus-5-5',
      'gpt-5.5:latest',
      'gemini-4-neon-xhigh',
      'gemini-4-carbon-high',
      'gemini-helium-medium',
      'gemini-4-hydrogen-low',
      'gemini-pro-orchestrator-neon',
      'gemini-pro-orchestrator',
      'antigravity/gemini-4-neon-high',
      'm'.repeat(200),
    ]) {
      expect(isValidModel(ok), ok).toBe(true);
    }
    for (const bad of [
      '-rf',
      '--model=x',
      'gpt 5',
      'gpt\n5',
      'modèle',
      'openai/gpt;5',
      'm'.repeat(201),
    ]) {
      expect(isValidModel(bad), bad).toBe(false);
    }
  });
});

describe('what a send carries', () => {
  const chosen = {
    harness: 'codex',
    model: 'openai/gpt-5.5',
    think: true,
    speed: 'fast',
  } as const;

  it('requests the finite default while leaving the engine to choose its model', () => {
    expect(sendOptions(runOptions(DEFAULT_PREFERENCES))).toEqual({ maxTurns: 50 });
    expect(sendOptions(runOptions(DEFAULT_PREFERENCES), 'coven-code')).toEqual({ maxTurns: 50 });
  });

  it('names the harness only when a chat starts, and never sends Codex what it ignores', () => {
    expect(sendOptions(chosen)).toEqual({ harness: 'codex', model: 'openai/gpt-5.5' });
    expect(sendOptions({ ...chosen, harness: 'claude', speed: 'thorough' })).toEqual({
      harness: 'claude',
      model: 'openai/gpt-5.5',
      think: true,
      speed: 'thorough',
    });
  });

  it('follows an existing chat’s harness instead of the preference', () => {
    expect(sendOptions(chosen, 'coven-code')).toEqual({
      think: true,
      speed: 'fast',
      maxTurns: 50,
    });
    expect(sendOptions({ ...chosen, harness: 'claude' }, 'codex')).toEqual({});
    expect(sendOptions({ ...chosen, model: '' }, 'claude')).toEqual({ think: true, speed: 'fast' });
  });

  it('never carries a Claude choice into an existing Codex conversation', () => {
    expect(
      sendOptions({ ...chosen, harness: 'coven-code', model: 'claude-opus-5-5' }, 'codex'),
    ).toEqual({});
  });

  // #839: a chat Coven reports on a runtime Chat has no name for, as an engine
  // migration could produce. Today the window falls back to the preferred
  // engine's model list, sends no options for that chat, and offers no attach;
  // the host then refuses the send as an unsupported harness.
  it('sends nothing for a chat on a runtime Chat does not know', () => {
    // A model the preferred engine really has, so a leaked one would show.
    const preferred = { ...chosen, harness: 'claude', model: 'claude-opus-5-5' } as const;
    const options = runOptions({ ...DEFAULT_PREFERENCES, ...preferred }, 'coven-native');
    expect(options.harness).toBe('claude');
    expect(options.model).toBe('claude-opus-5-5');
    expect(sendOptions(options, 'coven-native')).toEqual({});
    expect(canAttach(options, 'coven-native')).toBe(false);
  });

  it('uses the model saved for the actual conversation engine', () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({
        harness: 'coven-code',
        model: 'claude-opus-5-5',
        models: { 'coven-code': 'claude-opus-5-5', codex: 'gpt-6.1-sol' },
      }),
    );
    const preferences = readPreferences();
    expect(sendOptions(runOptions(preferences, 'codex'), 'codex')).toEqual({
      model: 'gpt-6.1-sol',
    });
    expect(sendOptions(runOptions(preferences))).toEqual({
      model: 'claude-opus-5-5',
      maxTurns: 50,
    });
    expect(sendOptions(runOptions(preferences, 'claude'), 'claude')).toEqual({});
  });

  it('keeps a legacy Claude choice out of Codex even after the preferred engine changed', () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ harness: 'codex', model: 'claude-opus-5-5' }),
    );
    const preferences = readPreferences();
    expect(sendOptions(runOptions(preferences))).toEqual({ harness: 'codex' });
    expect(sendOptions(runOptions(preferences, 'coven-code'), 'coven-code')).toEqual({
      model: 'claude-opus-5-5',
      maxTurns: 50,
    });
    expect(preferences.model).toBe('claude-opus-5-5');
  });

  it('preserves custom choices and an explicit engine default across reload', () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({
        harness: 'codex',
        model: 'claude-opus-5-5',
        models: { codex: '', claude: 'provider/my-custom-model' },
      }),
    );
    expect(sendOptions(runOptions(readPreferences()))).toEqual({ harness: 'codex' });
    expect(sendOptions(runOptions(readPreferences(), 'claude'), 'claude')).toEqual({
      model: 'provider/my-custom-model',
    });
  });

  it('keeps a legacy GPT choice out of Claude Code after an engine switch', () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ harness: 'claude', model: 'gpt-6.1-sol' }),
    );
    const preferences = readPreferences();
    expect(sendOptions(runOptions(preferences))).toEqual({ harness: 'claude' });
    expect(sendOptions(runOptions(preferences, 'codex'), 'codex')).toEqual({
      model: 'gpt-6.1-sol',
    });
  });

  it('ignores malformed scoped model entries without losing valid siblings', () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({
        models: { codex: '--model=bad', claude: 'custom-v2', 'coven-code': 42 },
      }),
    );
    const preferences = readPreferences();
    expect(sendOptions(runOptions(preferences, 'codex'), 'codex')).toEqual({});
    expect(sendOptions(runOptions(preferences, 'claude'), 'claude')).toEqual({
      model: 'custom-v2',
    });
  });

  it('offers attachments only where Coven Code will run the message', () => {
    expect(canAttach(runOptions(DEFAULT_PREFERENCES))).toBe(true);
    expect(canAttach(chosen)).toBe(false);
    expect(canAttach(chosen, 'coven-code')).toBe(true);
    expect(canAttach(runOptions(DEFAULT_PREFERENCES), 'claude')).toBe(false);
    expect(canAttach(runOptions(DEFAULT_PREFERENCES), 'agy')).toBe(false);
  });

  it('supports Antigravity harness with reasoning, per-harness model persistence, and legacy migration', () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({
        harness: 'agy',
        models: { agy: 'gemini-4-neon-high', 'coven-code': 'antigravity/gemini-4-carbon-high' },
        think: true,
        speed: 'thorough',
      }),
    );
    const preferences = readPreferences();
    expect(preferences.harness).toBe('agy');
    const agyOptions = runOptions(preferences);
    expect(agyOptions).toEqual({
      harness: 'agy',
      model: 'gemini-4-neon-high',
      think: true,
      speed: 'thorough',
    });
    expect(sendOptions(agyOptions)).toEqual({
      harness: 'agy',
      model: 'gemini-4-neon-high',
      think: true,
      speed: 'thorough',
    });
    // Existing agy chat keeps its harness and omits harness on send.
    expect(sendOptions(runOptions(preferences, 'agy'), 'agy')).toEqual({
      model: 'gemini-4-neon-high',
      think: true,
      speed: 'thorough',
    });
    expect(canAttach(agyOptions)).toBe(false);

    // Legacy provider-qualified antigravity/ and agy/ IDs stay on coven-code;
    // bare legacy gemini- IDs stay on agy when paired with another harness.
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ harness: 'codex', model: 'antigravity/gemini-4-neon-high' }),
    );
    expect(sendOptions(runOptions(readPreferences(), 'coven-code'), 'coven-code')).toEqual({
      model: 'antigravity/gemini-4-neon-high',
      maxTurns: 50,
    });
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ harness: 'claude', model: 'gemini-4-hydrogen-high' }),
    );
    expect(sendOptions(runOptions(readPreferences(), 'agy'), 'agy')).toEqual({
      model: 'gemini-4-hydrogen-high',
    });
    expect(sendOptions(runOptions(readPreferences(), 'claude'), 'claude')).toEqual({});
  });
});
