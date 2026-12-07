import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CopyButton } from './copy-button';

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

afterEach(() => {
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
  vi.restoreAllMocks();
});

function stub(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
}

describe('CopyButton', () => {
  it('is icon-only at rest: named by its label, with an empty live region', () => {
    render(<CopyButton text="x" label="Copy reply" />);
    const button = screen.getByRole('button', { name: 'Copy reply' });
    expect(button).toHaveTextContent('');
    expect(button.querySelector('[data-icon="copy"]')).not.toBeNull();
    expect(button.querySelector('[aria-live="polite"]')).toHaveClass('coven-sr-only');
    expect(button).toHaveAttribute('title', 'Copy reply');
  });

  it('announces Copied and shows the check icon after a successful copy', async () => {
    stub(vi.fn().mockResolvedValue(undefined));
    render(<CopyButton text="x" label="Copy reply" />);
    const button = screen.getByRole('button', { name: 'Copy reply' });
    await act(async () => {
      fireEvent.click(button);
    });
    const live = button.querySelector('[aria-live="polite"]');
    expect(live).toHaveTextContent('Copied');
    expect(live).toHaveClass('coven-sr-only');
    expect(button.querySelector('[data-icon="check"]')).not.toBeNull();
    expect(button).toHaveAttribute('title', 'Copied');
  });

  it('announces Copy failed and shows the warning icon when the clipboard refuses', async () => {
    stub(vi.fn().mockRejectedValue(new Error('no')));
    render(<CopyButton text="x" label="Copy reply" />);
    const button = screen.getByRole('button', { name: 'Copy reply' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button.querySelector('[aria-live="polite"]')).toHaveTextContent('Copy failed');
    expect(button.querySelector('[data-icon="warning-circle-fill"]')).not.toBeNull();
    expect(button).toHaveAttribute('title', 'Copy failed');
  });
});
