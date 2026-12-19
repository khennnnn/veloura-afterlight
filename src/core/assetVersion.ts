// Cache-bust version for stable-URL public assets (menu backdrop, character
// GLBs, city textures/HDRI). Vite injects a content hash of public/assets
// at build time (see vite.config.ts); any asset change = new ?v= URL, so a
// returning player's hour-long HTTP cache can never pin the old menu art.
declare const __ASSET_VERSION__: string | undefined;
export const ASSET_VERSION: string =
  typeof __ASSET_VERSION__ === 'string' && __ASSET_VERSION__ ? __ASSET_VERSION__ : 'dev';
export const assetUrl = (path: string) => `${path}?v=${ASSET_VERSION}`;
