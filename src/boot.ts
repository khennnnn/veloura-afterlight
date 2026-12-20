// Menu boot entry (round6 perf35 code-split; round7 eval slicing).
//
// index.html loads ONLY this module (+ style.css) up front: the static
// menu in index.html paints and accepts input (name field, early-click
// queue) without first downloading/parsing the ~1.84MB raw Game+UI+three
// graph. The full app is fetched in the background right after the
// menu's first paint — or instantly on menu intent (hover/focus/
// pointer/key), whichever comes first — so the preload-behind-menu /
// no-loading-screen entry flow is unchanged.
//
// Round7: the lazy graph used to evaluate as ONE main-thread longtask
// (measured 2.8s at 4x CPU throttle / SwiftShader: three vendor eval +
// Game/content module eval + `new Game()` + the whole UI wiring in
// main.ts, no paint or input in between). The stages below evaluate in
// separate tasks with a macrotask yield between each, and main.ts
// yields between its own wiring sections, so the menu stays responsive
// (paint, typing, the early-click feedback) while the app loads:
//   1. three vendor chunk   (shared, immutable-cached)
//   2. Game graph chunk     (Game + world/entities/content modules;
//      main.ts statically imports it, so Rollup emits it as a shared
//      chunk that stage 3 reuses already-evaluated)
//   3. main.ts UI chunk     (constructs Game, wires UI in slices)
// Total work is identical; only the task boundaries move. Entry,
// intro and save semantics are untouched: __velouraReady + the
// pending-click replay at the end of main.ts still gate entry.
import './style.css';

let started = false;

// Macrotask yield: lets the browser paint / handle input between eval
// stages. MessageChannel avoids the 4ms nested-setTimeout clamp and
// still fires in hidden tabs (invite link opened in background), where
// rAF/scheduler continuations could stall the preload.
const yieldMain = (): Promise<void> => new Promise(resolve => {
  if (typeof MessageChannel !== 'undefined') {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  } else setTimeout(resolve, 0);
});

async function loadStages(): Promise<void> {
  await import('three');
  performance.mark('veloura:three-loaded');
  await yieldMain();
  await import('./game/Game');
  performance.mark('veloura:game-graph-loaded');
  await yieldMain();
  await import('./main');
  performance.mark('veloura:game-chunk-loaded');
}

// Round9: staged import() serialized the chunk DOWNLOADS too (three
// fetched, then Game, then main — network idle during every eval
// stage; measured starts 2.0s/9.2s/18.2s on slow-4G+throttle4).
// modulepreload fetches+compiles without evaluating, so all three
// chunks transfer in parallel while evaluation stays staged below.
// URLs are published by the vite.config boot plugin (hashed names);
// absent in dev, where the staged imports fetch from the dev server.
function prefetchChunks(): void {
  const urls = (window as any).__velouraChunkUrls as string[] | undefined;
  if (!urls?.length) return;
  for (const url of urls) {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    // Low priority: three (stage 1) keeps the bandwidth first so its
    // eval starts ASAP; Game/main fill the eval/RTT gaps behind it
    // instead of competing with it byte-for-byte.
    (link as any).fetchPriority = 'low';
    link.href = new URL(url, document.baseURI).href;
    document.head.appendChild(link);
  }
}

// Round9: the backdrop drift animates a 105%-viewport layer forever
// (will-change:transform), competing with chunk eval + world preload
// on the weak iGPUs this menu targets. Pause it while the app loads;
// on clearly weak devices (few cores / little RAM) drop it entirely —
// the still is the approved thumbnail, motion is decoration.
function calmBackdrop(): void {
  const art = document.querySelector<HTMLElement>('.menu-backdrop-art');
  if (!art) return;
  const weak = (navigator.hardwareConcurrency || 8) <= 4
    || ((navigator as any).deviceMemory || 8) <= 4;
  if (weak) { art.style.animation = 'none'; art.style.willChange = 'auto'; return; }
  art.style.animationPlayState = 'paused';
  const iv = setInterval(() => {
    if ((window as any).__velouraReady || art.offsetParent === null) {
      art.style.animationPlayState = '';
      clearInterval(iv);
    }
  }, 500);
}

function loadApp(): void {
  if (started) return;
  started = true;
  performance.mark('veloura:game-chunk-start');
  prefetchChunks();
  calmBackdrop();
  loadStages().catch(async (err) => {
    // One retry for a transient network blip; already-evaluated stages
    // resolve from the module cache instantly, so the retry only
    // re-fetches the stage that failed. A stale-chunk 404 after a
    // deploy will fail again and fall through to the index.html
    // watchdog, whose reload fetches a fresh index/chunk pair.
    console.warn('[veloura] game chunk load failed, retrying once', err);
    await new Promise(r => setTimeout(r, 500));
    try {
      await loadStages();
    } catch (err2) {
      console.error('[veloura] game chunk load failed', err2);
      (window as any).__velouraLoadWatchdog?.();
    }
  });
}

// Intent beats the paint schedule: hovering/focusing/pressing a menu
// control (or typing the name/room code) starts the chunk immediately,
// before the click lands, so entry never waits on the lazy schedule.
// Capture phase + passive: never interferes with the early-click queue
// in index.html, which still records and replays the actual click.
for (const type of ['pointerover', 'pointerdown', 'focusin', 'keydown'] as const)
  document.addEventListener(type, loadApp, { capture: true, passive: true, once: true });

// Background schedule: after the menu has had a chance to paint (double
// rAF), not on a long idle delay — delaying the world preload would
// trade menu smoothness for a slower entry. Hidden tabs never fire rAF
// (invite link opened in background), so a timer races it and hidden
// documents start at once; the world is then ready when first shown.
// Round9 exception: Save-Data / 2G visitors get menu-only until intent
// (the ~500KB-brotli chunk graph + world preload is pure waste if they
// never enter); any hover/focus/key/click above still loads instantly,
// and the early-click queue + intro cover the wait as before.
const conn = (navigator as any).connection;
const metered = !!conn && (conn.saveData
  || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g');
if (metered) { /* intent-only preload */ }
else if (document.hidden) loadApp();
else {
  requestAnimationFrame(() => requestAnimationFrame(loadApp));
  setTimeout(loadApp, 350);
}
performance.mark('veloura:boot');
