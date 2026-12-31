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
