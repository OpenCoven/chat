import { act, render, screen } from '@testing-library/react';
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
