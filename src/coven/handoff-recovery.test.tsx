import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CovenHandoff, CovenRuntime, CovenSession } from '../lib/coven-runtime';
import { ChatApp } from './chat-app';
import { projectEvents } from './events';
import { HandoffDialog } from './handoff-dialog';
import { HandoffPanel } from './handoff-panel';

const first: CovenSession = {
  id: 'one',
  title: 'First head',
  harness: 'coven-code',
  status: 'completed',
  familiarId: 'f',
  updatedAt: '2026-09-14',
  projectRoot: '/work',
};
const second: CovenSession = { ...first, id: 'two', familiarId: 'g', title: 'Other head' };
function runtime(): CovenRuntime {
  return {
    status: vi.fn().mockResolvedValue({ available: true, version: 'fixture' }),
    listFamiliars: vi.fn().mockResolvedValue([
      { id: 'f', name: 'first', displayName: 'First familiar' },
      { id: 'g', name: 'other', displayName: 'Other familiar' },
    ]),
    listSessions: vi.fn().mockResolvedValue([first, second]),
    readSession: vi.fn().mockImplementation(async (id: string) => ({
      session: id === 'two' ? second : { ...first, id },
      events: [],
    })),
    send: vi.fn().mockResolvedValue({ runId: 'run', events: [] }),
    cancel: vi.fn().mockResolvedValue(undefined),
    allow: vi.fn(),
    decline: vi.fn(),
    permissionLog: vi.fn().mockResolvedValue([]),
    listApprovals: vi.fn().mockResolvedValue([]),
    listHandoffs: vi.fn().mockResolvedValue([]),
    changeChatLifecycle: vi.fn(),
  } as unknown as CovenRuntime;
}
const astra = { id: 'astra', name: 'Astra' };
const fams = [astra, { id: 'cody', name: 'Cody' }];

describe('handoffs that do not start', () => {
  beforeEach(() => localStorage.clear());

  it('Back and Cancel never send', () => {
    const onSend = vi.fn();
    render(
      <HandoffDialog
        from={astra}
        familiars={fams}
        initialBrief="x"
        onSend={onSend}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: /Cody/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Review handoff' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('an edited brief survives a refused handoff', async () => {
    const api = runtime();
    vi.mocked(api.send).mockRejectedValue(new Error("Chat's handoff records are unreadable."));
    render(<ChatApp runtime={api} />);
    const open = await screen.findByRole('button', { name: 'Hand off…' }, { timeout: 4000 });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    fireEvent.click(screen.getByRole('radio', { name: /Other/ }));
    fireEvent.change(screen.getByLabelText('Brief'), {
      target: { value: 'TEN MINUTES OF WRITING' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review handoff' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send handoff' }));
    });
    await waitFor(() => expect(api.send).toHaveBeenCalled());
    await waitFor(() => expect(document.body.textContent).toContain('unreadable'));
    const kept = () =>
      [...document.querySelectorAll('textarea')].some((t) => t.value.includes('TEN MINUTES')) ||
      (document.body.textContent ?? '').includes('TEN MINUTES');
    const inReceiver = kept();
    fireEvent.click(screen.getAllByRole('button', { name: /First familiar/ })[0] as HTMLElement);
    const again = await screen.findByRole('button', { name: 'Hand off…' });
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);
    expect({ inReceiver, inHandOff: kept() }).toEqual({ inReceiver: false, inHandOff: true });
  });

  it('a sender name of 41 emoji keeps its label', () => {
    const name = '🦊'.repeat(41);
    const { messages } = projectEvents([
      {
        type: 'user',
        source: 'chat-input',
        session_id: 's',
        handoff: { from_familiar_id: 'astra', from_name: name },
        message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      },
    ]);
    expect(messages[0]?.handoff?.fromName).toBe(name);
  });

  it('a slow earlier read cannot replace a newer one after Try again', async () => {
    const item: CovenHandoff = {
      runId: 'r',
      fromFamiliarId: 'astra',
      fromSessionId: null,
      toFamiliarId: 'cody',
      toSessionId: null,
      startedMs: 1,
      status: 'finished',
    };
    let slow!: (v: CovenHandoff[]) => void;
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error('x'))
      .mockReturnValueOnce(
        new Promise<CovenHandoff[]>((r) => {
          slow = r;
        }),
      )
      .mockResolvedValueOnce([item]);
    const props = {
      familiarId: 'astra',
      familiars: fams,
      listHandoffs: list,
      onOpenChat: vi.fn(),
      onAddResult: vi.fn(),
    };
    const view = render(<HandoffPanel {...props} refreshKey={1} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    view.rerender(<HandoffPanel {...props} refreshKey={2} />);
    await screen.findByText('Cody finished');
    await act(async () => slow([]));
    expect(screen.queryByText('Cody finished')).not.toBeNull();
  });
});
