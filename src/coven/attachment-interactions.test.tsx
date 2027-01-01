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
