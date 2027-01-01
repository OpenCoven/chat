import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_ACCEPT,
  formatAttachmentSize,
  MAX_ATTACHMENT_BYTES,
  readAttachments,
} from './attachments';

function file(name: string, bytes: Uint8Array) {
  const selected = new File([], name);
  Object.defineProperties(selected, {
    size: { value: bytes.length },
    arrayBuffer: { value: async () => bytes.buffer },
  });
  return selected;
}

describe('real text attachment selection', () => {
  it('returns original bytes, not a fabricated upload URL', async () => {
    const bytes = new TextEncoder().encode('real text\n<>&');
    const [result] = await readAttachments([file('notes.txt', bytes)]);
    expect(result).toEqual({ id: expect.any(String), name: 'notes.txt', bytes: [...bytes] });
  });

  it('rejects binary types, invalid UTF-8, nul bytes, oversized files and excess count', async () => {
    await expect(readAttachments([file('image.png', new Uint8Array([1]))])).rejects.toThrow(
      'not supported',
    );
    await expect(readAttachments([file('a.txt', new Uint8Array([255]))])).rejects.toThrow('UTF-8');
    await expect(readAttachments([file('a.txt', new Uint8Array([0]))])).rejects.toThrow('binary');
    await expect(
      readAttachments([file('a.txt', new Uint8Array(MAX_ATTACHMENT_BYTES + 1))]),
    ).rejects.toThrow('64 KiB');
    await expect(
      readAttachments(Array.from({ length: 5 }, () => file('a.txt', new Uint8Array()))),
    ).rejects.toThrow('4 files');
  });

  it('names the refused file when several are attached at once', async () => {
    const good = file('good.md', new TextEncoder().encode('ok'));
    const unreadable = new File(['x'], 'moved.md');
    Object.defineProperty(unreadable, 'arrayBuffer', {
      value: () =>
        Promise.reject(new DOMException('The I/O read operation failed.', 'NotReadableError')),
    });
    await expect(readAttachments([good, unreadable])).rejects.toThrow(
      "moved.md: the file couldn't be read. Check that it still exists and that you can open it, then attach it again.",
    );
    await expect(readAttachments([good, file('photo.png', new Uint8Array([1]))])).rejects.toThrow(
      /^photo\.png: only UTF-8 text/,
    );
    await expect(
      readAttachments([good, file(`two\nlines${'x'.repeat(200)}.md`, new Uint8Array([97]))]),
    ).rejects.toThrow(/^two linesx{51}…: attachment names must be/);
  });
});

describe('formatAttachmentSize', () => {
  it('counts bytes below a KiB and rounds KiB sensibly above it', () => {
    expect(formatAttachmentSize(0)).toBe('0 bytes');
    expect(formatAttachmentSize(1)).toBe('1 byte');
    expect(formatAttachmentSize(1023)).toBe('1023 bytes');
    expect(formatAttachmentSize(1024)).toBe('1 KiB');
    expect(formatAttachmentSize(1536)).toBe('1.5 KiB');
    expect(formatAttachmentSize(40_000)).toBe('39 KiB');
    expect(formatAttachmentSize(MAX_ATTACHMENT_BYTES)).toBe('64 KiB');
  });
});

it('preflights the entire selection before reading any file', async () => {
  const first = new File(['first'], 'first.txt');
  let reads = 0;
  Object.defineProperty(first, 'arrayBuffer', {
    value: async () => {
      reads++;
      return new ArrayBuffer(0);
    },
  });
  for (const invalid of [
    file('image.png', new Uint8Array()),
    file('bad:name.txt', new Uint8Array()),
    file('large.txt', new Uint8Array(MAX_ATTACHMENT_BYTES + 1)),
  ]) {
    await expect(readAttachments([first, invalid])).rejects.toThrow(invalid.name);
    expect(reads).toBe(0);
  }
});

it('accepts every picker suffix on drop and refuses names without a matching final extension', async () => {
  for (const ext of ATTACHMENT_ACCEPT.split(',')) {
    const name = `file.part${ext.toUpperCase()}`;
    expect((await readAttachments([file(name, new Uint8Array())]))[0]?.name).toBe(name);
  }
  for (const name of ['txt', 'notes.txt.png', 'notes.', 'test.jsx.']) {
    await expect(readAttachments([file(name, new Uint8Array())])).rejects.toThrow('only UTF-8');
  }
});

it('identifies a synchronous read failure without exposing the host error', async () => {
  const unreadable = new File([], 'offline.md');
  Object.defineProperty(unreadable, 'arrayBuffer', {
    value: () => {
      throw Error('private path');
    },
  });
  await expect(readAttachments([unreadable])).rejects.toThrow(
    /^offline\.md: the file couldn't be read\..*attach it again\.$/,
  );
});
