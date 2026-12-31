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

it('accepts a single printable code point, leaving controls and named keys alone', () => {
  const { compose } = keyboard();
  for (const key of ['ArrowRight', 'Dead', ' ', '\t', '\u0000', '\ud83d', '\u200d']) {
    expect(fireEvent.keyDown(window, { key })).toBe(true);
  }
  expect(fireEvent.keyDown(window, { key: '𐐀' })).toBe(false);
  expect(compose).toHaveBeenCalledExactlyOnceWith('𐐀');
});

it('keeps an open modal in control if its focused action disappears', () => {
  const { compose } = keyboard();
  const modal = document.createElement('dialog');
  modal.open = true;
  document.body.appendChild(modal);
  try {
    expect(fireEvent.keyDown(window, { key: 'x' })).toBe(true);
    expect(compose).not.toHaveBeenCalled();
  } finally {
    modal.remove();
  }
  expect(fireEvent.keyDown(window, { key: 'y' })).toBe(false);
  expect(compose).toHaveBeenCalledExactlyOnceWith('y');
});
