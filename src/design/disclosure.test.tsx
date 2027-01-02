import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Disclosure } from './familiars-ui';

describe('Disclosure', () => {
  it('renders the label and summary inside one button named by both', () => {
    render(
      <Disclosure label="Raw values" summary="Exact values · 2 missions">
        body
      </Disclosure>,
    );

    expect(
      screen.getByRole('button', { name: 'Raw values Exact values · 2 missions' }),
    ).toBeInTheDocument();
  });

  it('describes matching contextual names with each row’s own summary and live status', () => {
    const rows = (status: string) => (
      <>
        <Disclosure label="Read" aria-label="Tool" summary="a.md" trailing={<span>{status}</span>}>
          private input
        </Disclosure>
        <Disclosure label="Read" aria-label="Tool" summary="b.md">
          other input
        </Disclosure>
      </>
    );
    const { rerender } = render(rows('running'));
    const [first, second] = screen.getAllByRole('button', { name: 'Tool: Read' });
    expect(first).toHaveAccessibleDescription('a.md running');
    expect(second).toHaveAccessibleDescription('b.md');
    rerender(rows('failed'));
    expect(first).toHaveAccessibleDescription('a.md failed');
    expect(first).toHaveAttribute('aria-expanded', 'false');
  });

  it('avoids descriptions that repeat the name or point at missing text', () => {
    render(
      <>
        <Disclosure label="Edit" summary="Projects">
          Edit group
        </Disclosure>
        <Disclosure label="Read" aria-label="Tool">
          Data
        </Disclosure>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Edit Projects' })).not.toHaveAttribute(
      'aria-describedby',
    );
    expect(screen.getByRole('button', { name: 'Tool: Read' })).not.toHaveAttribute(
      'aria-describedby',
    );
  });

  it('starts collapsed, toggles aria-expanded and panel visibility on click', () => {
    render(<Disclosure label="Details">panel text</Disclosure>);
    const trigger = screen.getByRole('button', { name: 'Details' });
    const panelId = trigger.getAttribute('aria-controls') ?? '';

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(panelId)).not.toBeVisible();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(panelId)).toBeVisible();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(panelId)).not.toBeVisible();
  });

  it('honours defaultOpen', () => {
    render(
      <Disclosure label="Details" defaultOpen>
        panel text
      </Disclosure>,
    );

    expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('panel text')).toBeVisible();
  });

  it('controlled: calls onOpenChange and follows the open prop', () => {
    const onOpenChange = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Disclosure
            label="Details"
            open={open}
            onOpenChange={(next) => {
              onOpenChange(next);
            }}
          >
            panel text
          </Disclosure>
          <button type="button" onClick={() => setOpen(true)}>
            force open
          </button>
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Details' });

    fireEvent.click(trigger);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'force open' }));
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('throws when label is empty or whitespace', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Disclosure label="">x</Disclosure>)).toThrow(/label/);
    expect(() => render(<Disclosure label="   ">x</Disclosure>)).toThrow(/label/);
    spy.mockRestore();
  });
});
