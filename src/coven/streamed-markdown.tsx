import { cloneElement, isValidElement, type ReactNode } from 'react';
import Markdown, { type Options } from 'react-markdown';

/** The parts of a syntax-tree node used here, typed structurally so no parser types are needed. */
type Node = {
  type: string;
  tagName?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { source?: string };
  children?: Node[];
};
type Found = { cut: number; lineEnd: number; index: number };

/** A link or footnote definition changes how the rest of the reply reads, wherever it is. */
function defines(node: Node): boolean {
  return (
    node.type === 'definition' ||
    node.type === 'footnoteDefinition' ||
    Boolean(node.children?.some(defines))
  );
}

/** A fence is never indented by more than three spaces; code without one always is. */
function indentedCode(node: Node | undefined, text: string, line: number): boolean {
  return node?.type === 'code' && !/^ {0,3}(?:`{3}|~{3})/.test(text.slice(line, line + 6));
}

/**
 * Finds the start of the last block whose first line is complete. That line settled
 * where every block before it ends, so more text can't change them. Until the line
 * is complete it could still turn out to continue them: "1" can become "1. item".
 */
function findCut(found: Found, text: string) {
  return (tree: Node) => {
    const blocks = tree.children ?? [];
    if (defines(tree)) return;
    for (let at = blocks.length - 1; at > 0; at -= 1) {
      const start = blocks[at]?.position?.start.offset;
      const before = blocks[at - 1];
      if (start === undefined || !before || blocks[at]?.type === 'html') continue;
      const lineEnd = text.indexOf('\n', start) + 1;
      if (!lineEnd) continue;
      const line = text.lastIndexOf('\n', start - 1) + 1;
      const from = before.position?.start.offset ?? 0;
      const above = text.lastIndexOf('\n', from - 1) + 1;
      // The parser reads indented code differently after an empty list item, and
      // reads the line after indented code differently.
      if (text.slice(line, start).trim() || indentedCode(blocks[at], text, line)) continue;
      if (indentedCode(before, text, above)) continue;
      if (!/\n[ \t]*\n$/.test(text.slice(from, line))) continue;
      // The parser drops a byte-order mark where it starts reading.
      if (text[line] === '\uFEFF') continue;
      found.cut = line;
      found.lineEnd = lineEnd;
      return;
    }
  };
}

/** Finds the same place among the rendered blocks, and gives each table the text it was read from. */
function place(found: Found, text: string) {
  return (tree: Node) => {
    // Raw HTML is never shown. Taken out here, so the count matches what is drawn.
    const blocks = (tree.children ?? []).filter((node) => node.type !== 'raw');
    tree.children = blocks;
    if (found.cut)
      found.index = blocks.findIndex((node) => (node.position?.start.offset ?? -1) >= found.cut);
    attachSource(tree, text);
  };
}

function attachSource(node: Node, source: string) {
  if (node.tagName === 'table') node.data = { ...node.data, source };
  for (const child of node.children ?? []) attachSource(child, source);
}

/**
 * Renders a reply as it grows without reading its finished blocks again. What it
 * returns is always what reading the whole reply returns, with the same keys, so
 * nothing on screen is replaced when it has to go back to the start.
 */
export function createStreamedMarkdown(options: Omit<Options, 'children'>) {
  let source = '';
  // The finished blocks, and the line after them that showed they were finished.
  let proof = '';
  let finished: ReactNode[] = [];
  const restart = () => {
    source = '';
    proof = '';
    finished = [];
  };

  return (reply: string): ReactNode => {
    // Markdown ignores exactly one leading byte-order mark when counting
    // positions. Keep every slice in that coordinate system, but give the
    // parser the original reply so a second mark remains part of the text.
    const text = reply.startsWith('\uFEFF') ? reply.slice(1) : reply;
    if (!text.startsWith(proof)) restart();
    const read = (base: number) => {
      const rest = base ? text.slice(base) : text;
      const found: Found = { cut: 0, lineEnd: 0, index: -1 };
      let definitions = false;
      const root = Markdown({
        ...options,
        children: base ? rest : reply,
        remarkPlugins: [
          ...(options.remarkPlugins ?? []),
          () => (tree: Node) => {
            definitions = defines(tree);
            if (!definitions) findCut(found, rest)(tree);
          },
        ],
        rehypePlugins: [...(options.rehypePlugins ?? []), () => place(found, rest)],
      });
      const children = (root.props as { children?: ReactNode }).children;
      const blocks: ReactNode[] = Array.isArray(children)
        ? children
        : children === undefined
          ? []
          : [children];
      return { found, definitions, blocks };
    };
    let result = read(source.length);
    if (result.definitions && source) {
      restart();
      result = read(0);
    }
    const { found } = result;
    const seen = new Map<string, number>();
    const count = (block: ReactNode) => {
      if (!isValidElement(block)) return '';
      const name = String(block.key).replace(/-\d+$/, '');
      const at = seen.get(name) ?? 0;
      seen.set(name, at + 1);
      return `${name}-${at}`;
    };
    for (const block of finished) count(block);
    const blocks = result.blocks.map((block) => {
      const key = count(block);
      return isValidElement(block) && block.key !== key ? cloneElement(block, { key }) : block;
    });
    const all = finished.length ? [...finished, ...blocks] : blocks;
    if (found.cut && found.index > 0) {
      finished = all.slice(0, finished.length + found.index);
      proof = text.slice(0, source.length + found.lineEnd);
      source = text.slice(0, source.length + found.cut);
    }
    return all;
  };
}
