import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { resolveBuildHubUrl } from './src/hub-config.js';

// Bake the resolved hub URL into the renderer bundle (see src/hub-config.ts).
// Keep in sync with scripts/build-electron.ts.
const buildHubUrl = resolveBuildHubUrl(process.env);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  define: {
    __NESTY_BUILD_HUB_URL__: JSON.stringify(buildHubUrl),
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
  },
});
