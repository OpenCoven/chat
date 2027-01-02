import react from '@vitejs/plugin-react';
import { defineConfig, normalizePath } from 'vite';
import { devPort } from './scripts/dev-port.mjs';

// Vitest shares the transforms without starting the desktop dev server.
export const sharedConfig = defineConfig({
  root: import.meta.dirname,
  plugins: [
    react(),
    {
      // Refer to the very same hashed chunks as the literal imports. A
      // source ?url would copy uncompiled TSX, and separate retry entry
      // points would duplicate panel code in every installer.
      name: 'inspector-panel-urls',
      apply: 'build',
      enforce: 'pre',
      load(id) {
        if (!normalizePath(id).endsWith('/src/coven/panel-urls.ts')) return;
        const panel = (name: string) => {
          const ref = this.emitFile({
            type: 'chunk',
            id: id.replace('panel-urls.ts', `${name}.tsx`),
          });
          return `import.meta.ROLLUP_FILE_URL_${ref}`;
        };
        return `export const recall = ${panel('recall')};
        export const missions = ${panel('mission-panel')};
        export const handoffs = ${panel('handoff-panel')};`;
      },
    },
  ],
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
