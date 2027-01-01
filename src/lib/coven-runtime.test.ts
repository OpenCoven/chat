import { Channel } from '@tauri-apps/api/core';
import { describe, expect, it, vi } from 'vitest';
import { createCovenRuntime } from './coven-runtime';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage: (event: unknown) => void = () => {};
  },
}));

describe('Coven runtime', () => {
  it('lists handoffs for one familiar and refuses anything the host did not write', async () => {
    const good = {
      runId: 'run-1',
      fromFamiliarId: 'astra',
      fromSessionId: null,
      toFamiliarId: 'cody',
      toSessionId: 'cody-1',
      startedMs: 1,
      status: 'finished',
      events: [{ type: 'user' }],
    };
    const invoke = vi.fn().mockResolvedValueOnce({ handoffs: [good] });
    const runtime = createCovenRuntime({ available: () => true, invoke });
    expect(await runtime.listHandoffs('astra')).toEqual([good]);
    expect(invoke).toHaveBeenCalledWith('coven_runtime_handoffs', { familiarId: 'astra' });
    const token = 'a'.repeat(64);
    invoke.mockResolvedValueOnce({ resetToken: token });
    await expect(runtime.listHandoffs('astra')).rejects.toMatchObject({ token });
    invoke.mockResolvedValueOnce({ backup: 'chat-handoffs-abcdef.bak' });
    expect(await runtime.listHandoffs('astra', token)).toEqual([]);
    expect(invoke).toHaveBeenLastCalledWith('coven_runtime_handoffs', {
      familiarId: 'astra',
      resetUnreadable: token,
    });
    for (const bad of [
      { ...good, missing: 'yes' },
      { ...good, startedMs: 8_640_000_000_000_001 },
      { ...good, startedMs: -1 },
      { ...good, startedMs: 0.5 },
      { ...good, status: 'done' },
      { ...good, toFamiliarId: '' },
      { ...good, tooLarge: false },
      { ...good, events: 'text' },
    ]) {
      invoke.mockResolvedValueOnce({ handoffs: [bad] });
      await expect(runtime.listHandoffs('astra')).rejects.toThrow('invalid native result');
    }
    invoke.mockResolvedValueOnce([]);
    await expect(runtime.listHandoffs('astra')).rejects.toThrow('invalid native result');
  });

  it('names only the request when allowing it, leaving the permission and the chat to the host', async () => {
    const invoke = vi.fn().mockResolvedValue({ runId: 'run', events: [] });
    const runtime = createCovenRuntime({ available: () => true, invoke });
    await runtime.allow({ approvalId: 'request-1', runId: 'run', model: 'gpt-5.5' });
    expect(invoke).toHaveBeenCalledWith('coven_runtime_allow', {
      input: { approvalId: 'request-1', runId: 'run', model: 'gpt-5.5' },
      onEvent: expect.any(Channel),
    });
    await runtime.decline('request-1');
    expect(invoke).toHaveBeenLastCalledWith('coven_runtime_decline', { approvalId: 'request-1' });
  });

  it('lets only well-formed requests and log lines reach the window', async () => {
    const request = {
      id: 'request-1',
      familiarId: 'nova',
      summary: 'Create probe.txt',
      requestedAt: 1,
      expiresAt: 2,
    };
    const invoke = vi.fn().mockResolvedValue([request]);
    const runtime = createCovenRuntime({ available: () => true, invoke });
    expect(await runtime.pendingApprovals()).toEqual([request]);
    for (const bad of [
      { ...request, summary: 7 },
      { ...request, requestedAt: -1 },
      { ...request, requestedAt: 0.5 },
      { ...request, requestedAt: 3 },
      { ...request, expiresAt: 1 },
      { ...request, expiresAt: Number.POSITIVE_INFINITY },
      { ...request, id: null },
      'x',
    ]) {
      invoke.mockResolvedValue([bad]);
      await expect(runtime.pendingApprovals()).rejects.toThrow('invalid native result');
    }
    const line = { at: 1, event: 'allowed', approvalId: 'a', familiarId: 'nova', device: 'iphone' };
    invoke.mockResolvedValue([line]);
    expect(await runtime.permissionLog()).toEqual([line]);
    for (const at of [0, 8_640_000_000_000_000]) {
      invoke.mockResolvedValue([{ ...line, at }]);
      expect(await runtime.permissionLog()).toEqual([{ ...line, at }]);
    }
    for (const bad of [
      { ...line, event: 'forged' },
      { ...line, at: Number.NaN },
      { ...line, at: Number.POSITIVE_INFINITY },
      { ...line, at: 8_640_000_000_000_001 },
      { ...line, device: 'tablet' },
    ]) {
      invoke.mockResolvedValue([bad]);
      await expect(runtime.permissionLog()).rejects.toThrow('invalid native result');
    }
  });

  it('validates declared read/write project metadata without inferring access', async () => {
    const entry = { id: 'nova', name: 'nova', displayName: 'Nova' };
    const projects = [
      { name: 'chat', path: '/projects/chat', access: 'write' },
      { name: 'reference', path: '/projects/reference', access: 'read' },
    ];
    const invoke = vi.fn().mockResolvedValue([{ ...entry, projectAccess: projects }]);
    const runtime = createCovenRuntime({ available: () => true, invoke });
    expect(await runtime.listFamiliars()).toEqual([{ ...entry, projectAccess: projects }]);
    for (const projectAccess of [
      null,
      'all',
      [{ name: 'chat', path: '/projects/chat', access: 'admin' }],
      [{ name: 'chat', path: 42, access: 'read' }],
      [{ name: '', path: '/projects/chat', access: 'read' }],
      Array.from({ length: 1025 }, () => projects[0]),
    ]) {
      invoke.mockResolvedValue([{ ...entry, projectAccess }]);
      await expect(runtime.listFamiliars()).rejects.toThrow('invalid native result');
    }
  });

  it('accepts the host saying project access could not be read, and nothing else in its place', async () => {
    const entry = { id: 'nova', name: 'nova', displayName: 'Nova', projectAccess: [] };
    const invoke = vi.fn().mockResolvedValue([{ ...entry, projectAccessUnavailable: true }]);
    const runtime = createCovenRuntime({ available: () => true, invoke });
    expect(await runtime.listFamiliars()).toEqual([{ ...entry, projectAccessUnavailable: true }]);
    for (const projectAccessUnavailable of [false, 'yes', 1, null]) {
      invoke.mockResolvedValue([{ ...entry, projectAccessUnavailable }]);
      await expect(runtime.listFamiliars()).rejects.toThrow('invalid native result');
    }
  });

  it('requires unique familiar-owned canonical heads and rejects standalone/import metadata', async () => {
    const head = {
      id: 'one',
      familiarId: 'f',
      title: 'One',
      harness: 'coven-code',
      status: 'completed',
      updatedAt: '',
      projectRoot: '',
    };
    const invoke = vi.fn().mockResolvedValue([head]);
    const runtime = createCovenRuntime({ available: () => true, invoke });
    expect(await runtime.listSessions()).toEqual([head]);
    const unavailable = {
      id: 'two',
      familiarId: 'g',
      title: 'Unavailable chat',
      archived: false,
      unavailable: true,
    };
    invoke.mockResolvedValue([head, unavailable]);
    expect(await runtime.listSessions()).toEqual([head, unavailable]);
    invoke.mockResolvedValue([{ ...unavailable, archived: undefined }]);
    await expect(runtime.listSessions()).rejects.toThrow('invalid');
    invoke.mockResolvedValue({ session: { ...head, unavailable: true }, events: [] });
    await expect(runtime.readSession('one')).rejects.toThrow('invalid');
    invoke.mockResolvedValue([head, { ...head, id: 'other' }]);
    await expect(runtime.listSessions()).rejects.toThrow('invalid');
    invoke.mockResolvedValue([{ ...head, familiarId: undefined }]);
    await expect(runtime.listSessions()).rejects.toThrow('invalid');
    invoke.mockResolvedValue({ session: { ...head, id: 'wrong' }, events: [] });
    await expect(runtime.readSession('one')).rejects.toThrow('invalid');
  });
  it.each(['active', 'archived', 'deleted'] as const)(
    'uses the narrow %s lifecycle boundary',
    async (lifecycle) => {
      const invoke = vi.fn().mockResolvedValue(null);
      const runtime = createCovenRuntime({ available: () => true, invoke });
      await runtime.changeChatLifecycle('owned', lifecycle);
      expect(invoke).toHaveBeenCalledWith('coven_runtime_chat_lifecycle', {
        id: 'owned',
        lifecycle,
      });
    },
  );

  it('surfaces lifecycle persistence failures and rejects malformed acknowledgements', async () => {
    const invoke = vi.fn().mockRejectedValue('Lifecycle storage is full');
    const runtime = createCovenRuntime({ available: () => true, invoke });
    await expect(runtime.changeChatLifecycle('owned', 'deleted')).rejects.toThrow(
      'storage is full',
    );
    invoke.mockResolvedValue({ success: false });
    await expect(runtime.changeChatLifecycle('owned', 'archived')).rejects.toThrow(
      'invalid native result',
    );
  });

  it('rejects non-boolean archive flags from native discovery', async () => {
    const runtime = createCovenRuntime({
      available: () => true,
      invoke: vi.fn().mockResolvedValue([
        {
          id: 'one',
          title: 'One',
          harness: 'codex',
          status: 'completed',
          updatedAt: '',
          projectRoot: '',
          archived: 'false',
        },
      ]),
    });
    await expect(runtime.listSessions()).rejects.toThrow('invalid native result');
  });
  it('passes attachment bytes unchanged to the narrow native send boundary', async () => {
    const invoke = vi.fn().mockResolvedValue({ runId: 'r', events: [] });
    const runtime = createCovenRuntime({ available: () => true, invoke });
    const input = {
      runId: 'r',
      prompt: '',
      attachments: [{ name: 'note.txt', bytes: [97, 98, 99] }],
    };
    await runtime.send(input);
    expect(invoke).toHaveBeenCalledWith('coven_runtime_send', {
      input,
      onEvent: expect.any(Channel),
    });
  });
  it.each([42, 'https://example.test/avatar.png', 'data:image/svg+xml;base64,AAAA'])(
    'rejects invalid native avatar URLs: %s',
    async (avatarUrl) => {
      const runtime = createCovenRuntime({
        available: () => true,
        invoke: vi
          .fn()
          .mockResolvedValue([{ id: 'sage', name: 'sage', displayName: 'Sage', avatarUrl }]),
      });
      await expect(runtime.listFamiliars()).rejects.toThrow('invalid');
    },
  );

  it.each([
    { description: {} },
    { emoji: ['🔮'] },
    { workspace: 42 },
    { order: {} },
    { pronouns: ['they'] },
    { description: 'x'.repeat(4097) },
  ])('rejects non-string or oversized optional familiar metadata', async (extra) => {
    const runtime = createCovenRuntime({
      available: () => true,
      invoke: vi
        .fn()
        .mockResolvedValue([{ id: 'sage', name: 'sage', displayName: 'Sage', ...extra }]),
    });
    await expect(runtime.listFamiliars()).rejects.toThrow('invalid');
  });

  it.each([
    { available: false, error: {} },
    { available: true, version: 3 },
    { available: true, workspace: null },
    { available: false, workspace: { familiars: [], sessions: [] } },
    { available: true, workspace: { familiars: [], sessions: [{}] } },
    { available: true, workspace: { familiars: [{}], sessions: [] } },
    { available: true, sdkHealth: 'fine' },
    { available: true, transport: 'ipc' },
    { available: false, setup: 'install-node' },
  ])('rejects malformed native status fields: %j', async (status) => {
    const runtime = createCovenRuntime({
      available: () => true,
      invoke: vi.fn().mockResolvedValue(status),
    });
    await expect(runtime.status()).rejects.toThrow('invalid');
  });

  it('asks for workspace data only on request and reads fresh status on every call', async () => {
    const workspace = { familiars: [], sessions: [] };
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ available: true, workspace })
      .mockResolvedValueOnce({ available: false, setup: 'install-cli' })
      .mockResolvedValueOnce({ available: true });
    const api = createCovenRuntime({ available: () => true, invoke });
    expect(await api.status({ workspace: true })).toEqual({ available: true, workspace });
    expect((await api.status({ workspace: true })).available).toBe(false);
    expect(await api.status()).toEqual({ available: true });
    expect(invoke.mock.calls).toEqual([
      ['coven_runtime_status', { workspace: true }],
      ['coven_runtime_status', { workspace: true }],
      ['coven_runtime_status'],
    ]);
  });

  it('accepts a fully populated native status', async () => {
    const status = { available: true, version: '1.2.3', sdkHealth: 'ok', transport: 'cli' };
    const runtime = createCovenRuntime({
      available: () => true,
      invoke: vi.fn().mockResolvedValue(status),
    });
    expect(await runtime.status()).toEqual(status);
  });

  it.each(['install-cli', 'install-engine', 'check-again'])(
    'accepts the %s setup step',
    async (setup) => {
      const status = { available: false, error: 'Missing.', setup };
      const runtime = createCovenRuntime({
        available: () => true,
        invoke: vi.fn().mockResolvedValue(status),
      });
      expect(await runtime.status()).toEqual(status);
    },
  );

  it('preserves Order metadata alongside native PNG thumbnails', async () => {
    const familiars = [
      {
        id: 'sage',
        name: 'sage',
        displayName: 'Sage',
        order: 'weaver',
        pronouns: 'they/them',
        avatarUrl: 'data:image/png;base64,iVBORw0KGgo=',
      },
      { id: 'nova', name: 'nova', displayName: 'Nova' },
    ];
    const runtime = createCovenRuntime({
      available: () => true,
      invoke: vi.fn().mockResolvedValue(familiars),
    });
    expect(await runtime.listFamiliars()).toEqual(familiars);
  });

  it('reports browser unavailability without calling native commands', async () => {
    const invoke = vi.fn();
    const runtime = createCovenRuntime({ available: () => false, invoke });
    expect(await runtime.status()).toEqual({
      available: false,
      error: 'Local Coven requires the desktop app. Install Coven CLI and open Coven Chat.',
    });
    await expect(runtime.listSessions()).rejects.toThrow('desktop app');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('uses only narrow Coven commands, never Cave', async () => {
    const invoke = vi.fn().mockResolvedValue([]);
    const runtime = createCovenRuntime({ available: () => true, invoke });
    await runtime.listFamiliars();
    await runtime.listSessions();
    await runtime.cancel('run-1');
    expect(invoke.mock.calls).toEqual([
      ['coven_runtime_familiars'],
      ['coven_runtime_sessions'],
      ['coven_runtime_cancel', { runId: 'run-1' }],
    ]);
  });

  it('rejects malformed native output', async () => {
    const runtime = createCovenRuntime({
      available: () => true,
      invoke: vi.fn().mockResolvedValue({ sessions: 'wrong' }),
    });
    await expect(runtime.listSessions()).rejects.toThrow('invalid');
  });

  it('streams genuine events and returns the native terminal result', async () => {
    const event = {
      type: 'assistant',
      session_id: 'session-1',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Native fixture' }] },
    };
    const result = { runId: 'run-1', events: [event] };
    const invoke = vi.fn(async (_command: string, args?: Record<string, unknown>) => {
      if (!(args?.onEvent instanceof Channel)) throw new Error('Missing event channel');
      args.onEvent.onmessage(event);
      return result;
    });
    const runtime = createCovenRuntime({ available: () => true, invoke });
    const observe = vi.fn();
    const input = { runId: 'run-1', prompt: 'hello', familiarId: 'sage' };
    expect(await runtime.send(input, observe)).toEqual(result);
    expect(observe).toHaveBeenCalledExactlyOnceWith(event);
    expect(invoke).toHaveBeenCalledWith('coven_runtime_send', {
      input,
      onEvent: expect.any(Channel),
    });
  });

  it('preserves session identity when reading', async () => {
    const session = {
      id: 'session-1',
      title: 'Chat',
      harness: 'coven-code',
      status: 'completed',
      updatedAt: '2026-09-14',
      projectRoot: '/workspace',
    };
    const invoke = vi.fn().mockResolvedValue({ session, events: [], hasMore: false });
    const runtime = createCovenRuntime({ available: () => true, invoke });
    expect(await runtime.readSession('session-1')).toEqual({
      session,
      events: [],
      hasMore: false,
    });

    expect(invoke).toHaveBeenCalledWith('coven_runtime_read', { id: 'session-1' });
    await runtime.readSession('session-1', 1, 'prior');
    expect(invoke).toHaveBeenLastCalledWith('coven_runtime_read', {
      id: 'session-1',
      parent: 'prior',
    });
    await runtime.readSession('session-1', 1, '');
    expect(invoke).toHaveBeenLastCalledWith('coven_runtime_read', { id: 'session-1', parent: '' });
    // Reading further back passes the depth; the usual read keeps its old shape.
    await runtime.readSession('session-1', 3).catch(() => undefined);
    expect(invoke).toHaveBeenLastCalledWith('coven_runtime_read', { id: 'session-1', depth: 3 });
  });

  it('exposes the actual new ledger identity from stream initialization', async () => {
    const events = [
      { type: 'system', subtype: 'init', session_id: 'new-ledger-session' },
      { type: 'result', session_id: 'new-ledger-session', is_error: false },
    ];
    const runtime = createCovenRuntime({
      available: () => true,
      invoke: vi.fn().mockResolvedValue({ runId: 'run-1', events }),
    });
    expect(await runtime.send({ runId: 'run-1', prompt: 'hello' })).toEqual({
      runId: 'run-1',
      sessionId: 'new-ledger-session',
      events,
    });
  });

  it('bounds native error messages', async () => {
    const runtime = createCovenRuntime({
      available: () => true,
      invoke: vi.fn().mockRejectedValue('x'.repeat(10_000)),
    });
    await expect(runtime.listFamiliars()).rejects.toThrow('x'.repeat(2048));
    try {
      await runtime.listFamiliars();
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect(error instanceof Error && error.message.length).toBe(2048);
    }
  });
});
