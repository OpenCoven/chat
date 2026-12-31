import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_TITLE, setWindowTitle, windowTitle } from './window-title';

const setTitle = vi.hoisted(() => vi.fn());
const describeWindow = vi.hoisted(() => ({ missing: false }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => {
    if (describeWindow.missing) throw new TypeError('metadata is undefined');
    return { setTitle };
  },
}));

describe('windowTitle', () => {
  it('names the familiar, and counts runs that ended elsewhere', () => {
    expect(windowTitle(undefined, 0)).toBe(APP_TITLE);
    expect(windowTitle('Astra', 0)).toBe('Astra — Coven Chat');
    expect(windowTitle('Astra', 2)).toBe('(2) Astra — Coven Chat');
    expect(windowTitle(undefined, 1)).toBe('(1) Coven Chat');
  });
});

describe('setWindowTitle', () => {
  afterEach(() => {
    setTitle.mockReset();
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  });

  it('sets only the document title outside the desktop host', () => {
    setWindowTitle('Astra — Coven Chat');
    expect(document.title).toBe('Astra — Coven Chat');
    expect(setTitle).not.toHaveBeenCalled();
  });

  it('sets the native title too inside the host, and logs a refusal', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setTitle.mockRejectedValueOnce(new Error('not allowed'));
    setWindowTitle('Bram — Coven Chat');
    expect(setTitle).toHaveBeenCalledWith('Bram — Coven Chat');
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    error.mockRestore();
  });

  it.each([true, false])(
    'applies only the latest queued title after a pending write (failure %s)',
    async (fail) => {
      Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<void>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      const pending = { resolve, reject, promise };
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        setTitle.mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
        setWindowTitle('First');
        setWindowTitle('Transient');
        setWindowTitle('Latest');
        expect(document.title).toBe('Latest');
        expect(setTitle).toHaveBeenCalledOnce();
        if (fail) pending.reject(new Error('Unavailable'));
        else pending.resolve();
        await vi.waitFor(() => expect(setTitle).toHaveBeenLastCalledWith('Latest'));
        expect(setTitle).toHaveBeenCalledTimes(2);
        expect(log).toHaveBeenCalledTimes(fail ? 1 : 0);
      } finally {
        pending.resolve();
        log.mockRestore();
      }
    },
  );

  it('never throws when the host has not described the window', () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    describeWindow.missing = true;
    try {
      expect(() => setWindowTitle('Cass — Coven Chat')).not.toThrow();
      expect(document.title).toBe('Cass — Coven Chat');
      expect(error).toHaveBeenCalled();
    } finally {
      describeWindow.missing = false;
      error.mockRestore();
    }
  });
});

it('keeps the count and app title readable with blank or multiline display names', () => {
  expect(windowTitle('  \t ', 2)).toBe('(2) Coven Chat');
  expect(windowTitle('  Nova\r\n(work)\u2028α ', 0)).toBe('Nova (work) α — Coven Chat');
});
