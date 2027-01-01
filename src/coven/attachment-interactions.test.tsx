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
