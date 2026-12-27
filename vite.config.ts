import fs from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';

const target = process.env.BROWSER_TARGET === 'firefox' ? 'firefox' : 'chrome';

/** Copies manifest.<target>.json on every build/watch cycle so `npm run dev` never wipes it. */
function copyManifestPlugin(browserTarget: 'chrome' | 'firefox'): Plugin {
  return {
    name: 'rd-copy-manifest',
    writeBundle() {
      const src = resolve(__dirname, `manifest.${browserTarget}.json`);
      const outDir = resolve(__dirname, `dist/${browserTarget}`);
      const dest = resolve(outDir, 'manifest.json');
      if (fs.existsSync(src) && fs.existsSync(outDir)) {
        fs.copyFileSync(src, dest);
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [preact(), copyManifestPlugin(target)],
  build: {
    outDir: `dist/${target}`,
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, 'sidepanel.html'),
        devtools: resolve(__dirname, 'devtools.html'),
        devtoolsPanel: resolve(__dirname, 'devtools-panel.html'),
        background: resolve(__dirname, 'src/background/background.ts'),
      },
      output: {
        entryFileNames: (chunkInfo) =>
          chunkInfo.name === 'background'
            ? 'background.js'
            : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
