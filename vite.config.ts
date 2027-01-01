import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { devPort } from './scripts/dev-port.mjs';

// Vitest shares the transforms without starting the desktop dev server.
export const sharedConfig = defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  preview: {
    host: '127.0.0.1',
    port: 4174,
    strictPort: true,
  },
});

export default defineConfig(({ command, isPreview }) => {
  if (command !== 'serve' || isPreview) return sharedConfig;
  return {
    ...sharedConfig,
    server: {
      host: '127.0.0.1',
      port: devPort(),
      strictPort: true,
    },
  };
});
