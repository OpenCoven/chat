import { afterEach, expect, it, vi } from 'vitest';
import RFB, { type RawChannel } from '../vendor/novnc/core/rfb.js';
import { forgetCapture, releaseCapture, setCapture } from '../vendor/novnc/core/util/events.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([false, true])(
  'releases the suspended resize on disconnect (previous paint: %s)',
  (paint) => {
    vi.useFakeTimers();
    vi.stubGlobal('isSecureContext', true);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    let resize!: () => void;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    // Frame identifiers may include zero. Keep paint suspended across repeated
    // size notifications, as WebKit can do with an obscured desktop window.
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
      frames.set(id, fn);
      return id++;
    });
    vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
    const socket: RawChannel = {
      binaryType: 'arraybuffer',
      protocol: '',
      readyState: 0,
      onopen: null,
      onclose: null,
      onmessage: null,
      onerror: null,
      send() {},
      close() {},
    };
    const target = document.createElement('div');
    const client = new RFB(target, socket);
    resize();
    resize();
    if (paint) {
      const draw = frames.get(0);
      frames.delete(0);
      draw?.(16);
      // Change the observed viewport after the first frame saved its size.
      Object.defineProperty(target.firstElementChild, 'clientWidth', { value: 320 });
      resize();
      resize();
    }
    const queued = [...frames.keys()];
    client.disconnect();
    expect(target.querySelector('canvas')).toBeNull();
    expect(frames.size).toBe(0);
    expect(queued).toEqual([paint ? 1 : 0]);
  },
);

it('forgets queued mouse targets at disconnect without dropping a newer capture', () => {
  const first = document.createElement('canvas'),
    second = document.createElement('canvas');
  const received = vi.fn();
  first.addEventListener('contextmenu', received);
  second.addEventListener('contextmenu', received);
  setCapture(first);
  const proxy = document.getElementById('noVNC_mouse_capture_elem');
  const queued = () => proxy?.dispatchEvent(new MouseEvent('contextmenu'));
  try {
    releaseCapture();
    queued();
    expect(received).toHaveBeenCalledTimes(1);
    forgetCapture(first);
    queued();
    expect(received).toHaveBeenCalledTimes(1);
    setCapture(second);
    forgetCapture(first);
    queued();
    expect(received).toHaveBeenCalledTimes(2);
    forgetCapture(second);
    queued();
    expect(received).toHaveBeenCalledTimes(2);
    expect(proxy?.style.display).toBe('none');
  } finally {
    forgetCapture(first);
    forgetCapture(second);
    proxy?.remove();
  }
});
