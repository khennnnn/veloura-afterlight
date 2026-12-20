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
  build: {
    target: 'es2022', chunkSizeWarningLimit: 1600,
    rollupOptions: { output: { manualChunks(id: string) {
      // Three.js core + always-used addons in a stable vendor chunk: its
      // content hash survives game-only deploys, so returning players keep
      // it in the immutable cache and only re-download the game chunk.
      // Lazily imported addons (post chain, GLTF/RGBE loaders, meshopt,
      // SkeletonUtils) stay OUT of the vendor chunk — folding them in
      // would force their parse at menu boot and defeat the lazy imports.
      if (!id.includes('node_modules/three/')) return undefined;
      if (/postprocessing|loaders\/|meshopt_decoder|SkeletonUtils/.test(id)) return undefined;
      return 'three';
    } } },
  },
  define: { __ASSET_VERSION__: JSON.stringify(ASSET_VERSION) },
  plugins: [{
    name: 'veloura-asset-version',
    transformIndexHtml: (html: string) => html.replaceAll('__ASSET_VERSION__', ASSET_VERSION),
  }, {
    // Round9 boot/entry: (1) the full stylesheet (62KB raw) was a
    // render-blocking <link> even though index.html already inlines the
    // critical menu CSS — first paint waited on it for refinements the
    // inline block already covers. Load it async (preload + onload
    // swap, noscript fallback); it still arrives in parallel with the
    // backdrop, long before the Game chunk evaluates. (2) Publish the
    // lazy chunk URLs so boot.ts can modulepreload Game+main while
    // three downloads/evaluates: staged import() alone serialized the
    // three downloads (network idle during each eval stage). Eval
    // stays staged in boot.ts; modulepreload only fetches/compiles.
    name: 'veloura-boot-entry',
    enforce: 'post' as const,
    transformIndexHtml: {
      order: 'post' as const,
      handler(html: string, ctx: { bundle?: Record<string, any> }) {
        let out = html.replace(
          /<link rel="stylesheet" crossorigin href="([^"]+)">/,
          '<link rel="preload" as="style" crossorigin href="$1" onload="this.onload=null;this.rel=\'stylesheet\'">' +
          '<noscript><link rel="stylesheet" crossorigin href="$1"></noscript>',
        );
        if (ctx.bundle) {
          const chunks = Object.values(ctx.bundle).filter((c: any) => c.type === 'chunk');
          const lazy = chunks
            .filter((c: any) => ['three', 'Game', 'main'].includes(c.name)
              || /\/src\/game\/Game\.ts$/.test(c.facadeModuleId || '')
              || /\/src\/main\.ts$/.test(c.facadeModuleId || ''))
            .map((c: any) => c.fileName);
          if (lazy.length)
            out = out.replace('</head>',
              `<script>window.__velouraChunkUrls=${JSON.stringify(lazy)}</script></head>`);
        }
        return out;
      },
    },
  }],
});
