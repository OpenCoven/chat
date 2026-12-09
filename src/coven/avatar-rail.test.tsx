import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AvatarRail } from './avatar-rail';
import { LEFT_RAIL_HINT, LEFT_RAIL_SHORTCUT } from './rail-shortcuts';

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';

const familiars = [
  { id: 'a', name: 'Astra', avatarUrl: png },
  { id: 'b', name: 'Bram' },
  { id: 'c', name: 'Cass' },
];

function railProps(overrides: Partial<Parameters<typeof AvatarRail>[0]> = {}) {
  return {
    familiars,
    selectedId: 'a',
    finished: {},
    runFamiliarId: undefined,
    onSelect: vi.fn(),
    onOpen: vi.fn(),
    shortcut: LEFT_RAIL_SHORTCUT,
    hint: LEFT_RAIL_HINT,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  for (const style of document.head.querySelectorAll('style[data-test-sheet]')) style.remove();
});

describe('AvatarRail', () => {
  it('renders one button per familiar named by the familiar', () => {
    render(<AvatarRail {...railProps()} />);
    const rail = screen.getByRole('navigation', { name: 'Familiars' });
    const list = within(rail).getByRole('list');
    const buttons = within(list).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Astra',
      'Bram',
      'Cass',
    ]);
    for (const [index, button] of buttons.entries()) {
      expect(button).toHaveAttribute('title', familiars[index]?.name);
    }
  });

  it('clicking an avatar calls onSelect with its id', () => {
    const props = railProps();
    render(<AvatarRail {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Bram' }));
    expect(props.onSelect).toHaveBeenCalledWith('b');
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it('marks the selected familiar with aria-current', () => {
    const view = render(<AvatarRail {...railProps()} />);
    expect(screen.getByRole('button', { name: 'Astra' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: 'Bram' })).not.toHaveAttribute('aria-current');
    view.rerender(<AvatarRail {...railProps({ selectedId: 'c' })} />);
    expect(screen.getByRole('button', { name: 'Cass' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: 'Astra' })).not.toHaveAttribute('aria-current');
  });

  it('adds the finished-run dot and ", 1 finished run" to the name', () => {
    const view = render(<AvatarRail {...railProps({ finished: { b: 'reply', c: 'error' } })} />);
    const bram = screen.getByRole('button', { name: 'Bram, 1 finished run' });
    const cass = screen.getByRole('button', { name: 'Cass, 1 finished run' });
    const astra = screen.getByRole('button', { name: 'Astra' });
    expect(bram.querySelector('.coven-avatar-rail-dot')).toHaveAttribute('aria-hidden', 'true');
    expect(cass.querySelector('.coven-avatar-rail-dot')).toBeInTheDocument();
    expect(astra.querySelector('.coven-avatar-rail-dot')).not.toBeInTheDocument();
    // A run still going is not an unseen finish.
    view.rerender(
      <AvatarRail {...railProps({ finished: { b: 'reply', c: 'error' }, runFamiliarId: 'b' })} />,
    );
    expect(screen.getByRole('button', { name: 'Bram' })).not.toContainElement(
      document.querySelector('.coven-avatar-rail-dot'),
    );
    expect(screen.getByRole('button', { name: 'Cass, 1 finished run' })).toBeInTheDocument();
    expect(document.querySelectorAll('.coven-avatar-rail-dot')).toHaveLength(1);
  });

  it('"Show familiars" calls onOpen', () => {
    const props = railProps();
    render(<AvatarRail {...props} />);
    const show = screen.getByRole('button', { name: 'Show familiars' });
    expect(show).toHaveAttribute('aria-controls', 'coven-familiars-sidebar');
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(show).toHaveAttribute('aria-keyshortcuts', LEFT_RAIL_SHORTCUT);
    expect(show).toHaveAttribute('title', LEFT_RAIL_HINT);
    expect(show).toHaveAttribute('data-opens', 'sidebar');
    expect(show.querySelector('svg[data-icon="sidebar-simple"]')).toBeInTheDocument();
    fireEvent.click(show);
    expect(props.onOpen).toHaveBeenCalledOnce();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('counts unseen finished runs on "Show familiars", ignoring a live one', () => {
    const view = render(<AvatarRail {...railProps({ finished: { a: 'reply', b: 'error' } })} />);
    expect(
      screen.getByRole('button', { name: 'Show familiars (2 finished runs)' }),
    ).toBeInTheDocument();
    view.rerender(
      <AvatarRail {...railProps({ finished: { a: 'reply', b: 'error' }, runFamiliarId: 'a' })} />,
    );
    expect(
      screen.getByRole('button', { name: 'Show familiars (1 finished run)' }),
    ).toBeInTheDocument();
  });

  it('names the toggle with the count it is given over the familiars it shows', () => {
    // A finish on a familiar outside the rail (here, d) still counts.
    render(<AvatarRail {...railProps({ finished: { b: 'reply', d: 'reply' }, pending: 2 })} />);
    expect(
      screen.getByRole('button', { name: 'Show familiars (2 finished runs)' }),
    ).toBeInTheDocument();
    expect(document.querySelectorAll('.coven-avatar-rail-dot')).toHaveLength(1);
  });

  it('falls back to initials when avatarUrl is missing or invalid', () => {
    render(
      <AvatarRail
        {...railProps({
          familiars: [
            { id: 'a', name: 'Astra', avatarUrl: png },
            { id: 'b', name: 'Bram' },
            { id: 'c', name: 'Cass', avatarUrl: 'https://example.com/cass.png' },
            { id: 'd', name: 'Dune', avatarUrl: png.replace('iVBOR', 'broken') },
          ],
        })}
      />,
    );
    const astra = screen.getByRole('button', { name: 'Astra' });
    expect(within(astra).getByRole('img', { name: 'Astra avatar' })).toHaveAttribute('src', png);
    expect(
      within(screen.getByRole('button', { name: 'Bram' })).getByRole('img', {
        name: 'Bram avatar (initial)',
      }),
    ).toHaveTextContent('B');
    const cass = screen.getByRole('button', { name: 'Cass' });
    expect(cass.querySelector('img')).not.toBeInTheDocument();
    expect(within(cass).getByRole('img', { name: 'Cass avatar (initial)' })).toHaveTextContent('C');
    // An image that fails to load also falls back.
    const dune = screen.getByRole('button', { name: 'Dune' });
    fireEvent.error(within(dune).getByRole('img', { name: 'Dune avatar' }));
    expect(within(dune).getByRole('img', { name: 'Dune avatar (initial)' })).toHaveTextContent('D');
    // Every avatar is drawn at the rail's 32px size.
    for (const avatar of document.querySelectorAll('.coven-avatar-rail .fr-avatar')) {
      expect(avatar).toHaveStyle('--size: 32px');
    }
  });

  it('disables the avatars, not the toggle, while a chat change is in progress', () => {
    const props = railProps({ disabled: true });
    render(<AvatarRail {...props} />);
    expect(screen.getByRole('button', { name: 'Bram' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show familiars' })).toBeEnabled();
  });

  it('moves focus between avatars with the arrow keys, Home and End', () => {
    render(<AvatarRail {...railProps()} />);
    const [astra, bram, cass] = ['Astra', 'Bram', 'Cass'].map((name) =>
      screen.getByRole('button', { name }),
    ) as [HTMLElement, HTMLElement, HTMLElement];
    astra.focus();
    fireEvent.keyDown(astra, { key: 'ArrowDown' });
    expect(bram).toHaveFocus();
    fireEvent.keyDown(bram, { key: 'End' });
    expect(cass).toHaveFocus();
    fireEvent.keyDown(cass, { key: 'ArrowDown' });
    expect(cass).toHaveFocus();
    fireEvent.keyDown(cass, { key: 'ArrowUp' });
    expect(bram).toHaveFocus();
    fireEvent.keyDown(bram, { key: 'Home' });
    expect(astra).toHaveFocus();
  });

  it('30 familiars: the list is the scroll container (overflow-y auto) and the rail is 60px wide', () => {
    const sheet = document.createElement('style');
    sheet.dataset.testSheet = '';
    sheet.textContent = readFileSync(resolve(process.cwd(), 'src/coven/chat-app.css'), 'utf8');
    document.head.append(sheet);
    const many = Array.from({ length: 30 }, (_, index) => ({
      id: `f${index}`,
      name: `Familiar ${index + 1}`,
    }));
    const { container } = render(
      <div className="coven-chat">
        <AvatarRail {...railProps({ familiars: many, selectedId: 'f0' })} />
      </div>,
    );
    const rail = screen.getByRole('navigation', { name: 'Familiars' });
    const list = within(rail).getByRole('list');
    expect(rail).toHaveClass('coven-avatar-rail');
    expect(list).toHaveClass('coven-avatar-rail-list');
    expect(within(list).getAllByRole('button')).toHaveLength(30);
    // The toggle stays put above the list; only the list scrolls.
    expect(within(list).queryByRole('button', { name: 'Show familiars' })).toBeNull();
    const shell = container.querySelector('.coven-chat') as HTMLElement;
    expect(getComputedStyle(shell).getPropertyValue('--coven-avatar-rail-w').trim()).toBe('60px');
    // jsdom keeps var() unresolved, so the width is checked through its token.
    expect(getComputedStyle(rail).width).toBe('var(--coven-avatar-rail-w)');
    expect(getComputedStyle(rail).overflow).toBe('hidden');
    expect(getComputedStyle(list).overflowY).toBe('auto');
    expect(getComputedStyle(list).overflowX).toBe('hidden');
    expect(getComputedStyle(list).minHeight).toBe('0px');
    // The rail sits on the frame: it paints no surface of its own.
    expect(getComputedStyle(rail).backgroundColor).toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
  });
});
