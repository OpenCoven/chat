import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Composer } from '../ui/composer';
import { ContextPicker } from './context-picker';

function Harness({ onSend = vi.fn() }: { onSend?: () => void }) {
  const [value, setValue] = useState('Ask this today');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  return (
    <Composer value={value} onValueChange={setValue} textareaRef={textareaRef} onSend={onSend}>
      <ContextPicker
        value={value}
        onValueChange={setValue}
        textareaRef={textareaRef}
        familiars={[
          {
            id: 'one',
            name: 'Astra (work)',
            avatarUrl: 'data:image/png;base64,YWJj',
            role: 'Code reviewer',
            description: 'Reviews pull requests.',
            workspace: '/work/astra',
            projectAccess: [{ name: 'chat', path: '/work/chat', access: 'write' }],
          },
          { id: 'two', name: 'Astra (work)' },
        ]}
        familiarId="one"
      />
    </Composer>
  );
}

describe('ContextPicker', () => {
  it('lists familiars as rows with their portrait, name, ID and details', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
    const withPortrait = screen.getByRole('option', { name: 'Astra (work) one' });
    const withoutPortrait = screen.getByRole('option', { name: 'Astra (work) two' });
    expect(withPortrait.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,YWJj');
    expect(withPortrait).toHaveAccessibleDescription('Code reviewer Reviews pull requests.');
    // What tells two familiars of one name apart is on the row itself.
    expect(withPortrait).toHaveTextContent('one');
    expect(withoutPortrait).toHaveTextContent('A');
    expect(withoutPortrait.querySelector('img')).toBeNull();
    expect(withoutPortrait).not.toHaveTextContent('Reviews pull requests.');
    const image = withPortrait.querySelector('img');
    if (!image) throw new Error('Expected a configured portrait');
    fireEvent.error(image);
    expect(withPortrait.querySelector('img')).toBeNull();
    expect(withPortrait).toHaveTextContent('A');
  });

  it('restores the draft selection when Escape is pressed from an option', () => {
    render(<Harness />);
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(4, 8);
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
    const option = screen.getByRole('option', { name: 'chat /work/chat' });
    option.focus();
    fireEvent.keyDown(option, { key: 'Escape', isComposing: true });
    expect(screen.getByRole('combobox')).toBeInTheDocument();
    fireEvent.keyDown(option, { key: 'Escape' });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 8]);
    expect(field).toHaveValue('Ask this today');
  });

  it('inserts a disambiguated reference in the selection without sending and restores focus', () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    const field = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(4, 8);
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
    const search = screen.getByRole('combobox');
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: '@ast' } });
    expect(screen.getAllByRole('option')).toHaveLength(2);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(field.value).toBe('Ask @{Astra (work)} (id: "two") today');
    expect(field).toHaveFocus();
    expect(field.value.slice(field.selectionStart)).toBe(' today');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('supports workspace search, empty results, IME and Escape without changing a draft', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: '#chat' } });
    expect(screen.getByRole('option')).toHaveTextContent('/work/chat');
    expect(screen.getByRole('option', { name: 'chat /work/chat' })).toHaveAccessibleDescription(
      'Write access',
    );
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
    expect(search).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'unknown' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByRole('status')).toHaveTextContent('No known context matches');
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('Ask this today');
  });

  it('selects by pointer and navigates up with wraparound', () => {
    render(<Harness />);
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    field.setSelectionRange(field.value.length, field.value.length);
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowUp' });
    expect(screen.getByRole('option', { name: 'chat /work/chat' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(screen.getByRole('option', { name: 'chat /work/chat' }));
    expect(screen.getByRole('textbox')).toHaveValue('Ask this today #{chat} (path: "/work/chat") ');
  });
});

it('discards the saved range when the composer receives a replacement draft', () => {
  render(<Harness />);
  const field = screen.getByRole('textbox') as HTMLTextAreaElement;
  field.setSelectionRange(4, 8);
  fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
  fireEvent.change(field, { target: { value: 'A replacement draft' } });
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(field).toHaveValue('A replacement draft');
});

it('keeps the chosen identity through reordering and waits for a new choice on removal', () => {
  const one = { name: 'One', id: 'a' };
  const two = { name: 'Two', id: 'b' };
  const props = {
    value: 'text',
    familiarId: 'a',
    textareaRef: { current: null },
    onValueChange: vi.fn(),
  };
  const view = render(<ContextPicker {...props} familiars={[one, two]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
  const input = screen.getByRole('combobox');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  view.rerender(<ContextPicker {...props} familiars={[two, one]} />);
  expect(screen.getByRole('option', { name: 'Two b' })).toHaveAttribute('aria-selected', 'true');
  view.rerender(<ContextPicker {...props} familiars={[one]} />);
  expect(input).not.toHaveAttribute('aria-activedescendant');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(props.onValueChange).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(props.onValueChange).toHaveBeenCalledWith('text @{One} (id: "a") ');
});

it('leaves manual scrolling alone until the active row changes', () => {
  const view = render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
  const [first, second] = screen.getAllByRole('option');
  if (!first || !second) throw new Error('Missing picker options');
  first.scrollIntoView = vi.fn();
  second.scrollIntoView = vi.fn();
  view.rerender(<Harness />);
  expect(first.scrollIntoView).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  expect(second.scrollIntoView).toHaveBeenCalledOnce();
});

it('reserves modified navigation and Enter for editing', () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
  const search = screen.getByRole('combobox');
  const initial = search.getAttribute('aria-activedescendant');
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) {
    for (const modifier of ['ctrlKey', 'shiftKey', 'metaKey', 'altKey']) {
      expect(fireEvent.keyDown(search, { key, [modifier]: true })).toBe(true);
      expect(search).toHaveAttribute('aria-activedescendant', initial);
      expect(search).toHaveFocus();
    }
  }
});
