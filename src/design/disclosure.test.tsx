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

  it('is a native button, so Enter and Space activate it', () => {
    // user-event is not a dependency here; a native <button type="button">
    // turns Enter and Space into clicks in every browser, so the contract is
    // that the trigger is exactly that and nothing intercepts keys.
    render(<Disclosure label="Details">panel text</Disclosure>);
    const trigger = screen.getByRole('button', { name: 'Details' });

    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveAttribute('type', 'button');
    expect(fireEvent.keyDown(trigger, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(trigger, { key: ' ' })).toBe(true);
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

  it('throws in development when label is empty or whitespace', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Disclosure label="">x</Disclosure>)).toThrow(/label/);
    expect(() => render(<Disclosure label="   ">x</Disclosure>)).toThrow(/label/);
    spy.mockRestore();
  });
});
