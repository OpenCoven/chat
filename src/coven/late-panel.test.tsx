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

test('keeps failed imports local, retries explicitly and renders the latest props', async () => {
  const load = vi.fn(async () => Hello).mockRejectedValueOnce(new Error('/private/module.js'));
  const Panel = latePanel(load);
  const view = render(<Panel name="Robin" />);
  expect(await screen.findByRole('alert')).not.toHaveTextContent('/private');
  view.rerender(<Panel name="Sparrow" />);
  expect(load).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Hello Sparrow')).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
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
