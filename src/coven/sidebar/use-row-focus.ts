import type { KeyboardEvent, RefObject } from 'react';

/** Where a key moves focus in a list of `count` rows, or nothing if it isn't a list key. */
export function rowAfter(key: string, from: number, count: number): number | undefined {
  if (!count) return undefined;
  if (key === 'ArrowDown') return Math.min(from + 1, count - 1);
  if (key === 'ArrowUp') return Math.max(from - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return undefined;
}

/** The familiar a step lands on: past either end it stops, and with none chosen it starts at one. */
export function stepFrom(at: number, direction: -1 | 1, count: number): number {
  return at < 0 ? (direction > 0 ? 0 : count - 1) : at + direction;
}

/** A key held with another belongs to the field, the system or a screen reader. */
export const isModified = (event: KeyboardEvent) =>
  event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;

/** Arrow keys, Home and End move between the rows, each of which stays a Tab stop. */
export function useRowFocus(list: RefObject<HTMLElement | null>) {
  const rows = () =>
    Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button.coven-agent-row') ?? []);
  return {
    focusFirst: () => rows()[0]?.focus(),
    moveRowFocus(event: KeyboardEvent, from: number) {
      if (isModified(event)) return;
      const buttons = rows();
      const next = rowAfter(event.key, from, buttons.length);
      if (next === undefined) return;
      event.preventDefault();
      buttons[next]?.focus();
    },
  };
}
