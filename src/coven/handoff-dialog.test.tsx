import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type CovenHandoff, DamagedHandoffs } from '../lib/coven-runtime';
import { HandoffDialog } from './handoff-dialog';
import { HandoffPanel } from './handoff-panel';

const familiars = [
  { id: 'astra', name: 'Astra' },
  { id: 'cody', name: 'Cody', role: 'Builder' },
  { id: 'sage', name: 'Sage' },
];

describe('Hand off dialog', () => {
  it('chooses a receiver, then shows exactly what it will get before sending', () => {
    const onSend = vi.fn();
    render(
      <HandoffDialog
        from={{ id: 'astra', name: 'Astra' }}
        familiars={familiars}
        initialBrief={'> quoted line\n\nFix the build.'}
        onSend={onSend}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByRole('radio', { name: /Astra/ })).toBeNull();
    // Read as its name, not its avatar's initial and then its name.
    expect(screen.getByRole('radio', { name: /^Cody/ })).toBeInTheDocument();
    const review = screen.getByRole('button', { name: 'Review handoff' });
    expect(review).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: /Cody/ }));
    expect(screen.getByLabelText('Brief')).toHaveValue('> quoted line\n\nFix the build.');
    fireEvent.click(review);
    expect(screen.getByRole('heading', { name: 'Review handoff' })).toBeInTheDocument();
    expect(screen.getByText(/Cody \(cody\)/)).toBeInTheDocument();
    expect(document.querySelector('.coven-handoff-preview')?.textContent).toBe(
      'Handoff from Astra (astra):\n\n> quoted line\n\nFix the build.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send handoff' }));
    expect(onSend).toHaveBeenCalledWith('cody', '> quoted line\n\nFix the build.');
  });

  it('goes back to edit, and needs a brief', () => {
    render(
      <HandoffDialog
        from={{ id: 'astra', name: 'Astra' }}
        familiars={familiars}
        initialBrief=""
        onSend={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: /Sage/ }));
    expect(screen.getByRole('button', { name: 'Review handoff' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Brief'), { target: { value: 'Read the logs.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review handoff' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText('Brief')).toHaveValue('Read the logs.');
  });

  it('refuses a brief over the limit and says by how much', () => {
    render(
      <HandoffDialog
        from={{ id: 'astra', name: 'Astra' }}
        familiars={familiars}
        initialBrief={'x'.repeat(32 * 1024 + 1)}
        onSend={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: /Cody/ }));
    expect(screen.getByText(/The brief is 32,769 bytes/)).toBeInTheDocument();
    expect(screen.getByLabelText('Brief')).toHaveAccessibleDescription(
      /^The brief is 32,769 bytes/,
    );
    expect(screen.getByRole('button', { name: 'Review handoff' })).toBeDisabled();
  });

  it('says why it can’t send while a run is going, and doesn’t send', () => {
    const onSend = vi.fn();
    render(
      <HandoffDialog
        from={{ id: 'astra', name: 'Astra' }}
        familiars={familiars}
        initialBrief="Fix it."
        blocked="A run is going."
        onSend={onSend}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: /Cody/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Review handoff' }));
    expect(screen.getByText('A run is going.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send handoff' })).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('says so when there is nobody to hand off to', () => {
    render(
      <HandoffDialog
        from={{ id: 'astra', name: 'Astra' }}
        familiars={[{ id: 'astra', name: 'Astra' }]}
        initialBrief="x"
        onSend={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(/There's no other familiar to hand this to/)).toBeInTheDocument();
  });
});

const turn = (reply: string): NonNullable<CovenHandoff['events']> => [
  {
    type: 'user',
    source: 'chat-input',
    session_id: 'cody-1',
    message: { role: 'user', content: [{ type: 'text', text: 'Fix the build.' }] },
  },
  {
    type: 'assistant',
    session_id: 'cody-1',
    message: { role: 'assistant', content: [{ type: 'text', text: reply }] },
  },
];

const sent: CovenHandoff = {
  runId: 'run-1',
  fromFamiliarId: 'astra',
  fromSessionId: 'astra-1',
  toFamiliarId: 'cody',
  toSessionId: 'cody-1',
  startedMs: Date.now(),
  status: 'finished',
  events: turn('Fixed in main.rs.'),
};

const { events: _saved, ...withoutEvents } = sent;

function panel(listHandoffs: (id: string) => Promise<CovenHandoff[]>, extra = {}) {
  const onOpenChat = vi.fn();
  const onAddResult = vi.fn().mockReturnValue(undefined);
  render(
    <HandoffPanel
      familiarId="astra"
      familiars={familiars}
      listHandoffs={listHandoffs}
      refreshKey={false}
      onOpenChat={onOpenChat}
      onAddResult={onAddResult}
      {...extra}
    />,
  );
  return { onOpenChat, onAddResult };
}

describe('Handoffs tab', () => {
  it.each(['failed', 'stopped', 'unfinished', 'interrupted'] as const)(
    'identifies a %s reply without offering it as complete',
    async (status) => {
      panel(async () => [{ ...sent, status }]);
      expect(await screen.findByRole('button', { name: 'Cody’s partial reply' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Add result to message' })).toBeNull();
    },
  );

  it('keeps the outcome when the saved text is missing', async () => {
    panel(async () => [{ ...withoutEvents, status: 'failed', missing: true }]);
    expect(await screen.findByText(/saved text.*unavailable/)).toBeVisible();
    expect(screen.getByText('Cody couldn’t finish')).toBeVisible();
  });

  it('keeps confirmation on the chosen row and clears it after five seconds', async () => {
    panel(async () => [sent, { ...sent, runId: 'second' }]);
    const buttons = await screen.findAllByRole('button', { name: 'Add result to message' });
    vi.useFakeTimers();
    try {
      fireEvent.click(buttons[1] as HTMLElement);
      expect(screen.getAllByRole('listitem')[1]).toHaveTextContent('Added to your message.');
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.queryByText('Added to your message.')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires a separate confirmation to back up a damaged list', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new DamagedHandoffs('abc'))
      .mockResolvedValueOnce([]);
    panel(list);
    fireEvent.click(await screen.findByRole('button', { name: /Reset handoff/ }));
    expect(list).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Back up and reset' }));
    expect(list).toHaveBeenLastCalledWith('astra', 'abc');
    expect(await screen.findByText(/backed up/)).toBeVisible();
  });

  it('shows a sent handoff with its status and reply, and brings the reply back', async () => {
    const { onOpenChat, onAddResult } = panel(async () => [sent]);
    expect(await screen.findByText('To Cody')).toBeInTheDocument();
    expect(screen.getByText('Cody finished')).toBeInTheDocument();
    const brief = screen.getByRole('button', { name: 'Brief' });
    const reply = screen.getByRole('button', { name: 'Cody’s reply' });
    expect(brief).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Fix the build.')).not.toBeVisible();
    expect(reply).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Fixed in main.rs.')).toBeVisible();
    fireEvent.click(brief);
    expect(brief).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Fix the build.')).toBeVisible();
    fireEvent.click(reply);
    expect(reply).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Fixed in main.rs.')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Add result to message' }));
    expect(onAddResult).toHaveBeenCalledWith('Fixed in main.rs.');
    expect(screen.getByText('Added to your message.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Cody’s chat' }));
    expect(onOpenChat).toHaveBeenCalledWith('cody');
  });

  it('offers no result to bring back while the receiver is working or for a received handoff', async () => {
    panel(async () => [
      { ...sent, runId: 'run-2', status: 'working' },
      { ...sent, runId: 'run-3', fromFamiliarId: 'sage', toFamiliarId: 'astra' },
    ]);
    expect(await screen.findByText('Cody is working on it')).toBeInTheDocument();
    expect(screen.getByText('From Sage')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Astra’s reply' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('button', { name: 'Add result to message' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Sage’s chat' })).toBeInTheDocument();
  });

  it('says when it couldn’t read the list, and tries again', async () => {
    const listHandoffs = vi
      .fn()
      .mockRejectedValueOnce(new Error("Chat's handoff records are unreadable."))
      .mockResolvedValueOnce([]);
    panel(listHandoffs);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Chat couldn't read its handoffs, so this list may be missing some.",
    );
    expect(screen.queryByText(/Reset handoff/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByText(/No handoffs yet/)).toBeInTheDocument());
  });

  it('points to the chat when the turn is too long or unreadable', async () => {
    panel(async () => [
      { ...withoutEvents, tooLarge: true },
      { ...withoutEvents, runId: 'run-2', unreadable: true, status: 'interrupted' },
    ]);
    expect(await screen.findByText(/too long to show here/)).toBeInTheDocument();
    expect(screen.getByText(/couldn't read this turn/)).toBeInTheDocument();
    expect(screen.getByText('Chat closed before it finished')).toBeInTheDocument();
  });
});

function reviewDraft() {
  const props = {
    from: { id: 'astra', name: 'Astra' },
    familiars,
    initialBrief: 'Keep my brief.',
    onSend: vi.fn(),
    onClose: vi.fn(),
  };
  const view = render(<HandoffDialog {...props} />);
  fireEvent.click(screen.getByRole('radio', { name: /Cody/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review handoff' }));
  return { props, view };
}

it('keeps the brief and provides a way back if the selected receiver disappears', () => {
  const { props, view } = reviewDraft();
  view.rerender(
    <HandoffDialog {...props} familiars={familiars.filter((item) => item.id !== 'cody')} />,
  );
  expect(screen.getByRole('button', { name: 'Send handoff' })).toBeDisabled();
  expect(screen.getByText(/no longer available/)).toBeVisible();
  expect(screen.getByText(/Keep my brief/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByLabelText('Brief')).toHaveValue('Keep my brief.');
  expect(screen.getByRole('radio', { name: /Sage/ })).toHaveFocus();
  expect(props.onSend).not.toHaveBeenCalled();
});

it('starts a new choice and brief when the sending familiar changes', () => {
  const { props, view } = reviewDraft();
  view.rerender(
    <HandoffDialog {...props} from={{ id: 'sage', name: 'Sage' }} initialBrief="Sage's draft" />,
  );
  expect(screen.queryByRole('button', { name: 'Send handoff' })).toBeNull();
  expect(screen.getByLabelText('Brief')).toHaveValue("Sage's draft");
  expect(screen.getByRole('button', { name: 'Review handoff' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: /Cody/ })).not.toBeChecked();
  expect(props.onSend).not.toHaveBeenCalled();
});

it('describes the remaining UTF-8 budget on the brief itself', () => {
  const { props } = reviewDraft();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  const field = screen.getByLabelText('Brief');
  const text = 'é'.repeat(16383);
  fireEvent.change(field, { target: { value: `${text}a` } });
  expect(field).toHaveAccessibleDescription('1 byte left');
  fireEvent.change(field, { target: { value: `${text}é` } });
  expect(field).toHaveAccessibleDescription('0 bytes left');
  fireEvent.change(field, { target: { value: props.initialBrief } });
  expect(field).not.toHaveAttribute('aria-describedby');
});

it('shows the same bounded sender name in the review and transmitted line', () => {
  const shown = '𐐀'.repeat(80);
  const name = `\n${shown}tail`;
  render(
    <HandoffDialog
      from={{ id: 'astra', name }}
      familiars={familiars}
      initialBrief="Brief text"
      onSend={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByRole('heading')).toHaveTextContent(`Hand off from ${shown}`);
  fireEvent.click(screen.getByRole('radio', { name: /Cody/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review handoff' }));
  expect(screen.getByText(`${shown}’s chat`)).toBeVisible();
  expect(document.querySelector('.coven-handoff-preview')?.textContent).toBe(
    `Handoff from ${shown} (astra):\n\nBrief text`,
  );
});
