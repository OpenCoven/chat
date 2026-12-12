// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

const rows = '../scripts/packaged-acceptance/rows.mjs';
const { waitForTableLayout } = await import(rows);

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function shell() {
  vi.useFakeTimers();
  document.body.innerHTML = `
    <div class="coven-chat" data-tier="wide" data-sidebar="closed" data-inspector="open">
      <main class="fr-thread"></main>
      <aside class="fr-inspector"><div class="coven-inspector-resizer"></div></aside>
    </div>`;
  const root = document.querySelector<HTMLElement>('.coven-chat');
  if (!root) throw new Error('Missing test shell');
  return root;
}

// Evaluate the real packaged probe in a document whose bounds stay unchanged.
// Both Linux failures saw five equal samples while the wide inspector was open.
const session = { execute: async (script: string) => new Function(script)() };

test('starts counting stable samples only after the compact rails have folded', async () => {
  const root = shell();
  const ready = vi.fn();
  const waiting = waitForTableLayout(session).then(ready);
  await vi.advanceTimersByTimeAsync(1_400);
  expect(ready).not.toHaveBeenCalled();

  root.dataset.tier = 'compact';
  await vi.advanceTimersByTimeAsync(1_200);
  expect(ready).not.toHaveBeenCalled();

  root.dataset.inspector = 'closed';
  root.querySelector('.coven-inspector-resizer')?.remove();
  await vi.advanceTimersByTimeAsync(800);
  expect(ready).not.toHaveBeenCalled();
  root.dataset.sidebar = 'open';
  await vi.advanceTimersByTimeAsync(1_200);
  expect(ready).not.toHaveBeenCalled();
  root.dataset.sidebar = 'closed';
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ready).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  await waiting;
  expect(ready).toHaveBeenCalledOnce();
});

test('keeps the ten-second deadline if the compact view never arrives', async () => {
  shell();
  const failure = expect(waitForTableLayout(session)).rejects.toThrow('480x520');
  await vi.advanceTimersByTimeAsync(10_000);
  await failure;
});
