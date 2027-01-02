// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe.each([
  ['COVEN_E2E_PORT', 4174, () => import('../playwright.config')],
  ['COVEN_REVIEW_PORT', 4187, () => import('../e2e/design-review/playwright.config')],
] as const)('%s preview', (name, defaultPort, load) => {
  it.each(['0', 'bad', '65536', '44.5', '0x1234'])('explains unusable override %s', async (raw) => {
    vi.stubEnv(name, raw);
    await expect(load()).rejects.toThrow(new RegExp(`${name}.*1.*65535.*${defaultPort}`));
  });

  it.each(['  ', ' 04421 ', '65535'])(
    'uses one port for the build and the browser with %j',
    async (raw) => {
      vi.stubEnv(name, raw);
      const config = (await load()).default;
      const port = raw.trim() ? Number(raw) : defaultPort;
      const url = `http://127.0.0.1:${port}`;
      expect(config.use?.baseURL).toBe(url);
      expect(config.webServer).toMatchObject({
        url,
        command: expect.stringContaining(`--host 127.0.0.1 --port ${port} --strictPort`),
        reuseExistingServer: false,
      });
    },
  );

  it('warns about WebKit on 4190 but keeps the port usable for Chromium', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv(name, '4190');
    const config = (await load()).default;
    expect(config.use?.baseURL).toBe('http://127.0.0.1:4190');
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`${name}.*4190.*WebKit.*${defaultPort}`)),
    );
  });
});
