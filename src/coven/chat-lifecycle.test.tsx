import { act, fireEvent, render, screen } from '@testing-library/react';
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
    expect(description?.closest('dialog')).toHaveAccessibleDescription(
      /First head.*saved local transcript/,
    );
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

  it.each([false, true])(
    'identifies the pending action only on its own request (archived = %s)',
    (archived) => {
      const onChange = vi.fn();
      const Control = archived ? ChatLifecycleControls : ChatLifecycleActions;
      const renderAction = (pending: boolean) => (
        <Control
          id="one"
          title="First head"
          archived={archived}
          pending={pending}
          disabled={pending}
          onChange={onChange}
          error=""
        />
      );
      const { rerender } = render(renderAction(true));
      const action = screen.getByRole('button', {
        name: archived ? 'Restore chat' : 'Archive chat',
      });
      expect(action).toBeDisabled();
      expect(action).not.toHaveAttribute('aria-busy', 'true');
      rerender(renderAction(false));
      // ChatApp publishes pending in the same event as the request.
      act(() => {
        fireEvent.click(action);
        rerender(renderAction(true));
      });
      expect(action).toHaveAttribute('aria-busy', 'true');
      expect(action).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(action);
      expect(onChange).toHaveBeenCalledExactlyOnceWith(archived ? 'active' : 'archived');
      rerender(renderAction(false));
      expect(action).not.toHaveAttribute('aria-busy', 'true');
      // An ignored request must not claim a later operation.
      fireEvent.click(action);
      expect(onChange).toHaveBeenCalledTimes(2);
      rerender(renderAction(true));
      expect(action).toBeDisabled();
      expect(action).not.toHaveAttribute('aria-busy', 'true');
    },
  );

  it('describes the read-only result of restoring a Coven-archived chat', () => {
    const show = (cliArchived: boolean) => (
      <ChatLifecycleControls
        id="one"
        title="First head"
        archived
        cliArchived={cliArchived}
        disabled={false}
        pending={false}
        onChange={() => {}}
        error=""
      />
    );
    const { rerender } = render(show(true));
    const restore = screen.getByRole('button', { name: 'Restore chat' });
    expect(restore).toHaveAccessibleDescription('Restore to sidebar · stays read-only');
    rerender(show(false));
    expect(restore).not.toHaveAccessibleDescription(/read-only/);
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

  it('blames a failed deletion only for the error that deletion ends with', () => {
    const onChange = vi.fn();
    const props = {
      id: 'one',
      title: 'First head',
      archived: false,
      disabled: false,
      onChange,
    };
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute('open');
      },
    });
    try {
      const unrelated = 'Coven stopped before it replied.';
      const view = render(<ChatLifecycleActions {...props} pending={false} error={unrelated} />);
      const show = (pending: boolean, error: string) =>
        view.rerender(<ChatLifecycleActions {...props} pending={pending} error={error} />);
      const press = () =>
        fireEvent.click(screen.getByRole('button', { name: /^Delete from Chat/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: 'Keep chat' })).toHaveFocus();
      // Pressed, but Chat refused to start: the old error still isn't about this.
      press();
      expect(onChange).toHaveBeenCalledWith('deleted');
      show(false, 'Another unrelated error.');
      expect(screen.queryByRole('alert')).toBeNull();
      show(true, '');
      expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
      expect(document.getElementById('coven-delete-description')).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
      expect(fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))).toBe(
        false,
      );
      expect(screen.queryByRole('alert')).toBeNull();
      show(false, 'The history folder is read-only.');
      expect(screen.getByRole('button', { name: 'Keep chat' })).toHaveFocus();
      expect(onChange).toHaveBeenCalledOnce();
      expect(screen.getByRole('alert')).toHaveTextContent('This chat wasn’t deleted');
      expect(screen.getByRole('alert')).toHaveTextContent('The history folder is read-only.');
      // Closing the question forgets the attempt.
      fireEvent(screen.getByRole('dialog'), new Event('close'));
      fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    }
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
