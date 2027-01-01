import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentCard, lineCount } from './attachment-card';

function openPreview() {
  fireEvent.click(screen.getByRole('button', { name: 'Preview notes.txt' }));
  return within(screen.getByRole('dialog', { name: 'notes.txt' }));
}

describe('attachment preview', () => {
  it.each([
    ['', '0 lines'],
    ['\n', '1 line'],
    ['a\r\nb\r\n', '2 lines'],
    ['a\rb\r', '2 lines'],
    ['a\r\n\r\nb\nc\r', '4 lines'],
  ])('counts physical lines in %j', (text, expected) => {
    expect(lineCount(text)).toBe(expected);
  });

  it('numbers blanks without retaining carriage returns in displayed lines', () => {
    render(<AttachmentCard name="notes.txt" size={8} text={'a\r\n\r\nb\rc'} />);
    expect(
      openPreview()
        .getAllByRole('listitem')
        .map((row) => row.textContent),
    ).toEqual(['a', ' ', 'b', 'c']);
  });

  it('distinguishes an empty file from one blank line', () => {
    render(<AttachmentCard name="notes.txt" size={0} text="" />);
    const preview = openPreview();
    expect(preview.getByText('This file is empty.')).toBeVisible();
    expect(preview.queryByRole('listitem')).toBeNull();
    expect(preview.queryByRole('button', { name: 'Copy notes.txt' })).toBeNull();
  });
});

it('describes a saved file before and after its text arrives', async () => {
  render(<AttachmentCard name="notes.txt" size={3} onRead={async () => 'a\nb'} />);
  const button = screen.getByRole('button', { name: 'Preview notes.txt' });
  expect(button).toHaveAccessibleDescription('3 bytes');
  const preview = openPreview();
  await preview.findByText('3 bytes · 2 lines');
  expect(screen.getByRole('dialog')).toHaveAccessibleDescription('3 bytes · 2 lines');
});

it('retries a failed saved read only on request and keeps focus inside the preview', async () => {
  let reads = 0;
  const read = async () => {
    reads++;
    if (reads === 1) throw Error('temporary');
    return 'retrieved';
  };
  render(<AttachmentCard name="notes.txt" size={9} onRead={read} />);
  const preview = openPreview();
  const retry = await preview.findByRole('button', { name: 'Retry preview' });
  expect(reads).toBe(1);
  retry.focus();
  fireEvent.click(retry);
  expect(preview.getByRole('button', { name: 'Close preview' })).toHaveFocus();
  expect(await preview.findByText('retrieved')).toBeVisible();
  expect(preview.queryByRole('button', { name: 'Retry preview' })).toBeNull();
  expect(reads).toBe(2);
});

it('does not offer to retry a historical file with no saved source', () => {
  render(<AttachmentCard name="notes.txt" size={2} />);
  const preview = openPreview();
  expect(preview.getByText(/attach the original file/)).toBeVisible();
  expect(preview.queryByRole('button', { name: 'Retry preview' })).toBeNull();
});

it('bounds a long preview, numbers the final page and copies the original file', async () => {
  const text = `${'row\r\n'.repeat(500)}last`;
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  try {
    render(<AttachmentCard name="notes.txt" size={text.length} text={text} />);
    const preview = openPreview();
    expect(preview.getByRole('list').children).toHaveLength(500);
    const next = preview.getByRole('button', { name: 'Next' });
    fireEvent.click(next);
    expect(preview.getByRole('list')).toHaveAttribute('start', '501');
    expect(preview.getByRole('listitem')).toHaveTextContent('last');
    expect(next).toBeDisabled();
    fireEvent.click(preview.getByRole('button', { name: 'Copy notes.txt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(text));
    fireEvent.click(preview.getByRole('button', { name: 'Previous' }));
    expect(preview.getByRole('list')).toHaveAttribute('start', '1');
    expect(preview.queryByText('last')).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('line navigation', () => {
  it('focuses the numbered line on either side of a page boundary and resets on paging', () => {
    const text = `first\r\n${'x\r'.repeat(498)}last on page\n\r\nfinal`;
    render(<AttachmentCard name="notes.txt" size={text.length} text={text} />);
    const preview = openPreview();
    const go = (value: string) => {
      fireEvent.change(preview.getByRole('textbox', { name: 'Go to line' }), { target: { value } });
      fireEvent.click(preview.getByRole('button', { name: 'Go' }));
    };
    go('500');
    expect(preview.getByText('last on page')).toHaveFocus();
    go('501');
    const page = preview.getByRole('list');
    expect(page).toHaveAttribute('start', '501');
    expect(page.children).toHaveLength(2);
    expect(page.children[0]).toHaveFocus();
    expect(page.children[0]).toHaveAttribute('aria-current', 'location');
    expect(page.children[0]).toHaveAccessibleDescription('Line 501 of 502');
    go('502');
    expect(preview.getByText('final')).toHaveFocus();
    expect(preview.getByText('final')).toHaveAccessibleDescription('Line 502 of 502');
    go('502');
    expect(preview.getByText('final')).toHaveFocus();
    fireEvent.click(preview.getByRole('button', { name: 'Previous' }));
    expect(preview.getByRole('region', { name: 'File contents' })).toHaveFocus();
    expect(page.children).toHaveLength(500);
    expect(page.querySelector('[aria-current]')).toBeNull();
  });

  it('keeps the current page for invalid input and accepts a correction', async () => {
    const text = `${'x\n'.repeat(1000)}end`;
    render(<AttachmentCard name="notes.txt" size={text.length} onRead={async () => text} />);
    const preview = openPreview();
    fireEvent.click(await preview.findByRole('button', { name: 'Next' }));
    const input = preview.getByRole('textbox', { name: 'Go to line' });
    for (const value of ['', '0', '-1', '1.2', '1e3', '1002', '5abc', '99999999999999999999999']) {
      fireEvent.change(input, { target: { value } });
      fireEvent.click(preview.getByRole('button', { name: 'Go' }));
      expect(input).toHaveFocus();
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(/1.*1001/);
      expect(preview.getByRole('list')).toHaveAttribute('start', '501');
    }
    fireEvent.change(input, { target: { value: ' 1001 ' } });
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(preview.getByRole('button', { name: 'Go' }));
    expect(preview.getByText('end')).toHaveFocus();
    expect(preview.queryByRole('alert')).toBeNull();
  });

  it('omits navigation when every line already fits on one page', () => {
    const text = 'x\n'.repeat(500);
    render(<AttachmentCard name="notes.txt" size={text.length} text={text} />);
    expect(openPreview().queryByRole('textbox')).toBeNull();
  });
});
