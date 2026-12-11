import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatLifecycleActions, ChatLifecycleControls } from './chat-lifecycle';

describe('ChatLifecycleControls and ChatLifecycleActions', () => {
  it('describes deletion in terms of the saved local transcript only', () => {
    render(
      <ChatLifecycleActions
        id="one"
        title="First head"
        archived={false}
        disabled={false}
        pending={false}
        error=""
        onChange={() => {}}
      />,
    );
    const description = document.getElementById('coven-delete-description');
    expect(description).toHaveTextContent(/saved local transcript/i);
    expect(description).toHaveTextContent('Coven keeps its own record of the session.');
    expect(description).not.toHaveTextContent(/import/i);
  });

  it('keeps Restore in the header for an archived chat and has no Chat actions menu', () => {
    const onChange = vi.fn();
    const props = {
      id: 'one',
      title: 'First head',
      disabled: false,
      pending: false,
      error: '',
      onChange,
    };
    const { rerender } = render(<ChatLifecycleControls {...props} archived={false} />);
    expect(screen.queryByRole('button', { name: 'Chat actions' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Restore chat|Archive chat|Delete chat/ }),
    ).toBeNull();
    rerender(<ChatLifecycleControls {...props} archived />);
    expect(screen.queryByRole('button', { name: 'Chat actions' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Archive chat|Delete chat/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restore chat' }));
    expect(onChange).toHaveBeenCalledWith('active');
  });

  it('offers Archive and Delete as buttons for an active chat', () => {
    const onChange = vi.fn();
    render(
      <ChatLifecycleActions
        id="one"
        title="First head"
        archived={false}
        disabled={false}
        pending={false}
        error=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Archive chat' }));
    expect(onChange).toHaveBeenCalledWith('archived');
    expect(screen.getByRole('button', { name: 'Delete chat' })).toBeInTheDocument();
  });

  it('offers Delete but not Archive for an archived chat', () => {
    render(
      <ChatLifecycleActions
        id="one"
        title="First head"
        archived
        disabled={false}
        pending={false}
        error=""
        onChange={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Archive chat' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete chat' })).toBeInTheDocument();
  });

  it('returns focus to the Delete button when the delete dialog closes', () => {
    const showModal = vi.fn();
    const close = vi.fn();
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: showModal,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: close,
    });
    try {
      render(
        <ChatLifecycleActions
          id="one"
          title="First head"
          archived={false}
          disabled={false}
          pending={false}
          error=""
          onChange={() => {}}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
      expect(showModal).toHaveBeenCalledOnce();
      const dialog = screen.getByRole('dialog', { hidden: true });
      fireEvent(dialog, new Event('close'));
      expect(screen.getByRole('button', { name: 'Delete chat' })).toHaveFocus();
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    }
  });
});
