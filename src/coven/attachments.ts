export const MAX_ATTACHMENT_BYTES = 64 * 1024;
export const MAX_ATTACHMENTS = 4;
export const ATTACHMENT_ACCEPT =
  '.txt,.md,.csv,.json,.yaml,.yml,.xml,.html,.css,.js,.ts,.tsx,.jsx,.py,.rs,.go,.sh,.log,.toml';
const SUPPORTED_EXTENSIONS = new Set(ATTACHMENT_ACCEPT.split(','));
export type ChatAttachment = {
  id: string;
  name: string;
  bytes: number[];
  needsReview?: boolean;
  approvedSession?: string;
};
export type AttachmentSource = { session: string; index: number };
export type AttachmentMetadata = { name: string; size: number; source?: AttachmentSource };

/** A file size for a chip: bytes below a KiB, else KiB to a sensible precision. */
export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const kib = bytes / 1024;
  return `${kib >= 10 ? Math.round(kib) : Math.round(kib * 10) / 10} KiB`;
}

/** A refused name as it can be shown: no control characters, and short enough to read. */
function shownName(name: string): string {
  const plain = Array.from(name.replace(/\p{Cc}+/gu, ' ').trim());
  return plain.length > 60 ? `${plain.slice(0, 60).join('')}…` : plain.join('');
}

export async function readAttachments(files: readonly File[]): Promise<ChatAttachment[]> {
  if (files.length > MAX_ATTACHMENTS) throw new Error('Attach at most 4 files per message.');
  // An invalid batch cannot be sent. Check every name and size before
  // asking the browser to open any files, including cloud-backed ones.
  for (const file of files) {
    if (
      new TextEncoder().encode(file.name).length > 180 ||
      /[\\/:]/.test(file.name) ||
      Array.from(file.name).some(
        (char) =>
          char.charCodeAt(0) < 32 || (char.charCodeAt(0) >= 127 && char.charCodeAt(0) <= 159),
      )
    ) {
      throw new Error(
        `${shownName(file.name)}: attachment names must be at most 180 UTF-8 bytes without path separators or control characters.`,
      );
    }
    const dot = file.name.lastIndexOf('.');
    if (dot < 0 || !SUPPORTED_EXTENSIONS.has(file.name.slice(dot).toLowerCase()))
      throw new Error(
        `${file.name}: only UTF-8 text/code files are supported. Images, PDFs and other binary files are not supported by this Coven engine.`,
      );
    if (file.size > MAX_ATTACHMENT_BYTES)
      throw new Error(`${file.name}: maximum attachment size is 64 KiB.`);
  }
  return Promise.all(
    files.map(async (file) => {
      const bytes = await file.arrayBuffer().then(
        (buffer) => new Uint8Array(buffer),
        () => {
          // The browser's own reason names no file and offers no next step.
          throw new Error(
            `${file.name}: the file couldn't be read. Check that it still exists and that you can open it, then attach it again.`,
          );
        },
      );
      if (bytes.length > MAX_ATTACHMENT_BYTES)
        throw new Error(`${file.name}: maximum attachment size is 64 KiB.`);
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        throw new Error(`${file.name}: attachment must contain valid UTF-8 text.`);
      }
      if (bytes.includes(0)) throw new Error(`${file.name}: binary content is not supported.`);
      return { id: crypto.randomUUID(), name: file.name, bytes: Array.from(bytes) };
    }),
  );
}
