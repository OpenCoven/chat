import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type EmptyReason, emptyReason, SidebarEmpty } from './sidebar-empty';

const at = { connected: true, loading: false, searching: false, archived: false };

describe('why the list is empty', () => {
  it('tells waiting for Coven apart from not reaching it, before anything else', () => {
    expect(emptyReason({ ...at, connected: false, loading: true })).toBe('connecting');
    expect(emptyReason({ ...at, connected: false })).toBe('disconnected');
    expect(emptyReason({ ...at, connected: false, searching: true })).toBe('disconnected');
  });

  it('blames a search before the archive, and neither when there is nobody', () => {
    expect(emptyReason({ ...at, searching: true, archived: true })).toBe('search');
    expect(emptyReason({ ...at, archived: true })).toBe('archived');
    // History still loading says nothing about who there is.
    expect(emptyReason({ ...at, loading: true })).toBe('none');
  });
});

describe('the empty list', () => {
  const show = (reason: EmptyReason, patch = {}) => {
    const actions = { onClearSearch: vi.fn(), onRefresh: vi.fn() };
    const view = { searching: false, canRefresh: true, refreshBlocked: false, ...actions };
    render(<SidebarEmpty reason={reason} {...view} {...patch} />);
    return actions;
  };

  it.each([
    ['disconnected', 'Check again'],
    ['none', 'Check for familiars'],
  ] as const)('offers the control its words name: %s', (reason, name) => {
    const { onRefresh } = show(reason);
    fireEvent.click(screen.getByRole('button', { name }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('keeps its button in reach while Coven is asked, and asks once', () => {
    const { onRefresh } = show('none', { refreshBlocked: true });
    const check = screen.getByRole('button', { name: 'Check for familiars' });
    // A browser takes focus from a control that is disabled outright.
    expect(check).toBeEnabled();
    expect(check).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(check);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('clears a search instead of asking Coven again', () => {
    const { onClearSearch, onRefresh } = show('search', { searching: true });
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(onClearSearch).toHaveBeenCalledOnce();
    expect(onRefresh).not.toHaveBeenCalled();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('offers nothing where nothing would help, or where a setup step already does', () => {
    show('archived');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    show('disconnected', { canRefresh: false });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
