import { Channel } from '@tauri-apps/api/core';
import { describe, expect, it, vi } from 'vitest';
import {
  chatReachable,
  covenOutdated,
  createSetup,
  engineOutdated,
  type SetupReport,
  setupComplete,
} from './setup';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage: (event: unknown) => void = () => {};
  },
}));

const complete: SetupReport = {
  platform: { ok: true, os: 'linux' },
  coven: { ok: true, version: 'coven 0.4.9' },
  engine: { ok: true },
  signIn: {
    ok: true,
    engine: 'signed-in',
    claude: 'missing',
    chatgpt: 'unknown',
    claudeInstaller: 'curl -fsSL https://claude.ai/install.sh | bash',
  },
  familiar: { ok: true, count: 1 },
};

describe('setup bridge', () => {
  it('returns null outside the desktop app without invoking anything', async () => {
    const invoke = vi.fn();
    expect(await createSetup({ available: () => false, invoke }).check()).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('accepts a well-formed report', async () => {
    const invoke = vi.fn().mockResolvedValue(complete);
    expect(await createSetup({ available: () => true, invoke }).check()).toEqual(complete);
    expect(invoke).toHaveBeenCalledWith('setup_check');
    const withAgy: SetupReport = {
      ...complete,
      signIn: { ...complete.signIn, antigravity: 'signed-in' },
    };
    invoke.mockResolvedValueOnce(withAgy);
    expect(await createSetup({ available: () => true, invoke }).check()).toEqual(withAgy);
  });

  it.each([
    { ...complete, platform: { ok: true } },
    { ...complete, coven: { ok: 'yes' } },
    { ...complete, signIn: { ...complete.signIn, claude: 'maybe' } },
    { ...complete, signIn: { ...complete.signIn, antigravity: 'maybe' } },
    { ...complete, familiar: { ok: true, count: -1 } },
    { ...complete, familiar: { ok: true, count: 1.5 } },
    { ...complete, signIn: { ...complete.signIn, claudeInstaller: '' } },
    { ...complete, engine: { ok: false, installed: 'yes' } },
    { ...complete, engine: { ok: false, installed: true, override: 'yes' } },
    { ...complete, engine: { ok: false, installed: true, version: 9 } },
    { ...complete, engine: { ok: true, required: 'x'.repeat(65) } },
    { ...complete, engine: { ok: true, command: 'x'.repeat(257) } },
    [],
  ])('rejects a malformed report: %j', async (value) => {
    const invoke = vi.fn().mockResolvedValue(value);
    await expect(createSetup({ available: () => true, invoke }).check()).rejects.toThrow(
      'invalid setup report',
    );
  });

  it('passes a native failure through as its message', async () => {
    const invoke = vi.fn().mockRejectedValue('Local Coven is busy. Retry shortly.');
    await expect(createSetup({ available: () => true, invoke }).check()).rejects.toThrow(
      'Local Coven is busy. Retry shortly.',
    );
  });

  it('accepts what the engine step reports about an older engine', async () => {
    const outdated: SetupReport = {
      ...complete,
      engine: {
        ok: false,
        installed: true,
        version: '0.9.0',
        required: '0.9.1',
        command: `coven engine install --version 0.9.1 --sha256 ${'a'.repeat(64)}`,
      },
    };
    const invoke = vi.fn().mockResolvedValue(outdated);
    expect(await createSetup({ available: () => true, invoke }).check()).toEqual(outdated);
  });

  it('holds the chat back on an older engine, and tells it apart from a missing one', () => {
    const outdated = { ...complete, engine: { ok: false, installed: true, version: '0.9.0' } };
    expect(engineOutdated(outdated)).toBe(true);
    expect(setupComplete(outdated)).toBe(false);
    expect(chatReachable(outdated)).toBe(false);
    // The same when the variable chose it, or its version could not be read.
    for (const engine of [
      { ok: false, installed: true, version: '0.9.0', override: true },
      { ok: false, installed: true },
    ]) {
      expect(engineOutdated({ ...complete, engine })).toBe(true);
      expect(chatReachable({ ...complete, engine })).toBe(false);
    }
    const missing = { ...complete, engine: { ok: false, installed: false } };
    expect(engineOutdated(missing)).toBe(false);
    expect(chatReachable(missing)).toBe(false);
    expect(engineOutdated(complete)).toBe(false);
  });

  it('holds the chat back on a Coven that cannot take run budgets, such as 0.4.10', () => {
    const outdated = {
      ...complete,
      coven: { ok: false, installed: true, version: 'coven v0.4.10', required: '0.5.3' },
    };
    expect(covenOutdated(outdated)).toBe(true);
    expect(setupComplete(outdated)).toBe(false);
    expect(chatReachable(outdated)).toBe(false);
    expect(covenOutdated({ ...complete, coven: { ok: false } })).toBe(false);
    // Slow to answer says nothing about its version.
    expect(covenOutdated({ ...complete, coven: { ok: false, installed: true, slow: true } })).toBe(
      false,
    );
    expect(covenOutdated(complete)).toBe(false);
  });

  it('requires Coven and the engine before the chat is reachable', () => {
    expect(setupComplete(complete)).toBe(true);
    expect(chatReachable(complete)).toBe(true);
    const noFamiliar = { ...complete, familiar: { ok: false, count: 0 } };
    expect(setupComplete(noFamiliar)).toBe(false);
    expect(chatReachable(noFamiliar)).toBe(true);
    expect(chatReachable({ ...complete, engine: { ok: false } })).toBe(false);
    expect(chatReachable({ ...complete, platform: { ok: false, os: 'freebsd' } })).toBe(false);
  });

  it('runs a step through a channel and forwards only well-formed progress', async () => {
    const invoke = vi.fn(async (_command: string, args?: Record<string, unknown>) => {
      if (!(args?.onEvent instanceof Channel)) throw new Error('Missing event channel');
      const channel = args.onEvent as unknown as { onmessage: (event: unknown) => void };
      channel.onmessage({ type: 'progress', stage: 'download', received: 5, total: 10 });
      channel.onmessage({ type: 'progress', stage: 'download', received: -1, total: 10 });
      channel.onmessage({ type: 'progress', stage: 'install' });
      channel.onmessage({ type: 'line', text: 'Engine ready' });
      channel.onmessage({ type: 'line', text: 'x'.repeat(600) });
      channel.onmessage({ type: 'secret', text: 'ignored' });
      channel.onmessage({ type: 'link', url: 'https://claude.ai/login?x=1' });
      channel.onmessage({ type: 'link', url: 'javascript:alert(1)' });
      channel.onmessage({ type: 'link', url: 'not a url' });
      return { installed: true };
    });
    const events: unknown[] = [];
    await createSetup({ available: () => true, invoke }).run?.(
      'setup-1',
      'install_coven',
      (event) => events.push(event),
    );
    expect(invoke).toHaveBeenCalledWith('setup_run', {
      runId: 'setup-1',
      step: 'install_coven',
      onEvent: expect.any(Channel),
    });
    expect(events).toEqual([
      { type: 'progress', stage: 'download', received: 5, total: 10 },
      { type: 'progress', stage: 'install' },
      { type: 'line', text: 'Engine ready' },
      { type: 'link', url: 'https://claude.ai/login?x=1' },
    ]);
  });

  it('passes a failed step and a cancel through', async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === 'setup_run') throw 'The engine could not be installed: offline';
      return null;
    });
    const setup = createSetup({ available: () => true, invoke });
    await expect(setup.run?.('setup-2', 'install_engine', () => {})).rejects.toThrow(
      'The engine could not be installed: offline',
    );
    await setup.cancel?.('setup-2');
    expect(invoke).toHaveBeenLastCalledWith('setup_cancel', { runId: 'setup-2' });
  });

  it('creates a familiar and checks what Coven returned', async () => {
    const invoke = vi.fn(async () => ({ id: 'astra', displayName: 'Astra' }));
    const setup = createSetup({ available: () => true, invoke });
    expect(await setup.createFamiliar?.('Astra')).toEqual({ id: 'astra', displayName: 'Astra' });
    expect(invoke).toHaveBeenCalledWith('setup_create_familiar', { name: 'Astra' });
    invoke.mockResolvedValueOnce({ id: '', displayName: 'Astra' });
    await expect(setup.createFamiliar?.('Astra')).rejects.toThrow('invalid familiar');
  });

  it('counts streamed progress in Unicode characters like the native setup command', async () => {
    const text = `📦${'x'.repeat(511)}`;
    const invoke = vi.fn(async (_command: string, args?: Record<string, unknown>) => {
      if (!(args?.onEvent instanceof Channel)) throw new Error('Missing event channel');
      args.onEvent.onmessage({ type: 'line', text });
      args.onEvent.onmessage({ type: 'line', text: `${text}!` });
      args.onEvent.onmessage({ type: 'line', text: '📦'.repeat(513) });
    });
    const events: unknown[] = [];
    await createSetup({ available: () => true, invoke }).run?.(
      'setup-unicode',
      'install_engine',
      (event) => events.push(event),
    );
    expect(events).toEqual([{ type: 'line', text }]);
  });
});
