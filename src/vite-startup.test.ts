// @vitest-environment node
import { resolve } from 'node:path';
import { resolveConfig } from 'vite';
import { afterEach, expect, it, vi } from 'vitest';

const configFile = resolve(import.meta.dirname, '..', 'vite.config.ts');

afterEach(() => vi.unstubAllEnvs());

it('builds and previews independently of the desktop dev port', async () => {
  vi.stubEnv('OPENCOVEN_CHAT_DEV_PORT', 'oops');
  await expect(resolveConfig({ configFile }, 'build')).resolves.toMatchObject({ command: 'build' });
  const preview = await resolveConfig({ configFile }, 'serve', 'production', 'production', true);
  expect(preview.preview).toMatchObject({ host: '127.0.0.1', port: 4174, strictPort: true });
  await expect(resolveConfig({ configFile }, 'serve')).rejects.toThrow('OPENCOVEN_CHAT_DEV_PORT');
});

it('respects a valid development port and binds strictly to loopback', async () => {
  vi.stubEnv('OPENCOVEN_CHAT_DEV_PORT', '4418');
  const dev = await resolveConfig({ configFile }, 'serve');
  expect(dev.server).toMatchObject({ host: '127.0.0.1', port: 4418, strictPort: true });
});
