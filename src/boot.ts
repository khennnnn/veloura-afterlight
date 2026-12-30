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
    ch.port1.onmessage = () => {
      ch.port1.close(); ch.port2.close(); resolve();
    };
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
  // Bounded: if the app never becomes ready (fatal overlay over a
  // still-visible menu) this poll used to run every 500ms for the
  // life of the tab. 60s is past the 25s load watchdog either way.
  let checks = 0;
  const iv = setInterval(() => {
    if ((window as any).__velouraReady || art.offsetParent === null || ++checks > 120) {
      art.style.animationPlayState = '';
      clearInterval(iv);
    }
  }, 500);
}

// Mobile gate, boot side (keep in sync with isMobileDevice in main.ts):
// entry is gated to a polite PC notice there, so background-preloading
// the chunk graph + world build on a phone was pure waste — data,
// battery, heat, and an OOM/WebGL crash could kill the tab before the
// notice ever showed (verified: iPhone emulation, no interaction,
// game constructed + world 40% built in 6s). Mobile is intent-only
// like Save-Data below, and an entry tap before main.ts is ready gets
// the notice instantly from here instead of after the full load;
// once ready, main.ts's own gate owns entry exactly as before.
function isMobileDevice(): boolean {
  const ua = navigator.userAgent || '';
  if ((navigator as any).userAgentData?.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Windows Phone|webOS|BlackBerry|Opera Mini|IEMobile|Mobile/i.test(ua)) return true;
  if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return true;
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches;
  const noHover = typeof matchMedia === 'function' && matchMedia('(hover:none)').matches;
  const small = Math.min(screen.width || 9999, screen.height || 9999) <= 820;
  return coarse && noHover && small;
}
const mobile = isMobileDevice();
const ENTRY_BUTTONS = '#solo,#create,#join,#recent';

function showMobileNotice(opener: HTMLElement): void {
  const existing = document.getElementById('mobileGateBoot');
  if (existing) { existing.querySelector<HTMLElement>('button')?.focus(); return; }
  const d = document.createElement('div');
  d.id = 'mobileGateBoot';
  d.setAttribute('role', 'alertdialog');
  d.setAttribute('aria-modal', 'true');
  d.setAttribute('aria-label', 'Thông báo dành cho PC');
  d.style.cssText = 'position:absolute;inset:0;z-index:60;display:grid;place-items:center;background:rgba(10,12,14,.72);padding:24px;box-sizing:border-box';
  d.innerHTML = '<div style="max-width:460px;text-align:center;background:rgba(18,20,19,.94);border:1px solid rgba(236,233,224,.18);border-radius:16px;padding:28px 26px;box-shadow:0 30px 80px rgba(0,0,0,.55)">'
    + '<div style="font-size:11px;letter-spacing:.32em;color:#d8c49c;font-weight:700">KVC STUDIO</div>'
    + '<h2 style="margin:12px 0 8px;font-size:22px">VELOURA: AFTERLIGHT</h2>'
    + '<p style="margin:0 0 10px;line-height:1.55;color:#c9c4b8;font-size:14px">VELOURA: AFTERLIGHT được thiết kế cho PC. Vui lòng mở game trên máy tính để có trải nghiệm tốt nhất.</p>'
    + '<p style="margin:0 0 18px;line-height:1.55;color:#c9c4b8;font-size:14px">Bàn phím + chuột sẽ giúp bạn lái xe và phối hợp cùng đồng đội thật thoải mái.</p>'
    + '<button style="min-height:44px;padding:11px 22px;border-radius:8px;border:1px solid transparent;background:#e7e1d3;color:#1a1c1a;font:inherit;font-size:12.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;cursor:pointer">Đã hiểu</button></div>';
  // Own history entry like the main mobile gate: without it, Back
  // while the notice is up sat at the menu root and left the site
  // instead of just dismissing the notice.
  let pushed = false;
  try { history.pushState({ velouraBootMobile: true }, '', location.href); pushed = true; }
  catch { /* file://: Back behaviour stays as before */ }
  let closed = false;
  const close = (fromPop = false): void => {
    if (closed) return;
    closed = true;
    d.remove();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('popstate', onPop);
    if (opener.isConnected) opener.focus({ preventScroll: true });
    // Button/Esc/backdrop close pops our entry; a Back close already
    // consumed it. If main.ts replaced the entry meanwhile
    // (replaceState menu depth 0), this back lands on the initial
    // entry and its popstate handler ignores the foreign state.
    if (pushed && !fromPop) { try { history.back(); } catch { /* noop */ } }
  };
  const onPop = (): void => close(true);
  window.addEventListener('popstate', onPop);
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    // aria-modal: Tab must not walk into the menu behind the notice
    // (settings/entry were reachable and activatable under it).
    else if (e.key === 'Tab') {
      e.preventDefault(); e.stopPropagation();
      d.querySelector<HTMLElement>('button')?.focus();
    }
  };
  d.querySelector('button')!.addEventListener('click', () => close());
  d.addEventListener('click', e => { if (e.target === d) close(); });
  document.addEventListener('keydown', onKey, true);
  document.getElementById('app')?.appendChild(d);
  d.querySelector<HTMLElement>('button')?.focus();
}

if (mobile) {
  // Entry tap before main.ts is ready: the index.html early-click queue
  // (registered before this module) has already recorded the click and
  // set 'Đang tải…'; cancel that replay and restore the label, or the
  // click would re-fire into main.ts's gate after a pointless load.
  document.addEventListener('click', e => {
    if ((window as any).__velouraReady) return;
    const b = (e.target as Element | null)?.closest?.(ENTRY_BUTTONS) as HTMLElement | null;
    if (!b) return;
    (window as any).__pendingMenuClick = null;
    if (b.dataset.label) { b.innerHTML = b.dataset.label; delete b.dataset.label; }
    showMobileNotice(b);
  }, true);
}

// index.html arms its load watchdog 25s after page load, but an
// intent-only visitor (Save-Data/2G/mobile) may legitimately sit on
// the menu far longer with nothing loading — the watchdog then showed
// 'Chưa tải được game' over a healthy menu (verified at 27s idle), and
// intent at 24s got the fatal after 1s of real loading. Suppress it
// until loading actually starts (__velouraFatal is the watchdog's own
// 'already handled' flag; main.ts sets it for a real WebGL fatal),
// then re-arm the same 25s from load start in loadApp below. The
// original index timer cannot be cancelled from here (it captured the
// watchdog function at parse time), so __velouraFatal must stay set
// past that timer: clearing it in loadApp re-enabled the original
// 25s-from-page-load deadline, and intent at 24s still got the fatal
// 1s into loading. Only the re-armed timer below clears it.
(window as any).__velouraFatal = true;
// Boot evaluating at all proves the boot bundle arrived: a loadFatal
// already on screen is the premature watchdog (boot chunk slower
// than 25s), not a dead bundle. Drop it; a real stage failure below
// re-shows it through the watchdog.
document.getElementById('loadFatal')?.remove();

function loadApp(): void {
  if (started) return;
  started = true;
  const armWatchdog = (delay: number): void => {
    setTimeout(() => {
      if ((window as any).__velouraReady) return;
      const dlg = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"]')]
        .find(d => getComputedStyle(d).display !== 'none');
      // Mobile notice over a still-loading menu: re-check after it
      // closes instead of stacking the fatal under/over it. Any other
      // visible alertdialog (WebGL fatal, loadFatal) already owns
      // the screen with its own remedy.
      if (dlg?.id === 'mobileGateBoot') { armWatchdog(5000); return; }
      if (dlg) return;
      (window as any).__velouraFatal = false;
      (window as any).__velouraLoadWatchdog?.();
    }, delay);
  };
  armWatchdog(25000);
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
      // Real failure, not a slow load: lift the suppression now so
      // the watchdog shows immediately instead of at the 25s re-arm.
      // (A WebGL fatal from main.ts re-set __velouraFatal and shows
      // its own dialog, so the watchdog stays suppressed there.)
      const dlgVisible = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"]')]
        .some(d => getComputedStyle(d).display !== 'none');
      if (!dlgVisible) (window as any).__velouraFatal = false;
      (window as any).__velouraLoadWatchdog?.();
    }
  });
}

// Intent beats the paint schedule: hovering/focusing/pressing a menu
// control (or typing the name/room code) starts the chunk immediately,
// before the click lands, so entry never waits on the lazy schedule.
// Capture phase + passive: never interferes with the early-click queue
// in index.html, which still records and replays the actual click.
// Not once:true — on mobile an entry tap is answered by the notice
// above without loading, and a later settings/credits tap must still
// load; the started flag makes repeat intent a no-op.
function onIntent(e: Event): void {
  if (started) return;
  // Browser/OS shortcuts are not load intent: on a metered/mobile
  // menu, Ctrl+R / F12 / Alt+Tab used to start the full chunk+world
  // load the intent-only gate exists to avoid.
  const k = e as KeyboardEvent;
  if (k.ctrlKey || k.altKey || k.metaKey) return;
  if (e.type === 'keydown' && (/^F\d{1,2}$/.test(k.key || '')
    || ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock',
      'ScrollLock', 'Escape', 'ContextMenu'].includes(k.key))) return;
  if (mobile && !(window as any).__velouraReady) {
    // Entry is PC-gated, so on mobile only the non-entry menu buttons
    // (customize/settings/credits, replayed by the early-click queue)
    // are load intent. Any other tap/hover/focus — backdrop, hero,
    // name/room fields — used to start the full chunk+world load the
    // intent-only gate exists to avoid on a phone.
    const t = e.target as Element | null;
    if (!t?.closest?.('#customizeBtn,#settingsBtn,#creditsBtn')) return;
  } else if (e.type !== 'keydown') {
    // Desktop metered gate, same rule: pointer/focus intent is a menu
    // CONTROL, not the backdrop/hero/panel — moving the mouse into
    // the window over the scenery used to start the full load a
    // Save-Data visitor never asked for. Keydown stays target-free
    // (typing/tabbing toward the menu is engagement; Escape and
    // modifier-alone presses are filtered above).
    const t = e.target as Element | null;
    if (!t?.closest?.('#menu button,#menu input,#menu select')) return;
  }
  loadApp();
}
for (const type of ['pointerover', 'pointerdown', 'focusin', 'keydown'] as const)
  document.addEventListener(type, onIntent, { capture: true, passive: true });

// Background schedule: after the menu has had a chance to paint (double
// rAF), not on a long idle delay — delaying the world preload would
// trade menu smoothness for a slower entry. Hidden tabs never fire rAF
// (invite link opened in background), so a timer races it and hidden
// documents start at once; the world is then ready when first shown.
// Round9 exception: Save-Data / 2G visitors get menu-only until intent
// (the ~500KB-brotli chunk graph + world preload is pure waste if they
// never enter); any hover/focus/key/click above still loads instantly,
// and the early-click queue + intro cover the wait as before. Mobile
// is intent-only for the same reason (entry is PC-gated; see above) —
// settings/credits/customize taps still load and replay as before.
const conn = (navigator as any).connection;
const metered = !!conn && (conn.saveData
  || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g');
if (metered || mobile) { /* intent-only preload */ }
else if (document.hidden) loadApp();
else {
  requestAnimationFrame(() => requestAnimationFrame(loadApp));
  setTimeout(loadApp, 350);
}
performance.mark('veloura:boot');
