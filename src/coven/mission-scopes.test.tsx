import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MissionScopes } from './mission-scopes';

const empty = { path: '', entries: [], more: false };
function setup(readable = vi.fn().mockResolvedValue(empty)) {
  const props = {
    familiarId: 'a',
    name: 'Astra',
    project: 'work',
    scopes: [],
    onChange: vi.fn(),
    missions: { readable },
  };
  const view = render(<MissionScopes {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Choose files and folders' }));
  return { props, view };
}

it('keeps manual entry reachable after a rejection with no message', async () => {
  setup(vi.fn().mockRejectedValue(new Error('   ')));
  expect(await screen.findByText('Could not list this folder.')).toBeInTheDocument();
  expect(screen.getByLabelText('Path inside the project')).toBeEnabled();
});

it('retries a failed nested folder in place without adding any paths', async () => {
  const readable = vi
    .fn()
    .mockResolvedValueOnce({
      ...empty,
      entries: [{ path: 'docs', name: 'docs', folder: true, selectable: false }],
    })
    .mockRejectedValueOnce(new Error('Busy'))
    .mockResolvedValueOnce({ ...empty, path: 'docs' });
  const { props } = setup(readable);
  fireEvent.click(await screen.findByRole('button', { name: 'Open docs' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry listing' }));
  expect(await screen.findByText('Nothing here can be added.')).toBeInTheDocument();
  expect(readable).toHaveBeenLastCalledWith('a', 'work', 'docs');
  expect(readable).toHaveBeenCalledTimes(3);
  expect(props.onChange).not.toHaveBeenCalled();
  expect(screen.getByRole('group', { name: 'Files in docs' })).toHaveFocus();
});

it('explains duplicate manual paths without clearing them or widening access', async () => {
  const { props, view } = setup(vi.fn().mockResolvedValue({ ...empty, more: true }));
  view.rerender(<MissionScopes {...props} scopes={[{ path: 'notes', recursive: false }]} />);
  const input = await screen.findByLabelText('Path inside the project');
  fireEvent.change(input, { target: { value: ' notes ' } });
  expect(screen.getByText('This path is already selected.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Add folder' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add file' })).toBeDisabled();
  expect(input).toHaveValue(' notes ');
  expect(props.onChange).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'notes2' } });
  expect(screen.getByRole('button', { name: 'Add file' })).toBeEnabled();
});

it('keeps removal near the next selected path and respects subsequent focus changes', async () => {
  const { view, props } = setup();
  await screen.findByText('Nothing here can be added.');
  const one = { path: 'one', recursive: false };
  const two = { path: 'two', recursive: false };
  view.rerender(<MissionScopes {...props} scopes={[one, two]} />);
  const first = screen.getByRole('button', { name: 'Remove one' });
  first.focus();
  fireEvent.click(first);
  view.rerender(<MissionScopes {...props} scopes={[two]} />);
  await new Promise(requestAnimationFrame);
  const second = screen.getByRole('button', { name: 'Remove two' });
  expect(second).toHaveFocus();
  fireEvent.click(second);
  view.rerender(
    <>
      <MissionScopes {...props} />
      <button type="button">Elsewhere</button>
    </>,
  );
  const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
  elsewhere.focus();
  await new Promise(requestAnimationFrame);
  expect(elsewhere).toHaveFocus();
});
