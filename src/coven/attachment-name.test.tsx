import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentCard } from './attachment-card';

describe('attachment filenames', () => {
  it('identifies the full filename on hover before removing a draft revision', () => {
    const remove = vi.fn();
    const name = 'release-candidate-2026-12-31-02.md';
    render(<AttachmentCard name={name} size={12} text="draft" onRemove={remove} />);
    const button = screen.getByRole('button', { name: `Remove ${name}` });
    expect(button).toHaveAttribute('title', `Remove ${name}`);
    fireEvent.click(button);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('shows distinct endings without splitting emoji or changing the filename', () => {
    const family = '👩🏽‍💻';
    const name = `notes-from-the-sprint-${family}-r03.md`;
    render(<AttachmentCard name={name} size={12} text="draft" />);
    const title = screen.getByTitle(name);
    expect(title.textContent).toBe(name);
    expect(title.lastElementChild?.textContent).toBe(`${family}-r03.md`);
    expect(screen.getByRole('button', { name: `Preview ${name}` })).toBeVisible();
  });
});
