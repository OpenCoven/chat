import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ChatLayout, type ChatLayoutProps } from './chat-layout';

function draft(): ChatLayoutProps {
  return {
    familiars: [
      { id: 'f', name: 'Astra' },
      { id: 'g', name: 'Wren' },
    ],
    sessions: [],
    messages: [],
    familiarId: 'f',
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
    onAttach: vi.fn(),
  };
}

it.each([{ familiarId: 'g' }, { sessionId: 'replacement' }])(
  'ignores a picker opened before changing to %j',
  (change) => {
    const props = draft();
    const { rerender } = render(<ChatLayout {...props} />);
    const picker = () => screen.getByLabelText('Select text attachments');
    const original = picker();
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    rerender(<ChatLayout {...props} {...change} />);
    const file = new File(['private'], 'first.txt');
    fireEvent.change(original, { target: { files: [file] } });
    expect(props.onAttach).not.toHaveBeenCalled();
    fireEvent.change(picker(), { target: { files: [file] } });
    expect(props.onAttach).toHaveBeenCalledExactlyOnceWith([file]);
  },
);

it('does not attach files dropped onto an open preview', () => {
  const props = draft();
  render(<ChatLayout {...props} attachments={[{ id: 'a', name: 'a.md', bytes: [65] }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview a.md' }));
  const dialog = screen.getByRole('dialog');
  const file = new File(['draft'], 'later.txt');
  const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'copy' };
  fireEvent.dragEnter(dialog, { dataTransfer });
  fireEvent.dragOver(dialog, { dataTransfer });
  expect(fireEvent.drop(dialog, { dataTransfer })).toBe(false);
  expect(props.onAttach).not.toHaveBeenCalled();
  expect(dataTransfer.dropEffect).toBe('none');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close preview' }));
  fireEvent.drop(screen.getByRole('main'), { dataTransfer });
  expect(props.onAttach).toHaveBeenCalledExactlyOnceWith([file]);
});

it('copies a draft file including its leading byte-order mark and CRLF', async () => {
  const source = '\uFEFFNotes\r\n';
  const bytes = Array.from(new TextEncoder().encode(source));
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  try {
    render(<ChatLayout {...draft()} attachments={[{ id: 'a', name: 'a.md', bytes }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview a.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy a.md' }));
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(source);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('recommends Retry preview before replacing a saved attachment', async () => {
  render(
    <ChatLayout
      {...draft()}
      messages={[
        {
          id: 'u',
          role: 'user',
          text: '',
          attachments: [{ name: 'a.md', size: 1, source: { session: 's', index: 0 } }],
        },
      ]}
      onReadAttachment={vi.fn().mockRejectedValue(new Error('temporary'))}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Preview a.md' }));
  const preview = within(screen.getByRole('dialog'));
  await preview.findByRole('button', { name: 'Retry preview' });
  expect(preview.getByRole('status')).toHaveTextContent('Retry preview');
});
