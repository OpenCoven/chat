import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SidebarSearch } from './sidebar-search';

const onEnterList = vi.fn();
const onChooseFirst = vi.fn();

function Search({ count = 2, blocked = false }: { count?: number; blocked?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  return (
    <SidebarSearch
      ref={ref}
      query={query}
      count={count}
      onQueryChange={setQuery}
      onEnterList={onEnterList}
      onChooseFirst={blocked ? undefined : onChooseFirst}
    />
  );
}

const field = () => screen.getByRole('searchbox', { name: 'Search familiars' });
const results = () => screen.getByRole('status', { name: 'Familiar search results' });
const type = (value: string) => fireEvent.change(field(), { target: { value } });

describe('the sidebar search', () => {
  it('counts the matches only while there is something to match', () => {
    const { rerender } = render(<Search />);
    expect(results()).toBeEmptyDOMElement();
    type('a');
    expect(results()).toHaveTextContent('2 familiars');
    rerender(<Search count={1} />);
    expect(results()).toHaveTextContent('1 familiar');
  });

  it('goes to the list with Arrow Down and takes the first match with Enter', () => {
    render(<Search />);
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(onEnterList).toHaveBeenCalledOnce();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onChooseFirst).toHaveBeenCalledOnce();
  });

  it('leaves a held, modified or composing key to the field', () => {
    onEnterList.mockClear();
    onChooseFirst.mockClear();
    render(<Search />);
    type('ced');
    const others = ['shiftKey', 'altKey', 'ctrlKey', 'metaKey', 'repeat', 'isComposing'];
    for (const key of ['ArrowDown', 'Enter', 'Escape']) {
      for (const held of [...others.map((name) => ({ [name]: true })), { keyCode: 229 }]) {
        const press = createEvent.keyDown(field(), { key, ...held });
        fireEvent(field(), press);
        expect(press.defaultPrevented).toBe(false);
      }
    }
    expect(onEnterList).not.toHaveBeenCalled();
    expect(onChooseFirst).not.toHaveBeenCalled();
    expect(field()).toHaveValue('ced');
  });

  it('takes a name as typed: nothing corrects, capitalises or underlines it', () => {
    render(<Search />);
    expect(field()).toHaveAttribute('autocorrect', 'off');
    expect(field()).toHaveAttribute('autocapitalize', 'none');
    expect(field()).toHaveAttribute('spellcheck', 'false');
  });

  it('leaves Enter alone when there is nothing to choose', () => {
    render(<Search blocked />);
    const enter = createEvent.keyDown(field(), { key: 'Enter' });
    fireEvent(field(), enter);
    expect(enter.defaultPrevented).toBe(false);
  });

  it('clears with Escape or its button, and keeps the reader in the field', () => {
    render(<Search />);
    type('a');
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field()).toHaveValue('');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    type('b');
    fireEvent.click(screen.getByRole('button', { name: 'Clear familiar search' }));
    expect(field()).toHaveValue('');
    expect(field()).toHaveFocus();
  });
});
