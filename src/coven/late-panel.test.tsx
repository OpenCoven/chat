import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { expect, test, vi } from 'vitest';
import { latePanel } from './late-panel';

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>;

test('draws a panel at once when its code is already loaded', async () => {
  const load = vi.fn(async () => Hello);
  const Panel = latePanel(load);
  await Panel.preload();
  render(<Panel name="Finch" />);
  expect(screen.getByText('Hello Finch')).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
});

test('draws a panel as soon as its code arrives', async () => {
  let arrive: (panel: typeof Hello) => void = () => undefined;
  const Panel = latePanel(
    () =>
      new Promise<typeof Hello>((resolve) => {
        arrive = resolve;
      }),
  );
  render(<Panel name="Finch" />);
  expect(screen.queryByText('Hello Finch')).toBeNull();
  // No timer runs here: a panel held back after loading would still be missing.
  await act(async () => arrive(Hello));
  expect(screen.getByText('Hello Finch')).toBeTruthy();
});

test('preload and Strict Mode mounts share the same pending panel import', async () => {
  let resolve!: (panel: typeof Hello) => void;
  const promise = new Promise<typeof Hello>((done) => {
    resolve = done;
  });
  const load = vi.fn(() => promise);
  const Panel = latePanel(load);
  const request = Panel.preload();
  const first = render(
    <StrictMode>
      <Panel name="Finch" />
    </StrictMode>,
  );
  first.unmount();
  render(<Panel name="Raven" />);
  await act(async () => {
    resolve(Hello);
    await request;
  });
  expect(load).toHaveBeenCalledOnce();
  expect(screen.getByText('Hello Raven')).toBeVisible();
  expect(screen.queryByText('Hello Finch')).toBeNull();
});

test('a failed background preload does not poison the first visible open', async () => {
  const load = vi.fn(async () => Hello).mockRejectedValueOnce(new Error('offline'));
  const Panel = latePanel(load);
  await expect(Panel.preload()).rejects.toThrow('offline');
  render(<Panel name="Robin" />);
  expect(await screen.findByText('Hello Robin')).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
});

test('an incomplete module with no panel export can be retried', async () => {
  // A syntactically valid but empty chunk resolves the import successfully.
  const load = vi.fn(async () => Hello).mockResolvedValueOnce(undefined as unknown as typeof Hello);
  const Panel = latePanel(load);
  const preload = Panel.preload();
  render(<Panel name="Finch" />);
  await act(async () => {
    await expect(preload).rejects.toThrow();
  });
  expect(load).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Hello Finch')).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
});

test('keeps the failure private and retries only on request', async () => {
  const load = vi.fn(async () => Hello).mockRejectedValueOnce(new Error('/private/module.js'));
  const Panel = latePanel(load);
  const view = render(<Panel name="Robin" />);
  const notice = await screen.findByRole('alert');
  expect(notice).not.toHaveTextContent('/private');
  const retry = screen.getByRole('button', { name: 'Try again' });
  expect(retry).toHaveAttribute('type', 'button');
  view.rerender(<Panel name="Sparrow" />);
  // Chat's idle preload can fire after a fast visible failure.
  await Panel.preload();
  expect(load).toHaveBeenCalledOnce();
  fireEvent.click(retry);
  expect(await screen.findByText('Hello Sparrow')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(load).toHaveBeenCalledTimes(2);
});

test('a slow retry shares work, uses current props and leaves the writer’s focus alone', async () => {
  let resolve!: (component: typeof Hello) => void;
  const pending = new Promise<typeof Hello>((done) => {
    resolve = done;
  });
  const load = vi.fn(() => pending).mockRejectedValueOnce(new Error('offline'));
  const Panel = latePanel(load);
  const show = (name: string) => (
    <StrictMode>
      <textarea aria-label="Draft" />
      <Panel name={name} />
    </StrictMode>
  );
  const view = render(show('Robin'));
  const retry = await screen.findByRole('button', { name: 'Try again' });
  vi.useFakeTimers();
  try {
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    const preload = Panel.preload();
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Loading panel…')).toBeNull();
    act(() => vi.advanceTimersByTime(300));
    expect(screen.getByRole('status')).toHaveTextContent('Loading panel…');
    const draft = screen.getByRole('textbox');
    draft.focus();
    // jsdom queues selectionchange at zero delay on focus.
    act(() => vi.advanceTimersByTime(0));
    view.rerender(show('Wren'));
    await act(async () => {
      resolve(Hello);
      await preload;
    });
    expect(screen.queryByText('Hello Robin')).toBeNull();
    expect(screen.getByText('Hello Wren')).toBeVisible();
    expect(screen.queryByRole('status')).toBeNull();
    expect(draft).toHaveFocus();
    expect(vi.getTimerCount()).toBe(0);
    view.unmount();
    render(<Panel name="Finch" />);
    expect(screen.getByText('Hello Finch')).toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test('closing a retry withdraws its error and leaves another panel untouched', async () => {
  let reject!: (error: Error) => void;
  const pending = new Promise<typeof Hello>((_, fail) => {
    reject = fail;
  });
  const load = vi.fn(() => pending).mockRejectedValueOnce(new Error('offline'));
  const First = latePanel(load);
  const Second = latePanel(async () => Hello);
  const view = render(<First name="Robin" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(load).toHaveBeenCalledTimes(2);
  view.rerender(<Second name="Wren" />);
  expect(await screen.findByText('Hello Wren')).toBeVisible();
  await act(async () => reject(new Error('stale')));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Hello Wren')).toBeVisible();
});

test('only announces a wait when the module is slow and clears the timer on unmount', async () => {
  vi.useFakeTimers();
  try {
    let arrive!: (panel: typeof Hello) => void;
    const Panel = latePanel(
      () =>
        new Promise<typeof Hello>((done) => {
          arrive = done;
        }),
    );
    const first = render(<Panel name="Finch" />);
    expect(screen.queryByText('Loading panel…')).toBeNull();
    act(() => vi.advanceTimersByTime(300));
    expect(screen.getByRole('status')).toHaveTextContent('Loading panel…');
    first.unmount();
    render(<Panel name="Raven" />);
    await act(async () => arrive(Hello));
    expect(screen.getByText('Hello Raven')).toBeVisible();
    expect(screen.queryByText('Loading panel…')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('a hidden inspector withdraws a pending mount and reuses the result on reopen', async () => {
  let resolve!: (component: typeof Hello) => void;
  const load = vi.fn(
    () =>
      new Promise<typeof Hello>((done) => {
        resolve = done;
      }),
  );
  const Panel = latePanel(load);
  const view = render(<Panel name="Robin" panelOpen />);
  expect(load).toHaveBeenCalledOnce();
  view.rerender(<Panel name="Robin" panelOpen={false} />);
  await act(async () => resolve(Hello));
  expect(screen.queryByText('Hello Robin')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(<Panel name="Wren" panelOpen />);
  expect(await screen.findByText('Hello Wren')).toBeVisible();
  view.rerender(<Panel key="other" name="Finch" panelOpen={false} />);
  expect(screen.queryByText('Hello Finch')).toBeNull();
  view.rerender(<Panel key="other" name="Finch" panelOpen />);
  expect(await screen.findByText('Hello Finch')).toBeVisible();
  expect(load).toHaveBeenCalledOnce();
});

test('a failed keyboard retry restores focus and exhausts only the finite attempts', async () => {
  const load = vi.fn(async (_attempt: number): Promise<typeof Hello> => {
    throw Error('private-path');
  });
  const Panel = latePanel(load);
  const show = () => (
    <section className="fr-inspector-panel" aria-label="Recall" tabIndex={-1}>
      <Panel name="Robin" />
    </section>
  );
  const view = render(show());
  const region = screen.getByRole('region', { name: 'Recall' });
  const retry = () => screen.findByRole('button', { name: 'Try again' });
  const first = await retry();
  first.focus();
  fireEvent.click(first);
  expect(region).toHaveFocus();
  expect(await retry()).toHaveFocus();
  fireEvent.click(await retry());
  expect(await retry()).toHaveFocus();
  fireEvent.click(await retry());
  const notice = await screen.findByRole('alert');
  expect(notice).toHaveTextContent(/copy unsent drafts/i);
  expect(notice).not.toHaveTextContent('private-path');
  expect(screen.queryByRole('button')).toBeNull();
  expect(region).toHaveFocus();
  view.unmount();
  render(show());
  expect(await screen.findByRole('alert')).toHaveTextContent(/copy unsent drafts/i);
  expect(load.mock.calls).toEqual([[0], [1], [2], [3]]);
});
