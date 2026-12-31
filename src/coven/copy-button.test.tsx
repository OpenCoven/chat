import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
    expect(button).toHaveAttribute('data-state', 'idle');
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
    expect(button).toHaveAttribute('data-state', 'copied');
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
    expect(button).toHaveAttribute('data-state', 'failed');
  });

  // The outcome text lives only in a visually hidden live region, which
  // WebDriver's element text may leave out. Packaged acceptance reads the
  // button's data-state instead.
  it('is read by packaged acceptance through data-state, not button text', () => {
    const rows = readFileSync(resolve('scripts/packaged-acceptance/rows.mjs'), 'utf8');
    expect(rows).not.toMatch(/Copied\/\.test\(await \w+\.text\(\)\)/);
    expect(rows.match(/attribute\('data-state'\)\) === 'copied'/g)).toHaveLength(2);
  });
});

it('ignores a stale clipboard denial instead of retrying it over a newer copy', async () => {
  let reject!: (reason: Error) => void;
  const old = new Promise<void>((_, fail) => {
    reject = fail;
  });
  stub(vi.fn().mockReturnValueOnce(old).mockResolvedValue(undefined));
  const fallback = vi.fn(() => false);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: fallback });
  render(<CopyButton text="draft" label="Copy reply" />);
  const button = screen.getByRole('button', { name: 'Copy reply' });
  fireEvent.click(button);
  await act(async () => {
    fireEvent.click(button);
  });
  await act(async () => {
    reject(new Error('late refusal'));
  });
  expect(fallback).not.toHaveBeenCalled();
  expect(button).toHaveAttribute('data-state', 'copied');
});

it('discards pending and completed feedback when the source changes', async () => {
  let done!: () => void;
  stub(
    vi
      .fn()
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          done = resolve;
        }),
      )
      .mockResolvedValue(undefined),
  );
  const view = render(<CopyButton text="old" label="Copy reply" />);
  const button = screen.getByRole('button', { name: 'Copy reply' });
  fireEvent.click(button);
  view.rerender(<CopyButton text="new" label="Copy reply" />);
  await act(async () => {
    done();
  });
  expect(button).toHaveAttribute('data-state', 'idle');
  await act(async () => {
    fireEvent.click(button);
  });
  expect(button).toHaveAttribute('data-state', 'copied');
  view.rerender(<CopyButton text="next" label="Copy reply" />);
  expect(button).toHaveAttribute('data-state', 'idle');
});

it('restarts the feedback interval on repeated success', async () => {
  vi.useFakeTimers();
  try {
    stub(vi.fn().mockResolvedValue(undefined));
    render(<CopyButton text="same" label="Copy reply" />);
    const button = screen.getByRole('button', { name: 'Copy reply' });
    await act(async () => {
      fireEvent.click(button);
    });
    act(() => {
      vi.advanceTimersByTime(1900);
    });
    await act(async () => {
      fireEvent.click(button);
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(button).toHaveAttribute('data-state', 'copied');
    act(() => {
      vi.advanceTimersByTime(1850);
    });
    expect(button).toHaveAttribute('data-state', 'idle');
  } finally {
    vi.useRealTimers();
  }
});

it('still reports a copy of a reply that has grown since', async () => {
  let done!: () => void;
  let refuse!: (reason: Error) => void;
  stub(
    vi
      .fn()
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          done = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<void>((_, fail) => {
          refuse = fail;
        }),
      ),
  );
  Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
  const view = render(<CopyButton text="One" label="Copy reply" />);
  const button = screen.getByRole('button', { name: 'Copy reply' });
  fireEvent.click(button);
  view.rerender(<CopyButton text="One two" label="Copy reply" />);
  await act(async () => {
    done();
  });
  view.rerender(<CopyButton text="One two three" label="Copy reply" />);
  expect(button).toHaveAttribute('data-state', 'copied');
  fireEvent.click(button);
  view.rerender(<CopyButton text="One two three four" label="Copy reply" />);
  await act(async () => {
    refuse(new Error('refused'));
  });
  expect(button).toHaveAttribute('data-state', 'failed');
});
