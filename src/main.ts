import './style.css';
import { assetUrl } from './core/assetVersion';
import { Game } from './game/Game';
import { navArrowRotation, compassBearingDeg, clampNavPoint } from './game/nav';
import { VEHICLES, type VehicleKind } from './entities/vehicle';
import { JOBS, MINIGAMES, HOMES, FURNITURE, SIDE_MISSIONS } from './game/content';
import { CLOTHING, BANKS, HOSPITALS, CLOTHING_SHOP, treatmentCost, launderQuote } from './game/life';
import { DISTRICTS, CityBuilder } from './world/city';
import { Environment } from './world/environment';
import * as THREE from 'three';
import { NPCS, NPCSystem } from './world/npc';
import type { Appearance } from '../shared/protocol';
import { exposureForTime, effectivePixelRatio, KEYBIND_ACTIONS, KEYBIND_DEFAULTS, isBindableKey, keyLabel, remapKeyText, sanitizeKeybinds, type KeybindAction } from './core/systems';
import { lockPointer } from './core/foundation';

// Round7 eval slicing: this module used to evaluate in one task with
// the three/Game graph (2.8s longtask at 4x CPU throttle — menu frozen,
// clicks/typing queued behind it). boot.ts now evaluates three and the
// Game graph as separate stages, and the checkpoints below yield a
// macrotask between UI-wiring sections so the browser can paint and
// handle input (and world-boot slices can run) while wiring finishes.
// Order is unchanged; menu clicks are recorded + blocked by the
// index.html early-click queue until __velouraReady at the end, and
// every rAF/interval starter below only references consts defined
// before it, so a yield can never expose half-wired UI to input.
const yieldMain=():Promise<void>=>new Promise(resolve=>{
 if(typeof MessageChannel!=='undefined'){const ch=new MessageChannel();
  ch.port1.onmessage=()=>resolve();ch.port2.postMessage(0);}
 else setTimeout(resolve,0);});
performance.mark('veloura:ui-start');
await yieldMain();
const app=document.getElementById('app')!;
const el=(html:string)=>{const d=document.createElement('div');d.innerHTML=html;return d.firstElementChild as HTMLElement;};
// Cinematic menu backdrop: sharp pre-rendered still declared in
// index.html (preloaded), painted before the JS bundle/world build.
// It IS the menu background (no crossfade to live 3D): the 3D menu
// arc read worse than the still and cost a full city render at 30fps
// on weak machines. Game skips 3D render/sim while in menu; the
// backdrop hides on entry and returns when back at the menu.
const menuBackdrop=document.getElementById('menuBackdrop')||el(
 `<div id="menuBackdrop" aria-hidden="true"><img class="menu-backdrop-art" src="${assetUrl('/assets/menu-backdrop.webp')}" alt=""/><div class="menu-backdrop-vignette"></div></div>`);
if(!menuBackdrop.isConnected)app.appendChild(menuBackdrop);
// Menu art is decorative: if the WebP fails (offline blip, asset 404
// after a deploy), hide the broken image and let the painted gradient
// behind it carry the menu instead of a broken-image glyph.
{const art=menuBackdrop.querySelector('img') as HTMLImageElement|null;
 if(art){const hide=()=>{art.style.display='none';};
  art.addEventListener('error',hide);
  if(art.complete&&art.naturalWidth===0&&art.currentSrc)hide();}}
// WebGL unavailable (blocked GPU, ancient driver, context creation
// failure): Game's constructor throws, which used to kill the module
// and leave a pretty menu whose buttons sat on "Đang tải…" forever.
// Say what happened and offer the only real remedy.
let game:Game;
try{
 // Staged construction (round7): environment (sky/sea/canvas IBL),
 // city/NPC shells, WebGL context and Game wiring each get their own
 // task; measured as one task they were a 1.2s longtask at 4x throttle.
 await yieldMain();
 const env=new Environment();
 performance.mark('veloura:game-env');
 await yieldMain();
 const city=new CityBuilder();const npcs=new NPCSystem(undefined,true);
 performance.mark('veloura:game-shells');
 await yieldMain();
 const renderer=new THREE.WebGLRenderer({antialias:true,stencil:false,powerPreference:'high-performance'});
 performance.mark('veloura:game-renderer-created');
 await yieldMain();
 performance.mark('veloura:game-ctor-start');
 game=new Game(app,{env,city,npcs,renderer});}
catch(err){
 (window as any).__velouraFatal=true;
 console.error('[veloura] WebGL/game init failed',err);
 const fatal=el(`<div role="alertdialog" aria-modal="true" aria-label="Không khởi động được đồ họa" style="position:absolute;inset:0;z-index:60;display:grid;place-items:center;background:rgba(10,12,14,.72);padding:24px;box-sizing:border-box">
  <div style="max-width:460px;text-align:center;background:rgba(18,20,19,.94);border:1px solid rgba(236,233,224,.18);border-radius:16px;padding:28px 26px;box-shadow:0 30px 80px rgba(0,0,0,.55)">
   <div style="font-size:11px;letter-spacing:.32em;color:#d8c49c;font-weight:700">KVC STUDIO</div>
   <h2 style="margin:12px 0 8px;font-size:22px">Không khởi động được đồ họa 3D</h2>
   <p style="margin:0 0 18px;line-height:1.55;color:#c9c4b8;font-size:14px">Trình duyệt/máy của bạn chưa tạo được WebGL — VELOURA cần đồ họa 3D để chạy. Hãy bật tăng tốc phần cứng trong cài đặt trình duyệt, cập nhật trình duyệt/driver đồ họa, hoặc thử trình duyệt khác.</p>
   <button id="fatalReload" style="min-height:44px;padding:11px 22px;border-radius:8px;border:1px solid transparent;background:#e7e1d3;color:#1a1c1a;font:inherit;font-size:12.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;cursor:pointer">Tải lại trang</button>
  </div></div>`);
 app.appendChild(fatal);
 fatal.querySelector('#fatalReload')!.addEventListener('click',()=>location.reload());
 throw err;
}
(window as any).veloura=game;
// Background preload from menu open: the world builds in small slices
// behind the static backdrop (no 3D render/sim in menu, interaction
// briefly holds slices), so entering needs no loading screen — the
// entry click boosts the build to finish behind the intro instead.
game.setBootBudget(2);
performance.mark('veloura:game-constructed');
await yieldMain();
// No crossfade: backdrop stays for the whole menu session.
const esc=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
// Safe localStorage: private mode / blocked site data / quota makes
// getItem/setItem THROW (Safari private, enterprise policy). Unguarded
// reads used to crash boot (recent-room label, intro toggle, settings
// sync at module eval) and block every entry (playEntryIntro rejected
// into runEntry's error screen). Storage trouble must degrade to
// "preference not remembered", never to a dead menu or lost entry.
const lsGet=(k:string):string|null=>{try{return localStorage.getItem(k);}catch{return null;}};
const lsSet=(k:string,v:string):boolean=>{try{localStorage.setItem(k,v);return true;}catch{return false;}};
const lsRemove=(k:string):void=>{try{localStorage.removeItem(k);}catch{/* blocked storage: nothing to remove */}};
const ROOM_CODE_RE=/^[A-HJ-NP-Z2-9]{6}$/;
const normRoomCode=(v:unknown):string=>{const c=typeof v==='string'?v.trim().toUpperCase():'';return ROOM_CODE_RE.test(c)?c:'';};
// Bộ icon line nguyên bản vẽ tay cho VELOURA (stroke 24×24, không emoji, không icon font).
const ICONS:Record<string,string>={
 phone:'<rect x="7" y="2.5" width="10" height="19" rx="2.6"/><path d="M10.2 18.6h3.6"/>',
 mic:'<rect x="9" y="2.8" width="6" height="11" rx="3"/><path d="M5.6 11.2a6.4 6.4 0 0 0 12.8 0M12 17.6V21M8.8 21h6.4"/><path class="mic-slash" d="M4.5 4.5l15 15"/>',
 garage:'<path d="M4 20V9.6L12 4l8 5.6V20"/><path d="M7.6 20v-6.8h8.8V20M7.6 16.6h8.8"/>',
 pause:'<path d="M9.2 5v14M14.8 5v14" stroke-width="2.3"/>',
 map:'<path d="M9 4 3.6 6.1v13.8L9 17.8l6 2.1 5.4-2.1V4L15 6.1 9 4z"/><path d="M9 4v13.8M15 6.1v13.8"/>',
 flag:'<path d="M5.2 21.2V4"/><path d="M5.2 4.8h11.3l-2.6 3.6 2.6 3.6H5.2"/>',
 job:'<rect x="3.6" y="8" width="16.8" height="11.4" rx="2"/><path d="M9 8V6.2A2.2 2.2 0 0 1 11.2 4h1.6A2.2 2.2 0 0 1 15 6.2V8M3.6 13h16.8"/>',
 car:'<path d="M4.2 15.4 5.6 10a2 2 0 0 1 1.9-1.5h9a2 2 0 0 1 1.9 1.5l1.4 5.4"/><path d="M4.2 15.4h15.6v3.1h-1.7M4.2 18.5h1.7M8.9 18.5h6.2"/><circle cx="7.2" cy="18.5" r="1.7"/><circle cx="16.8" cy="18.5" r="1.7"/>',
 home:'<path d="M4 11.2 12 4l8 7.2"/><path d="M6.4 9.6V20h11.2V9.6"/><path d="M10.2 20v-4.8h3.6V20"/>',
 wallet:'<rect x="3.6" y="6" width="16.8" height="13" rx="2.6"/><path d="M3.6 10.2h16.8"/><circle cx="16.7" cy="14.9" r="1.05" fill="currentColor" stroke="none"/>',
 camera:'<rect x="3.6" y="8" width="16.8" height="11.4" rx="2"/><circle cx="12" cy="13.7" r="3.4"/><path d="M9.2 8l1.1-2.4h3.4L14.8 8"/>',
 weather:'<circle cx="8.2" cy="7.6" r="2.9"/><path d="M8.2 2.4v1.6M3 7.6h1.6M4.6 4l1.1 1.1M11.8 4l-1.1 1.1"/><path d="M10.4 20.4h7.1a3.4 3.4 0 0 0 .5-6.76A4.9 4.9 0 0 0 8.4 15a3.1 3.1 0 0 0 2 5.4z"/>',
 trophy:'<path d="M8 4h8v4.8a4 4 0 0 1-8 0V4z"/><path d="M8 5.6H5.2a3 3 0 0 0 3.1 4.4M16 5.6h2.8a3 3 0 0 1-3.1 4.4"/><path d="M12 12.8v3.4M8.6 20.2h6.8M10.1 16.2h3.8l.7 4H9.4l.7-4z"/>',
 invite:'<circle cx="10.4" cy="8.4" r="3.5"/><path d="M4.4 20a6 6 0 0 1 12 0M18.6 8.2v5.6M15.8 11h5.6"/>',
 duo:'<circle cx="9" cy="9" r="3.2"/><path d="M3.6 19.6a5.5 5.5 0 0 1 10.8 0"/><circle cx="16.9" cy="10.1" r="2.6"/><path d="M15.9 14.3a5 5 0 0 1 4.5 5.3"/>',
 gear:'<circle cx="12" cy="12" r="3.2"/><path d="M12 3.2v2.8M12 18v2.8M3.2 12H6M18 12h2.8M5.8 5.8l2 2M16.2 16.2l2 2M18.2 5.8l-2 2M7.8 16.2l-2 2"/>',
 close:'<path d="M6.2 6.2l11.6 11.6M17.8 6.2 6.2 17.8"/>',
 back:'<path d="M14.6 5.4 8 12l6.6 6.6"/>',
 speaker:'<path d="M4 9.5v5h3.4L12 18.6V5.4L7.4 9.5H4z"/><path d="M15.4 9.2a4 4 0 0 1 0 5.6M17.8 6.8a7.4 7.4 0 0 1 0 10.4"/><path class="mic-slash" d="M4.5 4.5l15 15"/>',
 nav:'<path d="M12 3.4 18.6 20 12 16.4 5.4 20 12 3.4z"/>',
 shirt:'<path d="M8.5 4 4 7l2 3 2-1v11h8V9l2 1 2-3-4.5-3a3.5 3.5 0 0 1-7 0z"/>',
 heart:'<path d="M12 20.5S4 15.5 4 9.8A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8 2.8c0 5.7-8 10.7-8 10.7z"/><path d="M6.5 12h3l1.5-2.5 2 4 1.5-1.5h3"/>',
 mask:'<path d="M4 9c2.7-1.6 13.3-1.6 16 0v4.5c-2.7 1.8-5.4 2.6-8 2.6s-5.3-.8-8-2.6z"/><circle cx="8.6" cy="11.4" r="1.15"/><circle cx="15.4" cy="11.4" r="1.15"/>'};
const icon=(name:string,cls='ic')=>`<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]||''}</svg>`;
// No fake loading flash: the static menu already painted before this
// bundle, and the world preloads behind it. The old #loading overlay
// covered the ready menu for 450ms claiming "đã sẵn sàng" while the
// world was still building — a visible flicker backwards on entry.

const menu=document.getElementById('menu')||el(`<section id="menu"><div class="menu-top"><span class="brand-mark" aria-hidden="true"></span><span class="brand-word">KVC <em>STUDIO</em></span></div>
<div class="hero"><h1 class="logo">VELOURA<span>AFTERLIGHT</span></h1>
</div>
<div class="menu-form"><label class="field-label" for="playerName">Tên của bạn</label><div class="row"><input id="playerName" maxlength="24" style="flex:1" autocomplete="nickname" spellcheck="false" aria-label="Tên người chơi"><select id="avatar" aria-label="Biểu tượng"><option value="VD">Ánh Dương</option><option value="VL">Vịnh Lam</option><option value="VA">Vĩnh An</option><option value="HV">Hải Vân</option><option value="AB">An Bình</option></select></div>
<button id="solo" class="primary-action">Vào Vịnh Dương <small>Chơi một mình</small></button>
<label class="field-label" for="roomName">Phòng riêng</label><input id="roomName" value="Căn cứ Ánh Dương" maxlength="36" autocomplete="off" spellcheck="false" aria-label="Tên phòng">
<button id="create" class="secondary">Tạo phòng riêng <small>Mã phòng · 2 người</small></button>
<div class="row"><input id="joinCode" placeholder="MÃ PHÒNG" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Mã phòng 6 ký tự" style="flex:1;text-transform:uppercase;letter-spacing:.22em"><button id="join" class="join-action">Tham gia</button></div>
<div class="menu-grid"><button id="recent" class="ghost">Phòng gần nhất</button><button id="customizeBtn" class="ghost" aria-haspopup="dialog">Nhân vật</button><button id="settingsBtn" class="ghost" aria-haspopup="dialog">Cài đặt</button><button id="creditsBtn" class="ghost" aria-haspopup="dialog">Ghi công</button></div>
</div></section>`);
if(!menu.isConnected)app.appendChild(menu);
// Menu camera is owned solely by Game.updateCamera (cinematic arc,
// FOV 38). A second RAF camera here used to fight the render loop and
// judder the backdrop between two framings.
// ---- Mobile gate ----
// Menu/intro/credits stay viewable on phones/tablets; only entering the
// world is gated, with a polite notice instead of a stuck/laggy session.
// Detection is deliberately conservative so small-window or touchscreen
// PCs are never blocked: a mobile UA, iPadOS desktop UA (Macintosh +
// touch), or a coarse-pointer/no-hover device with a phone/tablet-sized
// screen. A touch laptop reports a fine primary pointer and passes.
function isMobileDevice(){
 const ua=navigator.userAgent||'';
 if((navigator as any).userAgentData?.mobile)return true;
 if(/Android|iPhone|iPad|iPod|Windows Phone|webOS|BlackBerry|Opera Mini|IEMobile|Mobile/i.test(ua))return true;
 if(/Macintosh/i.test(ua)&&navigator.maxTouchPoints>1)return true;
 const coarse=typeof matchMedia==='function'&&matchMedia('(pointer:coarse)').matches;
 const noHover=typeof matchMedia==='function'&&matchMedia('(hover:none)').matches;
 const small=Math.min(screen.width||9999,screen.height||9999)<=820;
 return coarse&&noHover&&small;}
const mobileGate=el(`<div id="mobileGate" role="alertdialog" aria-modal="true" aria-label="Thông báo dành cho PC">
 <div class="credits-bar credits-bar-top"></div><div class="credits-bar credits-bar-bottom"></div>
 <div class="credits-glow" aria-hidden="true"></div>
 <div class="mobile-gate-body">
  <div class="credits-brand">KVC STUDIO</div>
  <div class="mobile-gate-logo">VELOURA<span>AFTERLIGHT</span></div>
  <p class="mobile-gate-copy">VELOURA: AFTERLIGHT được thiết kế cho PC. Vui lòng mở game trên máy tính để có trải nghiệm tốt nhất.</p>
  <p class="mobile-gate-sub">Bàn phím + chuột sẽ giúp bạn lái xe và phối hợp cùng đồng đội thật thoải mái.</p>
  <button id="mobileGateClose">Đã hiểu</button>
 </div></div>`);
app.appendChild(mobileGate);
function showMobileGate(){
 if(!mobileGate.classList.contains('open'))pushLayer('mobileGate');
 rememberOpener(mobileGate);
 mobileGate.classList.add('open');
 // Forward can resurrect the gate over gameplay: pause + release the
 // cursor like credits, or the close button is unreachable.
 if(game.playing){game.paused=true;document.exitPointerLock?.();}
 syncOverlayAudio();
 focusFirst(mobileGate);}
function hideMobileGate(){syncHistoryClose('mobileGate');mobileGate.classList.remove('open');
 game.paused=game.playing&&anyOverlayOpen();
 syncOverlayAudio();
 restoreFocus(mobileGate);
 if(game.playing&&!game.paused)relock();}
function mobileGateBlocks(){
 if(!isMobileDevice())return false;
 showMobileGate();return true;}
mobileGate.querySelector('#mobileGateClose')!.addEventListener('click',hideMobileGate);
mobileGate.addEventListener('click',e=>{if(e.target===mobileGate)hideMobileGate();});
// Esc for the gate/credits lives in the single top-layer Esc handler
// near the bottom: separate early listeners closed the gate/credits
// and then the main handler ran on the same keypress, opening pause
// (gate) or closing the reopened pause underneath (credits).
const hud=el(`<div id="hud" class="hidden"><div id="mission" class="hud-card"></div><div id="stats" class="hud-card"></div>
<div id="prompt" class="hud-card hidden" aria-live="polite"></div>
<div id="pursuit" class="hud-card hidden"></div>
<div id="minimapWrap"><canvas id="minimap" width="440" height="440" role="img" aria-label="Bản đồ nhỏ"></canvas><span class="minimap-north" aria-hidden="true">B</span>
</div>
<div id="speed" class="hud-card walk"></div>
<div id="controlsHint"><span><kbd>WASD</kbd> di chuyển</span><span><kbd>Chuột</kbd> nhìn quanh</span><span><kbd>Shift</kbd> chạy</span><span><kbd>E</kbd> tương tác</span><span><kbd>F</kbd> xe</span><span><kbd>Tab</kbd> LUMA</span><span><kbd>Esc</kbd> tạm dừng</span></div>
<div id="toolbar" role="toolbar" aria-label="Công cụ nhanh">
<button id="phoneBtn" title="Điện thoại LUMA OS (Tab)" aria-label="Mở điện thoại LUMA OS" aria-expanded="false">${icon('phone')}<span>LUMA</span></button>
<button id="micBtn" class="off" title="Bật / tắt mic (V)" aria-label="Bật hoặc tắt mic" aria-pressed="false">${icon('mic')}<span id="micLabel">Mic tắt</span></button>
<button id="deafenBtn" class="off" title="Tắt / bật tiếng đồng đội" aria-label="Tắt hoặc bật tiếng đồng đội" aria-pressed="false">${icon('speaker')}<span id="deafenLabel">Loa bật</span></button>
<button id="garageBtn" title="Gara VELOURA" aria-label="Mở gara" aria-haspopup="dialog">${icon('garage')}<span>Gara</span></button>
<button id="hudSettingsBtn" title="Cài đặt" aria-label="Mở cài đặt" aria-haspopup="dialog">${icon('gear')}<span>Cài đặt</span></button>
<button id="pauseBtn" title="Tạm dừng (Esc)" aria-label="Tạm dừng" aria-haspopup="dialog">${icon('pause')}<span>Dừng</span></button></div>
<div id="debug" class="hud-card"></div></div>`);app.appendChild(hud);app.appendChild(el(`<div id="toast" class="hud-card" role="status"></div>`));
const lobby=el(`<section id="lobby" class="panel hidden" role="dialog" aria-label="Phòng chơi" tabindex="-1" style="left:50%;top:50%;transform:translate(-50%,-50%);width:min(520px,94vw);padding:24px;z-index:24"></section>`);app.appendChild(lobby);

function modal(id:string,title:string,body:string,locked=false){const m=el(`<div class="modal" id="${id}" role="dialog" aria-modal="true" aria-label="${title}"><section class="panel" tabindex="-1"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${title}</h2>${locked?'':'<button class="ghost" data-close>Đóng ✕</button>'}</div><div style="margin-top:16px">${body}</div></section></div>`);
 app.appendChild(m);if(locked)m.dataset.locked='1';else{m.querySelector('[data-close]')!.addEventListener('click',()=>closeModal(m));m.addEventListener('click',e=>{if(e.target===m)closeModal(m);});}return m;}
// Modal open order: Esc/Back must close the TOP layer. DOM order is not
// open order (settings+debug, pause+phone stacks), and querySelector
// returned the first modal in the document — Esc closed the one
// underneath and left the top one orphaned over a reopened pause.
let modalSeq=0;
function stampOpen(m:HTMLElement){m.dataset.openSeq=String(++modalSeq);}
function topOpenModal():HTMLElement|null{
 const open=[...document.querySelectorAll('.modal.open')] as HTMLElement[];
 if(!open.length)return null;
 return open.sort((a,b)=>Number(b.dataset.openSeq||0)-Number(a.dataset.openSeq||0))[0];}
// ---- Dialog focus (accessibility) ----
// aria-modal without focus management let Tab walk into the menu/HUD
// behind the dialog and Space activate those hidden-behind controls.
// Opening moves focus inside, Tab cycles inside the top dialog, and
// closing returns focus to the opener — except back into live gameplay,
// where a focused toolbar button would eat Space (jump) as activation.
const dialogOpener=new WeakMap<HTMLElement,HTMLElement>();
function rememberOpener(m:HTMLElement){
 const a=document.activeElement as HTMLElement|null;
 if(a&&a!==document.body&&!m.contains(a))dialogOpener.set(m,a);}
function focusablesIn(m:HTMLElement):HTMLElement[]{
 const sheetOpen=!!document.querySelector('#phoneSheet.open');
 return [...m.querySelectorAll<HTMLElement>(
  'button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])')]
  .filter(n=>!n.classList.contains('hidden')&&n.offsetParent!==null
   &&!n.closest('#phoneSheet:not(.open)')
   // Sheet covers the home screen: Tab must not cycle onto the
   // obscured widget/grid/dock buttons underneath it.
   &&!(sheetOpen&&n.closest('#phone')&&!n.closest('#phoneSheet')));}
function focusFirst(m:HTMLElement){
 const list=focusablesIn(m);
 (list[0]||m.querySelector<HTMLElement>('.panel')||m).focus({preventScroll:true});}
/** Locked dialogs (story choice, home invite) open mid-gameplay while
 * Space may still be held (drift/brake/jump): focusing the first action
 * button lets the Space keyup "click" it and pick an option the player
 * never read. Focus the panel instead; Tab still reaches the options. */
function focusPanel(m:HTMLElement){
 (m.querySelector<HTMLElement>('.panel')||m).focus({preventScroll:true});}
function restoreFocus(m:HTMLElement){
 const opener=dialogOpener.get(m);dialogOpener.delete(m);
 const backToGame=game.playing&&!anyOverlayOpen();
 if(!backToGame&&opener?.isConnected&&opener.offsetParent!==null){
  opener.focus({preventScroll:true});return;}
 const a=document.activeElement as HTMLElement|null;
 if(a&&m.contains(a))a.blur();}
/** Tab trap for the topmost aria-modal layer. Returns true if handled. */
function trapDialogTab(e:KeyboardEvent):boolean{
 const top=mobileGate.classList.contains('open')?mobileGate
  :creditsModal.classList.contains('open')?creditsModal:topOpenModal()
  ||(!lobby.classList.contains('hidden')?lobby:null);
 if(!top)return false;
 e.preventDefault();
 const list=focusablesIn(top);
 if(!list.length){focusFirst(top);return true;}
 const i=list.indexOf(document.activeElement as HTMLElement);
 const next=e.shiftKey?(i<=0?list.length-1:i-1):(i<0||i===list.length-1?0:i+1);
 list[next].focus({preventScroll:true});
 return true;}
const settings=modal('settings','Cài đặt',`<div class="grid">
<label>Chất lượng đồ họa<select id="quality"><option value="auto">Tự động</option><option value="potato">Potato</option><option value="verylow">Very Low</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="ultra">Ultra</option><option value="cinematic">Cinematic</option><option value="custom">Tùy chỉnh</option></select></label>
<label>Giới hạn FPS<select id="fpsCap"><option value="0">Không giới hạn</option><option>30</option><option>45</option><option>60</option><option>75</option><option>90</option><option>120</option><option>144</option></select></label>
<label><span>Âm lượng tổng <output id="masterVolOut" for="masterVol"></output></span><input id="masterVol" type="range" min="0" max="1" step=".05"></label>
<label><span>Tắt tiếng game (phím N)</span><input id="muteToggle" type="checkbox"></label>
<label><span>Nhạc nền <output id="musicVolOut" for="musicVol"></output></span><input id="musicVol" type="range" min="0" max="1" step=".05"></label><label><span>Hiệu ứng <output id="sfxVolOut" for="sfxVol"></output></span><input id="sfxVol" type="range" min="0" max="1" step=".05"></label>
<label><span>Âm thanh môi trường <output id="ambientVolOut" for="ambientVol"></output></span><input id="ambientVol" type="range" min="0" max="1" step=".05"></label>
<label><span>Âm lượng trò chuyện <output id="voiceVolOut" for="voiceVol"></output></span><input id="voiceVol" type="range" min="0" max="1" step=".05" value=".85"></label>
<label>Kiểu trò chuyện<select id="voiceMode"><option value="party">Cùng phòng</option><option value="proximity">Theo khoảng cách</option></select></label>
<label>Micro<select id="micDevice"><option value="">Mặc định hệ thống</option></select></label>
<label><span>Giữ phím T để nói</span><input id="voicePtt" type="checkbox"></label>
<label><span>Độ nhạy chuột <output id="sensOut" for="sens"></output></span><input id="sens" type="range" min=".4" max="1.8" step=".1"></label>
<label><span>Rung camera khi lái</span><input id="shake" type="checkbox"></label>
<label><span>Hỗ trợ nhịp chậm (kim/vùng xanh, câu cá, ghi nhớ)</span><input id="slowTiming" type="checkbox"></label>
<label><span>Đảo chiều dọc chuột (Invert Y)</span><input id="invertY" type="checkbox"></label>
<label><span>Góc nhìn FOV <output id="fovOut" for="fov"></output></span><input id="fov" type="range" min="50" max="90" step="1"></label>
<label><span>Cỡ chữ phụ đề <output id="subtitleSizeOut" for="subtitleSize"></output></span><input id="subtitleSize" type="range" min=".8" max="1.6" step=".1"></label>
<label><span>Màu mục tiêu thân thiện mù màu (xanh dương, phân biệt bằng hình)</span><input id="colorblindObjective" type="checkbox"></label>
<label><span>Giới thiệu KVC STUDIO khi vào game</span><input id="introToggle" type="checkbox" checked></label>
<label>Thời gian<select id="timeSel"><option value="6.2">Bình minh</option><option value="12">Buổi trưa</option><option value="17.35">Hoàng hôn</option><option value="21">Ban đêm</option><option value="22.5">Đêm mưa</option></select></label>
<label>Thời tiết<select id="weatherSel"><option value="nắng nhẹ">Nắng nhẹ</option><option value="nhiều mây">Nhiều mây</option><option value="mưa nhẹ">Mưa nhẹ</option><option value="mưa lớn">Mưa lớn</option><option value="bão">Bão</option></select></label></div>
<div class="settings-section"><div class="field-label">Tiến trình & sao lưu phòng</div>
<div class="row"><button id="exportBackup" class="secondary">Xuất sao lưu</button><button id="importBackupBtn" class="secondary">Nhập sao lưu</button><input id="importBackupFile" type="file" accept=".json,application/json" hidden aria-label="Chọn file sao lưu phòng"></div>
<p class="small" id="backupHint">Phòng lưu dài hạn — mai vào lại cùng mã. Xuất file để giữ bản sao riêng.</p></div>
<div id="customQuality" class="settings-section hidden"><div class="field-label">Đồ họa tùy chỉnh (áp dụng ngay, lưu tự động)</div>
<div class="grid">
<label><span>Tỉ lệ dựng hình <output id="cqScaleOut"></output></span><input id="cqScale" data-cq="scale" type="range" min=".35" max="1.5" step=".05"></label>
<label><span>Chi tiết xa (m) <output id="cqLodOut"></output></span><input id="cqLod" data-cq="lod" type="range" min="60" max="600" step="10"></label>
<label>Bóng đổ<select id="cqShadow" data-cq="shadow"><option value="0">Tắt</option><option value="512">512 px</option><option value="768">768 px</option><option value="1024">1024 px</option><option value="1536">1536 px</option><option value="2048">2048 px</option><option value="3072">3072 px</option><option value="4096">4096 px</option></select></label>
<label>Khử răng cưa MSAA<select id="cqMsaa" data-cq="msaa"><option value="0">Tắt</option><option value="2">2x</option><option value="4">4x</option><option value="8">8x</option></select></label>
<label><span>Hạt hiệu ứng <output id="cqParticlesOut"></output></span><input id="cqParticles" data-cq="particles" type="range" min="0" max="2" step=".05"></label>
<label><span>Mật độ cây/cỏ <output id="cqVegetationOut"></output></span><input id="cqVegetation" data-cq="vegetation" type="range" min="0" max="1.5" step=".05"></label>
<label><span>Quầng sáng (bloom) <output id="cqBloomOut"></output></span><input id="cqBloom" data-cq="bloom" type="range" min="0" max="1" step=".02"></label>
<label><span>Hậu kỳ (post)</span><input id="cqPost" data-cq="post" type="checkbox"></label>
<label><span>Đổ bóng góc (AO)</span><input id="cqAo" data-cq="ao" type="checkbox"></label>
<label><span>Phản chiếu môi trường</span><input id="cqReflection" data-cq="reflection" type="checkbox"></label>
</div>
<p class="small">Tỉ lệ dựng hình dưới 1 sẽ làm hình mờ hơn để đổi lấy FPS — chỉ hạ khi máy thật sự đuối. Tắt hậu kỳ là cách giảm tải mạnh nhất mà vẫn giữ hình nét.</p></div>
<p id="qualityInfo" class="quality-info" aria-live="polite"></p>
<p id="benchmarkInfo" class="quality-info" aria-live="polite"></p>
<div id="benchmarkHistory" class="quality-info" aria-live="polite"></div>
<p class="small">Tự động giữ thời gian khung hình ổn định theo ngân sách cứng của từng mức (lệnh vẽ/tam giác/p95): quá tải sẽ cắt chi tiết xa/hạt/cây/bóng trước khi FPS tụt; dưới 49 FPS trong 1,6 giây giảm một mức, dưới 35 giảm nhanh sau 0,8 giây, dưới 24 giảm hai mức sau 0,6 giây. Ổn định trên 57 trong 12 giây mới thử nâng, không quay lại mức vừa tụt trong 90 giây. Low/Medium luôn dựng hình đúng độ phân giải màn hình — mượt bằng cắt hậu kỳ/bóng/chi tiết xa, không làm mờ hình.</p>
<div class="settings-section"><div class="field-label">Phím chính (bấm vào phím rồi bấm phím mới; Esc để hủy)</div>
<div class="keybind-remap" id="keybindRemap"></div>
<div class="row"><button id="keybindReset" class="ghost">Đặt lại phím mặc định (WASD · E · F · Space · Shift)</button></div>
<p class="small">Chỉ đổi được phím chữ chưa dùng cho việc khác, Space và Shift — phím mũi tên luôn di chuyển được, Ctrl ngồi xổm và các phím Tab/M/V/T/N/H/G/Q/R/B/C giữ nguyên để không mất chức năng.</p>
<ul class="keybinds">
<li><kbd>←↑↓→</kbd> Di chuyển · lái xe (luôn dùng được)</li>
<li><kbd>Ctrl</kbd> Ngồi xổm</li>
<li><kbd>Tab</kbd> Điện thoại LUMA</li>
<li><kbd>M</kbd> Mở bản đồ</li>
<li><kbd>V</kbd> Bật / tắt mic</li>
<li><kbd>T</kbd> Giữ để nói</li>
<li><kbd>N</kbd> Tắt / bật tiếng game</li>
<li><kbd>H</kbd> Ẩn / hiện HUD</li>
<li><kbd>G</kbd> Bỏ sự kiện / nhiệm vụ đang chạy</li>
<li><kbd>R</kbd> Đổi ghế lái · xoay nội thất</li>
<li><kbd>B</kbd> Bóp còi</li>
<li><kbd>C</kbd> Giữ để tự do nhìn quanh khi lái</li>
<li><kbd>Q</kbd> Thả hàng · hủy đặt nội thất</li>
<li><kbd>1–4</kbd> Biểu cảm</li>
<li><kbd>Chuột</kbd> Nhìn quanh (bấm vào màn hình để khóa chuột)</li>
<li><kbd>Cuộn chuột</kbd> Thu/phóng camera</li>
<li><kbd>Esc</kbd> Tạm dừng / đóng lớp trên cùng</li>
</ul></div>
<div class="row"><button id="creditsBtn2" class="ghost">Xem ghi công</button><button id="replayIntro" class="ghost">Xem lại giới thiệu</button></div>
<div class="row"><button id="applyEnv">Áp dụng thời gian/thời tiết</button><button id="benchmark" class="secondary">Đo hiệu năng 5 giây</button><button id="clearBenchmarkHistory" class="ghost hidden">Xóa lịch sử đo</button><button id="debugBtn" class="ghost">Lớp gỡ lỗi (F3)</button></div>`);
performance.mark('veloura:ui-settings');
await yieldMain();
const customize=modal('customize','Tùy chỉnh nhân vật',`<div class="grid" id="customGrid"></div><p class="small">Thay đổi được đồng bộ cho đồng đội trong phòng. Bộ trang phục được lưu tự động.</p>`);
performance.mark('veloura:ui-garage');
await yieldMain();
const garage=modal('garage','Gara VELOURA',`<p class="small" id="garageNote">Gara hợp pháp chỉ lưu/độ xe bạn sở hữu. Xe bẩn lấy từ người dân không vào gara được — chỉ bán tháo ở xưởng kín để lấy tiền bẩn.</p><div class="grid" id="garageGrid"></div><h3>Tùy chỉnh xe sở hữu</h3><div class="row"><select id="garageKind" aria-label="Xe sở hữu để tùy chỉnh"></select><input id="carColor" type="color" value="#b64f3d" aria-label="Màu xe"><input id="plate" maxlength="10" value="VD-2026" autocomplete="off" spellcheck="false" aria-label="Biển số xe"><button id="applyCar">Áp dụng màu/biển số</button></div>
<div class="row" style="margin-top:10px"><button data-up="engine" class="secondary">Nâng động cơ</button><button data-up="brake" class="secondary">Nâng phanh</button><button data-up="tire" class="secondary">Nâng lốp</button><button data-up="suspension" class="secondary">Tinh chỉnh treo</button></div>`);
const APPS:[string,string,string][]=[['Bản đồ','map','t-moss'],['Nhiệm vụ','flag','t-brass'],['Công việc','job','t-slate'],['Gara','car','t-clay'],['Nhà đất','home','t-sand'],['Ví','wallet','t-pine'],['Máy ảnh','camera','t-steel'],['Thời tiết','weather','t-sky'],['Thành tích','trophy','t-gold'],['Mời bạn','invite','t-plum'],['Hoạt động đôi','duo','t-teal'],['Thời trang','shirt','t-clay'],['Sức khỏe','heart','t-clay'],['Phi vụ','mask','t-slate'],['Cài đặt','gear','t-grey']];
const appButton=(name:string,ic:string,tint:string)=>`<button class="app-icon" data-app="${name}" aria-label="Mở ứng dụng ${name}"><span class="app-tile ${tint}">${icon(ic)}${name==='Nhiệm vụ'?'<i class="app-badge" id="badgeMission" hidden></i>':''}</span><span class="app-name">${name}</span></button>`;
performance.mark('veloura:ui-phone-dom');
await yieldMain();
const phone=el(`<section id="phone" class="panel" aria-label="Điện thoại LUMA OS"><div class="phone-notch" aria-hidden="true"></div>
<div class="phone-status"><span id="phoneClock">17:35</span><span class="phone-brand">LUMA OS</span>
<span class="phone-status-icons" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="14" width="2.6" height="5" rx=".8"/><rect x="7.4" y="11" width="2.6" height="8" rx=".8"/><rect x="11.8" y="8" width="2.6" height="11" rx=".8"/><rect x="16.2" y="5" width="2.6" height="14" rx=".8" opacity=".35"/></svg><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 10.5a12 12 0 0 1 16 0M6.8 13.8a8 8 0 0 1 10.4 0"/><circle cx="12" cy="17.6" r="1.3" fill="currentColor" stroke="none"/></svg><svg viewBox="0 0 28 24" fill="none" stroke="currentColor"><rect x="2.5" y="7.5" width="20" height="9.5" rx="2.6"/><rect x="4.5" y="9.5" width="13" height="5.5" rx="1.2" fill="currentColor" stroke="none"/><path d="M25 10.8v3" stroke-linecap="round"/></svg></span></div>
<div class="phone-widgets"><div class="widget-clock"><div id="phoneWidgetTime">17:35</div><div id="phoneWidgetMeta" class="widget-meta">Vịnh Dương</div></div>
<div class="widget-row">
<button class="widget-card" data-app="Ví" aria-label="Mở ví">${icon('wallet')}<span class="widget-label">Ví</span><strong id="phoneWidgetWallet">— xu</strong></button>
<button class="widget-card" data-app="Nhiệm vụ" aria-label="Mở nhiệm vụ">${icon('flag')}<span class="widget-label">Nhiệm vụ</span><strong id="phoneWidgetMission">—</strong></button>
</div></div>
<div class="phone-grid">${APPS.map(([n,i,t])=>appButton(n,i,t)).join('')}</div>
<div class="phone-dock">${[['Bản đồ','map'],['Ví','wallet'],['Cài đặt','gear']].map(([n,i])=>`<button class="dock-app" data-app="${n}" title="${n}" aria-label="Mở ${n}">${icon(i)}<span>${n}</span></button>`).join('')}
<button id="phoneClose" title="Đóng điện thoại (Tab)" aria-label="Đóng điện thoại">${icon('close')}<span>Đóng</span></button></div>
<div id="phoneSheet"><div class="sheet-head"><button id="phoneBack" aria-label="Quay lại màn hình chính">${icon('back')}</button><b id="phoneAppTitle">LUMA OS</b><span class="sheet-spacer"></span></div>
<div id="phoneBody" class="small">LUMA OS sẵn sàng.</div></div>
<div class="phone-homebar" aria-hidden="true"></div></section>`);app.appendChild(phone);
performance.mark('veloura:ui-phone');
await yieldMain();
const debugPanel=modal('debugPanel','Công cụ phát triển (F3)',`<div class="grid">${DISTRICTS.map(d=>`<button class="secondary" data-tp="${d.name}">Dịch chuyển: ${d.name}</button>`).join('')}
<button class="secondary" data-env="dawn">Bình minh</button><button class="secondary" data-env="noon">Buổi trưa</button><button class="secondary" data-env="sunset">Hoàng hôn</button><button class="secondary" data-env="night">Ban đêm</button><button class="secondary" data-env="rain">Đêm mưa</button>
<button class="secondary" data-net="0">Mạng bình thường</button><button class="secondary" data-net="120">Trễ +120ms/chiều</button><button class="secondary" data-net="300">Trễ +300ms/chiều, mất gói 8%</button>
<button id="debugBench">Đo hiệu năng 5 giây</button></div><pre id="debugStats" class="small" style="white-space:pre-wrap"></pre>`);
debugPanel.querySelectorAll('[data-tp]').forEach(b=>b.addEventListener('click',()=>{const d=DISTRICTS.find(x=>x.name===(b as HTMLElement).dataset.tp)!;game.teleport(d.x,d.z+24);closeModal(debugPanel);}));
debugPanel.querySelectorAll('[data-env]').forEach(b=>b.addEventListener('click',()=>{const k=(b as HTMLElement).dataset.env;game.setTimeWeather(k==='dawn'?6.2:k==='noon'?12:k==='sunset'?17.35:k==='rain'?22.5:21,k==='rain'?'mưa lớn':'nắng nhẹ');}));
debugPanel.querySelectorAll('[data-net]').forEach(b=>b.addEventListener('click',()=>{const v=Number((b as HTMLElement).dataset.net);game.setNetworkSim(v,v>=300?.08:0);}));
debugPanel.querySelector('#debugBench')!.addEventListener('click',()=>{closeModal(debugPanel);game.benchmark();});
const subtitle=el(`<div id="subtitle" aria-live="polite"><b id="subtitleName"></b><span id="subtitleText"></span></div>`);app.appendChild(subtitle);
const pause=modal('pause','Tạm dừng',`<div class="col"><button id="resume">Tiếp tục chơi</button><button id="pauseAbandon" class="secondary hidden">Bỏ sự kiện / nhiệm vụ hiện tại (G)</button><button id="pauseSettings" class="secondary">Cài đặt</button><button id="pauseCustomize" class="secondary">Tùy chỉnh nhân vật</button><button id="saveNow" class="secondary">Lưu tiến trình ngay</button><button id="exportBackupPause" class="secondary">Xuất bản sao lưu</button><button id="quit" class="ghost">Về menu chính (giữ phòng, mai vào lại cùng mã)</button><button id="forgetRoomPause" class="ghost danger">Rời hẳn / xóa ghế của tôi khỏi phòng</button></div>`);

const $=(s:string,r:ParentNode=document)=>r.querySelector(s) as HTMLElement;const input=(s:string)=>$(s) as HTMLInputElement;const select=(s:string)=>$(s) as HTMLSelectElement;
performance.mark('veloura:ui-modals');
await yieldMain();
// ---- KVC STUDIO intro / outro / credits ----
// Lightweight by design: one overlay, CSS opacity/transform only (GPU
// compositor), no canvas/video/particles. Shows when ENTERING the game
// (solo / create room / join / recent room), every entry, before play
// is revealed — never on web/menu open. There is no loading screen:
// the world preloads behind the menu and finishes behind this intro.
// Skippable by click/key, with
// no on-screen skip hint text; can be turned off in Settings
// (localStorage veloura-intro='off') and replayed manually there.
const introEl=el(`<div id="intro" class="hidden" role="dialog" aria-label="Giới thiệu KVC STUDIO">
 <div class="intro-sky" aria-hidden="true"></div>
 <div class="intro-sun" aria-hidden="true"></div>
 <svg class="intro-skyline" viewBox="0 0 1440 220" preserveAspectRatio="none" aria-hidden="true">
  <path fill="#070b10" d="M0 220V150h70v-38h54v38h44V96h62v54h38V74h58v76h52V118h66v32h40V86h60v64h46V64h54v86h58V108h64v42h42V92h58v58h50V70h56v80h60V116h62v34h44V88h58v62h48V102h64v48h52V78h56v72h58V124h66v26h40V94h60v56h46V110h62v40h58v70z"/>
  <g fill="#d8b878">
   <rect x="184" y="114" width="5" height="7" opacity=".7"/><rect x="318" y="94" width="5" height="7" opacity=".8"/>
   <rect x="336" y="114" width="5" height="7" opacity=".45"/><rect x="492" y="106" width="5" height="7" opacity=".65"/>
   <rect x="636" y="86" width="5" height="7" opacity=".8"/><rect x="654" y="106" width="5" height="7" opacity=".45"/>
   <rect x="798" y="112" width="5" height="7" opacity=".6"/><rect x="940" y="92" width="5" height="7" opacity=".75"/>
   <rect x="1182" y="100" width="5" height="7" opacity=".7"/><rect x="1348" y="114" width="5" height="7" opacity=".55"/>
  </g>
 </svg>
 <div class="intro-bar intro-bar-top"></div><div class="intro-bar intro-bar-bottom"></div>
 <div class="intro-stage intro-a"><div class="intro-brand">KVC STUDIO</div></div>
 <div class="intro-stage intro-b"><div class="intro-logo">VELOURA<span>AFTERLIGHT</span></div></div>
</div>`);
app.appendChild(introEl);
let introRaf=0;let introTimer=0;
// Original cinematic audio lives in AudioManager on the shared game
// AudioContext (motif gain -> master): skip/close stops it, mute and
// master/music volume govern it, and replay/outro can never stack a
// second context over the first. resume() here runs inside the entry /
// replay click gesture; the outro reuses the already-running context.
function introSound(){game.audio.resume();game.audio.playCinematic('intro');}
function outroSound(){game.audio.resume();game.audio.playCinematic('outro');}
let introDoneResolve:(()=>void)|null=null;
let introManualResume=false; // replay-from-settings paused live gameplay
let introLayerPushed=false; // manual replay owns a history entry (Back closes it, not the site/game)
let introReturnFocus:HTMLElement|null=null; // settings opener, refocused when replay ends
function introKeySkip(e:KeyboardEvent){
 e.stopPropagation();
 // N mutes the motif in place instead of skipping the intro.
 if(e.code==='KeyN'){if(!e.repeat)setMutedFromUi(!game.audio.settings.muted);return;}
 hideIntro();}
function hideIntro(fade=.12,fromBack=false){
 // Manual replay: closing by click/key/timeout pops its history entry;
 // Back already popped it (fromBack) — popping again would eat the
 // game/menu entry underneath and the next Back would leave the site.
 const wasManualReplay=introLayerPushed;
 if(introLayerPushed){introLayerPushed=false;
  if(!fromBack)syncHistoryClose('intro');}
 // NOTE: no setBootBudget downgrade here — it used to cancel the
 // entry click's boostBoot and trickle the world build behind the
 // entryWait screen (skip intro = slower entry, the reported hang).
 // Skip (click/key/error) stops the motif fast; natural end passes a
 // longer fade so the tail hands over to the world instead of cutting.
 game.audio.stopCinematic(typeof fade==='number'?fade:.12);
 if(introRaf)cancelAnimationFrame(introRaf);introRaf=0;
 if(introTimer){clearTimeout(introTimer);introTimer=0;}
 introEl.classList.add('hidden');introEl.classList.remove('play','paused');
 syncOverlayAudio();
 removeEventListener('keydown',introKeySkip,true);
 document.removeEventListener('visibilitychange',introVisibility);
 if(introManualResume){introManualResume=false;
  // Manual replay froze live gameplay; hand it back unless a layer
  // (pause/phone/modal opened by keyboard) now owns the cursor.
  if(game.playing&&!anyOverlayOpen()){game.paused=false;relock();}}
 if(wasManualReplay){ // not the showIntro() reset call, which runs
  // before the replay flag/focus are armed by the settings handler
  if(introReturnFocus?.isConnected)
   introReturnFocus.focus({preventScroll:true});
  introReturnFocus=null;}
 const resolve=introDoneResolve;introDoneResolve=null;resolve?.();}
/** Entry intro: resolves when the intro ends or is skipped. runEntry
 *  owns the sim pause for the whole intro -> HUD sequence; the world
 *  build and room connection finish behind the intro. Only entry
 *  handlers call this — reconnect, pause/resume and returning to the
 *  menu never replay it. */
async function playEntryIntro(){
 if(lsGet('veloura-intro')==='off')return;
 // A manual replay already on screen is not the entry intro: returning
 // here let entry finish underneath it, revealing HUD/lobby with the
 // cinematic still covering play and the sim already unpaused.
 // Restart the full 5.8s sequence as the entry intro instead.
 introManualResume=false;
 showIntro();
 await new Promise<void>(resolve=>{introDoneResolve=resolve;});}
let introHiddenSince=0,introHiddenMs=0;
function introVisibility(){
 // Pause the CSS sequence with the clock while the tab is hidden, so the
 // intro is never "played" to nobody and then gone.
 introEl.classList.toggle('paused',document.hidden);
 if(document.hidden)introHiddenSince=performance.now();
 else if(introHiddenSince){introHiddenMs+=performance.now()-introHiddenSince;introHiddenSince=0;}}
function showIntro(){
 hideIntro(.03);
 introEl.classList.remove('hidden');
 // restart CSS sequence
 void introEl.offsetWidth;
 introEl.classList.add('play');
 syncOverlayAudio(); // duck engine/music bed under the motif
 introSound();
 addEventListener('keydown',introKeySkip,true);
 document.addEventListener('visibilitychange',introVisibility);
 // Duration is WALL-CLOCK 5.8s (minus hidden-tab time), matching the CSS
 // animation. The old accumulated-frame clock capped each frame gap at
 // 250ms, so on a slow machine (multi-second frames) the CSS sequence
 // finished while the clock had barely advanced and an empty overlay
 // hung for 25-50s. A timeout fallback hides it even if rAF starves.
 const reduced=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
 const introMs=reduced?1400:5800;
 const startMs=performance.now();introHiddenSince=0;introHiddenMs=0;
 const elapsed=()=>performance.now()-startMs-introHiddenMs
   -(introHiddenSince?performance.now()-introHiddenSince:0);
 const tick=()=>{
  if(introEl.classList.contains('hidden')){introRaf=0;return;}
  if(!document.hidden&&elapsed()>=introMs){hideIntro(.8);return;}
  introRaf=requestAnimationFrame(tick);};
 introRaf=requestAnimationFrame(tick);
 const fallback=()=>{
  introTimer=0;
  if(introEl.classList.contains('hidden'))return;
  if(document.hidden||elapsed()<introMs){introTimer=setTimeout(fallback,250) as any;return;}
  hideIntro(.8);};
 introTimer=setTimeout(fallback,introMs+150) as any;}
introEl.addEventListener('click',()=>hideIntro());
// Full-screen cinematic outro / credits: one overlay, compositor-only
// motion (opacity/transform on bars, glow, type and the canvas itself —
// see .outro-open in style.css). Manual credits and the one-time ending
// outro share it; the ending block only appears for the outro.
const creditsModal=el(`<div class="modal" id="credits" role="dialog" aria-modal="true" aria-label="Ghi công">
 <section class="panel credits-panel" tabindex="-1">
  <div class="credits-bar credits-bar-top"></div><div class="credits-bar credits-bar-bottom"></div>
  <div class="credits-glow" aria-hidden="true"></div>
  <div class="credits-scroll">
   <div class="outro-hero">
    <div class="credits-brand">KVC STUDIO</div>
    <div class="credits-title">VELOURA<span>AFTERLIGHT</span></div>
    <div id="outroEnding" class="outro-ending hidden">
     <div class="outro-rule" aria-hidden="true"></div>
     <div class="outro-eyebrow">Kết thúc</div>
     <h2 id="outroTitle"></h2>
    </div>
    <div class="outro-scroll-hint" aria-hidden="true"><span>Ghi công</span><i></i></div>
   </div>
   <div class="credits-body">
    <div class="credits-row"><span>Thiết kế & phát triển</span><p>KVC STUDIO</p></div>
    <div class="credits-row"><span>Thế giới & câu chuyện</span><p>Vịnh Dương — sáu khu ven vịnh, nguyên bản cho dự án: nhân vật, thương hiệu, mô hình dựng bằng mã, kết cấu vẽ trên canvas, nhạc & âm thanh môi trường dựng bằng mã.</p></div>
    <div class="credits-row"><span>Nhân vật</span><p>Tài nguyên lõi MakeHuman (CC0 1.0) · Hoạt hình: CMU Graphics Lab Motion Capture Database — mocap.cs.cmu.edu (NSF EIA-0196217)</p></div>
    <div class="credits-row"><span>Kết cấu & ánh sáng</span><p>ambientCG (CC0 1.0) · Poly Haven HDRI qwantani_sunset_puresky (CC0 1.0)</p></div>
    <div class="credits-row"><span>Thư viện</span><p>Three.js (MIT) · ws (MIT) · Vite (MIT) · TypeScript (Apache-2.0)</p></div>
    <p class="credits-license">Nguồn gốc & giấy phép chi tiết đi kèm trong thư mục tài nguyên của bản phát hành. Tài nguyên bên thứ ba được tự lưu trữ, không tải nóng từ nguồn ngoài.</p>
    <p class="credits-thanks">Cảm ơn bạn đã sống ở Vịnh Dương.</p>
    <button id="creditsClose">Đóng</button>
   </div>
  </div>
 </section></div>`);
app.appendChild(creditsModal);
function showCredits(replace=false){
 if(!creditsModal.classList.contains('open')){
  if(replace)replaceLayer('credits');else pushLayer('credits');}
 // From Settings, the real opener is whoever opened Settings (the
 // credits button inside it is hidden by the time credits close).
 const prevOpener=dialogOpener.get(settings);
 rememberOpener(creditsModal);
 if(prevOpener&&settings.classList.contains('open'))dialogOpener.set(creditsModal,prevOpener);
 stampOpen(creditsModal);creditsModal.classList.add('open');app.classList.add('outro-open');
 const sc=creditsModal.querySelector('.credits-scroll') as HTMLElement;
 if(sc)sc.scrollTop=0;
 if(game.playing){game.paused=true;document.exitPointerLock?.();}
 syncOverlayAudio();
 // Focus the panel, not Close: focusing Close scrolls credits to the end.
 (creditsModal.querySelector('.credits-panel') as HTMLElement)?.focus({preventScroll:true});}
function closeCredits(){
 // Outro skip/close (button, backdrop, Esc, Back) stops the motif;
 // manual credits have none playing, so this is a no-op there.
 game.audio.stopCinematic(.12);
 app.classList.remove('outro-open');closeModal(creditsModal);}
function openCredits(replace=false){
 game.audio.stopCinematic(.03); // manual credits never stack on an outro
 creditsModal.classList.remove('is-outro');
 $('#outroEnding').classList.add('hidden');
 $('#creditsClose').textContent='Đóng';
 showCredits(replace);}
$('#creditsClose').addEventListener('click',closeCredits);
creditsModal.addEventListener('click',e=>{if(e.target===creditsModal)closeCredits();});
// Esc: single top-layer handler near the bottom (see mobile gate note).
$('#creditsBtn').addEventListener('click',()=>openCredits());
$('#creditsBtn2').addEventListener('click',()=>{
 const backToPause=returnToPause===settings;
 // Replace the settings entry instead of stacking credits on a
 // closed settings layer: Back after closing credits then ate the
 // game entry and quit to the menu.
 cancelKeybindListening?.();settings.classList.remove('open');openCredits(true);
 if(backToPause)returnToPause=creditsModal;});
$('#replayIntro').addEventListener('click',()=>{
 // Settings hands its history entry to the intro (replace, like
 // settings->credits): Back during the replay then closes the intro
 // back to pause/game/menu instead of quitting to the menu or
 // leaving the site, and click/key/timeout pops the same entry.
 const backToPause=returnToPause===settings;
 introReturnFocus=dialogOpener.get(settings)??null;dialogOpener.delete(settings);
 cancelKeybindListening?.();settings.classList.remove('open');
 if(backToPause){returnToPause=null;
  if(game.playing){stampOpen(pause);pause.classList.add('open');
   refreshPauseAbandon();game.paused=true;}}
 // From HUD settings (not via pause) closing settings unpaused and
 // relocked: the replay then played over live gameplay with the
 // cursor captured. Freeze play for the replay; hideIntro resumes.
 else if(game.playing&&!anyOverlayOpen()){game.paused=true;
  document.exitPointerLock?.();introManualResume=true;}
 showIntro();replaceLayer('intro');introLayerPushed=true;});
const introToggle=input('#introToggle');
introToggle.checked=lsGet('veloura-intro')!=='off';
introToggle.addEventListener('change',()=>{
 const saved=lsSet('veloura-intro',introToggle.checked?'on':'off');
 toast(!saved?'Trình duyệt không lưu được tùy chọn này (chế độ riêng tư/bị chặn) — giới thiệu sẽ hiện lại lần sau.':introToggle.checked?'Giới thiệu sẽ hiện mỗi lần vào game.':'Đã tắt giới thiệu khi vào game.');});
// No intro on web/menu open: playEntryIntro() runs from the entry
// handlers (solo/create/join/recent) on every entry into the game.
// Outro: once per ending title, after the campaign finale completes.
let outroShownFor='';
function maybeShowOutro(s:any){
 const st=s?.story;if(!st?.finaleDone||!st.ending)return;
 // Wait until the player is back in free roam with no dialogue/result/
 // pause/phone layer open, so the outro never stacks on those modals
 // (and is not marked seen before it can actually be watched). Online
 // entry flips playing=true behind the intro/entryWait: without the
 // entry guard the outro opened (and was marked seen) underneath the
 // intro, then entry finish unpaused the sim behind the credits.
 if(!s.playing||anyOverlayOpen())return;
 if(entryPhase==='intro'||entryPhase==='wait'||entryPhase==='error')return;
 if(!introEl.classList.contains('hidden'))return;
 if(outroShownFor===st.ending)return;
 if(lsGet('veloura-outro')===st.ending)return;
 outroShownFor=st.ending;
 lsSet('veloura-outro',st.ending);
 $('#outroTitle').textContent=String(st.ending).replace(/^Kết thúc:\s*/,'');
 $('#outroEnding').classList.remove('hidden');
 creditsModal.classList.add('is-outro');
 $('#creditsClose').textContent='Tiếp tục sống ở Vịnh Dương';
 showCredits();
 outroSound();}

performance.mark('veloura:ui-intro');
await yieldMain();
// ---- Mechanic HUD (vòng C): timer/score/combo, mini-game overlays, result ----
const mechHud=el(`<div id="mechHud" class="hidden">
 <div id="mechTop"><span id="mechTitle"></span><span id="mechTimer"></span><span id="mechScore"></span><span id="mechCombo"></span></div>
 <div id="mechMeters"></div></div>`);
app.appendChild(mechHud);
const mechPanel=el(`<div id="mechPanel" class="hidden">
 <div id="mechPanelHead"><span id="mechStep"></span><span id="mechFeedback" aria-live="polite"></span></div>
 <div id="mechTrack"><div id="mechZone"></div><div id="mechPerfect"></div><div id="mechNeedle"></div></div>
 <div id="mechPanelFoot"></div></div>`);
app.appendChild(mechPanel);
const mechCenter=el(`<div id="mechCenter" class="hidden"></div>`);app.appendChild(mechCenter);
const photoFrame=el(`<div id="photoFrame" class="hidden"><div class="pf-corner tl"></div><div class="pf-corner tr"></div>
 <div class="pf-corner bl"></div><div class="pf-corner br"></div><div id="pfReticle"></div><div id="pfInfo"></div></div>`);
app.appendChild(photoFrame);
const photoFlashEl=el(`<div id="photoFlash"></div>`);app.appendChild(photoFlashEl);
let lastFlashShown=-1;
const blindOverlay=el(`<div id="blindOverlay" class="hidden"><div class="blind-box">
 <div class="blind-title">Nhắm mắt đếm…</div><div id="blindCount">30</div>
 <p>Đồng đội đang trốn. Hết giờ đếm, bạn đi tìm — bản đồ nhỏ sẽ không hiện vị trí của họ.</p></div></div>`);
app.appendChild(blindOverlay);
const resultModal=modal('resultModal','Kết quả',`<div id="resultBody"></div>
 <div class="row" style="margin-top:16px;flex-wrap:wrap"><button id="resultRetry">Chơi lại</button>
 <button id="resultSwap" class="secondary hidden">Đổi vai trốn tìm</button>
 <button id="resultClose" class="ghost">Đóng</button></div>`);
const choiceModal=modal('choiceModal','Lựa chọn',`<div id="choiceBody" class="col"></div>`,true);
let lastResult:any=null;
function closeResult(){closeModal(resultModal);}
$('#resultClose').addEventListener('click',closeResult);
$('#resultRetry').addEventListener('click',()=>{closeResult();game.retryRun();});
$('#resultSwap').addEventListener('click',()=>{closeResult();
 if(lastResult?.role==='hider')game.startHideSeekOnline();else game.requestSwapRoles();});
game.events.on('result',(r:any)=>{lastResult=r;game.paused=true;document.exitPointerLock?.();
 ($('#resultModal h2') as HTMLElement).textContent=r.success?'Hoàn thành!':'Chưa qua';
 const mm=String(Math.floor(r.time/60)),ss=String(r.time%60).padStart(2,'0');
 $('#resultBody').innerHTML=`
  <div class="result-hero ${r.success?'win':'lose'}"><span class="app-eyebrow">${esc(r.title)}</span>
   <div class="result-rank">${r.success?esc(r.rank):'—'}</div>
   <p>${r.success?'Hạng '+esc(r.rank)+(r.isNewBest?' • Kỷ lục mới!':'')+' • Kỷ lục '+Number(r.best).toLocaleString('vi-VN')+' điểm':esc(r.reason||'Thử lại nhé.')}</p></div>
  <div class="stat-list">
   <div><span>Điểm</span><b>${Number(r.score).toLocaleString('vi-VN')}${r.parScore?' / mốc '+Number(r.parScore).toLocaleString('vi-VN'):''}</b></div>
   <div><span>Thời gian</span><b>${mm}:${ss}</b></div>
   <div><span>Combo cao nhất</span><b>×${r.maxCombo}</b></div>
   <div><span>Độ nguyên vẹn</span><b>${r.integrity}%</b></div>
   <div><span>Thưởng</span><b>${r.reward?Number(r.reward).toLocaleString('vi-VN')+' xu':'—'}${r.xp?' • +'+r.xp+' XP':''}</b></div>
  </div>
  ${r.success&&!r.reward?'<p class="small">Phần thưởng đã nhận trước đó nên không cộng trùng. Chơi lại để phá kỷ lục điểm.</p>':''}
  ${r.nextMission?`<p class="small">Tiếp theo: <b>${esc(r.nextMission)}</b> — theo điểm sáng trên bản đồ nhỏ.</p>`:''}`;
 ($('#resultClose') as HTMLElement).textContent=r.success&&r.source==='campaign'?'Tiếp tục':'Đóng';
 ($('#resultSwap') as HTMLElement).classList.toggle('hidden',!r.swapRoles);
 rememberOpener(resultModal);pushLayer('resultModal');stampOpen(resultModal);resultModal.classList.add('open');syncOverlayAudio();focusFirst(resultModal);});
game.events.on('choice',(c:any)=>{game.paused=true;document.exitPointerLock?.();
 ($('#choiceModal h2') as HTMLElement).textContent=c.title;
 $('#choiceBody').innerHTML=c.options.map((o:any,i:number)=>
  `<button class="choice-opt" data-choice="${i}"><b>${esc(o.label)}</b><small>${esc(o.desc)}</small></button>`).join('');
 $('#choiceBody').querySelectorAll('[data-choice]').forEach(b=>b.addEventListener('click',()=>{
  closeModal(choiceModal);
  game.chooseOption(Number((b as HTMLElement).dataset.choice));}));
 rememberOpener(choiceModal);pushLayer('choiceModal');stampOpen(choiceModal);choiceModal.classList.add('open');syncOverlayAudio();focusPanel(choiceModal);});
const meter=(label:string,pct:number,cls='')=>`<div class="mech-meter ${cls}"><span>${label}</span><div class="bar"><i style="transform:scaleX(${Math.max(0,Math.min(100,pct))/100})"></i></div><b>${Math.round(pct)}%</b></div>`;
function fmtClock(sec:number){return Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');}
let mechUiTick=0,lastMeters='',mechWasVisible=false,mechVisSig=-1,mechTrackW=0;
const setText=(sel:string,v:string)=>{const n=$(sel);if(n.textContent!==v)n.textContent=v;};
// Cached mech refs + guarded writes: this loop runs every rAF during a
// run, and querySelector + unconditional textContent/style.left writes
// per frame forced style/layout work on the weak machines Low protects.
// Needle/zone move by transform (compositor), text only on change.
const M={title:$('#mechTitle'),timer:$('#mechTimer'),score:$('#mechScore'),combo:$('#mechCombo'),
 meters:$('#mechMeters'),step:$('#mechStep'),feedback:$('#mechFeedback'),foot:$('#mechPanelFoot'),
 track:$('#mechTrack'),zone:$('#mechZone') as HTMLElement,perfect:$('#mechPerfect') as HTMLElement,
 needle:$('#mechNeedle') as HTMLElement,blindCount:$('#blindCount'),pfInfo:$('#pfInfo'),
 pfReticle:$('#pfReticle') as HTMLElement};
const setTextEl=(n:Element,v:string)=>{if(n.textContent!==v)n.textContent=v;};
let lastNeedle='',lastZone='',lastPerfect='',lastFootHtml='';
const setNeedle=(frac:number)=>{if(!mechTrackW)mechTrackW=M.track.clientWidth;
 const t=mechTrackW?`translate3d(${(frac*mechTrackW).toFixed(1)}px,0,0)`:'';
 if(t&&t!==lastNeedle){lastNeedle=t;M.needle.style.transform=t;}};
const setZone=(start:number,w:number)=>{const t=`translateX(${(start*100).toFixed(2)}%) scaleX(${w.toFixed(4)})`;
 if(t!==lastZone){lastZone=t;M.zone.style.transform=t;}};
const setPerfect=(start:number,w:number)=>{const t=`translateX(${(start*100).toFixed(2)}%) scaleX(${w.toFixed(4)})`;
 if(t!==lastPerfect){lastPerfect=t;M.perfect.style.transform=t;}};
const setFootHtml=(html:string)=>{if(html!==lastFootHtml){lastFootHtml=html;M.foot.innerHTML=html;}};
addEventListener('resize',()=>{mechTrackW=0;lastNeedle='';});
function updateMechUI(){requestAnimationFrame(updateMechUI);
 // Shutter flash lives outside the run HUD: the final shot ends the
 // stage/run in the same tick, so a frame-bound flash never showed.
 const fl=game.photoFlash||0;
 if(Math.abs(fl-lastFlashShown)>.01){lastFlashShown=fl;
  photoFlashEl.style.opacity=String(Math.min(.85,fl*.85));}
 const rv=game.playing?game.runView():null;
 if(!rv&&!mechWasVisible)return; // menu / free-roam: zero DOM writes per frame
 mechWasVisible=!!rv;mechUiTick++;
 // Bitmask, not array+join: this runs every rAF for the whole run.
 const visSig=(rv?1:0)|(rv&&(rv.seq||rv.fish)?2:0)
  |(rv&&rv.kind==='photo'&&rv.state==='active'?4:0)
  |(rv&&rv.blind>0?8:0)|(rv&&rv.state==='countdown'?16:0);
 const visChanged=visSig!==mechVisSig;
 if(visChanged){mechVisSig=visSig;mechTrackW=0;
  mechHud.classList.toggle('hidden',!rv);
  mechPanel.classList.toggle('hidden',!(rv&&(rv.seq||rv.fish)));
  document.body.classList.toggle('has-mech-panel',!!(rv&&(rv.seq||rv.fish)));
  photoFrame.classList.toggle('hidden',!(rv&&rv.kind==='photo'&&rv.state==='active'));
  blindOverlay.classList.toggle('hidden',!(rv&&rv.blind>0));
  mechCenter.classList.toggle('hidden',!(rv&&rv.state==='countdown'));}
 if(!rv)return;
 // Header text at ~15Hz (needle/zone/countdown/photo stay per-frame
 // below): title concat + fmtClock + toLocaleString were built and
 // discarded 60-144x/s just for the guarded-write compare. A stage
 // change (visChanged) or countdown still paints immediately.
 if(visChanged||mechUiTick%4===0||rv.state==='countdown'){
 setTextEl(M.title,rv.title+(rv.stageCount>1?` • bước ${rv.stageIdx+1}/${rv.stageCount}`:''));
 setTextEl(M.timer,rv.overtime>0?'+'+fmtClock(rv.overtime)
  :rv.timer!=null?fmtClock(rv.timer):fmtClock(rv.elapsed));
 // Mission/event clocks never fail the run — only hide-seek's clock
 // is a win condition, so only it gets the urgent treatment.
 const urgent=rv.kind==='hide-seek'&&rv.timer!=null&&rv.timer<=15;
 if(M.timer.classList.contains('urgent')!==urgent)M.timer.classList.toggle('urgent',urgent);
 setTextEl(M.score,rv.score.toLocaleString('vi-VN')+' điểm');
 setTextEl(M.combo,rv.combo>1?'Combo ×'+rv.combo:'');}
 // Meters rebuild at ~7Hz only: building the string (toLocaleString,
 // template joins) every frame just to discard it 8/9 of the time was
 // pure GC churn; the bar transition smooths the step.
 if(mechUiTick%9!==0&&lastMeters){/* keep last meters */}
 else{let meters='';
 if(rv.carrying||rv.kind==='taxi')meters+=meter(rv.kind==='taxi'?'Độ êm':'Nguyên vẹn',rv.integrity,rv.integrity<35?'danger':'');
 if(rv.detection!=null)meters+=meter('Bị phát hiện',rv.detection,rv.detection>65?'danger':'warn');
 if(rv.escort)meters+=meter('Sức khỏe '+rv.escort.name,rv.escort.health,rv.escort.health<35?'danger':'');
 if(rv.cp)meters+=meter(`Cổng ${rv.cp.i}/${rv.cp.n}`,rv.cp.n?rv.cp.i/rv.cp.n*100:0);
 if(rv.cp?.rival!=null)meters+=meter('Đối thủ Vy',rv.cp.rival,'warn');
 if(rv.hotCold!=null)meters+=meter(rv.hotCold<10?'Rất nóng':rv.hotCold<30?'Nóng dần':rv.hotCold<70?'Ấm':'Lạnh',
  Math.max(4,100-rv.hotCold),rv.hotCold<12?'danger':'');
 if(rv.coop)meters+=meter('Kích hoạt',rv.coop.hold/rv.coop.holdTime*100);
 if(rv.heist)meters+=meter('Cảnh sát bám theo',rv.heist.capture,rv.heist.capture>65?'danger':'warn');
 if(meters!==lastMeters){lastMeters=meters;M.meters.innerHTML=meters;}}
 if(rv.state==='countdown')setTextEl(mechCenter,String(rv.countdown||'Đi!'));
 if(rv.blind>0)setTextEl(M.blindCount,String(rv.blind));
 if(rv.kind==='photo'&&rv.photo){const p=rv.photo;
  setTextEl(M.pfInfo,`Bố cục ${Math.round(p.align*100)}% • ${Math.round(p.dist)} m`+
   (p.golden?' • Giờ vàng':'')+(p.duo?' • Đồng đội trong khung':'')+' • '+remapKeyText('E chụp',game.save.settings.keybinds));
  const cb=!!game.save.settings.colorblindObjective;
  const bc=cb?(p.align>.75?'#56b4e9':p.align>.4?'#e69f00':'rgba(236,233,224,.5)')
   :(p.align>.75?'#a9c79f':p.align>.4?'#d8c49c':'rgba(236,233,224,.5)');
  if(M.pfReticle.style.borderColor!==bc)M.pfReticle.style.borderColor=bc;}
 const track=M.track;
 if(rv.seq){const q=rv.seq;
  setTextEl(M.step,q.variant==='cook'?'Giữ nhiệt trong vùng xanh':
   q.variant==='memory'?'Dấu khắc cổ':q.variant==='rally'?`Chuỗi nhịp ${q.streak}/${q.target}`:
   q.variant==='shot'?`Lượt ném ${q.shot.n+1}/${q.shot.total}`:`${q.label} (${q.step+1}/${q.steps})`);
  setTextEl(M.feedback,q.feedback||'');
  if(q.variant==='cook'){if(track.classList.contains('hidden')){track.classList.remove('hidden');mechTrackW=0;}
   setZone(.45,.27);setPerfect(.52,.13);setNeedle(q.heat);
   setTextEl(M.foot,remapKeyText(`Bấm E thêm lửa • chín ${Math.round((q.cook||0)*100)}% • cháy ${q.misses}/3 lần`,game.save.settings.keybinds));lastFootHtml='';}
  else if(q.variant==='memory'){if(!track.classList.contains('hidden'))track.classList.add('hidden');
   setFootHtml(q.mem.phase==='show'
    ?'Ghi nhớ: '+q.mem.seq.map((n:number)=>`<kbd>${n}</kbd>`).join(' ')
    :`Nhập lại bằng phím 1–4 (${q.mem.idx}/${q.mem.len}) • sai ${q.misses}/3`);}
  else if(q.diag){if(!track.classList.contains('hidden'))track.classList.add('hidden');
   setFootHtml(q.diag.options.map((o:string,i:number)=>`<kbd>${i+1}</kbd> ${esc(o)}`).join(' &nbsp; '));}
  else{if(track.classList.contains('hidden')){track.classList.remove('hidden');mechTrackW=0;}
   setZone(q.center-q.zoneW/2,q.zoneW);setPerfect(q.center-.035,.07);setNeedle(q.pos);
   setTextEl(M.foot,q.variant==='shot'
    ?remapKeyText(q.shot.power===null?'Bấm E canh lực (vùng xanh là lực chuẩn)':'Bấm E canh góc (giữa là chuẩn)',game.save.settings.keybinds)
    :remapKeyText(`Bấm E / Space trong vùng xanh • trượt ${q.misses}/3`,game.save.settings.keybinds));lastFootHtml='';}
 }else if(rv.fish){const f=rv.fish;
  if(track.classList.contains('hidden')){track.classList.remove('hidden');mechTrackW=0;}
  setTextEl(M.step,`Câu cá ${f.caught}/${f.target}`);
  setTextEl(M.feedback,f.phase==='bite'?'CÁ CẮN!':f.phase==='nibble'?'Cá rỉa mồi…':'');
  setZone(.30,.46);setPerfect(.44,.18);setNeedle(f.tension);
  setTextEl(M.foot,f.phase==='reel'
   ?remapKeyText(`Giữ E kéo, nhả E khi căng • kéo vào ${Math.round(f.reel*100)}%`,game.save.settings.keybinds)
   :remapKeyText(`Chờ phao chìm hẳn rồi bấm E • cá thoát ${f.escapes}/3`,game.save.settings.keybinds));lastFootHtml='';}
}
requestAnimationFrame(updateMechUI);
input('#playerName').value=typeof game.save.name==='string'?game.save.name.slice(0,24):'Người chơi';select('#avatar').value=['VD','VL','VA','HV','AB'].includes(game.save.avatar)?game.save.avatar:'VD';
performance.mark('veloura:ui-mech');
await yieldMain();
const params=new URLSearchParams(location.search);const inviteCode=(params.get('room')||'').replace(/[^A-Za-z0-9]/g,'').toUpperCase();
if(inviteCode)input('#joinCode').value=inviteCode.slice(0,6);
// Recent room, healed from every copy we keep: the dedicated key, the
// save's lastRoom (legacy saves / a cleared key), then the net layer.
// One corrupted/cleared key must not strand the player out of the room
// they are meant to re-enter tomorrow with the same code.
function recentRoomCode():string{
 const fromKey=normRoomCode(lsGet('veloura-last-room'));
 if(fromKey)return fromKey;
 const fromSave=normRoomCode(game.save.lastRoom);
 if(fromSave){lsSet('veloura-last-room',fromSave);return fromSave;}
 return normRoomCode(game.net.lastRoomCode());}
const recentCode=recentRoomCode();
if(recentCode)$('#recent').textContent='Gần nhất · '+recentCode;
function identity(){const avatar=['VD','VL','VA','HV','AB'].includes(select('#avatar').value)?select('#avatar').value:'VD';
 game.setNameAvatar((input('#playerName').value.normalize('NFC').trim()||'Người chơi').slice(0,24),avatar);return {name:game.save.name,avatar:game.save.avatar};}
// Name/avatar persistence must never block entry (solo already guarded;
// create/join/recent were not — a throw there killed the click silently).
function safeIdentity(){try{return identity();}catch{
 return {name:typeof game.save.name==='string'&&game.save.name?game.save.name:'Người chơi',
  avatar:['VD','VL','VA','HV','AB'].includes(game.save.avatar)?game.save.avatar:'VD'};}}
function enterGame(lock=false){pushLayer('game');menu.classList.add('hidden');menuBackdrop.classList.add('hidden');hud.classList.remove('hidden');game.audio.resume();
 voiceUiSig='';syncVoiceUI();syncOverlayAudio();armControlsHint(); // mic-solo + overlay state from frame one
 const baseFov=game.baseFov();
 if(game.camera.fov!==baseFov){game.camera.fov=baseFov;game.camera.updateProjectionMatrix();}
 // Solo: take the mouse in the same click gesture. Online flows pass
 // lock=false — the lobby needs a visible cursor for room management.
 if(lock)relock();}
let entryBusy=false; // one entry (and one intro) at a time, double-click safe
let entrySeq=0; // bumped on cancel so a stale entry can never clobber a new one
// No loading screen in the normal flow: the world preloads in the
// background from menu open (static backdrop, small boot slices, no
// 3D render/sim in menu), the entry click plays the 5.8s intro while
// the build/room connection finishes behind it, then HUD/lobby.
// entryWait is ONLY a post-intro fallback: minimal wait first, full
// progress/retry screen only if the wait runs long or errors.
const entryWait=el(`<div id="entryWait" class="hidden" role="status" aria-live="polite"><div class="entry-wait-brand">VELOURA<span>AFTERLIGHT</span></div><div class="entry-wait-bar"><i id="entryWaitBar"></i></div><p id="entryWaitText">Đang dựng Vịnh Dương…</p><div id="entryWaitActions" class="hidden"><button id="entryRetry">Thử lại</button><button id="entryBack" class="ghost">Về menu</button></div></div>`);
app.appendChild(entryWait);
const ENTRY_TIMEOUT_MS=240000;
const ENTRY_STALL_MS=25000;
const ENTRY_FULL_WAIT_MS=15000; // post-intro wait longer than this -> full screen
let entryPhase:'idle'|'intro'|'wait'|'done'|'error'='idle';
const setEntryPhase=(phase:typeof entryPhase)=>{entryPhase=phase;app.dataset.entryPhase=phase;};
setEntryPhase('idle');
// Room-entry failures (wrong/full/locked code, server briefly down) retry
// the same create/join in place; reloading the whole page for a mistyped
// room code threw away the typed code and re-ran the full boot. Boot
// failures still reload (nothing else can recover a broken world build).
let entryRetryAction:(()=>void)|null=null;
$('#entryRetry').addEventListener('click',()=>{
 const action=entryRetryAction;entryRetryAction=null;
 if(action){entryWait.classList.add('hidden');entryWait.classList.remove('minimal');action();}
 else location.reload();});
// Cancel entry for real (entryWait "Về menu" button AND browser Back
// during intro/entryWait): the old button handler only hid the
// overlay, leaving entryBusy=true and every entry button disabled
// forever — the next solo click then died silently on the menu (live
// P0). Also leave any half-entered online session so the menu is
// truly the menu. fromBack: the browser already popped the 'entry'
// history entry, so do not pop another one underneath it.
function cancelEntryToMenu(fromBack=false){
 entrySeq++;entryBusy=false;setEntryPhase('idle');entryRetryAction=null;
 entryWait.classList.add('hidden');entryWait.classList.remove('minimal');
 hideIntro();setEntryButtons(null);
 if(game.playing||game.mode==='online')quitToMenu(false);
 else{game.paused=anyOverlayOpen()||mobileGate.classList.contains('open');
  if(!fromBack)syncHistoryClose('entry');}}
$('#entryBack').addEventListener('click',()=>cancelEntryToMenu(false));
function setEntryButtons(busyBtn:HTMLElement|null,label=''){
 for(const id of ['#solo','#create','#join','#recent']){
  const b=$(id) as HTMLButtonElement;
  if(busyBtn){if(!b.dataset.label)b.dataset.label=b.innerHTML;b.disabled=true;}
  else{b.disabled=false;if(b.dataset.label){b.innerHTML=b.dataset.label;delete b.dataset.label;}}}
 // Customize/settings/credits too: the intro/entryWait overlays block
 // the mouse, but keyboard Tab+Enter still reached them mid-entry and
 // opened a modal that entry finish then unpaused the sim behind.
 for(const id of ['#customizeBtn','#settingsBtn','#creditsBtn'])
  ($(id) as HTMLButtonElement).disabled=!!busyBtn;
 if(busyBtn)(busyBtn as HTMLButtonElement).textContent=label;}
/** Entry flow (solo/create/join/recent): click feedback + intro in
 *  the click frame; world build (preloaded since menu open, boosted
 *  now) and room connection finish behind the intro. No loading
 *  screen unless the intro ends first: then a minimal wait, escalated
 *  to the full progress screen only on a long wait or an error.
 *  Bounded by a timeout with a visible error and buttons restored. */
async function runEntry(btn:HTMLElement,label:string,start:()=>boolean|void,finish:()=>void,online=false){
 if(entryBusy)return; // intro/wait overlay already on screen is the feedback
 const reuseEntryLayer=entryPhase==='error';
 const seq=++entrySeq;entryBusy=true;setEntryPhase('intro');
 // Own history entry for the whole intro -> entryWait -> error span:
 // without it Back during the intro sat at the menu root and left
 // the site. Success keeps it under the 'game' entry (Back from
 // gameplay quits to the menu and resetHistory clears both); a
 // join rejection pops it below; error keeps it so Back cancels.
 // Retry from the error screen reuses its entry instead of stacking
 // a second dead one the next Back would have to eat on the menu.
 if(!reuseEntryLayer)pushLayer('entry');
 setEntryButtons(btn,label);
 const waitText=$('#entryWaitText') as HTMLElement;
 const waitBar=$('#entryWaitBar') as HTMLElement;
 const waitActions=$('#entryWaitActions') as HTMLElement;
 const retryBtn=$('#entryRetry') as HTMLElement;
 const wasPaused=game.paused;game.paused=true; // sim frozen loading->intro->HUD
 game.boostBoot(); // finish the background build at full throughput
 const roomReady=()=>!online||(game.net.status==='connected'&&!!game.net.code);
 const entryError=()=>game.bootError?'boot-failed: '+game.bootError
  :online&&game.net.status==='error'
   ?'room-failed: '+(game.net.lastError||game.netError||'Không kết nối được phòng.'):null;
 // Watchdog: a terminal boot/room error interrupts the intro instead
 // of making the player watch it out, and drives the fallback UI
 // (minimal wait -> full progress screen on long wait/stall/error).
 let waitSince=0,lastProgress=-1,lastProgressAt=performance.now();
 const watchdog=setInterval(()=>{
  if(seq!==entrySeq){clearInterval(watchdog);return;}
  if(entryPhase==='intro'){
   if(entryError())hideIntro(); // resolves the intro await below
   return;}
  if(entryPhase!=='wait')return;
  const pct=Math.round(Math.max(0,Math.min(1,game.bootProgress))*100);
  waitBar.style.width=pct+'%';
  if(game.bootProgress>lastProgress+.001){
   lastProgress=game.bootProgress;lastProgressAt=performance.now();}
  const stalled=!game.worldReady&&performance.now()-lastProgressAt>ENTRY_STALL_MS;
  const full=performance.now()-waitSince>ENTRY_FULL_WAIT_MS||stalled;
  entryWait.classList.toggle('minimal',!full);
  retryBtn.classList.toggle('hidden',!full);
  waitText.textContent=!game.worldReady
   ?stalled
    ?'Dựng thế giới đang chậm bất thường ('+pct+'% — '+game.bootStageLabel+'). Bạn có thể đợi tiếp hoặc thử lại.'
    :full?game.bootStageLabel+'… '+pct+'%':'Đang vào Vịnh Dương…'
   :full?'Đang kết nối phòng…':'Đang vào Vịnh Dương…';
 },150) as any;
 const showFullWait=(text:string)=>{
  setEntryPhase('error');
  entryWait.classList.remove('hidden','minimal');
  waitActions.classList.remove('hidden');retryBtn.classList.remove('hidden');
  waitText.textContent=text;};
 try{
  if(start()===false)throw new Error('join-rejected');
  const introP=playEntryIntro();
  await introP;
  if(seq!==entrySeq)return; // cancelled / back to menu
  // Intro over: enter at once if the background work is done — the
  // normal path never shows any wait screen at all.
  if(!game.worldReady||!roomReady()){
   const err=entryError();if(err)throw new Error(err);
   setEntryPhase('wait');waitSince=performance.now();
   lastProgress=game.bootProgress;lastProgressAt=performance.now();
   entryWait.classList.add('minimal');
   waitActions.classList.remove('hidden');retryBtn.classList.add('hidden');
   waitText.textContent='Đang vào Vịnh Dương…';
   entryWait.classList.remove('hidden');syncOverlayAudio();
   let timer=0;
   const timeout=new Promise<never>((_,rej)=>{timer=setTimeout(()=>rej(new Error('entry-timeout')),ENTRY_TIMEOUT_MS) as any;});
   const roomP=online?new Promise<void>((resolve,reject)=>{
    const tick=()=>{
     if(seq!==entrySeq){resolve();return;}
     if(roomReady()){resolve();return;}
     const e=entryError();if(e){reject(new Error(e));return;}
     setTimeout(tick,120);};
    tick();}):Promise.resolve();
   try{await Promise.race([Promise.all([game.whenWorldReady(),roomP]),timeout]);}
   finally{clearTimeout(timer);}
   if(seq!==entrySeq)return; // cancelled while waiting
  }
  entryWait.classList.add('hidden');entryWait.classList.remove('minimal');
  game.input.endFrame(); // intro-skip E/Space/F must not fire on frame one
  setEntryPhase('done');
  // A layer can open mid-entry behind the intro/wait (home invite,
  // result/choice from the partner, Forward-reopened settings): the
  // sim must stay frozen behind it, not resume under the modal.
  game.paused=wasPaused||anyOverlayOpen()||mobileGate.classList.contains('open');
  finish();syncOverlayAudio();
 }catch(e:any){
  if(seq!==entrySeq)return;
  hideIntro();
  const msg=String(e?.message||'');
  if(msg==='join-rejected'){ // toast already shown; stay on the menu
   setEntryPhase('idle');syncHistoryClose('entry');
   game.paused=wasPaused||anyOverlayOpen()||mobileGate.classList.contains('open');}
  else if(msg==='entry-timeout'){
   showFullWait('Dựng thế giới quá lâu trên máy này. Thử lại hoặc về menu nhé.');
   toast('Dựng thế giới quá lâu. Bấm Thử lại để tải lại trang.');}
  else if(msg.startsWith('boot-failed')){
   showFullWait('Dựng thế giới gặp lỗi: '+game.bootError);
   toast('Dựng thế giới gặp lỗi. Bấm Thử lại để tải lại trang.');}
  else if(msg.startsWith('room-failed')){
   const detail=msg.slice('room-failed: '.length);
   showFullWait(detail+' Thử lại hoặc về menu nhé.');
   // Specific reason (wrong code / full / locked), not a generic line
   // overwriting the server's own error toast.
   toast(detail);
   entryRetryAction=()=>{void runEntry(btn,label,start,finish,online);};}
  else{
   showFullWait('Không vào được game: '+(msg||'lỗi không rõ')+'. Thử lại hoặc về menu nhé.');
   toast('Không vào được game: '+(msg||'lỗi không rõ')+'. Thử lại nhé.');}
  syncOverlayAudio();
 }finally{
  clearInterval(watchdog);
  if(seq===entrySeq){setEntryButtons(null);entryBusy=false;}}}
$('#solo').addEventListener('click',()=>{if(mobileGateBlocks())return;
 safeIdentity();
 void runEntry($('#solo'),'Đang vào Vịnh Dương',()=>{},()=>{game.startSolo();enterGame(true);});});
const netBusy=()=>game.mode==='online'&&(game.net.status==='connecting'||game.net.status==='connected'||game.net.status==='reconnecting');
$('#create').addEventListener('click',()=>{if(mobileGateBlocks()||netBusy())return;
 const id=safeIdentity();
 void runEntry($('#create'),'Đang tạo phòng riêng',()=>{
  // Connect immediately, intro over it: the room is never delayed or
  // lost behind the intro or the world build.
  game.startOnline();game.net.create(id.name,id.avatar,game.appearance,input('#roomName').value);},
  ()=>{enterGame();showLobby();},true);});
$('#join').addEventListener('click',()=>{if(mobileGateBlocks()||netBusy())return;const code=input('#joinCode').value.replace(/[^A-Za-z0-9]/g,'').toUpperCase();
 if(!/^[A-HJ-NP-Z2-9]{6}$/.test(code)){toast('Mã phòng gồm 6 ký tự dễ đọc (không chứa 0, O, 1, I).');return;}
 input('#joinCode').value=code;const id=safeIdentity();
 void runEntry($('#join'),'Đang tham gia phòng '+code,()=>{
  if(!game.net.join(code,id.name,id.avatar,game.appearance)){toast('Chưa tham gia được phòng '+code+'. Kiểm tra mã/mạng rồi thử lại.');return false;}
  game.startOnline();},
  ()=>{enterGame();showLobby();},true);});
$('#recent').addEventListener('click',()=>{if(mobileGateBlocks())return;const code=recentRoomCode();
 if(!code){toast('Chưa có phòng gần nhất.');return;}input('#joinCode').value=code;$('#join').dispatchEvent(new Event('click'));});
// Enter submits the field's action (disabled entry buttons no-op the
// synthetic click while an entry is already running).
for(const [field,btn] of [['#joinCode','#join'],['#roomName','#create'],['#playerName','#solo']] as const)
 input(field).addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();($(btn) as HTMLButtonElement).click();}});
// Name/avatar persist as soon as they change, not only on entry —
// editing then opening Settings/reloading used to lose them.
input('#playerName').addEventListener('change',()=>safeIdentity());
select('#avatar').addEventListener('change',()=>safeIdentity());
function showLobby(){pushLayer('lobby');lobby.classList.remove('hidden');game.paused=true;syncOverlayAudio();lobbySig='';renderLobby();
 lobby.focus({preventScroll:true});} // sim/input frozen in lobby: WASD/E/F used to drive the player behind the panel
let lobbySig='';
function quitToMenu(forget=false){cancelKeybindListening?.();returnToPause=null;document.exitPointerLock?.();
 game.audio.stopCinematic(.12); // outro/intro never rings over the menu
 document.querySelectorAll<HTMLElement>('#forgetRoomPause,#forgetRoomLobby').forEach(b=>{b.dataset.armed='';if(b.dataset.label0)b.textContent=b.dataset.label0;});
 document.querySelectorAll('.modal.open').forEach(m=>m.classList.remove('open'));
 if(phone.classList.contains('open'))togglePhone(false,false);
 const codeBefore=normRoomCode(game.net.code);
 const delivered=game.stopToMenu(forget);
 if(forget&&delivered&&codeBefore){
  // Forget really reached the server: drop every local pointer to that
  // room, or the save.lastRoom fallback above resurrects it as "recent".
  if(normRoomCode(game.save.lastRoom)===codeBefore){game.save.lastRoom='';game.flushPersist();}
  if(normRoomCode(lsGet('veloura-last-room'))===codeBefore)lsRemove('veloura-last-room');}hud.classList.add('hidden');lobby.classList.add('hidden');menu.classList.remove('hidden');menuBackdrop.classList.remove('hidden');game.paused=false;app.classList.remove('outro-open');syncOverlayAudio();syncVoiceUI();refreshBackupHint();resetHistory();
 // Never claim a server-side deletion that never reached the server:
 // forget/leave while disconnected keeps the seat (and the local
 // token/backup, so it can be retried once back online).
 if(forget)toast(delivered
  ?'Đã rời hẳn phòng và xóa ghế/bản sao lưu của bạn trên máy này. Nếu bạn là người cuối cùng, phòng đã bị xóa.'
  :'Chưa nối được máy chủ nên chưa xóa được ghế của bạn. Bản sao lưu vẫn còn trên máy này — vào lại phòng khi có mạng rồi rời hẳn lại nhé.');
 else if(!delivered)toast('Đã về menu, nhưng chưa báo được máy chủ nên ghế của bạn vẫn được giữ nguyên. Vào lại cùng mã để chơi tiếp.');}
performance.mark('veloura:ui-lobby');
await yieldMain();
// ---- Backup phòng: xuất/nhập file JSON + rời hẳn (2 chạm xác nhận) ----
function backupCode(){const typed=input('#joinCode').value.replace(/[^A-Za-z0-9]/g,'').toUpperCase();
 return normRoomCode(game.net.code)||normRoomCode(typed)||recentRoomCode();}
function refreshBackupHint(){const code=backupCode();const hint=$('#backupHint');if(!hint)return;
 hint.textContent=code&&game.net.hasRoomBackup(code)
  ?`Đã có sao lưu phòng ${code} trên máy này. Xuất file để gửi đồng đội khôi phục.`
  :'Phòng lưu dài hạn — mai vào lại cùng mã. Xuất file để giữ bản sao riêng.';
 const recent=recentRoomCode();
 $('#recent').textContent=recent?'Gần nhất · '+recent:'Phòng gần nhất';}
function exportBackup(){const code=backupCode();
 let json:string|null=null;
 try{json=code?game.net.exportRoomBackup(code):null;}catch{json=null;}
 if(!json){toast(code?`Chưa có bản sao lưu cho phòng ${code} trên máy này. Vào phòng một lần để game lưu bản sao lưu.`:'Chưa có phòng nào để xuất bản sao lưu. Tạo/vào phòng trước nhé.');return;}
 try{const blob=new Blob([json],{type:'application/json;charset=utf-8'});
 const a=document.createElement('a');a.href=URL.createObjectURL(blob);
 a.download=`veloura-room-${code}.json`;a.click();
 setTimeout(()=>URL.revokeObjectURL(a.href),4000);}
 catch{toast('Không xuất được file sao lưu trên trình duyệt này. Thử lại hoặc dùng trình duyệt khác nhé.');return;}
 // Clipboard is best-effort (permission/focus): only claim the copy
 // when it actually landed, the file download is the real export.
 const copied=navigator.clipboard?.writeText(json);
 if(copied)copied.then(
  ()=>toast(`Đã xuất bản sao lưu phòng ${code} (file veloura-room-${code}.json, đồng thời đã sao chép). Giữ file này riêng tư.`),
  ()=>toast(`Đã xuất bản sao lưu phòng ${code} (file veloura-room-${code}.json). Không sao chép tự động được. Giữ file này riêng tư.`));
 else toast(`Đã xuất bản sao lưu phòng ${code} (file veloura-room-${code}.json). Giữ file này riêng tư.`);}
async function importBackupFile(file:File){let text='';
 // Size gate before reading: a multi-GB "backup" must not be loaded into
 // memory just to be rejected by importRoomBackup afterwards.
 if(file.size>512*1024){toast('File sao lưu quá lớn, không phải bản sao lưu phòng VELOURA.');return;}
 try{const buf=new Uint8Array(await file.arrayBuffer());
  // A backup re-saved by Notepad/PowerShell may carry a UTF-8 BOM or be
  // UTF-16LE/BE ("Unicode"); file.text() would mojibake/reject those.
  const enc=buf[0]===0xff&&buf[1]===0xfe?'utf-16le':buf[0]===0xfe&&buf[1]===0xff?'utf-16be':'utf-8';
  text=new TextDecoder(enc).decode(buf);}catch{toast('Không đọc được file sao lưu.');return;}
 let res:ReturnType<typeof game.net.importRoomBackup>;
 try{res=game.net.importRoomBackup(text);}
 catch{toast('Không nhập được file sao lưu. File có thể đã hỏng — thử bản xuất khác nhé.');return;}
 if(!res.ok){toast(res.error);return;}
 // Keep the save's lastRoom in step so the code survives even if the
 // dedicated key is cleared before tomorrow's re-entry.
 game.save.lastRoom=res.code;game.persist();
 input('#joinCode').value=res.code;refreshBackupHint();
 // importRoomBackup's storage writes are best-effort (quota/private
 // mode swallows them): verify the backup actually landed before
 // claiming success, or the player trusts a restore that is not there.
 if(!game.net.hasRoomBackup(res.code)){
  toast(`Đọc được sao lưu phòng ${res.code} nhưng trình duyệt không lưu được (đầy bộ nhớ/chế độ riêng tư). Giải phóng dung lượng rồi nhập lại nhé.`);return;}
 toast(`Đã nhập bản sao lưu phòng ${res.code} (bản v${res.version}). Bấm Tham gia để vào/khôi phục phòng bằng mã này.`);}
function armForget(btn:HTMLElement){if(btn.dataset.armed==='1'){quitToMenu(true);return;}
 if(!btn.dataset.label0)btn.dataset.label0=btn.textContent||'';
 btn.dataset.armed='1';btn.textContent='Bấm lại để rời hẳn / xóa ghế của tôi';
 setTimeout(()=>{btn.dataset.armed='';if(btn.dataset.label0)btn.textContent=btn.dataset.label0;},5000);}
function renderLobby(){const s=game.state();
 const liveCode=normRoomCode(s.code);
 if(liveCode&&game.save.lastRoom!==liveCode){game.save.lastRoom=liveCode;game.persist();}
 const me=s.players.find((p:any)=>p.id===game.net.playerId);
 // Ping is NOT in the signature: it changes on almost every pong (~2s),
 // and rebuilding lobby innerHTML that often replaced the ready/enter/
 // forget buttons mid-click (click eaten, two-tap forget never armed).
 // Ping text is updated in place below instead.
 const sig=JSON.stringify([s.code,s.roomName,s.locked,s.netStatus,s.netError,s.reconnectAttempt,s.persistent,s.restored,s.hasRoomBackup,
  s.players.map((p:any)=>[p.id,p.name,p.avatar,p.host,p.ready,p.connected,p.mic])]);
 if(sig===lobbySig){
  const lp=lobby.querySelector('#lobbyPing');if(lp)lp.textContent=String(s.ping);
  for(const p of s.players){
   const el=lobby.querySelector(`[data-ping-for="${CSS.escape(p.id)}"]`);
   if(el)el.textContent=String(p.id===game.net.playerId?s.ping:p.ping);}
  return;}
 lobbySig=sig;
 // innerHTML rebuild drops keyboard focus to <body> whenever the room
 // state changes under a tabbing player; restore it by button id.
 const focusedId=lobby.contains(document.activeElement)
  ?(document.activeElement as HTMLElement).id:'';
 const invite=s.code?`${location.origin}${location.pathname}?room=${s.code}`:'';
 const statusLine=s.netStatus==='connected'?'Đã kết nối máy chủ':s.netStatus==='reconnecting'?`Mất kết nối — đang thử lại lần ${s.reconnectAttempt}, ghế được giữ 2 phút`
  :s.netStatus==='error'?'Không vào được phòng':'Đang kết nối máy chủ…';
 lobby.innerHTML=`<h2 style="margin-top:0">${esc(s.roomName||'Căn cứ Ánh Dương')}</h2><div class="small">Mã phòng</div><div class="code">${esc(s.code||'••••••')}</div>
 ${s.code?`<div class="room-badges">${s.persistent?'<span class="room-badge ok">Phòng lưu dài hạn · mai vào lại cùng mã</span>':'<span class="room-badge">Phòng tạm</span>'}${s.restored?'<span class="room-badge ok">Đã khôi phục từ bản lưu</span>':''}${s.hasRoomBackup?'<span class="room-badge">Đã có bản sao lưu trên máy này</span>':''}</div>`:''}
 <p class="small">${esc(statusLine)}${s.code?` • Ping <span id="lobbyPing">${s.ping}</span> ms`:''}</p>
 ${s.netStatus==='error'?`<p class="small" style="color:#e8a08a">${esc(s.netError||'Không vào được phòng.')}</p>
 <div class="row" style="margin-top:10px;flex-wrap:wrap"><button id="retryJoin">Thử lại</button><button id="lobbyQuit" class="ghost">Về menu chính</button></div>`:`
 <p class="small">Link mời: <span style="word-break:break-all">${esc(invite||'Đang tạo phòng…')}</span></p>
 <div class="col">${s.players.map((p:any)=>`<div class="card row" style="justify-content:space-between"><span>${esc(p.avatar)} <b>${esc(p.name)}</b> ${p.host?'(chủ phòng)':''}${p.id===game.net.playerId?' (bạn)':''}<br><span class="small">${p.connected?'Đang kết nối':'Mất kết nối — giữ ghế 2 phút'} • Ping <span data-ping-for="${esc(p.id)}">${p.id===game.net.playerId?s.ping:p.ping}</span> ms • Mic ${p.mic?'bật':'tắt'}</span></span><b>${p.ready?'✓ Sẵn sàng':'Chưa sẵn sàng'}</b></div>`).join('')||'<p>Đang kết nối máy chủ…</p>'}</div>
 <div class="row" style="margin-top:14px;flex-wrap:wrap"><button id="readyBtn" ${me?'':'disabled'}>${me?.ready?'Hủy sẵn sàng':'Sẵn sàng'}</button><button id="copyInvite" class="secondary" ${s.code?'':'disabled'}>Sao chép link mời</button><button id="copyCode" class="secondary" ${s.code?'':'disabled'}>Sao chép mã</button><button id="lockBtn" class="ghost" ${s.isHost?'':'disabled title="Chỉ chủ phòng khóa được phòng"'}>${s.locked?'Mở khóa phòng':'Khóa phòng'}</button><button id="enterWorld">Vào thành phố</button><button id="exportBackupLobby" class="secondary" ${s.code?'':'disabled'}>Xuất bản sao lưu</button><button id="lobbyQuit" class="ghost">Về menu (giữ phòng)</button><button id="forgetRoomLobby" class="ghost danger">Rời hẳn / xóa ghế của tôi</button></div>
 <p class="small">Về menu vẫn giữ phòng: mai nhập lại cùng mã để chơi tiếp, ghế của bạn còn đó trừ khi đồng đội mời người mới vào đúng ghế trống ấy. Rời hẳn sẽ xóa ghế của bạn ngay (người cuối cùng rời hẳn thì phòng bị xóa). Phòng tối đa 2 người. Người thứ ba sẽ bị từ chối rõ ràng.${s.locked?' Phòng đang khóa: người mới không vào được, đồng đội cũ vẫn nối lại được.':''}</p>`}`;
 const retryBtn=$('#retryJoin');if(retryBtn)retryBtn.addEventListener('click',()=>{game.netError='';game.net.retry();lobbySig='';renderLobby();});
 const quitBtn=$('#lobbyQuit');if(quitBtn)quitBtn.addEventListener('click',()=>quitToMenu(false));
 const readyBtn=$('#readyBtn');if(readyBtn)readyBtn.addEventListener('click',()=>game.net.send({type:'ready',ready:!me?.ready}));
 const lockBtn=$('#lockBtn');if(lockBtn)lockBtn.addEventListener('click',()=>{if(s.isHost)game.net.send({type:'lock',locked:!s.locked});});
 const enterBtn=$('#enterWorld');if(enterBtn)enterBtn.addEventListener('click',()=>{lobby.classList.add('hidden');game.paused=game.playing&&anyOverlayOpen();syncOverlayAudio();game.input.endFrame();relock();game.onboardingToast();});
 const copy=async(text:string)=>{if(!text)return;toast(await copyText(text)?'Đã sao chép.':'Không sao chép tự động được — hãy chọn và sao chép thủ công: '+text);};
 const ci=$('#copyInvite');if(ci)ci.addEventListener('click',()=>copy(invite));
 const cc=$('#copyCode');if(cc)cc.addEventListener('click',()=>copy(s.code));
 const eb=$('#exportBackupLobby');if(eb)eb.addEventListener('click',exportBackup);
 const fr=$('#forgetRoomLobby');if(fr)fr.addEventListener('click',()=>armForget(fr));
 if(focusedId){const again=document.getElementById(focusedId) as HTMLElement|null;
  if(again&&lobby.contains(again)&&!(again as HTMLButtonElement).disabled)
   again.focus({preventScroll:true});}}
// Re-render the lobby the moment the connection state changes (join rejected,
// reconnecting, welcomed) instead of waiting for the 240ms UI interval — a
// failed join must show the error + retry/menu buttons immediately, never an
// empty lobby with no way back.
{const prevStatus=game.net.onStatus,prevError=game.net.onError;
 game.net.onStatus=(st,detail)=>{prevStatus(st,detail);if(!lobby.classList.contains('hidden'))renderLobby();};
 game.net.onError=m=>{prevError(m);if(!lobby.classList.contains('hidden'))renderLobby();};}
performance.mark('veloura:ui-entry');
await yieldMain();
// ---- Toast + subtitle queues ----
// Both used to be single-slot: a second toast/subtitle overwrote the
// first mid-read (level-up + wanted + chop-shop in one second meant
// two messages silently vanished), and toast/subtitle stacked on top
// of each other at the bottom centre. Now: FIFO queues with dedupe
// and caps, reading time scaled by length, mission subtitles jump
// ahead of queued NPC lines (never cut the line on screen), stale
// NPC lines are dropped if the player already walked away, and the
// toast lifts above the subtitle while both are visible.
const toastQueue:string[]=[];let toastCurrent='',toastTimer=0;
function toast(m:string){
 if(!m||m===toastCurrent||toastQueue[toastQueue.length-1]===m)return;
 toastQueue.push(m);
 if(toastQueue.length>5)toastQueue.splice(0,toastQueue.length-5);
 // Badge must track arrivals during the current toast, not only the
 // queue length at the moment it started showing.
 if(toastCurrent)$('#toast').dataset.queue='+'+toastQueue.length;
 pumpToast();}
function pumpToast(){
 if(toastCurrent||!toastQueue.length)return;
 toastCurrent=toastQueue.shift()!;
 const t=$('#toast');t.textContent=toastCurrent;
 document.body.classList.add('has-toast'); // stagger anchor vs mech/housing
 t.dataset.queue=toastQueue.length?'+'+toastQueue.length:'';
 t.classList.add('show');
 const ms=Math.min(7000,Math.max(3000,1800+toastCurrent.length*45));
 clearTimeout(toastTimer);
 toastTimer=setTimeout(()=>{
  t.classList.remove('show');toastCurrent='';
  if(!toastQueue.length)document.body.classList.remove('has-toast');
  toastTimer=setTimeout(pumpToast,200) as any;},ms) as any;}
game.events.on('toast',toast);
type SubtitleLine={name:string;text:string;kind?:string;x?:number;z?:number};
const subtitleQueue:SubtitleLine[]=[];
let subtitleTimer=0,subtitleCurrent:SubtitleLine|null=null;
let subtitleAnchor:{x:number;z:number}|null=null;
let subtitleHeld=false,subtitleEndsAt=0,subtitleRemainingMs=0;
// A modal/LUMA/lobby/intro layer owns the screen: the subtitle must
// neither paint over it (CSS z-index sits below modal/phone now) nor
// burn its reading time behind it. DOM-only check: this runs from a
// 250ms interval registered before anyOverlayOpen is initialised.
function subtitleOverlayOpen(){
 return !!document.querySelector('.modal.open')
  ||!!document.querySelector('#phone.open')
  ||!document.getElementById('lobby')?.classList.contains('hidden')
  ||!introEl.classList.contains('hidden')
  ||!entryWait.classList.contains('hidden')
  ||mobileGate.classList.contains('open');}
function hideSubtitle(){
 subtitle.classList.remove('show','mission');
 document.body.classList.remove('has-subtitle','subtitle-held');
 subtitleAnchor=null;subtitleCurrent=null;clearTimeout(subtitleTimer);
 subtitleHeld=false;subtitleRemainingMs=0;
 pumpSubtitle();}
function pumpSubtitle(){
 if(subtitleCurrent||!subtitleQueue.length)return;
 if(subtitleOverlayOpen())return; // queued line waits for a clear screen
 const d=subtitleQueue.shift()!;
 const mission=d.kind==='mission';
 // NPC line queued while the player walked off: drop it, don't
 // subtitle a conversation happening 30 m behind them.
 if(!mission&&Number.isFinite(d.x)&&Number.isFinite(d.z)
  &&Math.hypot(game.pos.x-d.x!,game.pos.z-d.z!)>11){pumpSubtitle();return;}
 subtitleCurrent=d;
 $('#subtitleName').textContent=d.name;
 $('#subtitleText').textContent=d.text.replace(/\n+/g,' ');
 subtitle.classList.toggle('mission',mission);subtitle.classList.add('show');
 document.body.classList.add('has-subtitle');
 subtitleAnchor=!mission&&Number.isFinite(d.x)&&Number.isFinite(d.z)
  ?{x:d.x!,z:d.z!}:null;
 clearTimeout(subtitleTimer);
 const ms=Math.min(mission?14000:9000,
  Math.max(mission?6000:3500,2200+d.text.length*55));
 subtitleEndsAt=performance.now()+ms;subtitleRemainingMs=ms;
 subtitleTimer=setTimeout(hideSubtitle,ms) as any;}
game.events.on('dialogue',d=>{
 if(subtitleCurrent?.name===d.name&&subtitleCurrent?.text===d.text)return;
 if(subtitleQueue.some(q=>q.name===d.name&&q.text===d.text))return;
 if(d.kind==='mission'){
  // Ahead of queued NPC chatter, behind any queued mission line.
  const at=subtitleQueue.findIndex(q=>q.kind!=='mission');
  if(at<0)subtitleQueue.push(d);else subtitleQueue.splice(at,0,d);
 }else{
  subtitleQueue.push(d);
  // Cap NPC backlog: drop the oldest NPC lines, keep mission lines.
  let npc=subtitleQueue.filter(q=>q.kind!=='mission').length;
  for(let i=0;i<subtitleQueue.length&&npc>3;){
   if(subtitleQueue[i].kind!=='mission'){subtitleQueue.splice(i,1);npc--;}
   else i++;}
 }
 // A mission line must not wait out a just-started NPC line (up to
 // 9 s): it preempts NPC chatter on screen, never another mission line.
 if(d.kind==='mission'&&subtitleCurrent&&subtitleCurrent.kind!=='mission')hideSubtitle();
 else pumpSubtitle();});
setInterval(()=>{
 const held=subtitleOverlayOpen();
 if(held&&!subtitleHeld){subtitleHeld=true;
  document.body.classList.add('subtitle-held');
  if(subtitleCurrent){ // freeze the reading clock behind the modal
   subtitleRemainingMs=Math.max(0,subtitleEndsAt-performance.now());
   clearTimeout(subtitleTimer);}}
 else if(!held&&subtitleHeld){subtitleHeld=false;
  document.body.classList.remove('subtitle-held');
  if(subtitleCurrent){
   subtitleEndsAt=performance.now()+subtitleRemainingMs;
   clearTimeout(subtitleTimer);
   subtitleTimer=setTimeout(hideSubtitle,subtitleRemainingMs) as any;}
  else pumpSubtitle();}
 if(!held&&subtitleAnchor&&Math.hypot(game.pos.x-subtitleAnchor.x,game.pos.z-subtitleAnchor.z)>9)hideSubtitle();},250);
// Controls hint: full strength while learning, then fades to a quiet
// reminder instead of shouting over the city forever. New players
// (first mission unfinished) keep it longer. Re-armed on each entry.
let controlsHintTimer=0;
function armControlsHint(){
 const hint=$('#controlsHint');if(!hint)return;
 hint.classList.remove('faded');
 clearTimeout(controlsHintTimer);
 const learning=!game.save.completed.includes('c1m1');
 controlsHintTimer=setTimeout(()=>hint.classList.add('faded'),
  learning?30000:9000) as any;}
// Clipboard with a fallback: navigator.clipboard is undefined on
// insecure origins / file:// and rejects without focus, which left
// invite copying silently dead there. The textarea path still works.
async function copyText(text:string):Promise<boolean>{
 if(!text)return false;
 try{
  if(navigator.clipboard?.writeText){
   await navigator.clipboard.writeText(text);return true;}
 }catch{/* fall through to the legacy path */}
 try{
  const ta=document.createElement('textarea');
  ta.value=text;ta.setAttribute('readonly','');
  ta.style.position='fixed';ta.style.opacity='0';
  const prevFocus=document.activeElement as HTMLElement|null;
  document.body.appendChild(ta);ta.select();
  const ok=document.execCommand('copy');ta.remove();
  if(prevFocus?.isConnected)prevFocus.focus({preventScroll:true});
  return ok;
 }catch{return false;}}
performance.mark('veloura:ui-history');
await yieldMain();
// ---- History API layers ----
// Browser Back closes the top UI layer first (modal/phone/settings/
// pause/credits/mobile gate), then leaves gameplay to the menu (room and
// save kept), and only at the menu root does Back leave the site.
// Forward reopens a named layer. URLs never change, so ?room= invite
// links and refresh keep working exactly as before.
let histDepth=0,histSuppress=false,histResetting=false,histReopening=false,histQueuedBacks=0;
try{history.replaceState({veloura:'menu',depth:0},'',location.href);}catch{/* file:// */ }
function pushLayer(name:string){
 if(histResetting||histReopening)return;
 histDepth++;
 try{history.pushState({veloura:name,depth:histDepth},'',location.href);}catch{/* ignore */ }}
function replaceLayer(name:string){
 // Handoff (phone->Gara/Settings, settings->credits): the new layer
 // takes over the current history entry. Closing the old layer with
 // syncHistoryClose queued a history.back() that landed AFTER the
 // new layer's pushState, so the stack pointed one entry too deep:
 // Back from Gara ate the game entry and the next Back left the site.
 if(histResetting||histReopening)return;
 try{history.replaceState({veloura:name,depth:histDepth},'',location.href);}catch{/* ignore */ }}
function syncHistoryClose(name:string){
 if(histResetting||histDepth<=0)return;
 const cur=(history.state as any)?.veloura;
 if(cur!==name){
  // A previous close's history.back() is still in flight (rapid
  // sheet->phone close): the current entry still names the layer
  // above this one. Queue another back for when it lands instead of
  // dropping this close — dropping it left a dead phone entry whose
  // Back quit to the menu.
  if(histSuppress){histQueuedBacks++;histDepth--;}
  return;}
 histSuppress=true;histDepth--;
 try{history.back();}catch{histSuppress=false;}}
function resetHistory(){
 histQueuedBacks=0;
 if(histDepth<=0)return;
 histResetting=true;histSuppress=true;
 const d=histDepth;histDepth=0;
 try{history.go(-d);}catch{histSuppress=false;}
 setTimeout(()=>{histResetting=false;},0);}
// The LUMA sheet is its own history layer: without an entry, Back
// closing the sheet consumed the phone entry and the next Back ate
// the game entry — after that, Back in gameplay left the site
// instead of returning to the menu (caught in browser click test).
function openSheet(focusSheet=false){const sh=$('#phoneSheet');
 if(!sh.classList.contains('open')){pushLayer('phoneSheet');sh.classList.add('open');}
 if(focusSheet)$('#phoneBack').focus({preventScroll:true});}
function closeSheet(){const sh=$('#phoneSheet');
 if(sh.classList.contains('open')){
  const focusWasInSheet=sh.contains(document.activeElement);
  sh.classList.remove('open');syncHistoryClose('phoneSheet');
  if(focusWasInSheet){
   const title=$('#phoneAppTitle').textContent;
   (phone.querySelector(`.phone-grid [data-app="${title}"]`) as HTMLElement|null)
    ?.focus({preventScroll:true});}}}
function closeTopLayer():boolean{
 // Intro/entryWait cover everything else: Back cancels the entry to
 // the menu (never exits the site), and Back during a manual intro
 // replay just closes the replay, resuming what was underneath.
 if(entryBusy||entryPhase==='intro'||entryPhase==='wait'||entryPhase==='error'){
  cancelEntryToMenu(true);return true;}
 if(!introEl.classList.contains('hidden')){hideIntro(.12,true);return true;}
 if(mobileGate.classList.contains('open')){hideMobileGate();return true;}
 if(creditsModal.classList.contains('open')){closeCredits();return true;}
 const top=topOpenModal();
 if(top){if(top.dataset.locked)return true;closeModal(top);return true;}
 if(phone.classList.contains('open')){
  if($('#phoneSheet').classList.contains('open')){$('#phoneSheet').classList.remove('open');return true;} // entry already popped
  togglePhone(false);return true;}
 if(!lobby.classList.contains('hidden')){quitToMenu(false);return true;}
 return false;}
function reopenLayer(name:string){
 // Forward reuses the existing history entry; opening the layer must
 // not push a duplicate entry (depth drift verified in browser test).
 histReopening=true;
 try{reopenLayerInner(name);}finally{histReopening=false;}}
function reopenLayerInner(name:string){
 if(name==='phone'){if(game.playing)togglePhone(true);return;}
 if(name==='phoneSheet'){if(game.playing){if(!phone.classList.contains('open'))togglePhone(true);openSheet();}return;}
 if(name==='credits'){openCredits();return;}
 if(name==='mobileGate'){showMobileGate();return;}
 const m=document.getElementById(name);
 // Forward must not resurrect one-shot layers: a stale choice/result/
 // home-invite (already answered) or pause over the menu after quit.
 if(m?.dataset.locked||name==='resultModal')return;
 if(name==='pause'&&!game.playing)return;
 if(m&&m.classList.contains('modal')&&!m.classList.contains('open')){
  if(name==='customize')buildCustomize();
  if(name==='garage')buildGarage();
  openModal(m);}}
addEventListener('popstate',e=>{
 const st=e.state as any;
 const target=typeof st?.depth==='number'?st.depth:0;
 if(histSuppress){histDepth=target;
  if(histQueuedBacks>0&&!histResetting){histQueuedBacks--;
   try{history.back();}catch{histSuppress=false;histQueuedBacks=0;}}
  else histSuppress=false;
  return;}
 const goingBack=target<histDepth;
 histDepth=target;
 try{
  if(goingBack){
   if(closeTopLayer()){
    // Back landed on the phone/sheet entry but the phone UI is closed
    // (Gara/Settings took over the sheet entry): reopen it, or the
    // next Back would find no layer and quit to the menu.
    if(game.playing&&!phone.classList.contains('open')
     &&(st?.veloura==='phone'||st?.veloura==='phoneSheet'))
     reopenLayer(st.veloura);
    return;}
   if(game.playing){quitToMenu(false);return;}
   // Menu root: do nothing — the next Back leaves the site.
  }else if(st?.veloura&&st.veloura!=='menu'&&st.veloura!=='game'&&st.veloura!=='lobby'){
   reopenLayer(st.veloura);
  }
 }catch{/* layer not ready yet during load */ }});
performance.mark('veloura:ui-toast-history');
await yieldMain();
// ---- Cursor / pointer-lock lifecycle ----
// Gameplay = pointer locked (cursor hidden, mouse look). Any overlay
// (pause/settings/phone/dialogue/result) = cursor visible. Closing the
// last overlay while playing must hand the mouse back to the game
// immediately — the old code only unpaused, leaving a visible cursor and
// no mouse-look until the player happened to click the canvas.
let returnToPause:HTMLElement|null=null;
// Set by the keybind-remap block below: closing Settings (X/Esc/Back/
// backdrop/handoff) while a rebind is listening must cancel the capture,
// or the next key pressed in the menu/game silently remaps + is eaten.
let cancelKeybindListening:(()=>void)|null=null;
let relockTimer=0;
const anyOverlayOpen=()=>!!document.querySelector('.modal.open')||phone.classList.contains('open')||!lobby.classList.contains('hidden');
// Pause/LUMA/settings (and lobby/credits/mobile gate/intro) over live
// play must not leave the driving engine + music at full level: Game's
// fixed update stops while paused, so the audio graph keeps its last
// state unless the UI tells it. One sync point, called on every layer
// transition; menu settings stay unducked so sliders can be auditioned.
function syncOverlayAudio(){
 game.audio.setOverlayDucked(game.playing&&(
  anyOverlayOpen()||mobileGate.classList.contains('open')
  ||!introEl.classList.contains('hidden')
  ||!entryWait.classList.contains('hidden')));}
function relock(){
 if(!game.playing||game.paused||anyOverlayOpen()||!lobby.classList.contains('hidden'))return;
 const canvas=game.renderer.domElement;
 if(document.pointerLockElement===canvas)return;
 try{const r=lockPointer(canvas);
  // Chrome rejects relock for ~1.3s after an Esc exit; retry once so
  // Resume right after Esc still ends locked instead of cursor-visible.
  if(r&&typeof r.catch==='function')r.catch(()=>{clearTimeout(relockTimer);
   relockTimer=setTimeout(()=>relock(),1450) as any;});
 }catch{/* pointer lock unavailable: drag-look still works */}
}
function openModal(m:HTMLElement,fromPause=false,replace=false){
 if(fromPause)returnToPause=m;
 if(m===settings)refreshBackupHint();
 if(!m.classList.contains('open')){
  if(replace)replaceLayer(m.id);else pushLayer(m.id);
  rememberOpener(m);}
 stampOpen(m);m.classList.add('open');game.paused=game.playing;document.exitPointerLock?.();
 syncOverlayAudio();
 if(m===pause)refreshPauseAbandon(); // pointer-unlock Esc path never refreshed it
 if(m===settings)syncSettingsEnv();
 if(m.dataset.locked)focusPanel(m);else focusFirst(m);}
function closeModal(m:HTMLElement){
 if(m===settings)cancelKeybindListening?.();
 syncHistoryClose(m.id);
 m.classList.remove('open');
 if(returnToPause===m){returnToPause=null;
  if(game.playing){stampOpen(pause);pause.classList.add('open');refreshPauseAbandon();game.paused=true;
   syncOverlayAudio(); // settings -> pause: bed stays ducked
   focusFirst(pause);return;}}
 game.paused=game.playing&&anyOverlayOpen();
 syncOverlayAudio();
 restoreFocus(m);
 if(game.playing&&!game.paused)relock();
}
// Esc while pointer-locked exits the lock and Chrome swallows the keydown,
// so the unlock itself is the pause signal. Intentional unlocks (opening
// an overlay) already have that overlay open and are ignored here; the
// lobby keeps its cursor for room management.
game.events.on('state',(st:any)=>{
 if(st?.pointerUnlocked&&game.playing&&!anyOverlayOpen()&&lobby.classList.contains('hidden'))
  openModal(pause);});
$('#settingsBtn').addEventListener('click',()=>openModal(settings));
$('#hudSettingsBtn').addEventListener('click',()=>openModal(settings));$('#customizeBtn').addEventListener('click',()=>{buildCustomize();openModal(customize);});
$('#garageBtn').addEventListener('click',()=>{buildGarage();openModal(garage);});$('#pauseBtn').addEventListener('click',()=>openModal(pause));
$('#phoneBtn').addEventListener('click',()=>togglePhone());$('#phoneClose').addEventListener('click',()=>togglePhone(false));
$('#phoneBack').addEventListener('click',closeSheet);
function togglePhone(force?:boolean,relockAfter=true,handoff=false){
 const wasOpen=phone.classList.contains('open');
 phone.classList.toggle('open',force);
 const isOpen=phone.classList.contains('open');
 if(isOpen&&!wasOpen){pushLayer('phone');rememberOpener(phone);}
 if(!isOpen&&wasOpen&&!handoff){
  // In-app actions close the phone with the sheet still open: syncing
  // only 'phone' mismatched the current phoneSheet entry and leaked
  // both entries, so the next Back quit to the menu. Close the sheet
  // layer first; the phone sync queues behind its traversal.
  if($('#phoneSheet').classList.contains('open'))closeSheet();
  syncHistoryClose('phone');}
 $('#phoneBtn').setAttribute('aria-expanded',String(isOpen));
 game.paused=game.playing&&anyOverlayOpen();
 syncOverlayAudio();
 if(!isOpen){$('#phoneSheet').classList.remove('open');
  if(wasOpen)restoreFocus(phone);
  if(relockAfter&&game.playing&&!game.paused)relock();}
 else{document.exitPointerLock?.();
  if(!wasOpen){
   const last=lastPhoneApp
    ?phone.querySelector<HTMLElement>(`.phone-grid [data-app="${lastPhoneApp}"]`)
    :null;
   if(last&&!$('#phoneSheet').classList.contains('open'))
    last.focus({preventScroll:true});
   else focusFirst(phone);}}}
let micBusy=false;
let voiceUiSig='';
function syncVoiceUI(){const v=game.voice;const on=v.micLive;
 // Solo has nobody to talk to: mic is disabled there (aria-disabled +
 // guard toast, so the attempt still explains itself instead of a
 // dead button or a pointless permission prompt).
 const soloMic=game.mode!=='online';
 const sig=[game.mode,v.state,v.enabled,on,v.speaking,v.ptt,v.deafened].join('|');
 if(sig===voiceUiSig)return;voiceUiSig=sig;
 // requesting/error precede !enabled: enable() leaves enabled=false while
 // asking and after a denial, so checking !enabled first hid both states
 // behind a plain 'Mic tắt' (verified in E2E mic-denied flow).
 $('#micLabel').textContent=soloMic?'Mic · cần phòng'
  :v.state==='requesting'?'Đang xin quyền…'
  :v.state==='failed'||v.state==='error'?'Mic lỗi · bấm gọi lại'
  :!v.enabled?'Mic tắt'
  :v.state==='connecting'?'Đang nối mic…'
  :on?(v.speaking?'Đang nói':'Mic bật'):v.ptt?'Giữ T để nói':'Mic tắt tiếng';
 const micBtn=$('#micBtn');
 micBtn.classList.toggle('on',on&&!soloMic);micBtn.classList.toggle('off',!on||soloMic);
 micBtn.classList.toggle('is-disabled',soloMic);
 $('#micBtn').setAttribute('aria-pressed',String(on&&!soloMic));
 micBtn.setAttribute('aria-disabled',String(soloMic));
 micBtn.title=soloMic?'Mic chỉ dùng khi chơi cùng phòng':'Bật / tắt mic (V)';
 micBtn.setAttribute('aria-label',soloMic
  ?'Mic không dùng khi chơi một mình':'Bật hoặc tắt mic');
 (micBtn as HTMLElement).style.boxShadow=!soloMic&&v.speaking?'0 0 0 2px rgba(150,200,140,.75)':'';
 $('#deafenLabel').textContent=v.deafened?'Loa tắt':'Loa bật';
 $('#deafenBtn').setAttribute('aria-pressed',String(v.deafened));
 $('#deafenBtn').classList.toggle('on',!v.deafened&&v.state==='connected');$('#deafenBtn').classList.toggle('off',v.deafened);}
$('#micBtn').addEventListener('click',async()=>{
 if(game.mode!=='online'){
  if(game.voice.enabled)game.voice.disable(); // never transmit solo
  voiceUiSig='';syncVoiceUI();
  toast('Mic chỉ dùng khi chơi cùng phòng. Tạo hoặc tham gia phòng để nói với đồng đội.');
  return;}
 if(micBusy)return;micBusy=true;syncVoiceUI();
 try{if(!game.voice.enabled){const ok=await game.voice.enable();if(ok){await game.voice.call();refreshMicDevices();}}
  // Voice failed/error is not terminal: Mic retries the call (fresh ICE
  // budget) instead of only toggling mute on a dead peer connection.
  else if(game.voice.state==='failed'||game.voice.state==='error'){
   game.voice.setMuted(false);
   const ok=await game.voice.enable();if(ok)await game.voice.call();}
  else game.voice.setMuted(!game.voice.muted);}finally{micBusy=false;syncVoiceUI();}});
$('#deafenBtn').addEventListener('click',()=>{game.voice.setDeafened(!game.voice.deafened);syncVoiceUI();});
game.voice.onSpeaking=()=>syncVoiceUI();
async function refreshMicDevices(){const list=await game.voice.listDevices();if(!list.length)return;
 const sel=select('#micDevice');const cur=game.voice.deviceId;
 sel.innerHTML='<option value="">Mặc định hệ thống</option>'+list.map(d=>`<option value="${esc(d.deviceId)}">${esc(d.label)}</option>`).join('');
 sel.value=[...sel.options].some(o=>o.value===cur)?cur:'';}
$('#resume').addEventListener('click',()=>closeModal(pause));
// Esc -> pause -> abandon: an auto-started world event must always be
// escapable even if its point is unreachable. Button only shows while
// a run is active; label refreshes on every pause open.
function refreshPauseAbandon(){const b=$('#pauseAbandon');
 const rv=game.runView();
 b.classList.toggle('hidden',!rv);
 if(rv)b.textContent='Bỏ: '+rv.title+' (G)';}
$('#pauseAbandon').addEventListener('click',()=>{game.abandonRun();closeModal(pause);});
$('#pauseBtn').addEventListener('click',refreshPauseAbandon);
$('#pauseSettings').addEventListener('click',()=>{pause.classList.remove('open');openModal(settings,true);});
$('#pauseCustomize').addEventListener('click',()=>{pause.classList.remove('open');buildCustomize();openModal(customize,true);});
// "Lưu ngay" must tell the truth: flushPersist swallows store errors
// (quota/private mode), so the old unconditional success toast could
// send the player away believing progress was safe when nothing landed.
function saveLanded():boolean{
 const raw=lsGet('veloura-save');
 if(!raw||raw.length>2_000_000)return false;
 let p:any;try{p=JSON.parse(raw);}catch{return false;}
 if(!p||typeof p!=='object'||Array.isArray(p))return false;
 const sv:any=game.save;
 return p.money===sv.money&&p.xp===sv.xp&&p.name===sv.name
  &&Array.isArray(p.completed)&&p.completed.length===(sv.completed?.length??-1)
  &&p.campaign?.mission===sv.campaign?.mission
  &&p.campaign?.chapter===sv.campaign?.chapter
  &&Math.abs((p.position?.x??NaN)-sv.position.x)<.01
  &&Math.abs((p.position?.z??NaN)-sv.position.z)<.01;}
$('#saveNow').addEventListener('click',()=>{
 game.persist();game.flushPersist();
 if(!saveLanded()){
  // Quota recovery, disposable data first: benchmark history is the
  // only main-owned key that can be sacrificed for the real save.
  lsRemove('veloura-benchmark-history-v1');
  game.flushPersist();}
 if(!saveLanded()){
  // Last resort: the store dedupes identical payloads, so a save key
  // cleared/corrupted externally after the last write is never
  // rewritten by flush alone. Write the current save directly
  // (checksum-less legacy shape is accepted on load and re-checksummed
  // by the next normal store); a quota throw leaves the old key intact.
  try{const clean:any={...game.save,version:3};
   for(const k of['life','story'])
    if(clean[k]&&typeof clean[k]==='object'&&'__norm' in clean[k]){
     clean[k]={...clean[k]};delete clean[k].__norm;}
   lsSet('veloura-save',JSON.stringify(clean));}catch{/* still blocked: warn below */}}
 toast(saveLanded()
  ?'Đã lưu tiến trình trên trình duyệt này.'
  :'Chưa lưu được tiến trình: bộ nhớ trình duyệt đã đầy hoặc bị chặn (chế độ riêng tư). Hãy giải phóng dung lượng/tắt chế độ riêng tư rồi lưu lại — đừng đóng tab vội.');});
$('#exportBackup').addEventListener('click',exportBackup);
$('#exportBackupPause').addEventListener('click',()=>{if(game.mode!=='online'){toast('Xuất bản sao lưu phòng cần đang ở trong phòng (hoặc xuất từ menu chính).');return;}exportBackup();});
$('#importBackupBtn').addEventListener('click',()=>input('#importBackupFile').click());
input('#importBackupFile').addEventListener('change',()=>{const f=input('#importBackupFile').files?.[0];if(f)importBackupFile(f);input('#importBackupFile').value='';});
input('#joinCode').addEventListener('input',refreshBackupHint);
$('#forgetRoomPause').addEventListener('click',e=>{if(game.mode!=='online'){toast('Bạn đang chơi một mình, không có phòng để rời hẳn.');return;}armForget(e.currentTarget as HTMLElement);});
refreshBackupHint();
$('#quit').addEventListener('click',()=>{pause.classList.remove('open');quitToMenu();});
// settings wiring
function syncSliderOutputs(){
 const pct=(id:string,out:string)=>{const n=$(out);if(n)n.textContent=Math.round(Number(input(id).value)*100)+'%';};
 pct('#masterVol','#masterVolOut');pct('#musicVol','#musicVolOut');pct('#sfxVol','#sfxVolOut');pct('#ambientVol','#ambientVolOut');pct('#voiceVol','#voiceVolOut');
 pct('#subtitleSize','#subtitleSizeOut');
 const so=$('#sensOut');if(so)so.textContent=Number(input('#sens').value).toFixed(1).replace('.',',')+'×';
 const fo=$('#fovOut');if(fo)fo.textContent=Math.round(Number(input('#fov').value))+'°';}
// Subtitle size applies through one CSS variable (style.css #subtitle);
// called on boot and on slider input so the change is visible at once.
function applySubtitleScale(){
 const raw=game.save.settings?.subtitleScale;
 const scale=typeof raw==='number'&&Number.isFinite(raw)
  ?Math.min(1.6,Math.max(.8,raw)):1;
 document.documentElement.style.setProperty('--subtitle-scale',String(scale));}
const KEYBIND_LABELS:Record<KeybindAction,string>={forward:'Đi tới',back:'Đi lùi',
 left:'Sang trái',right:'Sang phải',interact:'Tương tác',vehicle:'Lên / xuống xe',
 jump:'Nhảy · phanh tay',sprint:'Chạy nhanh'};
function syncKeybindButtons(){
 const binds=sanitizeKeybinds(game.save.settings?.keybinds);
 for(const a of KEYBIND_ACTIONS){
  const btn=document.querySelector<HTMLButtonElement>(`[data-kb="${a}"]`);
  if(btn&&!btn.classList.contains('listening'))btn.textContent=keyLabel(binds[a]);}}
// Display-side sanitize: migration already cleans the save at load, but
// a settings object mutated/corrupted in memory (or a future field) must
// never crash Settings open (cq.scale.toFixed on a string/null did) or
// show a slider value that silently overwrites the real one on touch.
const setNum=(v:unknown,fb:number,min:number,max:number)=>
 typeof v==='number'&&Number.isFinite(v)?Math.min(max,Math.max(min,v)):fb;
function syncSettingsControls(){
 // Every control shows the CURRENT saved value on open, not just the
 // boot-time one (quality/fps can change via API/save migration; a
 // fpsCap outside the preset options used to render a blank select).
 const st=game.save.settings||{};
 const q=typeof st.quality==='string'?st.quality:'auto';
 select('#quality').value=[...select('#quality').options].some(o=>o.value===q)?q:'auto';
 const cap=String(Math.round(setNum(st.fpsCap,0,0,240)));
 if(![...select('#fpsCap').options].some(o=>o.value===cap)){
  const opt=document.createElement('option');opt.value=cap;opt.textContent=cap;
  select('#fpsCap').appendChild(opt);}
 select('#fpsCap').value=cap;
 // AudioManager is authoritative for master/mute (N toggles it in
 // gameplay); the save mirror follows via onSettingsChanged.
 input('#masterVol').value=String(setNum(game.audio.settings.master,1,0,1));
 input('#muteToggle').checked=game.audio.settings.muted===true;
 input('#musicVol').value=String(setNum(st.music,.45,0,1));input('#sfxVol').value=String(setNum(st.sfx,.7,0,1));
 input('#ambientVol').value=String(setNum(game.audio.settings.ambient,.7,0,1));
 input('#sens').value=String(setNum(st.sensitivity,1,.4,1.8));input('#shake').checked=st.cameraShake!==false;
 input('#slowTiming').checked=st.slowTiming===true;
 input('#invertY').checked=st.invertY===true;
 input('#fov').value=String(setNum(st.fov,58,50,90));
 input('#subtitleSize').value=String(setNum(st.subtitleScale,1,.8,1.6));
 input('#colorblindObjective').checked=st.colorblindObjective===true;
 document.body.classList.toggle('colorblind-objective',st.colorblindObjective===true);
 syncKeybindButtons();
 input('#voiceVol').value=String(setNum(st.voice,.85,0,1));
 select('#voiceMode').value=st.voiceMode==='proximity'?'proximity':'party';
 input('#voicePtt').checked=st.voicePtt===true;
 introToggle.checked=lsGet('veloura-intro')!=='off';
 syncSliderOutputs();syncCustomQuality();}
const CQ_DEFAULTS={scale:1,lod:300,shadow:2048,msaa:4,particles:1,
 vegetation:1,bloom:.2,post:true,ao:true,reflection:true};
function syncCustomQuality(){
 const isCustom=select('#quality').value==='custom';
 $('#customQuality').classList.toggle('hidden',!isCustom);
 if(!isCustom)return;
 const rawCq=(game.save.settings&&typeof game.save.settings.customQuality==='object'
  &&game.save.settings.customQuality)||{};
 const cq={scale:setNum(rawCq.scale,CQ_DEFAULTS.scale,.35,1.5),
  lod:setNum(rawCq.lod,CQ_DEFAULTS.lod,60,600),
  shadow:setNum(rawCq.shadow,CQ_DEFAULTS.shadow,0,4096),
  msaa:setNum(rawCq.msaa,CQ_DEFAULTS.msaa,0,8),
  particles:setNum(rawCq.particles,CQ_DEFAULTS.particles,0,2),
  vegetation:setNum(rawCq.vegetation,CQ_DEFAULTS.vegetation,0,1.5),
  bloom:setNum(rawCq.bloom,CQ_DEFAULTS.bloom,0,1),
  post:typeof rawCq.post==='boolean'?rawCq.post:CQ_DEFAULTS.post,
  ao:typeof rawCq.ao==='boolean'?rawCq.ao:CQ_DEFAULTS.ao,
  reflection:typeof rawCq.reflection==='boolean'?rawCq.reflection:CQ_DEFAULTS.reflection};
 const setRange=(id:string,out:string,v:number,fmt:(n:number)=>string)=>{
  input(id).value=String(v);const o=$(out);if(o)o.textContent=fmt(v);};
 setRange('#cqScale','#cqScaleOut',cq.scale,v=>v.toFixed(2).replace('.',',')+'×');
 setRange('#cqLod','#cqLodOut',cq.lod,v=>Math.round(v)+' m');
 setRange('#cqParticles','#cqParticlesOut',cq.particles,v=>v.toFixed(2).replace('.',',')+'×');
 setRange('#cqVegetation','#cqVegetationOut',cq.vegetation,v=>v.toFixed(2).replace('.',',')+'×');
 setRange('#cqBloom','#cqBloomOut',cq.bloom,v=>v.toFixed(2).replace('.',','));
 const shadowSel=select('#cqShadow');
 shadowSel.value=[...shadowSel.options].some(o=>Number(o.value)===cq.shadow)
  ?String(cq.shadow):'2048';
 const msaaSel=select('#cqMsaa');
 msaaSel.value=[...msaaSel.options].some(o=>Number(o.value)===cq.msaa)
  ?String(cq.msaa):'4';
 input('#cqPost').checked=!!cq.post;
 input('#cqAo').checked=!!cq.ao;
 input('#cqReflection').checked=!!cq.reflection;}
function applyCustomQuality(){
 // One partial object per change; Game/QualityManager validates,
 // clamps, persists and applies (and interrupts a running benchmark,
 // since a benchmark must measure one preset).
 game.setCustomQuality({
  scale:Number(input('#cqScale').value),
  lod:Number(input('#cqLod').value),
  shadow:Number(select('#cqShadow').value),
  msaa:Number(select('#cqMsaa').value),
  particles:Number(input('#cqParticles').value),
  vegetation:Number(input('#cqVegetation').value),
  bloom:Number(input('#cqBloom').value),
  post:input('#cqPost').checked,
  ao:input('#cqAo').checked,
  reflection:input('#cqReflection').checked});
 syncCustomQuality();updateQualityInfo();}
document.querySelectorAll('[data-cq]').forEach(n=>
 n.addEventListener('change',applyCustomQuality));
syncSettingsControls();applySubtitleScale();
game.voice.setVolume(Number(input('#voiceVol').value));
game.voice.setMode(select('#voiceMode').value as any);
game.voice.setPttMode(input('#voicePtt').checked);syncVoiceUI();
select('#quality').addEventListener('change',e=>game.setQuality((e.target as HTMLSelectElement).value));
select('#fpsCap').addEventListener('change',e=>game.setFpsCap(Number((e.target as HTMLSelectElement).value)));
const vol=()=>{syncSliderOutputs();game.audio.resume();
 game.audio.setVolumes(Number(input('#musicVol').value),Number(input('#sfxVol').value),
  Number(input('#ambientVol').value),Number(input('#masterVol').value));
 game.voice.setVolume(Number(input('#voiceVol').value));
 game.save.settings.masterVolume=Number(input('#masterVol').value);
 game.save.settings.music=Number(input('#musicVol').value);game.save.settings.sfx=Number(input('#sfxVol').value);game.save.settings.ambientVolume=Number(input('#ambientVol').value);game.save.settings.voice=Number(input('#voiceVol').value);game.persist();};
// Visible mute toggle + the same toggle on N outside live gameplay
// (menu/pause/LUMA/settings/lobby/intro). In unpaused gameplay Game's
// fixed update owns KeyN, so main must not double-toggle there.
function setMutedFromUi(muted:boolean){
 if(!muted)game.audio.resume(); // unmute click/key is the unlock gesture
 game.audio.setMuted(muted);
 input('#muteToggle').checked=game.audio.settings.muted;
 toast(muted?'Đã tắt tiếng (N để bật lại).':'Đã bật tiếng.');}
input('#muteToggle').addEventListener('change',()=>setMutedFromUi(input('#muteToggle').checked));
select('#voiceMode').addEventListener('change',()=>{const m=select('#voiceMode').value as 'party'|'proximity';game.voice.setMode(m);game.save.settings.voiceMode=m;game.persist();
 toast(m==='proximity'?'Trò chuyện theo khoảng cách: càng xa đồng đội càng nhỏ tiếng.':'Trò chuyện cùng phòng: luôn nghe rõ đồng đội.');});
input('#voicePtt').addEventListener('change',()=>{game.voice.setPttMode(input('#voicePtt').checked);game.save.settings.voicePtt=input('#voicePtt').checked;game.persist();syncVoiceUI();});
select('#micDevice').addEventListener('change',async()=>{await game.voice.setDevice(select('#micDevice').value);syncVoiceUI();});
select('#micDevice').addEventListener('focus',()=>{if(game.voice.enabled)refreshMicDevices();});
['#masterVol','#musicVol','#sfxVol','#ambientVol','#voiceVol'].forEach(s=>input(s).addEventListener('input',vol));
input('#sens').addEventListener('input',()=>{syncSliderOutputs();game.save.settings.sensitivity=Number(input('#sens').value);game.persist();});
input('#shake').addEventListener('change',()=>{game.save.settings.cameraShake=input('#shake').checked;game.persist();});
input('#slowTiming').addEventListener('change',()=>{game.save.settings.slowTiming=input('#slowTiming').checked;game.persist();
 toast(input('#slowTiming').checked?'Hỗ trợ nhịp chậm: kim chậm hơn, vùng xanh rộng hơn, cá cắn lâu hơn. Không trừ điểm.':'Đã tắt hỗ trợ nhịp chậm.');});
input('#invertY').addEventListener('change',()=>{game.save.settings.invertY=input('#invertY').checked;game.persist();
 toast(input('#invertY').checked?'Đảo chiều dọc chuột: kéo chuột xuống để nhìn lên.':'Chiều dọc chuột bình thường: kéo xuống để nhìn xuống.');});
input('#fov').addEventListener('input',()=>{syncSliderOutputs();
 game.save.settings.fov=Number(input('#fov').value);game.persist();});
input('#subtitleSize').addEventListener('input',()=>{syncSliderOutputs();
 game.save.settings.subtitleScale=Number(input('#subtitleSize').value);
 applySubtitleScale();game.persist();});
input('#colorblindObjective').addEventListener('change',()=>{
 game.save.settings.colorblindObjective=input('#colorblindObjective').checked;
 game.applyObjectiveColors();drawMinimap(true);game.persist();
 document.body.classList.toggle('colorblind-objective',input('#colorblindObjective').checked);
 toast(input('#colorblindObjective').checked
  ?'Màu mục tiêu thân thiện mù màu: mục tiêu xanh dương hình thoi, đồng đội xanh lá hình tròn.'
  :'Màu mục tiêu mặc định (vàng đồng).');});
performance.mark('veloura:ui-cursor-settings');
await yieldMain();
// ---- Remap phím chính ----
// Rows are built once; clicking a key button captures the NEXT keydown
// in the capture phase and stops it there, so the captured key never
// reaches InputManager/main shortcuts (no jump/mute/phone while
// rebinding) and Esc cancels instead of closing Settings.
{const host=$('#keybindRemap');
 host.innerHTML=KEYBIND_ACTIONS.map(a=>
  `<div class="kb-row"><span>${KEYBIND_LABELS[a]}</span><button type="button" class="kb-btn" data-kb="${a}" aria-label="Đổi phím ${KEYBIND_LABELS[a]}"></button></div>`).join('');
 let listening:KeybindAction|null=null,swallowClickUntil=0;
 const stopListening=()=>{listening=null;
  host.querySelectorAll('.kb-btn.listening').forEach(b=>b.classList.remove('listening'));
  syncKeybindButtons();};
 cancelKeybindListening=()=>{if(listening)stopListening();};
 host.querySelectorAll<HTMLButtonElement>('.kb-btn').forEach(btn=>{
  btn.addEventListener('click',e=>{
   // Space/Enter used AS the new key must not re-click the focused
   // button on keyup and immediately re-enter listening mode. Only
   // keyboard-generated clicks (detail 0) are swallowed: a real mouse
   // click on the next key button within the window is the player
   // moving on to rebind it, and swallowing it left Esc to close
   // Settings instead of cancelling a listening state that never began.
   if(e.detail===0&&performance.now()<swallowClickUntil)return;
   if(listening===btn.dataset.kb){stopListening();return;}
   stopListening();listening=btn.dataset.kb as KeybindAction;
   btn.classList.add('listening');btn.textContent='Bấm phím…';btn.focus();});});
 addEventListener('keydown',e=>{
  if(!listening)return;
  e.preventDefault();e.stopPropagation();
  swallowClickUntil=performance.now()+600;
  const action=listening;
  if(e.code==='Escape'){stopListening();return;}
  if(!isBindableKey(e.code)){
   toast('Phím này không đổi được (đã dùng cho chức năng khác). Hãy chọn phím chữ trống, Space hoặc Shift.');
   stopListening();return;}
  const binds=sanitizeKeybinds(game.save.settings.keybinds);
  const clash=KEYBIND_ACTIONS.find(a=>a!==action&&binds[a]===e.code);
  if(clash){
   toast(`Phím ${keyLabel(e.code)} đang dùng cho “${KEYBIND_LABELS[clash]}”. Đổi phím đó trước đã.`);
   stopListening();return;}
  binds[action]=e.code;
  game.save.settings.keybinds=game.input.setKeybinds(binds);
  game.persist();stopListening();
  toast(`${KEYBIND_LABELS[action]}: phím ${keyLabel(e.code)}.`);},true);
 $('#keybindReset').addEventListener('click',()=>{
  stopListening();
  game.save.settings.keybinds=game.input.setKeybinds({...KEYBIND_DEFAULTS});
  game.persist();syncKeybindButtons();
  toast('Đã đặt lại phím mặc định: WASD · E · F · Space · Shift.');});
 syncKeybindButtons();}
function syncSettingsEnv(){syncSettingsControls();
 // Selects must show the CURRENT time/weather: they defaulted to dawn/
 // nắng nhẹ, so opening Settings and pressing Áp dụng teleported the
 // clock to 06:12 even when the player changed nothing.
 const times=[...select('#timeSel').options].map(o=>Number(o.value));
 const nearest=times.reduce((a,t)=>Math.abs(t-game.time)<Math.abs(a-game.time)?t:a,times[0]);
 select('#timeSel').value=String(nearest);
 if([...select('#weatherSel').options].some(o=>o.value===game.weather))
  select('#weatherSel').value=game.weather;
 if(game.voice.enabled)refreshMicDevices();}
// 'Đêm mưa' presets the weather select visibly; Apply always honours the
// weather select (it used to silently override any choice at t>22).
select('#timeSel').addEventListener('change',()=>{if(Number(select('#timeSel').value)>22)select('#weatherSel').value='mưa lớn';});
$('#applyEnv').addEventListener('click',()=>{const t=Number(select('#timeSel').value);const w=select('#weatherSel').value;if(game.setTimeWeather(t,w))toast('Đã đổi thời gian/thời tiết.');});
$('#benchmark').addEventListener('click',()=>{if(!game.playing){toast('Hãy vào thành phố trước, rồi chạy đo hiệu năng trong lúc di chuyển/lái xe để số liệu đúng cảnh chơi.');return;}returnToPause=null;closeModal(settings);game.benchmark();});
$('#debugBtn').addEventListener('click',()=>toggleDebug());
// Exposure theo giờ/thời tiết: trưa không cháy sáng, đêm không đen kịt.
// Áp mượt trong vòng UI 240ms (kể cả ở menu, nơi cảnh 3D vẫn render nền).
function applyExposure(){
 // Menu gets a gentle exposure lift so the city backdrop reads warm and
 // premium behind the glass panel; it eases back to the gameplay value
 // through the same smoothing once the menu closes.
 const menuLift=menu.classList.contains('hidden')?1:1.34;
 const target=Math.min(1.52,exposureForTime(game.time,game.weather)*menuLift);
 const cur=game.renderer.toneMappingExposure;
 const next=cur+(target-cur)*.4;
 game.renderer.toneMappingExposure=Math.abs(target-next)<.002?target:+next.toFixed(3);
}
const QUALITY_LABEL:Record<string,string>={potato:'Potato',verylow:'Very Low',low:'Low',medium:'Medium',high:'High',ultra:'Ultra',cinematic:'Cinematic',custom:'Tùy chỉnh'};
let qualityInfoCache='';
function updateQualityInfo(){
 const q=game.quality.settings,pr=effectivePixelRatio(q,devicePixelRatio||1);
 const mode=game.quality.mode==='auto'
  ?`Tự động · đang ở ${QUALITY_LABEL[game.quality.level]}${game.quality.trim<1?' · tỉ lệ ×'+String(game.quality.trim).replace('.',','):''}`
  :QUALITY_LABEL[game.quality.mode]||game.quality.mode;
 const text=`${mode} — dựng hình ${Math.round(innerWidth*pr)}×${Math.round(innerHeight*pr)} (tỉ lệ ${String(q.scale).replace('.',',')}×, tỉ lệ điểm ảnh ${pr.toFixed(2).replace('.',',')}) · `+
  `${q.post?`hậu kỳ + quầng sáng ${String(q.bloom).replace('.',',')} + MSAA ${q.msaa||0}x`:'dựng trực tiếp, MSAA của bộ dựng hình, không hậu kỳ'} · `+
  `bóng ${q.shadow?`${q.shadow}px (phủ ±${Math.round(Math.min(q.shadowDist,Math.max(54,q.shadow*.04)))} m)`:'tắt'} · chi tiết xa ${q.lod} m · hạt ×${String(q.particles).replace('.',',')} · `+
  `phơi sáng ${game.renderer.toneMappingExposure.toFixed(2).replace('.',',')} (${fmtTime(game.time)} · ${game.weather})`;
 if(text!==qualityInfoCache){qualityInfoCache=text;$('#qualityInfo').textContent=text;}
}
select('#quality').addEventListener('change',()=>{
 syncCustomQuality();updateQualityInfo();});
addEventListener('resize',()=>{updateQualityInfo();lastMinimapDraw=0;});
let benchmarkInfoCache='';
// Benchmark history: the latest report used to live only in memory,
// so comparing before/after a settings change (or across sessions)
// was impossible. Persist the last 5 summaries locally.
const BENCH_HISTORY_KEY='veloura-benchmark-history-v1';
type BenchEntry={at:number;avgFps:number;low1Fps:number;p95FrameMs:number;
 quality:string;qualityLevel:string;resolution:string;interrupted:boolean};
function loadBenchHistory():BenchEntry[]{
 try{const raw=JSON.parse(lsGet(BENCH_HISTORY_KEY)||'[]');
  if(!Array.isArray(raw))return[];
  // Closed shape: a corrupt entry's unbounded strings were re-persisted
  // on every benchmark record and could quota-block the real save.
  return raw.filter((e:any)=>e&&typeof e==='object'
   &&Number.isFinite(e.at)&&Number.isFinite(e.avgFps)
   &&Number.isFinite(e.low1Fps)&&Number.isFinite(e.p95FrameMs))
   .slice(0,5).map((e:any)=>({at:e.at,avgFps:e.avgFps,low1Fps:e.low1Fps,
    p95FrameMs:e.p95FrameMs,
    quality:String(e.quality||'').slice(0,16),
    qualityLevel:String(e.qualityLevel||'').slice(0,16),
    resolution:String(e.resolution||'').slice(0,24),
    interrupted:e.interrupted===true}));
 }catch{return[];}}
let lastBenchRecorded:any=null;
function recordBenchmark(s:any){
 const b=s?.benchmark;
 if(!b||b===lastBenchRecorded)return;
 lastBenchRecorded=b;
 const entry:BenchEntry={at:Date.now(),avgFps:b.avgFps,low1Fps:b.low1Fps,
  p95FrameMs:b.p95FrameMs,quality:b.quality,qualityLevel:b.qualityLevel,
  resolution:b.resolution,interrupted:!!b.interrupted};
 const hist=[entry,...loadBenchHistory()].slice(0,5);
 lsSet(BENCH_HISTORY_KEY,JSON.stringify(hist));
 benchmarkInfoCache='';}
let benchHistoryCache='';
function renderBenchHistory(){
 const hist=loadBenchHistory();
 const elx=$('#benchmarkHistory');if(!elx)return;
 $('#clearBenchmarkHistory')?.classList.toggle('hidden',!hist.length);
 if(!hist.length){if(benchHistoryCache){benchHistoryCache='';elx.textContent='';}return;}
 const html='<b>Lịch sử đo gần đây</b><br>'+hist.map((h,i)=>{
  const prev=hist[i+1];
  const delta=prev?` (${h.avgFps>=prev.avgFps?'+':''}${h.avgFps-prev.avgFps} FPS so với lần trước)`:'';
  const when=new Date(h.at).toLocaleString('vi-VN',
   {day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  return `${when} · ${QUALITY_LABEL[h.quality]||h.quality}/${QUALITY_LABEL[h.qualityLevel]||h.qualityLevel} · TB ${h.avgFps} FPS · 1% thấp ${h.low1Fps} · p95 ${String(h.p95FrameMs).replace('.',',')} ms · ${esc(h.resolution)}${h.interrupted?' · gián đoạn':''}${delta}`;
 }).join('<br>');
 if(html!==benchHistoryCache){benchHistoryCache=html;elx.innerHTML=html;}}
$('#clearBenchmarkHistory').addEventListener('click',()=>{
 lsRemove(BENCH_HISTORY_KEY);
 benchmarkInfoCache='';renderBenchHistory();
 toast('Đã xóa lịch sử đo hiệu năng.');});
function updateBenchmarkInfo(s:any){
 renderBenchHistory();
 const b=s?.benchmark;if(!b)return;
 const text=`Đo hiệu năng gần nhất${b.interrupted?' (gián đoạn)':''}: TB ${b.avgFps} FPS · 1% thấp nhất ${b.low1Fps} · 0,1% thấp nhất ${b.low01Fps} · `+
  `khung hình TB ${String(b.avgFrameMs).replace('.',',')} ms (p95 ${String(b.p95FrameMs).replace('.',',')} ms, p99 ${String(b.p99FrameMs).replace('.',',')} ms, xấu nhất ${String(b.worstFrameMs).replace('.',',')} ms) · ${b.frames} khung/${b.seconds} giây · `+
  `${b.avgDrawCalls} lệnh vẽ · ${Number(b.avgTriangles).toLocaleString('vi-VN')} tam giác · `+
  `dựng hình ${b.resolution} · hậu kỳ ${b.post?'bật':'tắt'}${b.post?` MSAA ${b.msaa}x`:''} · chất lượng ${QUALITY_LABEL[b.quality]||b.quality}/${QUALITY_LABEL[b.qualityLevel]||b.qualityLevel}`+
  `${b.fpsCap?` · giới hạn ${b.fpsCap} FPS (số liệu bị trần này chặn)`:''}. `+
  `Mô phỏng ${String(b.avgSimMs).replace('.',',')} ms / gửi vẽ ${String(b.avgRenderMs).replace('.',',')} ms là thời gian CPU, không phải thời gian GPU.`+
  (b.budget?` Ngân sách ${QUALITY_LABEL[b.qualityLevel]||b.qualityLevel}: ${b.budget.overBudget?'VƯỢT — '+b.budget.violations.map((v:string)=>v.replace(/^draw /,'lệnh vẽ ').replace(/^tri /,'tam giác ').replace(/^sim /,'mô phỏng ').replace(/^render-submit /,'gửi vẽ ')).join(', '):'trong ngân sách'}.`:'');
 if(text!==benchmarkInfoCache){benchmarkInfoCache=text;$('#benchmarkInfo').textContent=text;}
}
applyExposure();updateQualityInfo();
function toggleDebug(){game.debug=!game.debug;$('#debug').style.display=game.debug?'block':'none';if(game.debug){$('#debugStats').textContent=JSON.stringify(game.state(),null,2);openModal(debugPanel);}}
// customization
function buildCustomize(){const a={...game.appearance};const grid=$('#customGrid');
 const color=(k:keyof Appearance,label:string)=>`<label>${label}<input type="color" data-k="${k}" value="${a[k]}"></label>`;
 const sel=(k:keyof Appearance,label:string,opts:string[])=>`<label>${label}<select data-k="${k}">${opts.map((o,i)=>`<option value="${i}" ${a[k]===i?'selected':''}>${o}</option>`).join('')}</select></label>`;
 grid.innerHTML=[color('skin','Màu da'),color('hair','Màu tóc'),sel('hairStyle','Kiểu tóc',['Ngắn gọn','Mái lệch','Buộc đuôi','Vuốt dựng','Búi cao']),sel('face','Khuôn mặt',['Thân thiện','Điềm tĩnh','Cá tính']),
 color('shirt','Áo'),color('pants','Quần'),color('shoes','Giày'),sel('hat','Mũ',['Không mũ','Mũ lưỡi trai','Mũ cói','Mũ len','Mũ bảo hiểm']),sel('glasses','Kính',['Không kính','Kính cận','Kính mát']),
 sel('backpack','Balo',['Không balo','Balo nâu','Túi xám xanh']),sel('accessory','Phụ kiện',['Không','Đồng hồ','Khẩu trang'])].join('');
 grid.parentElement?.querySelector('.preset-row')?.remove();
 const presets=document.createElement('div');presets.className='row preset-row';presets.style.marginTop='14px';
 presets.innerHTML='<button class="secondary" data-preset="street">Trang phục phố</button><button class="secondary" data-preset="beach">Đi biển</button><button class="secondary" data-preset="rider">Lái xe</button><button class="secondary" data-preset="night">Đêm thành phố</button>';
 grid.after(presets);presets.querySelectorAll('[data-preset]').forEach(b=>b.addEventListener('click',()=>{const k=(b as HTMLElement).dataset.preset;
  const p:any={street:{shirt:'#e8e3d8',pants:'#26384f',hat:1,backpack:1},beach:{shirt:'#3a8ea5',pants:'#e8c98a',hat:2,glasses:2,backpack:0},rider:{shirt:'#2d3438',pants:'#1c2733',hat:4,glasses:2,backpack:2},night:{shirt:'#26384f',pants:'#141c26',hat:0,glasses:0,backpack:1}}[String(k)];
  Object.assign(a,p);game.customizeAppearance(a,Object.keys(p));buildCustomize();}));
 grid.querySelectorAll('[data-k]').forEach(inp=>inp.addEventListener('input',()=>{const k=(inp as HTMLElement).dataset.k as keyof Appearance;const v=(inp as HTMLInputElement).value;
   (a as any)[k]=inp.tagName==='SELECT'?Number(v):v;game.customizeAppearance(a,[k]);}));}
// garage
const UP_LABEL:Record<string,string>={engine:'Nâng động cơ',brake:'Nâng phanh',tire:'Nâng lốp',suspension:'Tinh chỉnh giảm xóc'};
function buildGarage(){const grid=$('#garageGrid');
 const theft=game.lifeState().theft;const hot=theft.stolen.length;
 const note=$('#garageNote');if(note)note.textContent=hot
  ?`Bạn đang giữ ${hot} xe bẩn. Gara hợp pháp từ chối lưu/độ/đổi biển các xe này; đưa tới kho cảng Đông Thành hoặc xưởng hẻm Vĩnh An để bán tháo lấy tiền bẩn.`
  :'Gara hợp pháp chỉ lưu/độ xe bạn sở hữu. Xe bẩn lấy từ người dân không vào gara được — chỉ bán tháo ở xưởng kín để lấy tiền bẩn.';
 const cfgOf=(kind:string)=>game.save.vehicleConfig?.[kind]||{};
 grid.innerHTML=Object.values(VEHICLES).map(v=>{const owned=game.save.ownedVehicles.includes(v.kind);
 const cfg=cfgOf(v.kind),up=cfg.upgrades||{};
 const upSum=owned?`<br>Biển ${esc(cfg.plate||'VD-2026')} • Độ: động cơ ${up.engine||0}/5, phanh ${up.brake||0}/5, lốp ${up.tire||0}/5, giảm xóc ${up.suspension||0}/5`:'';
 return `<div class="card"><h3>${v.name}</h3><p class="small">Tốc độ tối đa ${Math.round(v.maxSpeed*3.6)} km/h • ${v.seats} chỗ<br>${owned?'Đã sở hữu':'Giá '+v.price.toLocaleString('vi-VN')+' xu'+(game.money<v.price?' (chưa đủ tiền)':'')}${upSum}</p><button data-buy="${v.kind}">${owned?'Triệu hồi xe':'Mua xe'}</button></div>`;}).join('');
 grid.querySelectorAll('[data-buy]').forEach(b=>b.addEventListener('click',()=>{if(game.buyVehicle((b as HTMLElement).dataset.buy as VehicleKind))closeModal(garage);}));
 const ownedKinds=Object.values(VEHICLES).filter(v=>game.save.ownedVehicles.includes(v.kind));
 const kindSel=select('#garageKind');const prevKind=kindSel.value;
 kindSel.innerHTML=ownedKinds.length
  ?ownedKinds.map(v=>`<option value="${v.kind}">${v.name} (sở hữu)</option>`).join('')
  :'<option value="">Chưa có xe sở hữu để tùy chỉnh</option>';
 // Keep the vehicle being customized across rebuilds (after an upgrade).
 if(ownedKinds.some(v=>v.kind===prevKind))kindSel.value=prevKind;
 const canCustomize=ownedKinds.length>0;
 (document.querySelector('#applyCar') as HTMLButtonElement).disabled=!canCustomize;
 // Load the selected car's SAVED colour/plate into the inputs: they used
 // to keep the static #b64f3d/VD-2026 defaults, so clicking an upgrade
 // silently repainted the car red and reset its plate.
 const selKind=kindSel.value as VehicleKind;const selCfg=cfgOf(selKind);
 if(canCustomize&&VEHICLES[selKind]){
  input('#carColor').value=/^#[0-9a-fA-F]{6}$/.test(selCfg.color||'')?selCfg.color:VEHICLES[selKind].color;
  input('#plate').value=selCfg.plate||'VD-2026';}
 garage.querySelectorAll('[data-up]').forEach(b=>{const btn=b as HTMLButtonElement;const key=btn.dataset.up!;
  const lvl=Math.min(5,Math.max(0,Number(selCfg.upgrades?.[key])||0));
  btn.textContent=lvl>=5?`${UP_LABEL[key]} — tối đa 5/5`:`${UP_LABEL[key]} ${lvl}/5 • ${(900+lvl*700).toLocaleString('vi-VN')} xu`;
  btn.disabled=!canCustomize||lvl>=5;});}
select('#garageKind').addEventListener('change',()=>buildGarage());
$('#applyCar').addEventListener('click',()=>{if(game.customizeVehicle(select('#garageKind').value as VehicleKind,input('#carColor').value,input('#plate').value))buildGarage();});
garage.querySelectorAll('[data-up]').forEach(b=>b.addEventListener('click',()=>{if(game.customizeVehicle(select('#garageKind').value as VehicleKind,input('#carColor').value,input('#plate').value,(b as HTMLElement).dataset.up))buildGarage();}));
performance.mark('veloura:ui-remap');
await yieldMain();
// ---- Nhà đất (vòng D): mua/thuê/vào nhà/mời bạn/trang trí nội thất ----
const housingColor:Record<string,number>={};
function renderHousing(body:HTMLElement){
 const hs=game.housingState();const scroll=body.scrollTop;
 const partnerOnline=game.mode==='online'&&game.state().players.some((p:any)=>p.id!==game.net.playerId&&p.connected);
 let html=`<div class="app-hero"><span class="app-eyebrow">Nhà đất Vịnh Dương</span>
  <h3>${hs.inside?esc(hs.homeName)+(hs.guest?' · nhà của '+esc(hs.ownerName):' · nhà của bạn'):'Chọn một mái nhà ở Vịnh Dương'}</h3>
  <p>${hs.inside?(hs.guest?'Bạn là khách: xem được toàn bộ nội thất, chỉ chủ nhà mới sửa được.'
    :`Nội thất ${hs.slotsUsed}/${hs.slotsMax} món. Đặt món mới bên dưới, hoặc R xoay · Z di chuyển · X bán lại món gần nhất trong nhà.`)
   :'Mua đứt hoặc thuê 7 ngày. Tới cửa nhà bấm E để vào; khi chơi cùng phòng thì đi/lái tới cửa, không dịch chuyển tức thời.'}</p>
  <div class="app-meta"><span>${game.money.toLocaleString('vi-VN')} xu</span><span>Cấp ${game.level}</span></div></div>`;
 if(hs.pendingInvite)html+=`<div class="housing-banner"><b>${esc(hs.pendingInvite.ownerName)}</b> mời bạn vào ${esc(hs.pendingInvite.homeName)}.
  <div class="home-actions"><button data-hact="accept-invite">Nhận lời mời</button>
  <button class="ghost" data-hact="decline-invite">Từ chối</button></div></div>`;
 if(hs.guestPass&&!hs.inside)html+=`<div class="housing-banner">Bạn có quyền vào ${esc(hs.guestPass.homeName)} của ${esc(hs.guestPass.ownerName)} (khách, chỉ xem). Tới cửa nhà rồi bấm E.</div>`;
 html+='<p class="app-section">Nhà của bạn & nhà đang bán</p>';
 for(const hd of HOMES){const acc=game.homeAccess(hd.id);
  const dist=Math.round(Math.hypot(hd.x-game.pos.x,hd.z+2.4-game.pos.z));
  const insideThis=hs.inside&&hs.homeId===hd.id;
  const invitedHere=hs.invitedGuest?.homeId===hd.id;
  html+=`<div class="home-card"><div class="home-head"><b>${esc(hd.name)}</b>
   <span class="status-pill ${acc.access?'ok':acc.rentedUntil?'warn':''}">${esc(acc.label)}</span></div>
   <small>${esc(hd.district)} · ${hd.w}×${hd.d} m · tối đa ${hd.slots} món · cách cửa ${dist} m<br>${esc(hd.desc)}</small>
   <div class="home-actions">`;
  if(insideThis)html+=`<button data-hact="exit">Ra ngoài (tới cửa bấm E)</button>`;
  else if(acc.access)html+=`<button data-hact="enter" data-home="${hd.id}">Vào nhà</button>
   <button class="secondary" data-hact="go" data-home="${hd.id}">${game.mode==='online'?'Đặt điểm đến cửa nhà':'Về cửa nhà'}</button>`;
  else{const lvlOk=game.level>=hd.level;
   html+=`<button data-hact="buy" data-home="${hd.id}" ${lvlOk&&game.money>=hd.price?'':'disabled'}>
     Mua đứt ${hd.price.toLocaleString('vi-VN')} xu${lvlOk?'':' · cần cấp '+hd.level}</button>
    <button class="secondary" data-hact="rent" data-home="${hd.id}" ${lvlOk&&game.money>=hd.rent?'':'disabled'}>
     ${acc.rentedUntil?'Gia hạn thuê':'Thuê'} 7 ngày · ${hd.rent.toLocaleString('vi-VN')} xu</button>`;}
  if(acc.access&&!hs.guest){
   if(invitedHere)html+=`<button class="ghost" data-hact="revoke">Thu hồi lời mời khách</button>`;
   else html+=`<button class="secondary" data-hact="invite" data-home="${hd.id}" ${partnerOnline?'':'disabled title="Cần đồng đội đang kết nối trong phòng"'}>Mời bạn vào nhà</button>`;}
  html+='</div></div>';}
 if(hs.inside&&hs.canEdit){
  html+=`<p class="app-section">Đặt nội thất mới · ${hs.slotsUsed}/${hs.slotsMax} món</p><div class="furn-grid">`;
  for(const f of FURNITURE){const sel=housingColor[f.id]||0;
   const can=game.level>=f.level&&game.money>=f.price&&hs.slotsUsed<hs.slotsMax;
   html+=`<div class="furn-card"><b>${esc(f.name)}</b><small>${esc(f.cat)} · ${f.w}×${f.d} m<br>${esc(f.desc)}</small>
    <div class="swatches">${f.colors.map((c,i)=>
     `<button class="swatch ${i===sel?'sel':''}" data-swatch="${f.id}:${i}" style="background:${c.hex}" title="${esc(c.name)}" aria-label="Màu ${esc(c.name)} cho ${esc(f.name)}" aria-pressed="${i===sel}"></button>`).join('')}
     <span>${esc(f.colors[sel].name)}</span></div>
    <button data-hact="place" data-furn="${f.id}" ${can?'':'disabled'}>
     ${game.level<f.level?'Cần cấp '+f.level:hs.slotsUsed>=hs.slotsMax?'Nhà đã đầy món':'Đặt · '+f.price.toLocaleString('vi-VN')+' xu'}</button></div>`;}
  html+='</div>';
  if(hs.decor.length){html+='<p class="app-section">Nội thất đã đặt</p>';
   for(const it of hs.decor){const def=FURNITURE.find(f=>f.id===it.kind)!;
    html+=`<div class="home-card"><div class="home-head"><b>${esc(it.name)}</b>
     <span class="status-pill">${esc(def.colors[it.color]?.name||'')}</span></div>
     <div class="home-actions">
      <button class="secondary" data-hact="rotate" data-uid="${it.uid}">Xoay 45°</button>
      <button class="secondary" data-hact="move" data-uid="${it.uid}">Di chuyển</button>
      <button class="ghost" data-hact="sell" data-uid="${it.uid}">Bán lại ${Math.floor(def.price*.4).toLocaleString('vi-VN')} xu</button>
     </div></div>`;}}
 }else if(hs.inside&&hs.guest){
  html+='<p class="app-section">Nội thất trong nhà (chỉ xem)</p>';
  html+=hs.decor.length?hs.decor.map((it:any)=>{
   const def=FURNITURE.find(f=>f.id===it.kind)!;
   return `<div class="home-card"><div class="home-head"><b>${esc(it.name)}</b>
    <span class="status-pill">${esc(def.colors[it.color]?.name||'')}</span></div></div>`;}).join('')
   :'<p class="app-intro">Chủ nhà chưa đặt món nào.</p>';
 }else{
  html+='<p class="app-section">Nội thất (vào nhà của bạn để đặt)</p><div class="furn-grid">'
   +FURNITURE.map(f=>`<div class="furn-card"><b>${esc(f.name)}</b>
     <small>${esc(f.cat)} · ${f.w}×${f.d} m · cấp ${f.level}<br>${esc(f.desc)}</small>
     <button disabled>${f.price.toLocaleString('vi-VN')} xu</button></div>`).join('')+'</div>';
 }
 const ae=body.contains(document.activeElement)
  ?document.activeElement as HTMLElement:null;
 const focusSel=ae?.dataset?.swatch?`[data-swatch="${ae.dataset.swatch}"]`
  :ae?.dataset?.hact?`[data-hact="${ae.dataset.hact}"]`
   +(ae.dataset.home?`[data-home="${ae.dataset.home}"]`:'')
   +(ae.dataset.uid?`[data-uid="${ae.dataset.uid}"]`:'')
   +(ae.dataset.furn?`[data-furn="${ae.dataset.furn}"]`:''):'';
 body.innerHTML=html;body.scrollTop=scroll;
 if(focusSel)body.querySelector<HTMLElement>(focusSel)?.focus({preventScroll:true});
 body.querySelectorAll('[data-swatch]').forEach(b=>b.addEventListener('click',()=>{
  const [kind,idx]=String((b as HTMLElement).dataset.swatch).split(':');
  housingColor[kind]=Number(idx);renderHousing(body);}));
 body.querySelectorAll('[data-hact]').forEach(b=>b.addEventListener('click',()=>{
  const act=String((b as HTMLElement).dataset.hact);
  const homeId=String((b as HTMLElement).dataset.home||'');
  const uid=String((b as HTMLElement).dataset.uid||'');
  if(act==='buy')game.buyHome(homeId);
  else if(act==='rent')game.rentHome(homeId);
  else if(act==='go'){game.goHome(homeId);togglePhone(false);return;} // blocked goHome only sets waypoint (never kicks out of current home); closing phone lets player follow it
  else if(act==='enter'){if(game.enterHome(homeId))togglePhone(false);else renderHousing(body);return;}
  else if(act==='exit'){if(game.exitHome())togglePhone(false);else renderHousing(body);return;}
  else if(act==='invite')game.invitePartner(homeId);
  else if(act==='revoke')game.revokeInvite();
  else if(act==='accept-invite'){if(game.acceptInvite())togglePhone(false);else renderHousing(body);return;}
  else if(act==='decline-invite')game.declineInvite();
  else if(act==='place'){const kind=String((b as HTMLElement).dataset.furn);
   if(game.startPlacement(kind,housingColor[kind]||0))togglePhone(false);return;}
  else if(act==='rotate')game.rotateFurniture(uid);
  else if(act==='move'){if(game.moveFurniture(uid))togglePhone(false);return;}
  else if(act==='sell')game.deleteFurniture(uid);
  renderHousing(body);}));
}
// HUD trong nhà + modal lời mời vào nhà
const housingHud=el(`<div id="housingHud" class="hidden" aria-live="polite"></div>`);app.appendChild(housingHud);
const homeInviteModal=modal('homeInvite','Lời mời vào nhà',
 `<p id="homeInviteText" style="font-size:16px;line-height:1.6"></p>
  <div class="row" style="flex-wrap:wrap"><button id="homeInviteAccept">Nhận lời mời</button>
  <button id="homeInviteDecline" class="ghost">Từ chối</button></div>`,true);
let inviteShownFor='';
$('#homeInviteAccept').addEventListener('click',()=>{
 closeModal(homeInviteModal);game.acceptInvite();});
$('#homeInviteDecline').addEventListener('click',()=>{
 closeModal(homeInviteModal);game.declineInvite();});
let housingHtmlCache='';
function updateHousingUI(){const hs=game.housingState();
 const show=game.playing&&(hs.inside||hs.placement);
 housingHud.classList.toggle('hidden',!show);
 document.body.classList.toggle('has-housing-hud',!!show);
 const housingHtml=!show?'':hs.placement
  ?`<b>Đặt ${esc(hs.placement.name)}</b><span>${hs.placement.valid?'Vị trí hợp lệ':'Vị trí vướng'} · đi tới chỗ đặt · <kbd>R</kbd> xoay · <kbd>E</kbd> đặt · <kbd>Q</kbd> hủy</span>`
  :`<b>${esc(hs.homeName)}</b><span>${hs.guest?'Khách của '+esc(hs.ownerName)+' · chỉ xem nội thất'
    :`Nhà của bạn · ${hs.slotsUsed}/${hs.slotsMax} món · <kbd>Tab</kbd> trang trí · <kbd>R</kbd> xoay · <kbd>Z</kbd> di chuyển · <kbd>X</kbd> bán lại`}</span>`;
 if(housingHtml!==housingHtmlCache){housingHtmlCache=housingHtml;housingHud.innerHTML=housingHtml;}
 const inv=hs.pendingInvite;
 // Online entry is already playing=true behind intro/entryWait: opening
 // the invite there stole focus under the cinematic. Defer (unmarked)
 // until entry completes and the player can actually see it.
 const entryCover=entryPhase==='intro'||entryPhase==='wait'||entryPhase==='error'
  ||!introEl.classList.contains('hidden');
 if(inv&&game.playing&&!entryCover){const key=inv.homeId+inv.ownerName;
  if(inviteShownFor!==key&&!homeInviteModal.classList.contains('open')){
   inviteShownFor=key;
   $('#homeInviteText').textContent=`${inv.ownerName} mời bạn vào ${inv.homeName}. Nhận lời mời để đặt điểm đến cửa nhà; tới nơi bấm E để vào xem nội thất (khách chỉ xem, chủ nhà mới sửa được).`;
   openModal(homeInviteModal);}}
 else if(!inv){inviteShownFor='';
  if(homeInviteModal.classList.contains('open'))closeModal(homeInviteModal);}}

// phone apps: every button performs a real action / shows real state
let lastPhoneApp='';
phone.querySelectorAll('[data-app]').forEach(b=>b.addEventListener('click',e=>{const appName=(b as HTMLElement).dataset.app!;const body=$('#phoneBody');const s=game.state();
 lastPhoneApp=appName;
 const keyboardOpen=(e as MouseEvent).detail===0;
 if(appName!=='Gara'&&appName!=='Cài đặt'){$('#phoneAppTitle').textContent=appName;openSheet((e as MouseEvent).detail===0);body.scrollTop=0;}
 if(appName==='Bản đồ'){const nav=game.navTarget();
  const pin=nav&&(nav.source==='manual'||nav.source==='shared')
   ?`<button class="app-row" id="clearWaypoint"><span class="app-row-main">Điểm đến: ${esc(nav.label||'Điểm đã đặt')}<small>${fmtDist(Math.hypot(nav.x-game.pos.x,nav.z-game.pos.z))} · bấm để xóa${nav.source==='shared'?' (đồng đội chia sẻ)':game.mode==='online'?' (đang chia sẻ với đồng đội)':''}</small></span><span class="app-row-side">Xóa</span></button>`:'';
  body.innerHTML='<p class="app-intro">Chọn khu vực để đặt điểm đến trên bản đồ nhỏ.</p>'+pin+DISTRICTS.map(d=>`<button class="app-row" data-district="${esc(d.name)}"><span class="app-row-main">${esc(d.name)}<small>${esc(d.desc)}</small></span><span class="app-row-side">${fmtDist(Math.hypot(d.x-game.pos.x,d.z-game.pos.z))}</span></button>`).join('');
  const cw=body.querySelector('#clearWaypoint');if(cw)cw.addEventListener('click',()=>{game.clearWaypoint();toast('Đã xóa điểm đến.');togglePhone(false);});
  body.querySelectorAll('[data-district]').forEach(x=>x.addEventListener('click',()=>{const d=DISTRICTS.find(d=>d.name===String((x as HTMLElement).dataset.district))!;game.setWaypoint(d.x,d.z,d.name);toast(game.mode==='online'?'Đã đặt và chia sẻ điểm đến: '+d.name:'Đã đặt điểm đến: '+d.name);togglePhone(false);}));}
 else if(appName==='Nhiệm vụ'){const rv=game.runView();
  body.innerHTML=`<div class="app-hero"><span class="app-eyebrow">${esc(s.district)}</span><h3>${esc(s.mission.title)}</h3><p>${esc(s.mission.objective)}</p>
  <div class="bar"><i style="width:${s.mission.progress}%"></i></div><div class="app-meta"><span>Tiến độ chương</span><b>${s.mission.progress}%</b></div></div>`
  +(rv?`<div class="app-hero" style="margin-top:10px"><span class="app-eyebrow">Đang thực hiện</span><h3>${esc(rv.title)}</h3>
   <p>${esc(rv.objective)}</p><div class="app-meta"><span>${rv.score.toLocaleString('vi-VN')} điểm</span><span>Kỷ lục ${rv.best.toLocaleString('vi-VN')}</span></div>
   <button id="abandonRun" class="ghost" style="margin-top:10px">Bỏ việc này (G)</button></div>`
   :'<p class="app-intro" style="margin-top:10px">Chưa có việc nào đang chạy. Nhận việc ở app Công việc hoặc Hoạt động đôi.</p>')
  +`<div class="app-hero" style="margin-top:10px"><span class="app-eyebrow">Cốt truyện: Tấm bản đồ mực xanh</span>
   <p>${esc(s.story.chapterIntro)}</p>
   <div class="app-meta"><span>Nợ chợ Vĩnh An</span><b>${s.story.debtPaid?'Đã trả':s.story.debt.toLocaleString('vi-VN')+' xu'}</b></div>
   <div class="app-meta"><span>Manh mối</span><b>${s.story.clues.length}</b></div>
   <div class="app-meta"><span>Kỷ vật</span><b>${s.story.keepsakes.length?esc(s.story.keepsakes.join(' • ')):'Chưa có'}</b></div>
   ${Object.keys(s.story.rel||{}).map(k=>`<div class="app-meta"><span>${esc(s.story.relNames[k as keyof typeof s.story.relNames])}</span><b>${s.story.rel[k as keyof typeof s.story.rel]>0?'+':''}${s.story.rel[k as keyof typeof s.story.rel]}</b></div>`).join('')}
   ${s.story.clues.length?`<p class="app-note">Manh mối đã gom: ${esc(s.story.clues.join(' • '))}</p>`:''}
   ${s.story.ending?`<p class="app-note">${esc(s.story.ending)} — ${esc(s.story.endingText)}</p>`
    :'<p class="app-note">Kết thúc sẽ mở sau chương 6 — lựa chọn, nợ chợ và phi vụ đều ảnh hưởng.</p>'}</div>`
  +s.story.epilogue.map((e:any)=>`<div class="app-row"><span class="app-row-main">${esc(e.title)}${e.done?' • xong':''}<small>${esc(e.desc)}</small></span></div>`).join('');
  const ab=$('#abandonRun');if(ab)ab.addEventListener('click',()=>{if(game.abandonRun())togglePhone(false);});}
 else if(appName==='Công việc'){body.innerHTML='<p class="app-intro">10 nghề, mỗi nghề 6 bậc việc và một kỹ năng riêng. Một mình vẫn làm được; chọn nghề là nhận việc ngay, theo điểm sáng tới nơi.</p>'+JOBS.map(j=>{const jj=game.save.jobs?.[j.id];const prog=jj?`Cấp nghề ${jj.level} • XP ${jj.xp}/${jj.level*180} • đã làm ${jj.done} lần`:'Cấp nghề 1 • chưa làm lần nào';const tiers=SIDE_MISSIONS.filter(m=>m.job===j.id);const next=tiers.find(m=>!game.save.completed.includes(m.id));const side=next?`Bậc ${next.tier}/6<br>${next.reward.toLocaleString('vi-VN')} xu`:`Đã xong 6 bậc<br>${Math.min(...tiers.map(m=>m.reward)).toLocaleString('vi-VN')}–${Math.max(...tiers.map(m=>m.reward)).toLocaleString('vi-VN')} xu`;return `<button class="app-row" data-job="${j.id}"><span class="app-row-main">${esc(j.name)}<small>${esc(j.desc)}<br>${prog}</small></span><span class="app-row-side">${side}</span></button>`;}).join('');
  body.innerHTML+='<p class="app-intro" style="margin-top:10px">Trang bị nghề (1.200 xu/nghề): giảm 40% hư hại hàng/khách khi làm nghề đó.</p>'
   +JOBS.map(j=>`<button class="app-row" data-equip="${j.id}"><span class="app-row-main">Trang bị: ${esc(j.name)}<small>Kỹ năng ${esc(j.skill)}${s.life.equipment.includes(j.id)?' • đã có':''}</small></span><span class="app-row-side">${s.life.equipment.includes(j.id)?'Đã có':'1.200 xu'}</span></button>`).join('');
  // Only close on success: a rejected job/equip (run active, cooldown,
  // no money, already owned) used to close LUMA and lose the list.
  body.querySelectorAll('[data-job]').forEach(x=>x.addEventListener('click',()=>{if(game.startJob(String((x as HTMLElement).dataset.job)))togglePhone(false);}));
  body.querySelectorAll('[data-equip]').forEach(x=>x.addEventListener('click',()=>{const id=String((x as HTMLElement).dataset.equip);
   if(!s.life.equipment.includes(id)&&game.buyJobEquipment(id))togglePhone(false);
   else if(s.life.equipment.includes(id))game.buyJobEquipment(id);}));}
 else if(appName==='Gara'){togglePhone(false,false,true);buildGarage();openModal(garage,false,true);}
 else if(appName==='Nhà đất'){renderHousing(body);}
 else if(appName==='Ví'){body.innerHTML=`<div class="app-hero wallet-hero"><span class="app-eyebrow">Số dư hiện tại</span><div class="wallet-balance" id="liveWallet">${s.money.toLocaleString('vi-VN')}<small> xu</small></div>
  <div class="app-meta"><span id="liveLevel">Cấp ${s.level}</span><span id="liveXp">XP ${s.xp.toLocaleString('vi-VN')}</span></div>
  ${s.life.dirtyMoney?`<div class="app-meta"><span>Tiền bẩn chưa rửa</span><b>${s.life.dirtyMoney.toLocaleString('vi-VN')} xu</b></div>
  <p class="app-note">Rửa tiền tại đầu mối trong app Phi vụ (phí theo mức truy nã ${s.life.wanted}★).</p>
  <button id="walletHeist" class="secondary" style="margin-top:8px">Mở app Phi vụ để rửa tiền</button>`:''}
  <p class="app-note">Tiền trong game, không dùng tiền thật.</p></div>`;
  const wh=body.querySelector('#walletHeist');
  if(wh)wh.addEventListener('click',()=>
   (phone.querySelector('.phone-grid [data-app="Phi vụ"]') as HTMLElement).click());}
 else if(appName==='Máy ảnh'){game.emote='photo';game.emoteTimer=2.4;
  // Close LUMA: the pose timer is frozen while the phone pauses the
  // game and H is blocked with the phone open, so the old in-sheet
  // hint could never be followed in time.
  togglePhone(false);
  toast('Đang tạo dáng chụp ảnh — bấm H để ẩn HUD, chụp màn hình ngay nhé.');}
 else if(appName==='Thời tiết'){
  const phase=s.time<5.4||s.time>=19.8?'Đêm':s.time<8?'Bình minh'
   :s.time<16.5?'Ban ngày':s.time<18.6?'Hoàng hôn':'Chạng vạng';
  const advice=s.weather.includes('bão')
   ?'Bão lớn: gió quật và mưa xối xả, lái xe chậm, tránh đường ven biển.'
   :s.weather.includes('mưa lớn')
   ?'Mưa lớn: mặt đường trơn, phanh sớm hơn và bật đèn khi lái.'
   :s.weather.includes('mưa')
   ?'Mưa nhẹ: đường hơi trơn, xe máy vào cua chậm lại một chút.'
   :s.weather.includes('mây')
   ?'Nhiều mây: trời dịu, tầm nhìn tốt, hợp đi dạo và chụp ảnh.'
   :'Nắng nhẹ: trời đẹp, hợp chạy xe dọc Vịnh Lam và làm việc ngoài trời.';
  body.innerHTML=`<div class="app-hero"><span class="app-eyebrow" id="liveWeatherDistrict">${esc(s.district)}</span><div class="wallet-balance" id="liveWeatherTime">${fmtTime(s.time)}</div><p id="liveWeatherText">${phase} · trời ${esc(s.weather)} tại ${esc(s.district)}.</p><p class="app-note">${advice}</p><p class="app-note">Cập nhật trực tiếp khi thời gian/thời tiết của phòng thay đổi.</p><div class="row" style="margin-top:8px"><button id="weatherRefresh" class="secondary">Làm mới</button><button id="weatherSettings" class="ghost">Đổi thời gian/thời tiết</button></div></div>`;
  body.querySelector('#weatherRefresh')!.addEventListener('click',()=>
   (phone.querySelector('.phone-grid [data-app="Thời tiết"]') as HTMLElement).click());
  body.querySelector('#weatherSettings')!.addEventListener('click',()=>{
   togglePhone(false,false,true);openModal(settings,false,true);});}
 else if(appName==='Thành tích')body.innerHTML=`<div class="stat-list">
  <div><span>Cấp độ</span><b>${s.level}</b></div><div><span>Kinh nghiệm</span><b>${s.xp.toLocaleString('vi-VN')} XP • còn ${(300-(s.xp%300)).toLocaleString('vi-VN')} XP lên cấp ${s.level+1}</b></div>
  <div><span>Bộ sưu tập ảnh</span><b>${game.save.collections.length} tấm${game.save.collections.length>=6?'':' • chụp 6 góc ảnh khác nhau để mở danh hiệu Nhà sưu tầm bí mật'}</b></div>
  <div><span>Xe sở hữu</span><b>${game.save.ownedVehicles.length}</b></div><div><span>Nhiệm vụ đã hoàn thành</span><b>${game.save.completed.length}</b></div>
  <div><span>Nhà có quyền vào</span><b>${HOMES.filter(h=>game.homeAccess(h.id).access).length}</b></div><div><span>Nội thất đã đặt</span><b>${game.save.home.furniture.length}</b></div>
  <div><span>Tủ đồ</span><b>${s.life.wardrobe.length}/${CLOTHING.length} món</b></div>
  <div><span>Phi vụ hoàn thành</span><b>${s.life.heistDone} (lén lút sạch: ${s.life.heistGhost})</b></div>
  <div><span>Hồi sức đồng đội</span><b>${s.life.revives} lần</b></div>
  <div><span>Danh hiệu</span><b>${s.life.titles.length?esc(s.life.titles.join(' • ')):'Chưa có — chơi tiếp để mở'}</b></div></div>`;
 else if(appName==='Mời bạn'){if(s.code){const link=`${location.origin}${location.pathname}?room=${s.code}`;
   body.innerHTML=`<div class="app-hero"><span class="app-eyebrow">Mã phòng</span><div class="code">${esc(s.code)}</div><p id="inviteCopyNote">Đang sao chép link mời…</p><div class="row" style="margin:8px 0"><button id="copyInviteLink">Sao chép link mời</button><button id="copyInviteCode" class="secondary">Sao chép mã</button></div><p class="app-note" style="word-break:break-all">${esc(link)}</p><p class="app-note">${s.persistent?'Phòng lưu dài hạn: mai cả hai nhập lại cùng mã để chơi tiếp.':'Phòng tạm.'}${s.restored?' Phòng này đã được khôi phục từ bản lưu.':''}</p></div>`;
   const note=body.querySelector('#inviteCopyNote');
   const done=(ok:boolean,what:string)=>{if(note&&note.isConnected)note.textContent=ok?`Đã sao chép ${what}. Gửi cho người còn lại để vào cùng phòng.`:'Không sao chép tự động được — hãy sao chép link/mã bên dưới thủ công.';};
   body.querySelector('#copyInviteLink')!.addEventListener('click',async()=>done(await copyText(link),'link mời'));
   body.querySelector('#copyInviteCode')!.addEventListener('click',async()=>done(await copyText(s.code),'mã phòng'));
   void copyText(link).then(ok=>done(ok,'link mời'));}
  else body.innerHTML='<div class="app-hero"><h3>Chưa có phòng riêng</h3><p>Hãy tạo phòng riêng từ menu chính, rồi quay lại đây để sao chép link mời.</p></div>';}
 else if(appName==='Hoạt động đôi'){body.innerHTML='<p class="app-intro">20 hoạt động — một mình vẫn chơi được, có đồng đội càng vui. Chọn là bắt đầu ngay, theo điểm sáng tới nơi.</p>'+MINIGAMES.map(m=>`<button class="app-row" data-mini="${m.id}"><span class="app-row-main">${esc(m.name)}<small>${esc(m.rules)}</small></span><span class="app-row-side">${m.reward.toLocaleString('vi-VN')} xu</span></button>`).join('');
  body.querySelectorAll('[data-mini]').forEach(x=>x.addEventListener('click',()=>{if(game.startMinigame(String((x as HTMLElement).dataset.mini)))togglePhone(false);}));}
 else if(appName==='Thời trang'){
  const render=()=>{const lf=game.state().life;
   const ae=body.contains(document.activeElement)
    ?document.activeElement as HTMLElement:null;
   const focusSel=ae?.dataset?.cloth?`[data-cloth="${ae.dataset.cloth}"]`
    :ae?.dataset?.preset?`[data-preset="${ae.dataset.preset}"]`
    :ae?.id==='savePreset'?'#savePreset':'';
   body.innerHTML=`<p class="app-intro">${esc(CLOTHING_SHOP.name)} (cách ${Math.round(Math.hypot(CLOTHING_SHOP.x-game.pos.x,CLOTHING_SHOP.z-game.pos.z))} m) — mua đồ mới tại cửa hàng, đồ đã có mặc ở đâu cũng được. Đồ kín đáo giúp cải trang khi phi vụ và giảm truy nã khi đổi đồ.</p>`
   +CLOTHING.map(c=>{const owned=lf.wardrobe.includes(c.id),worn=lf.worn.includes(c.id);
     return `<button class="app-row" data-cloth="${c.id}"><span class="app-row-main">${esc(c.name)}${worn?' • đang mặc':owned?' • đã có':''}<small>${esc(c.desc)}${c.disguise?' • cải trang +'+c.disguise:''}${game.level<c.level?' • cần cấp '+c.level:''}</small></span><span class="app-row-side">${owned?'Mặc':c.price.toLocaleString('vi-VN')+' xu'}</span></button>`;}).join('')
   +`<div class="row" style="margin-top:10px"><button id="savePreset" class="secondary">Lưu bộ đang mặc</button></div>`
   +(lf.presets.length?lf.presets.map((p:any)=>`<button class="app-row" data-preset="${esc(p.name)}"><span class="app-row-main">${esc(p.name)}<small>${p.items.length} món</small></span><span class="app-row-side">Mặc</span></button>`).join(''):'');
   body.querySelectorAll('[data-cloth]').forEach(x=>x.addEventListener('click',()=>{game.buyClothing(String((x as HTMLElement).dataset.cloth));render();}));
   body.querySelectorAll('[data-preset]').forEach(x=>x.addEventListener('click',()=>{game.applyOutfitPreset(String((x as HTMLElement).dataset.preset));render();}));
   const sp=$('#savePreset');if(sp)sp.addEventListener('click',()=>{game.saveOutfitPreset('Bộ '+(game.state().life.presets.length+1));render();});
   if(focusSel)body.querySelector<HTMLElement>(focusSel)?.focus({preventScroll:true});};
  render();}
 else if(appName==='Sức khỏe'){const lf=s.life;const cost=treatmentCost(lf.health,lf.injured);
  body.innerHTML=`<div class="app-hero"><span class="app-eyebrow">Sức khỏe</span><div class="wallet-balance" id="liveHealth">${lf.health}<small>/100</small></div>
  <div class="bar"><i id="liveHealthBar" style="width:${lf.health}%"></i></div>
  <div class="app-meta"><span id="liveHealthState">${lf.downed?'Đang ngất — chờ hồi sức/cấp cứu':lf.injured?'Đang chấn thương (đi chậm)':'Khỏe mạnh'}</span><span id="liveWanted">Truy nã ${lf.wanted}★</span></div>
  <p class="app-note">Ngã cao, va chạm xe mạnh, bị cảnh sát chặn đều trừ máu. Ngất thì đồng đội bấm E hồi sức, hoặc cấp cứu về bệnh viện (viện phí; truy nã cao còn bị tịch thu tiền bẩn).</p></div>`
  +HOSPITALS.map(h=>`<button class="app-row" data-hosp="${h.id}"><span class="app-row-main">${esc(h.name)}<small>${Math.round(Math.hypot(h.x-game.pos.x,h.z-game.pos.z))} m • điều trị ${cost.toLocaleString('vi-VN')} xu</small></span><span class="app-row-side">Điểm đến</span></button>`).join('');
  body.querySelectorAll('[data-hosp]').forEach(x=>x.addEventListener('click',()=>{const h=HOSPITALS.find(h=>h.id===String((x as HTMLElement).dataset.hosp))!;game.setWaypoint(h.x,h.z,h.name);togglePhone(false);}));}
 else if(appName==='Phi vụ'){const lf=s.life;const q=launderQuote(lf.dirtyMoney,lf.wanted);
  const contact=BANKS.map(b=>({b,d:Math.hypot(b.launder.x-game.pos.x,b.launder.z-game.pos.z)})).sort((a,b)=>a.d-b.d)[0];
  body.innerHTML=`<p class="app-intro">Phi vụ ngân hàng hư cấu co-op 2 người: trinh sát → chọn lén lút/ồn ào → cải trang → vô hiệu camera/báo động → mở két → lấy tiền → tẩu thoát khỏi cảnh sát. Thưởng là tiền bẩn, phải rửa mới tiêu được. Thua thì mất một phần tiền bẩn và tăng truy nã.</p>
  <div class="app-hero"><div class="app-meta"><span>Tiền bẩn</span><b>${lf.dirtyMoney.toLocaleString('vi-VN')} xu</b></div>
  <div class="app-meta"><span>Truy nã</span><b>${lf.wanted}★</b></div>
  <div class="app-meta"><span>Đã hoàn thành</span><b>${lf.heistDone} vụ (sạch: ${lf.heistGhost})</b></div>
  ${lf.dirtyMoney?`<button id="launderBtn" style="margin-top:8px" ${q.ok&&!lf.launderCooldownLeft?'':'disabled'}>Rửa tiền${q.ok?' — nhận '+q.clean.toLocaleString('vi-VN')+' xu (phí '+q.fee.toLocaleString('vi-VN')+')':''}</button>
  <p class="app-note">${lf.launderCooldownLeft?'Đầu mối nghỉ '+Math.ceil(lf.launderCooldownLeft/60)+' phút nữa.':esc(q.reason||`Rửa trực tiếp tại ${contact.b.launder.label} (cách ${Math.round(contact.d)} m) — bấm khi chưa tới sẽ đặt điểm đến.`)}</p>`:''}</div>`
  +`<div class="app-hero" style="margin-top:10px"><span class="app-eyebrow">Trộm xe hư cấu</span>
   <p>Đứng cạnh xe đậu hoặc xe NPC đang dừng, giữ E để bẻ khóa. Còi báo động, chủ xe, người qua đường và cảnh sát đuổi đều là rủi ro thật. Xe bẩn không lưu gara hợp pháp; bán tháo tại kho cảng Đông Thành hoặc xưởng hẻm Vĩnh An để lấy tiền bẩn.</p>
   <div class="app-meta"><span>Xe bẩn đang giữ</span><b>${lf.theft.stolen.length}</b></div>
   <div class="app-meta"><span>Lấy xe / thất bại / bị bắt</span><b>${lf.theft.theftDone} / ${lf.theft.theftFailed} / ${lf.theft.theftBusted}</b></div>
   <div class="app-meta"><span>Bán tháo</span><b>${lf.theft.chopDone} xe${lf.theft.chopCooldownLeft?' · xưởng nghỉ '+Math.ceil(lf.theft.chopCooldownLeft/60)+' phút':''}</b></div>
   ${lf.theft.pursuit.active?`<div class="app-meta"><span>Cảnh sát đang đuổi</span><b>Nguy cơ bị bắt ${lf.theft.pursuit.capture}%</b></div>`:''}
   ${lf.theft.stolen.map((r:any)=>`<p class="app-note">${esc(r.plate)} · ${esc(VEHICLES[r.kind as VehicleKind]?.name||r.kind)} · tình trạng ${r.condition}% · độ nóng ${r.heat}★ · bán tháo ước tính ${r.quote.toLocaleString('vi-VN')} xu bẩn.</p>`).join('')}
   ${lf.theft.chopShops.map((shop:any)=>`<button class="app-row" data-chop="${shop.id}"><span class="app-row-main">${esc(shop.name)}<small>${esc(shop.district)} · ${Math.round(Math.hypot(shop.x-game.pos.x,shop.z-game.pos.z))} m</small></span><span class="app-row-side">Điểm đến</span></button>`).join('')}
  </div>`
  +lf.banks.map((b:any)=>`<button class="app-row" data-heist="${b.id}"><span class="app-row-main">${esc(b.name)}<small>${Math.round(Math.hypot(b.x-game.pos.x,b.z-game.pos.z))} m • ${esc(b.variant)} Bảo vệ: ${b.guards}. ${b.cooldownLeft?'An ninh tăng cường, chờ '+Math.ceil(b.cooldownLeft/60)+' phút.':'Tới gần ngân hàng mới lên kế hoạch được — bấm khi ở xa sẽ đặt điểm đến.'}</small></span><span class="app-row-side">~${b.payout.toLocaleString('vi-VN')} xu bẩn</span></button>`).join('');
  body.innerHTML+=`<div class="app-hero" style="margin-top:10px"><span class="app-eyebrow">Tuyến truyện: nợ chợ Vĩnh An</span>
   <p>${s.story.debtPaid?'Nợ chợ đã trả. Triều Dương mất đòn bẩy siết đất Phố Cũ.':'Chợ đang nợ Quỹ tín dụng Vĩnh An '+s.story.debt.toLocaleString('vi-VN')+' xu. Triều Dương chờ mua lại khoản nợ để siết đất. Trả bằng tiền sạch thì cả hẻm nể; trả bằng tiền bẩn thì nhanh nhưng bà Sáu sẽ biết.'}</p>
   ${s.story.debtPaid?'':`<div class="row"><button id="debtClean">Trả bằng tiền sạch</button><button id="debtDirty" class="secondary">Trả bằng tiền bẩn</button></div>`}</div>`;
  body.querySelectorAll('[data-chop]').forEach(x=>x.addEventListener('click',()=>{
   const shop=lf.theft.chopShops.find((q:any)=>q.id===String((x as HTMLElement).dataset.chop));
   if(shop){game.setWaypoint(shop.x,shop.z,shop.name);togglePhone(false);}}));
  body.querySelectorAll('[data-heist]').forEach(x=>x.addEventListener('click',()=>{if(game.startHeist(String((x as HTMLElement).dataset.heist)))togglePhone(false);}));
  const lb=$('#launderBtn');if(lb)lb.addEventListener('click',()=>{if(game.launderMoney())togglePhone(false);});
  const dc=$('#debtClean');if(dc)dc.addEventListener('click',()=>{if(game.payMarketDebt(false))togglePhone(false);});
  const dd=$('#debtDirty');if(dd)dd.addEventListener('click',()=>{if(game.payMarketDebt(true))togglePhone(false);});}
 else if(appName==='Cài đặt'){togglePhone(false,false,true);openModal(settings,false,true);}
 // Keyboard-opened app: focus its first control so Tab/Enter work
 // immediately; mouse-opened keeps focus off the sheet (blur rule).
 if(keyboardOpen&&appName!=='Gara'&&appName!=='Cài đặt'
  &&phone.classList.contains('open')){
  const first=body.querySelector<HTMLElement>(
   'button:not([disabled]),input:not([disabled]),select:not([disabled])');
  (first||$('#phoneBack')).focus({preventScroll:true});}
}));
game.events.on('openApp',appName=>{
 if(!game.playing||document.querySelector('.modal.open')
  ||!lobby.classList.contains('hidden'))return;
 togglePhone(true);
 (phone.querySelector(`.phone-grid [data-app="${appName}"]`) as HTMLElement|null)?.click();});
addEventListener('keyup',e=>{if(e.code==='KeyT')game.voice.setPtt(false);});
// Alt-tab / tab-hide while holding T must not leave the mic transmitting.
addEventListener('blur',()=>game.voice.setPtt(false));
document.addEventListener('visibilitychange',()=>{if(document.hidden)game.voice.setPtt(false);});
// A mouse-clicked button keeps focus; Space (jump/handbrake) then
// re-activates it (mic/pause/phone toggled by jumping). Blur after
// real mouse clicks only — keyboard activation (detail 0) keeps focus.
document.addEventListener('click',e=>{
 if(e.detail>0){const b=(e.target as HTMLElement).closest?.('button');
  if(b&&document.activeElement===b)b.blur();}});
// UI sounds (throttled inside AudioManager): hover ticks only for a
// real mouse, click cue by button role. Disabled buttons stay silent.
let lastHoverBtn:HTMLElement|null=null;
document.addEventListener('pointerover',e=>{
 if(e.pointerType!=='mouse')return;
 const b=(e.target as HTMLElement).closest?.('button') as HTMLButtonElement|null;
 if(!b){lastHoverBtn=null;return;}
 if(b===lastHoverBtn)return;
 lastHoverBtn=b;
 if(!b.disabled&&b.getAttribute('aria-disabled')!=='true')
  game.audio.ui('hover');});
document.addEventListener('click',e=>{
 const b=(e.target as HTMLElement).closest?.('button') as HTMLButtonElement|null;
 if(!b||b.disabled)return;
 game.audio.resume(); // click is the unlock gesture for menu music
 const back=b.id==='phoneBack'||b.id==='phoneClose'||b.id==='quit'
  ||b.hasAttribute('data-close');
 const confirm=['solo','create','join','recent','resume','readyBtn',
  'enterWorld','copyInviteLink','copyInviteCode'].includes(b.id)
  ||b.classList.contains('primary-action');
 game.audio.ui(confirm?'confirm':back?'back':'click');});
addEventListener('keydown',e=>{
 // Dialog Tab trap first: it must also catch Tab from inputs/selects
 // inside the dialog, which the form-field guard below would skip.
 if(e.code==='Tab'&&trapDialogTab(e))return;
 const inLobby=!lobby.classList.contains('hidden');
 const entryCover=entryPhase==='intro'||entryPhase==='wait'||entryPhase==='error';
 // Esc closes exactly the TOP layer, and must work from form fields
 // inside it (settings slider/select, garage plate, customize colour):
 // the form guard below used to swallow Esc there, leaving the modal
 // stuck until the mouse found Close. One handler only — separate
 // gate/credits listeners used to fall through into this one and
 // open/close a second layer on the same keypress.
 if(e.code==='Escape'&&!e.repeat){
  if(mobileGate.classList.contains('open'))hideMobileGate();
  else if(creditsModal.classList.contains('open'))closeCredits();
  else{const open=topOpenModal();
   if(open){if(!open.dataset.locked)closeModal(open);}
   else if(game.playing&&phone.classList.contains('open')){
    if($('#phoneSheet').classList.contains('open'))closeSheet();else togglePhone(false);}
   // Online entry is playing=true behind entryWait: Esc there opened
   // pause underneath the wait screen. Entry owns the screen until done.
   else if(game.playing&&!inLobby&&!entryCover){refreshPauseAbandon();openModal(pause);}}
  return;}
 // N mute outside live gameplay (menu/pause/LUMA/settings/lobby/
 // credits). Before the form guard so it works with a settings
 // select/slider/checkbox focused, but never while typing a name/code.
 // Unpaused gameplay is Game.fixedUpdate's KeyN — handling it here too
 // would toggle twice and cancel out.
 const nt=e.target as HTMLElement|null;
 const typing=!!nt&&(nt.isContentEditable||nt.tagName==='TEXTAREA'
  ||(nt.tagName==='INPUT'&&['text','search','email','password','tel','url','number']
    .includes((nt as HTMLInputElement).type)));
 if(e.code==='KeyN'&&!e.repeat&&!typing&&(!game.playing||game.paused)){
  e.preventDefault();setMutedFromUi(!game.audio.settings.muted);return;}
 const t=e.target as HTMLElement|null;
 if(t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.tagName==='SELECT'||t.isContentEditable))return;
 const modalOpen=!!document.querySelector('.modal.open')
  ||mobileGate.classList.contains('open');
 if(e.code==='Tab'&&game.playing&&!modalOpen&&!inLobby&&!entryCover){
  // Phone open: Tab navigates the phone (Esc closes) even when focus
  // sits on <body> after a mouse click blurred the app icon — that
  // used to toggle the phone shut instead. Closed: Tab toggles it.
  if(phone.classList.contains('open')){
   e.preventDefault();
   const list=focusablesIn(phone);
   const i=list.indexOf(document.activeElement as HTMLElement);
   const next=e.shiftKey?(i<=0?list.length-1:i-1):(i<0||i===list.length-1?0:i+1);
   list[next]?.focus({preventScroll:true});}
  else if(!e.repeat){e.preventDefault();togglePhone();}}
 // F3/H/M likewise must not open debug/phone or flip the HUD under the
 // intro/entryWait cover (online entry is already playing=true there).
 if(e.code==='F3'&&!e.repeat&&!entryCover){e.preventDefault();toggleDebug();}
 if(e.code==='KeyH'&&game.playing&&!e.repeat&&!modalOpen&&!inLobby&&!entryCover&&!phone.classList.contains('open'))hud.classList.toggle('hidden'); // menu: H must not reveal the HUD over the menu; overlays: H must not hide it behind pause/phone
 if(e.code==='KeyV'&&game.playing&&!e.repeat)$('#micBtn').dispatchEvent(new Event('click'));if(e.code==='KeyT'&&game.playing)game.voice.setPtt(true);
 if(e.code==='KeyM'&&game.playing&&!e.repeat&&!modalOpen&&!inLobby&&!entryCover){togglePhone(true);(phone.querySelector('[data-app="Bản đồ"]') as HTMLElement).click();}
});
function fmtTime(t:number){return `${String(Math.floor(t)%24).padStart(2,'0')}:${String(Math.floor((t%1)*60)).padStart(2,'0')}`;}
function fmtDist(d:number){return d<1000?`${Math.round(d)} m`:`${(d/1000).toFixed(1).replace('.',',')} km`;}
// Minimap vẽ ở tầng UI (canvas 2× cho nét): nhãn khu vực chỉ hiện khi đủ gần,
// điểm đến kẹp ở vành khi ngoài tầm nhìn, bắc luôn ở trên.
performance.mark('veloura:ui-housing-phone');
await yieldMain();
const minimapCv=$('#minimap') as HTMLCanvasElement;
// desynchronized: the 20Hz map repaint must not block compositing of the
// 3D canvas on weak iGPUs. Backing stays CSS x min(DPR,2) — sharp, no
// supersampling beyond what the eye can see at this size.
const minimapCtx=minimapCv.getContext('2d',{desynchronized:true})!;
let minimapCss=0,minimapGrad:CanvasGradient|null=null,minimapGradW=0,minimapDrawnAt=0;
// Numeric minimap signature (round3): the old array+toFixed+map+join
// string was rebuilt 20x/s even when the map was stationary and the
// repaint was skipped. NaN = invalidated (resize / backing change).
let mmPx=NaN,mmPz=NaN,mmYaw=NaN,mmNavX=NaN,mmNavZ=NaN,mmCp=-1,mmW=0,mmRemotes='',mmCb=false;
// Shared nav scratch for the 20Hz minimap + 240ms HUD tick: both read
// it synchronously, so neither needs navTarget's fresh-object path.
const navScratch={x:0,z:0,label:'',source:'mission' as 'manual'|'shared'|'run'|'mission'};
const minimapLabels=DISTRICTS.map(d=>d.name.replace('Trung Tâm ','').replace('Phố Cũ ','')
 .replace('Ngoại Ô ','').replace('Cảng Đông Thành','Đông Thành').replace('Đèo Hải Vân','Hải Vân').toUpperCase());
const minimapLabelW=new Map<string,number>();
if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{minimapCss=0;mmPx=NaN;}).observe(minimapCv);
function drawMinimap(force=false){const cv=minimapCv;
 if(!minimapCss)minimapCss=cv.clientWidth||152;
 const want=Math.max(160,Math.round(minimapCss*Math.min(2,devicePixelRatio||1)));
 if(cv.width!==want){cv.width=want;cv.height=want;minimapGrad=null;mmPx=NaN;}
 const c=minimapCtx,w=cv.width,cx=w/2,cy=w/2;
 const u=w/Math.max(60,minimapCss||w/2);
 const viewR=185,scale=cx/viewR,px=game.pos.x,pz=game.pos.z;
 const nav=game.navTarget(navScratch),rv=game.runView();
 const remotes=rv?.hideRemote?[]:game.minimapRemotes();
 // Stationary player + static pins: the map is pixel-identical, so skip
 // the full-canvas repaint (20Hz fill + district circles). The pulse
 // ring and a moving partner still redraw; a 1s heartbeat catches any
 // state the signature cannot see. Sharpness is untouched.
 const navInRange=!!nav&&Math.hypot(nav.x-px,nav.z-pz)<=viewR-26;
 const qPx=Math.round(px*10),qPz=Math.round(pz*10),qYaw=Math.round(game.yaw*1000);
 const qNavX=nav?Math.round(nav.x*10):NaN,qNavZ=nav?Math.round(nav.z*10):NaN;
 let qCp=0;
 if(rv?.checkpoints){qCp=1;for(const cp of rv.checkpoints)qCp=qCp*3+(cp.done?2:cp.next?1:0);}
 const qRemotes=remotes.length
  ?remotes.map(r=>Math.round(r.x)+','+Math.round(r.z)+','+(r.connected?1:0)).join(';'):'';
 // Colorblind objective palette is part of the signature: toggling it
 // while standing still must repaint, not wait for the 1s heartbeat.
 const cb=!!game.save.settings.colorblindObjective;
 const same=qPx===mmPx&&qPz===mmPz&&qYaw===mmYaw
  &&(qNavX===mmNavX||(Number.isNaN(qNavX)&&Number.isNaN(mmNavX)))
  &&(qNavZ===mmNavZ||(Number.isNaN(qNavZ)&&Number.isNaN(mmNavZ)))
  &&qCp===mmCp&&qRemotes===mmRemotes&&w===mmW&&cb===mmCb;
 const nowMs=performance.now();
 // Identical map: repaint at most 1Hz (heartbeat), or 10Hz when only
 // the objective pulse ring is animating — 20Hz bought nothing there.
 if(!force&&same&&nowMs-minimapDrawnAt<(navInRange?100:1000))return;
 mmPx=qPx;mmPz=qPz;mmYaw=qYaw;mmNavX=qNavX;mmNavZ=qNavZ;mmCp=qCp;
 mmRemotes=qRemotes;mmW=w;mmCb=cb;minimapDrawnAt=nowMs;
 const map=(x:number,z:number)=>[cx+(x-px)*scale,cy+(z-pz)*scale] as const;
 c.clearRect(0,0,w,w);c.save();c.beginPath();c.arc(cx,cy,cx-2,0,Math.PI*2);c.clip();
 if(!minimapGrad||minimapGradW!==w){minimapGradW=w;
  minimapGrad=c.createRadialGradient(cx,cy,30,cx,cy,cx);
  minimapGrad.addColorStop(0,'#232d28');minimapGrad.addColorStop(.65,'#171f1c');minimapGrad.addColorStop(1,'#101514');}
 c.fillStyle=minimapGrad;c.fillRect(0,0,w,w);
 c.strokeStyle='rgba(236,233,224,.05)';c.lineWidth=Math.max(1,u*.6);c.beginPath();
 for(let gx=Math.floor((px-viewR)/50)*50;gx<px+viewR;gx+=50){const x=cx+(gx-px)*scale;c.moveTo(x,0);c.lineTo(x,w);}
 for(let gz=Math.floor((pz-viewR)/50)*50;gz<pz+viewR;gz+=50){const y=cy+(gz-pz)*scale;c.moveTo(0,y);c.lineTo(w,y);}
 c.stroke();
 let nearestDistrict=DISTRICTS[0],nearestD2=Infinity;
 for(const d of DISTRICTS){const dx=d.x-px,dz=d.z-pz,d2=dx*dx+dz*dz;
  if(d2<nearestD2){nearestD2=d2;nearestDistrict=d;}}
 DISTRICTS.forEach((d,i)=>{const distC=Math.sqrt((d.x-px)**2+(d.z-pz)**2);
  if(distC>viewR+d.radius)return; // circle fully off-map: fill was clipped waste
  const [x,y]=map(d.x,d.z);const r=d.radius*scale;
  c.fillStyle=i%2?'rgba(157,184,148,.12)':'rgba(194,160,109,.11)';c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();
  c.strokeStyle='rgba(236,233,224,.12)';c.lineWidth=Math.max(1,u*.7);c.stroke();
  if(distC>viewR*.96)return;
  // Only the district you are in / nearest gets a label, as bare tracked-out
  // type with a shadow — six pill labels turned the minimap into a sticker.
  if(d!==nearestDistrict)return;
  const label=minimapLabels[i];
  c.font=`700 ${Math.round(8.1*u)}px Inter,"Be Vietnam Pro",system-ui,sans-serif`;
  const tracking=.85*u;
  try{(c as any).letterSpacing=tracking+'px';}catch{/* older canvas */}
  let ly=y;if(Math.hypot(x-cx,y-cy)<17*u)ly=y-17*u;
  // measureText không tính letterSpacing: cộng tay, nếu không chữ bị vòng
  // tròn cắt mép trái (ÁNH DƯƠNG ở screenshot rebuild-a).
  const twKey=label+'@'+u.toFixed(2);
  let tw=minimapLabelW.get(twKey);
  if(tw===undefined){tw=c.measureText(label).width+tracking*Math.max(0,label.length-1);
   minimapLabelW.set(twKey,tw);}
  const half=tw/2+7*u,rim=cx-4*u;
  // Kéo ly về tâm cho tới khi dây cung tại ly chứa trọn nhãn.
  const maxDy=Math.sqrt(Math.max(0,rim*rim-half*half));
  ly=cy+Math.max(-maxDy,Math.min(maxDy,ly-cy));
  const chord=Math.sqrt(Math.max(0,rim*rim-(ly-cy)**2));
  const lx=Math.max(cx-chord+half,Math.min(cx+chord-half,x));
  c.textAlign='center';c.textBaseline='middle';c.lineJoin='round';
  c.strokeStyle='rgba(8,11,10,.82)';c.lineWidth=3.2*u;c.strokeText(label,lx,ly);
  c.fillStyle='rgba(242,238,227,.96)';c.fillText(label,lx,ly);
  try{(c as any).letterSpacing='0px';}catch{/* older canvas */}});
 if(nav){const cp=clampNavPoint(px,pz,nav.x,nav.z,viewR,26);const [tx,ty]=map(cp.x,cp.z);
  // Objective = diamond; colorblind mode recolors it Okabe-Ito sky
  // blue so it separates from the green partner circle by hue+shape.
  if(!cp.clamped){const pulse=(7.5+Math.sin(performance.now()*.005)*1.8)*u;
   c.strokeStyle=cb?'rgba(86,180,233,.65)':'rgba(216,196,156,.6)';c.lineWidth=u;
   c.beginPath();c.arc(tx,ty,pulse,0,Math.PI*2);c.stroke();}
  else{ // off-range: ring the diamond so it reads as a rim direction, not a place
   c.strokeStyle=cb?'rgba(86,180,233,.9)':'rgba(227,205,159,.85)';c.lineWidth=1.4*u;
   c.beginPath();c.arc(tx,ty,8.6*u,0,Math.PI*2);c.stroke();}
  c.save();c.translate(tx,ty);c.rotate(Math.PI/4);
  c.fillStyle=cb?'#56b4e9':'#e3cd9f';c.fillRect(-4.2*u,-4.2*u,8.4*u,8.4*u);
  c.fillStyle='#14181a';c.fillRect(-1.9*u,-1.9*u,3.8*u,3.8*u);c.restore();}
 if(rv?.checkpoints)for(const cp of rv.checkpoints){const [x,y]=map(cp.x,cp.z);
  if(Math.hypot(x-cx,y-cy)>cx-7*u)continue;
  if(cb&&cp.next){ // next checkpoint: blue diamond, same shape language as nav
   c.save();c.translate(x,y);c.rotate(Math.PI/4);c.fillStyle='#56b4e9';
   c.fillRect(-4*u,-4*u,8*u,8*u);c.fillStyle='#14181a';
   c.fillRect(-1.7*u,-1.7*u,3.4*u,3.4*u);c.restore();continue;}
  if(cb&&cp.done){ // done: hollow bluish-green ring, not a filled green dot
   c.strokeStyle='#009e73';c.lineWidth=1.8*u;
   c.beginPath();c.arc(x,y,3.6*u,0,Math.PI*2);c.stroke();continue;}
  c.fillStyle=cp.done?'rgba(169,199,159,.85)':cp.next?'#e3cd9f':'rgba(236,233,224,.45)';
  c.beginPath();c.arc(x,y,(cp.next?4.6:3.2)*u,0,Math.PI*2);c.fill();}
 for(const r of remotes){
  // Partner beyond the view radius clamps to the rim as a direction pin
  // (hollow when clamped/disconnected) instead of disappearing entirely.
  const cp=clampNavPoint(px,pz,r.x,r.z,viewR,14);const [x,y]=map(cp.x,cp.z);
  c.beginPath();c.arc(x,y,3.8*u,0,Math.PI*2);
  if(cp.clamped||!r.connected){c.strokeStyle='#a9c79f';c.lineWidth=1.6*u;c.stroke();}
  else{c.fillStyle='#a9c79f';c.fill();c.strokeStyle='#101514';c.lineWidth=1.4*u;c.stroke();}}
 c.save();c.translate(cx,cy);c.rotate(navArrowRotation(game.yaw));
 c.fillStyle='#f4f0e4';c.strokeStyle='rgba(10,13,12,.9)';c.lineWidth=1.6*u;c.lineJoin='round';
 c.beginPath();c.moveTo(0,-7.6*u);c.lineTo(4.7*u,5.8*u);c.lineTo(0,2.8*u);c.lineTo(-4.7*u,5.8*u);c.closePath();c.fill();c.stroke();c.restore();
 c.restore();
 c.strokeStyle='rgba(236,233,224,.26)';c.lineWidth=Math.max(1.5,u*.8);c.beginPath();c.arc(cx,cy,cx-3,0,Math.PI*2);c.stroke();
 c.strokeStyle='rgba(194,160,109,.45)';c.lineWidth=2.2*u;c.beginPath();c.arc(cx,cy,cx-2.2*u,-Math.PI/2,-Math.PI/2+.5);c.stroke();}
const htmlCache=new Map<string,string>();
const setHTML=(sel:string,html:string)=>{if(htmlCache.get(sel)!==html){htmlCache.set(sel,html);$(sel).innerHTML=html;}};
// HUD skeletons built once; the 240ms tick then writes only changed text
// nodes / bar transforms. Rebuilding mission+stats+speed innerHTML on
// nearly every tick (distance, speed and ping always move) destroyed and
// recreated ~40 nodes 4x/s and forced layout of the whole HUD corner.
$('#mission').innerHTML=`<div class="mission-eyebrow"><span id="hudDistrict"></span><span class="mission-dist"><svg id="hudNavArrow" viewBox="0 0 24 24" aria-hidden="true">${ICONS.nav}</svg><span id="hudDist"></span></span></div>
 <div class="mission-title" id="hudTitle"></div><div class="mission-obj" id="hudObj"></div>
 <div class="mission-foot"><span class="mission-reward" id="hudReward"></span><div class="bar" id="hudProgBar"><i id="hudProgFill"></i></div><span class="mission-pct" id="hudPct"></span></div>`;
$('#stats').innerHTML=`<span class="stats-name" id="hudName"></span><i class="stats-sep"></i><span id="hudLevel"></span><i class="stats-sep"></i><span class="stats-money" id="hudMoney"></span><i class="stats-sep"></i><span class="stats-clock" id="hudClock"></span><i class="stats-sep"></i><span id="hudHealth"></span><i class="stats-sep" id="hudWantedSep"></i><span id="hudWanted"></span><i class="stats-sep" id="hudDirtySep"></i><span id="hudDirty"></span><span class="stats-room" id="hudRoom"></span>`;
$('#prompt').innerHTML=`<kbd id="hudPromptKey"></kbd><span id="hudPromptText"></span>`;
$('#pursuit').innerHTML=`<span>Cảnh sát đang đuổi</span><div class="bar"><i id="hudPursuitFill"></i></div><b id="hudPursuitPct"></b>`;
$('#speed').innerHTML=`<div class="speed-num"><strong id="hudSpeedNum">0</strong><span>km/h</span></div><div class="speed-meta" id="hudSpeedMeta"></div><div class="speed-bar"><i id="hudSpeedFill"></i></div>`;
const H={district:$('#hudDistrict'),dist:$('#hudDist'),arrow:$('#hudNavArrow') as unknown as HTMLElement,
 title:$('#hudTitle'),obj:$('#hudObj'),reward:$('#hudReward'),progBar:$('#hudProgBar'),
 progFill:$('#hudProgFill') as HTMLElement,pct:$('#hudPct'),name:$('#hudName'),level:$('#hudLevel'),
 money:$('#hudMoney'),clock:$('#hudClock'),health:$('#hudHealth'),wantedSep:$('#hudWantedSep'),
 wanted:$('#hudWanted'),dirtySep:$('#hudDirtySep'),dirty:$('#hudDirty'),room:$('#hudRoom'),
 prompt:$('#prompt'),promptKey:$('#hudPromptKey'),promptText:$('#hudPromptText'),
 pursuit:$('#pursuit'),pursuitFill:$('#hudPursuitFill') as HTMLElement,pursuitPct:$('#hudPursuitPct'),
 speed:$('#speed'),speedNum:$('#hudSpeedNum'),speedMeta:$('#hudSpeedMeta'),
 speedFill:$('#hudSpeedFill') as HTMLElement,phoneClock:$('#phoneClock'),
 phoneWidgetTime:$('#phoneWidgetTime'),phoneWidgetMeta:$('#phoneWidgetMeta'),
 phoneWidgetWallet:$('#phoneWidgetWallet'),phoneWidgetMission:$('#phoneWidgetMission'),
 badge:$('#badgeMission') as HTMLElement,debug:$('#debug')};
const setShown=(n:HTMLElement,show:boolean)=>{const d=show?'':'none';
 if(n.style.display!==d)n.style.display=d;};
const setBar=(n:HTMLElement,pct:number)=>{const t=`scaleX(${Math.max(0,Math.min(100,pct))/100})`;
 if(n.style.transform!==t)n.style.transform=t;};
let perfHudOn: boolean|null=null,lastArrowDeg=-999;
// Minimap mượt 30fps riêng (trước đây vẽ chung vòng 240ms = 4fps, giật rõ);
// bỏ qua khi HUD ẩn / điện thoại / modal mở để không tốn fill vô ích.
let lastMinimapDraw=0;
function minimapLoop(t:number){requestAnimationFrame(minimapLoop);
 if(t-lastMinimapDraw<50||!game.playing||document.hidden)return;
 // Stamp before the overlay check: anyOverlayOpen() is a
 // querySelector, and returning unstamped re-ran it every rAF
 // (60-144x/s) for as long as phone/modal stayed open.
 lastMinimapDraw=t;
 if(hud.classList.contains('hidden')||anyOverlayOpen())return;
 drawMinimap();}
requestAnimationFrame(minimapLoop);
// Phone live-value refs, cached across 240ms ticks and re-queried only
// when the sheet rebuild disconnects them (openSheet innerHTML). The
// tick used to run ~9 querySelector per pass while the phone was open.
const liveEls:Record<string,HTMLElement|null>={};
const liveEl=(id:string)=>{const c=liveEls[id];
 if(c&&c.isConnected)return c;
 const n=document.querySelector('#phoneBody #'+id) as HTMLElement|null;
 liveEls[id]=n;return n;};
performance.mark('veloura:ui-minimap-hud');
await yieldMain();
setInterval(()=>{const s=game.state();applyExposure();
 // Low presets: HUD glass (backdrop-filter blur over a canvas that
 // changes every frame) is a per-frame compositing tax on the weak
 // iGPU those presets protect; perf-hud swaps it for solid chips —
 // text reads sharper, nothing is downscaled. Medium+ keeps glass.
 const perfHud=s.quality==='custom'?!s.qualitySettings.post
  :['potato','verylow','low'].includes(s.qualityLevel);
 if(perfHud!==perfHudOn){perfHudOn=perfHud;document.body.classList.toggle('perf-hud',perfHud);}
 recordBenchmark(s);
 if(settings.classList.contains('open')){updateQualityInfo();updateBenchmarkInfo(s);}maybeShowOutro(s);if(!s.playing)return;
 const nav=game.navTarget(navScratch);
 const dx=nav?nav.x-game.pos.x:0,dz=nav?nav.z-game.pos.z:0,dist=Math.hypot(dx,dz);
 const bearing=compassBearingDeg(dx,dz);
 const dirs=['Bắc','Đông Bắc','Đông','Đông Nam','Nam','Tây Nam','Tây','Tây Bắc'];
 const dirLabel=!nav?'Hoàn thành':dist<8?'Đã tới nơi':dirs[Math.round(((bearing+360)%360)/45)%8];
 const act=s.activity;
 // A manual/shared pin overrides the objective distance: name it in the
 // chip, or the number reads as the mission objective's distance.
 const pinLabel=nav&&(nav.source==='manual'||nav.source==='shared')&&nav.label
  ?(nav.label.length>20?nav.label.slice(0,19)+'…':nav.label)+' · ':'';
 setTextEl(H.district,s.district.replace(/^(Trung Tâm|Phố Cũ|Ngoại Ô) /,''));
 setShown(H.arrow,!!nav);
 if(nav){const deg=Math.round(bearing);
  if(deg!==lastArrowDeg){lastArrowDeg=deg;H.arrow.style.transform=`rotate(${deg}deg)`;}}
 setTextEl(H.dist,nav?pinLabel+fmtDist(dist)+' · '+dirLabel:dirLabel);
 setTextEl(H.title,act?act.title:s.mission.title);
 setTextEl(H.obj,act?act.objective:s.mission.objective);
 const showReward=!!(act&&act.reward);
 setShown(H.reward,showReward);setShown(H.progBar,!showReward);setShown(H.pct,!showReward);
 if(showReward)setTextEl(H.reward,`Thưởng ${Number(act.reward).toLocaleString('vi-VN')} xu`);
 else{setTextEl(H.reward,'');setBar(H.progFill,s.mission.progress);
  setTextEl(H.pct,s.mission.progress+'%');}
 setTextEl(H.name,game.save.name);
 setTextEl(H.level,'Cấp '+s.level);
 setTextEl(H.money,s.money.toLocaleString('vi-VN')+' xu');
 setTextEl(H.clock,fmtTime(s.time));
 setTextEl(H.health,`Máu ${s.life.health}${s.life.injured?' • chấn thương':''}`);
 setShown(H.wantedSep,!!s.life.wanted);setShown(H.wanted,!!s.life.wanted);
 setTextEl(H.wanted,s.life.wanted?'Truy nã '+'★'.repeat(s.life.wanted):'');
 setShown(H.dirtySep,!!s.life.dirtyMoney);setShown(H.dirty,!!s.life.dirtyMoney);
 setTextEl(H.dirty,s.life.dirtyMoney?'Bẩn '+s.life.dirtyMoney.toLocaleString('vi-VN'):'');
 setShown(H.room,!!s.code);
 setTextEl(H.room,s.code?`Phòng ${s.code}${s.persistent?' · lưu dài hạn':''}${s.restored?' · đã khôi phục':''} · ${s.netStatus==='reconnecting'?'Đang nối lại…':'Ping '+s.ping+' ms'}`:'');
 if(s.interact){const rawKey=s.interactKey||'';
  // Game reports the canonical E/F; show the player's remapped key.
  const binds=sanitizeKeybinds(game.save.settings.keybinds);
  const key=rawKey==='E'?keyLabel(binds.interact)
   :rawKey==='F'?keyLabel(binds.vehicle):rawKey;
  setShown(H.promptKey,!!key);setTextEl(H.promptKey,key);setTextEl(H.promptText,s.interact);
  if(H.prompt.classList.contains('hidden'))H.prompt.classList.remove('hidden');
 }else if(!H.prompt.classList.contains('hidden'))H.prompt.classList.add('hidden');
 const pursuit=s.life.theft?.pursuit;
 if(pursuit?.active){setBar(H.pursuitFill,pursuit.capture);
  setTextEl(H.pursuitPct,pursuit.capture+'%');
  if(H.pursuit.classList.contains('hidden'))H.pursuit.classList.remove('hidden');
 }else if(!H.pursuit.classList.contains('hidden'))H.pursuit.classList.add('hidden');
 const walk=!s.vehicle;
 if(H.speed.classList.contains('walk')!==walk)H.speed.classList.toggle('walk',walk);
 setTextEl(H.speedNum,String(s.speed));
 setShown(H.speedMeta,!!s.vehicle);
 setTextEl(H.speedMeta,s.vehicle?`${s.vehicle} · Số ${s.gear}`:'');
 setBar(H.speedFill,Math.min(100,Math.round(s.speed/1.6)));
 setTextEl(H.phoneClock,fmtTime(s.time));setTextEl(H.phoneWidgetTime,fmtTime(s.time));
 setTextEl(H.phoneWidgetMeta,`${s.weather} · ${s.district}`);
 setTextEl(H.phoneWidgetWallet,`${s.money.toLocaleString('vi-VN')} xu`);
 setTextEl(H.phoneWidgetMission,act?act.title:s.mission.title);
 const badgeShow=s.mission.progress>0&&s.mission.progress<100;
 if(H.badge.hidden===badgeShow)H.badge.hidden=!badgeShow;
 setTextEl(H.badge,s.mission.progress+'%');
 if(!lobby.classList.contains('hidden'))renderLobby();syncVoiceUI();updateHousingUI();
 if(phone.classList.contains('open')&&$('#phoneSheet').classList.contains('open')){
  const wt=liveEl('liveWeatherTime');
  if(wt){setTextEl(wt,fmtTime(s.time));
   const wd=liveEl('liveWeatherDistrict');if(wd)setTextEl(wd,s.district);
   const phase=s.time<5.4||s.time>=19.8?'Đêm':s.time<8?'Bình minh'
    :s.time<16.5?'Ban ngày':s.time<18.6?'Hoàng hôn':'Chạng vạng';
   const wx=liveEl('liveWeatherText');
   if(wx)setTextEl(wx,`${phase} · trời ${s.weather} tại ${s.district}.`);}
  const lw=liveEl('liveWallet');
  if(lw){const money=s.money.toLocaleString('vi-VN');
   if(!lw.textContent?.startsWith(money))lw.innerHTML=money+'<small> xu</small>';
   const lv=liveEl('liveLevel');if(lv)setTextEl(lv,'Cấp '+s.level);
   const xp=liveEl('liveXp');
   if(xp)setTextEl(xp,'XP '+s.xp.toLocaleString('vi-VN'));}
  const lh=liveEl('liveHealth');
  if(lh){if(!lh.textContent?.startsWith(String(s.life.health)))
    lh.innerHTML=s.life.health+'<small>/100</small>';
   const bar=liveEl('liveHealthBar');
   if(bar&&bar.style.width!==s.life.health+'%')bar.style.width=s.life.health+'%';
   const hs=liveEl('liveHealthState');
   if(hs)setTextEl(hs,
    s.life.downed?'Đang ngất — chờ hồi sức/cấp cứu'
    :s.life.injured?'Đang chấn thương (đi chậm)':'Khỏe mạnh');
   const wn=liveEl('liveWanted');
   if(wn)setTextEl(wn,'Truy nã '+s.life.wanted+'★');}}
 if(game.debug)H.debug.textContent=`FPS ${s.profiler.fps} (1% low ${s.profiler.low1}, p95 ${s.profiler.p95FrameMs}ms, ${s.profiler.frameSamples} mẫu) frame ${s.profiler.frameMs}ms\nDraw calls ${s.profiler.drawCalls} (TB ${s.profiler.avgDrawCalls}) • Triangles ${s.profiler.triangles.toLocaleString()}\nSim ${s.profiler.simMs}ms Render ${s.profiler.renderMs}ms (CPU submit, không phải GPU time)\nRender ${game.renderer.domElement.width}×${game.renderer.domElement.height} @${game.renderer.getPixelRatio().toFixed(2)} post ${s.postReady?'bật':'tắt'} MSAA ${s.qualitySettings.msaa}x bóng ${s.qualitySettings.shadow}px LOD ${s.qualitySettings.lod}m\nPhơi sáng ${game.renderer.toneMappingExposure.toFixed(2)} (${fmtTime(s.time)} ${s.weather})\nChunks ${s.chunks} NPC ${s.npcCount} Traffic ${s.traffic}\nNetwork ${s.profiler.networkKB}KB/${s.profiler.networkMessages} msg Ping ${s.ping}ms\nQuality ${s.quality}/${s.qualityLevel}${s.autoQuality.ceiling?' trần '+s.autoQuality.ceiling:''} Pos ${s.pos.x},${s.pos.z} Memory ${s.profiler.memoryMB??'n/a'}MB`;
},240);
if(/^[A-HJ-NP-Z2-9]{6}$/.test(inviteCode))toast('Bạn được mời vào phòng '+inviteCode+'. Nhập tên rồi bấm Tham gia.');else if(params.get('room'))toast('Link mời có mã phòng không hợp lệ. Hãy xin lại link hoặc mã 6 ký tự.');
// Replay a menu click made before the bundle/handlers were ready. This
// MUST stay at the end of the module: it used to sit before the
// customize/garage handlers attached, so an early Nhân vật click was
// replayed into nothing and silently lost.
(window as any).__velouraReady=true;
// Slow-machine self-heal: the index.html watchdog fires at 25s if the
// bundle is still parsing; on a weak machine the game can finish
// loading behind that "Chưa tải được game" overlay and stay blocked
// by it forever (verified in round7 browser QA: worldReady behind
// loadFatal, Solo unclickable). Ready means ready — drop the overlay.
document.getElementById('loadFatal')?.remove();
{const pending=(window as any).__pendingMenuClick as string|null;
 if(pending){(window as any).__pendingMenuClick=null;
  // Restore every early-clicked button's label first: only the last
  // click replays, and a replayed handler that returns early (invalid
  // room code, mobile gate, no recent room) never reaches
  // setEntryButtons — the button stayed stuck on 'Đang tải…' forever.
  document.querySelectorAll<HTMLElement>('#menu button[data-label]').forEach(b=>{
   b.innerHTML=b.dataset.label!;delete b.dataset.label;});
  document.getElementById(pending)?.dispatchEvent(new Event('click'));}}
