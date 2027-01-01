import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChatLayout, type ChatLayoutProps } from '../chat-layout';

const drawn = vi.hoisted(() => ({ names: [] as string[] }));
// Each row draws one portrait this size, so a portrait drawn is a row drawn.
vi.mock('../familiar-avatar', () => ({
  FamiliarAvatar: ({ name, size }: { name: string; size: number }) => {
    if (size === 36) drawn.names.push(name);
    return null;
  },
}));

const base: ChatLayoutProps = {
  familiars: [
    { id: 'a', name: 'Astra' },
    { id: 'b', name: 'Bram' },
    { id: 'c', name: 'Cora' },
  ],
  sessions: [],
  messages: [],
  familiarId: 'a',
  sessionId: '',
  draft: '',
  status: '',
  ready: true,
  connected: true,
  busy: false,
  loading: false,
  cancelling: false,
  error: '',
  onFamiliar: vi.fn(),
  onDraft: vi.fn(),
  onSend: vi.fn(),
  onCancel: vi.fn(),
  onRefresh: vi.fn(),
};

beforeEach(() => {
  localStorage.clear();
  drawn.names = [];
});

it('draws only the row that changed while a message is typed or a reply arrives', () => {
  const view = render(<ChatLayout {...base} />);
  drawn.names = [];
  view.rerender(<ChatLayout {...base} draft="H" drafts={{ a: 'H' }} />);
  expect(drawn.names).toEqual(['Astra']);
  drawn.names = [];
  view.rerender(<ChatLayout {...base} draft="H" drafts={{ a: 'H' }} finished={{ b: 'reply' }} />);
  expect(drawn.names).toEqual(['Bram']);
  drawn.names = [];
  // Handlers that change with every render must not reach the rows.
  view.rerender(
    <ChatLayout
      {...base}
      draft="H"
      drafts={{ a: 'H' }}
      finished={{ b: 'reply' }}
      onFamiliar={vi.fn()}
    />,
  );
  expect(drawn.names).toEqual([]);
});

it('still calls the latest handler from a row that was not drawn again', () => {
  const view = render(<ChatLayout {...base} />);
  const onFamiliar = vi.fn();
  view.rerender(<ChatLayout {...base} onFamiliar={onFamiliar} />);
  fireEvent.click(screen.getByRole('button', { name: 'Cora' }));
  expect(onFamiliar).toHaveBeenCalledWith('c');
});
