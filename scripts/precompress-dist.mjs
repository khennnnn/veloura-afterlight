// Build-time precompression for dist/: brotli q10 + gzip-9 siblings
// (<file>.br / <file>.gz) for every compressible asset >= 1KiB.
//
// The origin server used to brotli-6 each file at first request (cached
// after): q10 is ~5-9% smaller on the JS bundle / GLBs / HDRI (measured
// minh.glb 1208->1148KiB, index.js 355->324KiB, HDRI 537->479KiB) but
// costs seconds per file — fine at build time, never on a player's first
// load after a Render spin-down. Server prefers the sibling when it is
// at least as new as the source file, else falls back to runtime q6.
// q11 gains only ~0.5% over q10 at ~3x the build CPU, so q10 it is.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { brotliCompress, gzip, constants } from 'node:zlib';
import { promisify } from 'node:util';

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.md', '.glb', '.hdr']);
const dist = join(process.cwd(), 'dist');

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) walk(file);
    else if (COMPRESSIBLE.has(extname(file)) && statSync(file).size >= 1024) files.push(file);
  }
})(dist);

let rawTotal = 0, brTotal = 0;
await Promise.all(files.map(async (file) => {
  const raw = readFileSync(file);
  const [br, gz] = await Promise.all([
    brotliAsync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 10 } }),
    gzipAsync(raw, { level: 9 }),
  ]);
  // Only ship a sibling that actually beats identity; the server also
  // re-checks size + mtime before serving it.
  if (br.length < raw.length) { writeFileSync(file + '.br', br); brTotal += br.length; }
  else brTotal += raw.length;
  if (gz.length < raw.length) writeFileSync(file + '.gz', gz);
  rawTotal += raw.length;
}));
console.log(`precompress: ${files.length} files, ${Math.round(rawTotal / 1024)}KiB raw -> ${Math.round(brTotal / 1024)}KiB brotli-q10`);
