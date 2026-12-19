import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Content hash of every public asset: menu backdrop, character GLBs, city
// textures/HDRI keep stable URLs across deploys, so without a version query
// browsers served the previous deploy's art from cache (max-age=3600).
// Any asset byte change mints a new ?v= and the old cache entry is orphaned.
function assetVersion(): string {
  const hash = createHash('sha256');
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name);
      if (statSync(file).isDirectory()) walk(file);
      else { hash.update(file); hash.update(readFileSync(file)); }
    }
  };
  try { walk('public/assets'); } catch { return 'dev'; }
  return hash.digest('hex').slice(0, 10);
}
const ASSET_VERSION = assetVersion();

export default defineConfig({
  base: process.env.VITE_BASE || './',
  server: { proxy: { '/ws': { target: 'ws://localhost:8787', ws: true } } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1600 },
  define: { __ASSET_VERSION__: JSON.stringify(ASSET_VERSION) },
  plugins: [{
    name: 'veloura-asset-version',
    transformIndexHtml: (html: string) => html.replaceAll('__ASSET_VERSION__', ASSET_VERSION),
  }],
});
