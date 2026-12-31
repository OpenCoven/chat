import { fireEvent, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useSearchShortcut, useTypeToCompose, useWindowEscape } from './rail-shortcuts';

function keyboard() {
  const compose = vi.fn(() => true);
  const onEscape = vi.fn();
  const search = vi.fn();
  renderHook(() => {
    useSearchShortcut(search);
    useTypeToCompose(compose);
    useWindowEscape(true, onEscape);
  });
  return { compose, onEscape, search };
}

it.each([{ isComposing: true }, { keyCode: 229 }])(
  'leaves composition events to the IME %j',
  (ime) => {
    const { compose, onEscape, search } = keyboard();
    for (const key of [{ key: 'a' }, { key: 'Escape' }, { key: 'k', ctrlKey: true }]) {
      expect(fireEvent.keyDown(window, { ...key, ...ime })).toBe(true);
    }
    expect(compose).not.toHaveBeenCalled();
    expect(onEscape).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(search).toHaveBeenCalledOnce();
    expect(onEscape).toHaveBeenCalledOnce();
  },
);
