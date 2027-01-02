import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SidebarHeader } from './sidebar-header';

function show(patch: Partial<Parameters<typeof SidebarHeader>[0]> = {}) {
  const actions = { onOpenChange: vi.fn(), onOpenSettings: vi.fn() };
  render(
    <SidebarHeader
      drawer={false}
      open={false}
      pendingRuns={0}
      updateOffered={false}
      {...actions}
      {...patch}
    />,
  );
  return actions;
}

describe('the sidebar header', () => {
  it('pins a folded list and unpins a pinned one', () => {
    const folded = show();
    const pin = screen.getByRole('button', { name: 'Pin familiars' });
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pin);
    expect(folded.onOpenChange).toHaveBeenCalledWith(true);
    const pinned = show({ open: true });
    const unpin = screen.getByRole('button', { name: 'Unpin familiars' });
    expect(unpin).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(unpin);
    expect(pinned.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('closes a drawer, which has nothing to pin', () => {
    const { onOpenChange } = show({ drawer: true, open: true });
    expect(screen.queryByRole('button', { name: /pin familiars/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide familiars' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('counts the runs that ended unseen', () => {
    show({ pendingRuns: 2 });
    expect(
      screen.getByRole('button', { name: 'Pin familiars (2 finished runs)' }),
    ).toBeInTheDocument();
  });

  it('opens Settings where the reader needs to be, and says which control to return to', () => {
    const { onOpenSettings } = show();
    const settings = screen.getByRole('button', { name: 'Settings' });
    fireEvent.click(settings);
    expect(onOpenSettings).toHaveBeenCalledWith('general', settings);
    const offered = show({ updateOffered: true });
    const update = screen.getByRole('button', { name: 'Settings, update available' });
    fireEvent.click(update);
    expect(offered.onOpenSettings).toHaveBeenCalledWith('about', update);
  });
});
