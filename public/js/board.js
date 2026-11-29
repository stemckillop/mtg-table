// Board screen: the battlefield. Touch-first: drag, pinch to scale, double-tap to tap,
// long-press for options, drop on the floating zones to send cards away.

import {
  getRoomCode, icon, esc, cardFaceHTML, faceFor, toast, h, modal, confirmDialog,
  openDeckLoader, showJoinDialog, ZONE_NAMES, newRoomCode, deckFormHTML, bindDeckForm,
  otherScreenURL, qrImg,
} from './common.js';
import { HostTable } from './net.js';

// The tablet owns the table: with no room in the URL, resume the last one or start a new one.
let room = getRoomCode();
if (!room) {
  let saved = null;
  try { saved = localStorage.getItem('mtgtable.room'); } catch {}
  room = saved && /^[A-Z0-9]{3,12}$/.test(saved) ? saved : newRoomCode();
  history.replaceState(null, '', `board.html?room=${room}`);
}
try { localStorage.setItem('mtgtable.room', room); } catch {}
// This tablet runs the game; the phone connects to it directly.
const table = new HostTable(room);
const loadDeck = (source, life) => table.loadDeck(source, life);
// Solitaire: the hand controller loads in a side panel and uses this game directly.
window.mtgHost = table;

const $ = (s) => document.querySelector(s);
const boardEl = $('#board');
const zonesEl = $('#zones');
const dockEl = $('#hand-dock');
const dockCards = dockEl.querySelector('.dock-cards');
const drawerEl = $('#drawer');

const DROP_ZONES = ['hand', 'graveyard', 'exile', 'command'];
const CARD_RATIO = 1.396;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const near = (a, b, eps = 0.002) => Math.abs((a ?? 0) - (b ?? 0)) < eps;

/** Where the four zones sit. `a` is the top bar or the left column; `b` the right column. */
const ZONE_LAYOUTS = {
  top: { label: 'Top', pos: 'top', a: DROP_ZONES, b: [] },
  left: { label: 'Left side', pos: 'left', a: DROP_ZONES, b: [] },
  right: { label: 'Right side', pos: 'right', a: [], b: DROP_ZONES },
  splitHand: { label: 'Split · hand left', pos: 'split', a: ['hand', 'command'], b: ['graveyard', 'exile'] },
  splitGrave: { label: 'Split · hand right', pos: 'split', a: ['graveyard', 'exile'], b: ['hand', 'command'] },
};

const settings = (() => {
  try { return JSON.parse(localStorage.getItem('mtgtable.board') || '{}'); } catch { return {}; }
})();
settings.tapMode ||= 'double';
settings.zones = ZONE_LAYOUTS[settings.zones] ? settings.zones : 'top';
settings.mode = settings.mode === 'solo' ? 'solo' : 'phone'; // phone as the hand, or solitaire
settings.showActivity = settings.showActivity !== false;
const saveSettings = () => { try { localStorage.setItem('mtgtable.board', JSON.stringify(settings)); } catch {} };
const isSolo = () => settings.mode === 'solo';

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

const boardSize = () => ({ W: boardEl.clientWidth, H: boardEl.clientHeight });
let scaleOverride = null; // live table-wide card size while pinching / wheeling
let scaleOverrideT = 0;
const tableScale = () => scaleOverride ?? table.state?.cardScale ?? 1;
const baseWidth = () => {
  const { W, H } = boardSize();
  return Math.min(W, H * 1.6) * 0.075 * tableScale();
};

/* ------------------------------------------------------------------ */
/* Zones bar                                                           */
/* ------------------------------------------------------------------ */

const zoneTileHTML = (z) => `
  <div class="zone" data-zone="${z}" role="button" aria-label="${ZONE_NAMES[z]}">
    <div class="zthumb">${icon(z)}</div>
    <div class="zinfo"><span class="zlabel">${ZONE_NAMES[z]}</span><span class="zcount">0</span></div>
    <span class="ztax"></span>
  </div>`;

function buildZones() {
  const L = ZONE_LAYOUTS[settings.zones];
  zonesEl.className = `pos-${L.pos}`;
  document.body.dataset.zones = L.pos;
  zonesEl.innerHTML = `<div class="zgroup a">${L.a.map(zoneTileHTML).join('')}</div>`
    + `<div class="zgroup b">${L.b.map(zoneTileHTML).join('')}</div>`;
  zonesEl.querySelectorAll('.zone').forEach((el) =>
    el.addEventListener('click', () => toggleZoneView(el.dataset.zone)));
  if (table.state) renderZones();
}

function renderZones() {
  const s = table.state;
  for (const z of DROP_ZONES) {
    const el = zonesEl.querySelector(`[data-zone=${z}]`);
    if (!el) continue;
    const ids = s.zones[z];
    el.querySelector('.zcount').textContent = ids.length;
    const thumb = el.querySelector('.zthumb');
    let key = 'icon';
    let html = icon(z);
    if (z !== 'hand' && ids.length) {
      const top = z === 'command' ? ids[0] : ids[ids.length - 1];
      const c = s.cards[top];
      const def = table.defs[c.sid];
      const src = faceFor(def, null).image;
      if (src) { key = src; html = `<img src="${esc(src)}" alt="" draggable="false">`; }
    }
    if (thumb.dataset.key !== key) { thumb.innerHTML = html; thumb.dataset.key = key; }
    if (z === 'command') {
      const tax = ids.map((id) => s.cards[id]).filter((c) => c.isCommander && c.casts > 0)
        .map((c) => `+${c.casts * 2}`);
      el.querySelector('.ztax').textContent = tax.length ? `Tax ${tax.join(' / ')}` : '';
    }
  }
}

function pulseZone(z) {
  const el = zonesEl.querySelector(`[data-zone=${z}]`);
  if (!el) return;
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
}

function zoneAt(x, y) {
  const pad = 14;
  const inside = (r) => x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  for (const el of zonesEl.querySelectorAll('.zone')) {
    if (inside(el.getBoundingClientRect())) return el.dataset.zone;
  }
  // Solitaire: the hand along the bottom is a drop target too.
  if (isSolo() && inside(dockEl.getBoundingClientRect())) return 'hand';
  return null;
}

/* ------------------------------------------------------------------ */
/* Battlefield rendering                                               */
/* ------------------------------------------------------------------ */

const els = new Map();       // iid -> element
const overrides = new Map(); // iid -> { x, y, scale } while a finger holds the card
const pending = new Map();   // iid -> { x, y, scale, t } sent, waiting for the server echo
const leaving = new Map();   // iid -> time it was dropped on a zone
const ghosts = new Map();    // iid -> ghost element for cards dragged out of a zone viewer
let firstRender = true;

function makeCardEl(iid) {
  const el = h(`<div class="bcard" data-iid="${iid}">
    <div class="bcard-inner"><div class="face"></div><div class="counters"></div></div>
  </div>`);
  return el;
}

const COUNTER_LABEL = {
  p1p1: (n) => `${n >= 0 ? '+' : ''}${n}/${n >= 0 ? '+' : ''}${n}`,
  m1m1: (n) => `−${n}/−${n}`,
  loyalty: (n) => `◆ ${n}`,
  defense: (n) => `⛨ ${n}`,
  counter: (n) => `● ${n}`,
};

function countersHTML(counters) {
  return Object.entries(counters || {})
    .map(([k, v]) => `<span class="chip ${k}">${(COUNTER_LABEL[k] || ((n) => `${k} ${n}`))(v)}</span>`)
    .join('');
}

function poseOf(iid) {
  const c = table.card(iid);
  const ov = overrides.get(iid) || pending.get(iid);
  return {
    x: ov?.x ?? c?.bf?.x ?? 0.5,
    y: ov?.y ?? c?.bf?.y ?? 0.5,
    scale: ov?.scale ?? c?.bf?.scale ?? 1,
  };
}

function layoutCard(iid, index) {
  const el = els.get(iid);
  const c = table.card(iid);
  if (!el || !c?.bf) return;
  const { W, H } = boardSize();
  const { x, y, scale } = poseOf(iid);
  const w = baseWidth() * scale;
  const hh = w * CARD_RATIO;
  el.style.width = `${w}px`;
  el.style.height = `${hh}px`;
  el.style.transform = `translate3d(${x * W - w / 2}px, ${y * H - hh / 2}px, 0)`;
  el.style.fontSize = `${Math.max(9, w * 0.1)}px`;
  if (overrides.has(iid)) el.style.zIndex = 5000;
  else if (pending.has(iid)) el.style.zIndex = 4000;
  else if (index != null) el.style.zIndex = 10 + index;

  const def = table.defs[c.sid];
  const large = w * (window.devicePixelRatio || 1) > 560;
  const faceKey = `${c.sid}|${c.bf.faceDown}|${c.bf.transformed}|${large}`;
  if (el._faceKey !== faceKey) {
    el.querySelector('.face').innerHTML = cardFaceHTML(def, c, { large });
    el._faceKey = faceKey;
  }
  const ch = countersHTML(c.bf.counters);
  if (el._counters !== ch) {
    el.querySelector('.counters').innerHTML = ch;
    el._counters = ch;
  }
  if (el._cmd !== !!c.isCommander) {
    el.querySelector('.cmd-badge')?.remove();
    if (c.isCommander) el.querySelector('.bcard-inner').insertAdjacentHTML('beforeend', `<span class="cmd-badge">${icon('command')}</span>`);
    el._cmd = !!c.isCommander;
  }
  // An optimistic tap shows immediately; the server's value wins once it agrees (or after 1.5s).
  const exp = el._expectTap;
  if (exp && (exp.value === !!c.bf.tapped || Date.now() - exp.t > 1500)) el._expectTap = null;
  el.classList.toggle('tapped', el._expectTap ? el._expectTap.value : !!c.bf.tapped);
  const isLeaving = leaving.has(iid) && Date.now() - leaving.get(iid) < 1500;
  el.classList.toggle('leaving', isLeaving);
}

function render() {
  const s = table.state;
  if (!s) return;
  const now = Date.now();
  if (scaleOverride != null && (near(s.cardScale, scaleOverride, 0.01) || now - scaleOverrideT > 2500) && !gestures.has('bg')) {
    scaleOverride = null;
  }
  const seen = new Set();
  s.zones.battlefield.forEach((iid, i) => {
    const c = s.cards[iid];
    if (!c?.bf) return;
    seen.add(iid);
    let el = els.get(iid);
    if (!el) {
      el = makeCardEl(iid);
      els.set(iid, el);
      boardEl.appendChild(el);
      if (!firstRender) {
        el.classList.add('arrive');
        setTimeout(() => el.classList.remove('arrive'), 1700);
      }
    }
    const p = pending.get(iid);
    if (p && (now - p.t > 2500 || (near(p.x, c.bf.x) && near(p.y, c.bf.y) && near(p.scale, c.bf.scale, 0.01)))) {
      pending.delete(iid);
    }
    layoutCard(iid, i);
    if (ghosts.has(iid)) { ghosts.get(iid).remove(); ghosts.delete(iid); }
  });
  for (const [iid, el] of els) {
    if (!seen.has(iid)) {
      els.delete(iid);
      overrides.delete(iid);
      pending.delete(iid);
      leaving.delete(iid);
      if (el.classList.contains('leaving')) setTimeout(() => el.remove(), 180);
      else el.remove();
    }
  }
  firstRender = false;
  renderZones();
  renderHud();
  refreshZoneView();
  refreshMenu();
  renderSetup();
  renderDock();
}

function renderHud() {
  const s = table.state;
  $('#life').textContent = s.life;
  $('#poison').textContent = s.poison ? `☠ ${s.poison} poison` : '';
  $('#turn').textContent = `Turn ${s.turn || 1}`;
  $('#lib').textContent = `Library ${s.zones.library.length} · Hand ${s.zones.hand.length}`;
  $('#btn-undo').disabled = !table.canUndo;
  renderPresence();
}

function renderPresence() {
  const phone = table.presence.hand > 0;
  const el = $('#presence');
  el.querySelector('.conn-dot').classList.toggle('on', phone || isSolo());
  el.querySelector('b').textContent = isSolo() ? (phone ? 'Solitaire · phone linked' : 'Solitaire')
    : phone ? 'Phone linked' : !table.connected ? 'Going online…' : 'No phone';
  renderSetup();
}

/* ------------------------------------------------------------------ */
/* Setup: load the deck here, connect the phone by QR                  */
/* ------------------------------------------------------------------ */

let setupBuilt = false;
let nudgeDismissed = false;
let handURL = null;
otherScreenURL('hand', room).then((url) => { handURL = url; renderSetup(); });

function renderSetup() {
  const s = table.state;
  const hasDeck = !!s?.deckList.length;
  const phone = table.presence.hand > 0;
  if (!setupBuilt) {
    setupBuilt = true;
    $('#setup-deck').innerHTML = deckFormHTML();
    bindDeckForm($('#setup-deck'), loadDeck, () => {});
    $('#setup-room').textContent = room;
    $('#nudge-close').innerHTML = icon('close');
    $('#nudge-close').addEventListener('click', () => { nudgeDismissed = true; renderSetup(); });
    $('#setup-solo').addEventListener('click', () => setMode('solo'));
    $('#setup-phone-mode').addEventListener('click', () => setMode('phone'));
  }
  $('#setup').classList.toggle('hidden', !s || hasDeck);
  if (handURL && $('#setup-qr').dataset.url !== handURL) {
    $('#setup-qr').dataset.url = handURL;
    $('#setup-qr').innerHTML = qrImg(handURL, 168);
    $('#nudge-qr').innerHTML = qrImg(handURL, 104);
    $('#setup-url').textContent = handURL;
  }
  const st = $('#setup-phone');
  st.querySelector('.conn-dot').classList.toggle('on', phone);
  st.querySelector('span').textContent = phone ? 'Phone connected' : 'Waiting for your phone…';
  $('#phone-nudge').classList.toggle('hidden', !hasDeck || phone || nudgeDismissed || !handURL || isSolo());
}

/* ------------------------------------------------------------------ */
/* Solitaire: hand along the bottom, controls in a side panel          */
/* ------------------------------------------------------------------ */

function setMode(mode) {
  if (settings.mode === mode) return;
  settings.mode = mode;
  saveSettings();
  applyMode();
  toast(mode === 'solo'
    ? 'Solitaire: your hand is along the bottom; Hand & deck has the rest.'
    : 'Your phone is the hand again. Scan the QR code to connect it.', 'ok', 3500);
}

function applyMode() {
  const solo = isSolo();
  document.body.classList.toggle('solo', solo);
  if (!solo) closeDrawer(true);
  dockCards.innerHTML = '';
  renderDock();
  renderPresence();
  renderActivity();
}

let firstDock = true;

/** The hand, overlapping along the bottom edge. Drag a card up to play it; tap for options. */
function renderDock() {
  if (!isSolo() || !table.state) return;
  const ids = table.zone('hand');
  const existing = new Map([...dockCards.children].map((el) => [el.dataset.iid, el]));
  let prev = null;
  for (const iid of ids) {
    let el = existing.get(iid);
    if (!el) {
      const c = table.card(iid);
      el = h(`<div class="zcard dcard" data-iid="${iid}"><div class="cardface">${cardFaceHTML(table.defs[c.sid], null)}</div></div>`);
      if (!firstDock) { el.classList.add('fresh'); setTimeout(() => el.classList.remove('fresh'), 1400); }
    }
    existing.delete(iid);
    const want = prev ? prev.nextSibling : dockCards.firstChild;
    if (want !== el) dockCards.insertBefore(el, want);
    prev = el;
  }
  for (const el of existing.values()) el.remove();
  firstDock = false;
  dockEl.querySelector('.dock-empty').classList.toggle('hidden', ids.length > 0);
  layoutDock();
}

function layoutDock() {
  if (!isSolo()) return;
  const cards = [...dockCards.children];
  const n = cards.length;
  const hl = $('#hud-left').getBoundingClientRect();
  const hr = $('#hud-right').getBoundingClientRect();
  const drawerOpen = drawerEl.classList.contains('open');
  const rightEdge = drawerOpen ? drawerEl.getBoundingClientRect().left : hr.left;
  let left = hl.right + 14;
  let right = rightEdge - 14;
  let bottom = 0;
  if (right - left < 320) {
    // Narrow screen: sit above the HUD across the full width instead.
    left = 10;
    right = (drawerOpen ? rightEdge : window.innerWidth) - 10;
    bottom = window.innerHeight - Math.min(hl.top, hr.top) + 6;
  }
  const avail = Math.max(120, right - left);
  const cw = clamp(baseWidth() / tableScale() * 1.35, 68, 132);
  let step = n > 1 ? Math.min(cw * 0.8, (avail - cw) / (n - 1)) : 0;
  step = Math.max(step, 14);
  const x0 = Math.max(0, (avail - (cw + step * (n - 1))) / 2);
  dockEl.style.left = `${left}px`;
  dockEl.style.width = `${avail}px`;
  dockEl.style.bottom = `${bottom}px`;
  dockEl.style.height = `${Math.round(cw * CARD_RATIO * (bottom ? 1 : 0.72))}px`; // at the edge, cards peek up
  dockEl.style.setProperty('--dock-card', `${cw}px`);
  cards.forEach((el, i) => {
    el.style.left = `${x0 + i * step}px`;
    el.style.zIndex = String(i + 1);
  });
}

function openDrawer() {
  if (!isSolo()) return;
  const body = drawerEl.querySelector('.drawer-body');
  if (!body.querySelector('iframe')) {
    body.innerHTML = `<iframe title="Hand and deck controls" src="hand.html?room=${encodeURIComponent(room)}&local=1"></iframe>`;
  }
  drawerEl.classList.add('open');
  drawerEl.setAttribute('aria-hidden', 'false');
  document.body.classList.add('drawer-open');
  layoutDock();
}

/** Hide the panel. `unload` also closes the controller inside it (leaving solitaire). */
function closeDrawer(unload = false) {
  drawerEl.classList.remove('open');
  drawerEl.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('drawer-open');
  if (unload) drawerEl.querySelector('.drawer-body').innerHTML = '';
  layoutDock();
}

const toggleDrawer = () => (drawerEl.classList.contains('open') ? closeDrawer() : openDrawer());
$('#drawer-close').innerHTML = icon('close');
$('#drawer-close').addEventListener('click', () => closeDrawer());
dockCards.addEventListener('pointerdown', onZoneCardDown);

/* ------------------------------------------------------------------ */
/* "Searching the library…" while the phone is busy                    */
/* ------------------------------------------------------------------ */

const ACTIVITY_TEXT = {
  search: () => ['search', 'Searching the library'],
  scry: (n) => ['eye', `Scrying ${n}`],
  surveil: (n) => ['graveyard', `Surveilling ${n}`],
  look: (n) => ['eye', n === 1 ? 'Looking at the top card' : `Looking at the top ${n} cards`],
  token: () => ['token', 'Choosing a token'],
};
let activityEl = null;
let activityKey = '';
let activityHidden = ''; // the one the player tapped away

function renderActivity() {
  const a = settings.showActivity ? table.activity : null;
  const key = a ? JSON.stringify(a) : '';
  if (!a) activityHidden = '';
  if (!a || key === activityHidden) { activityEl?.classList.remove('open'); activityKey = ''; return; }
  if (!activityEl) {
    activityEl = h(`<div class="activity" role="status" aria-live="polite">
      <button class="activity-card" aria-label="Hide">
        <span class="activity-ic"></span>
        <b></b>
        <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <small>On the phone · tap to hide</small>
      </button>
    </div>`);
    activityEl.querySelector('.activity-card').addEventListener('click', () => {
      activityHidden = activityKey;
      activityEl.classList.remove('open');
    });
    document.body.appendChild(activityEl);
  }
  if (key === activityKey && activityEl.classList.contains('open')) return;
  activityKey = key;
  const [ic, text] = (ACTIVITY_TEXT[a.kind] || ACTIVITY_TEXT.search)(a.n || 0);
  activityEl.querySelector('.activity-ic').innerHTML = icon(ic);
  activityEl.querySelector('b').textContent = text;
  requestAnimationFrame(() => activityEl.classList.add('open'));
}

/* ------------------------------------------------------------------ */
/* Gestures                                                            */
/* ------------------------------------------------------------------ */

const pointers = new Map(); // pointerId -> { x, y, key, type }
const gestures = new Map(); // key -> gesture (one per card / 'bg' / incoming)
let lastTap = null;
let lastPointerType = 'mouse';

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function rebase(g) {
  const ps = g.pids.slice(0, 2).map((id) => pointers.get(id)).filter(Boolean);
  if (ps.length === 1) g.base = { px: ps[0].x, py: ps[0].y, x: g.x, y: g.y, scale: g.scale };
  else if (ps.length >= 2) {
    g.base = {
      mx: (ps[0].x + ps[1].x) / 2, my: (ps[0].y + ps[1].y) / 2,
      dist: Math.max(12, dist(ps[0], ps[1])), x: g.x, y: g.y, scale: g.scale,
    };
  }
}

function startLong(g) {
  cancelLong(g);
  g.longTimer = setTimeout(() => {
    if (g.moved || g.pids.length !== 1) return;
    g.longFired = true;
    navigator.vibrate?.(12);
    g.el.classList.remove('lifted');
    openCardMenu(g.iid);
  }, 480);
}
const cancelLong = (g) => clearTimeout(g.longTimer);

function setHot(g, z) {
  if (g.hot === z) return;
  if (g.hot) zonesEl.querySelector(`[data-zone=${g.hot}]`)?.classList.remove('hot');
  g.hot = z;
  if (z) zonesEl.querySelector(`[data-zone=${z}]`)?.classList.add('hot');
  dockEl.classList.toggle('hot', z === 'hand' && g.from !== 'hand');
  g.el?.classList.toggle('over-zone', !!z);
}

function updateDragging() {
  let any = false;
  for (const g of gestures.values()) {
    if ((g.kind === 'card' || g.kind === 'incoming') && g.moved && !g.scaled && g.pids.length === 1) any = true;
  }
  document.body.classList.toggle('dragging', any);
}

boardEl.addEventListener('pointerdown', (e) => {
  lastPointerType = e.pointerType;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const inner = e.target.closest('.bcard-inner');
  const el = inner?.parentElement;
  const iid = el?.dataset.iid;
  const key = iid && table.card(iid)?.bf && !el.classList.contains('leaving') ? iid : 'bg';
  if (zoneView && key === 'bg') closeZoneView();
  try { boardEl.setPointerCapture(e.pointerId); } catch {}
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, key, type: e.pointerType });

  let g = gestures.get(key);
  if (!g) {
    if (key === 'bg') g = { kind: 'bg', key, pids: [], scale: tableScale() };
    else {
      g = { kind: 'card', key, iid, el, pids: [], ...poseOf(iid), moved: false };
      overrides.set(iid, { x: g.x, y: g.y, scale: g.scale });
      el.classList.add('lifted');
      layoutCard(iid);
    }
    gestures.set(key, g);
  }
  if (g.kind === 'bg') g.scale = tableScale();
  g.pids.push(e.pointerId);
  rebase(g);
  if (g.kind === 'card') {
    if (g.pids.length === 1) startLong(g);
    else cancelLong(g);
  }
});

let rafQueued = new Set();
function scheduleLayout(iid) {
  if (rafQueued.size === 0) {
    requestAnimationFrame(() => {
      for (const id of rafQueued) {
        if (id === '*') render();
        else if (ghosts.has(id) && !els.has(id)) layoutGhost(id);
        else layoutCard(id);
      }
      rafQueued = new Set();
    });
  }
  rafQueued.add(iid);
}

function step(g) {
  if (g.longFired) return;
  const ps = g.pids.slice(0, 2).map((id) => pointers.get(id)).filter(Boolean);
  const { W, H } = boardSize();
  if (g.kind === 'bg') {
    if (ps.length < 2) return;
    g.scale = clamp(g.base.scale * dist(ps[0], ps[1]) / g.base.dist, 0.4, 3);
    g.moved = true;
    scaleOverride = g.scale;
    scaleOverrideT = Date.now();
    scheduleLayout('*');
    return;
  }
  if (ps.length === 1) {
    const dx = ps[0].x - g.base.px;
    const dy = ps[0].y - g.base.py;
    if (!g.moved && Math.hypot(dx, dy) < 7) return;
    g.moved = true;
    cancelLong(g);
    g.x = clamp(g.base.x + dx / W, 0, 1);
    g.y = clamp(g.base.y + dy / H, 0, 1);
    setHot(g, zoneAt(ps[0].x, ps[0].y));
  } else if (ps.length >= 2) {
    const mx = (ps[0].x + ps[1].x) / 2;
    const my = (ps[0].y + ps[1].y) / 2;
    g.scale = clamp(g.base.scale * dist(ps[0], ps[1]) / g.base.dist, 0.4, 3);
    g.x = clamp(g.base.x + (mx - g.base.mx) / W, 0, 1);
    g.y = clamp(g.base.y + (my - g.base.my) / H, 0, 1);
    g.moved = true;
    g.scaled = true;
    cancelLong(g);
    setHot(g, null);
  }
  if (g.kind === 'card') overrides.set(g.iid, { x: g.x, y: g.y, scale: g.scale });
  updateDragging();
  scheduleLayout(g.iid);
}

window.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  p.x = e.clientX;
  p.y = e.clientY;
  if (p.pendingIncoming) return maybeStartIncoming(e, p);
  const g = gestures.get(p.key);
  if (g) step(g);
}, { passive: true });

function onUp(e) {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  pointers.delete(e.pointerId);
  if (p.pendingIncoming) {
    if (e.type !== 'pointercancel' && !p.started) openZoneCardMenu(p.iid);
    return;
  }
  const g = gestures.get(p.key);
  if (!g) return;
  g.pids = g.pids.filter((id) => id !== e.pointerId);
  if (g.pids.length) { rebase(g); return; }
  gestures.delete(p.key);
  finish(g, e.type === 'pointercancel');
  updateDragging();
}
window.addEventListener('pointerup', onUp);
window.addEventListener('pointercancel', onUp);

function finish(g, cancelled) {
  if (g.kind === 'bg') {
    if (g.moved) {
      scaleOverrideT = Date.now();
      table.send({ type: 'cardScale', value: g.scale });
    }
    return;
  }
  cancelLong(g);
  const hot = g.hot;
  setHot(g, null);
  if (g.kind === 'incoming') return finishIncoming(g, cancelled, hot);

  g.el.classList.remove('lifted');
  overrides.delete(g.iid);
  if (g.longFired || cancelled) { layoutCard(g.iid); return; }

  if (hot) {
    pending.set(g.iid, { x: g.x, y: g.y, scale: g.scale, t: Date.now() });
    leaving.set(g.iid, Date.now());
    layoutCard(g.iid);
    table.send({ type: 'move', iid: g.iid, to: hot });
    pulseZone(hot);
    return;
  }
  if (g.moved) {
    pending.set(g.iid, { x: g.x, y: g.y, scale: g.scale, t: Date.now() });
    layoutCard(g.iid);
    table.send({ type: 'pos', iid: g.iid, x: +g.x.toFixed(4), y: +g.y.toFixed(4), scale: +g.scale.toFixed(3) });
    return;
  }
  layoutCard(g.iid);

  // A plain tap.
  const now = Date.now();
  const isDouble = lastTap && lastTap.iid === g.iid && now - lastTap.t < 400;
  if (settings.tapMode === 'single' || isDouble) {
    const value = !g.el.classList.contains('tapped');
    g.el._expectTap = { value, t: now };
    g.el.classList.toggle('tapped', value);
    table.send({ type: 'tap', iid: g.iid, value });
    lastTap = null;
  } else {
    lastTap = { iid: g.iid, t: now };
  }
}

// Right-click (mouse) opens the card menu.
boardEl.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (lastPointerType !== 'mouse') return;
  const el = e.target.closest('.bcard');
  if (el && table.card(el.dataset.iid)?.bf) openCardMenu(el.dataset.iid);
});

// Mouse wheel: over a card scales it, over the felt scales every card.
const wheelTimers = new Map();
boardEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  const f = Math.exp(-e.deltaY * 0.0015);
  const el = e.target.closest('.bcard');
  const iid = el?.dataset.iid;
  if (iid && table.card(iid)?.bf) {
    const pose = poseOf(iid);
    const scale = clamp(pose.scale * f, 0.4, 3);
    pending.set(iid, { ...pose, scale, t: Date.now() });
    layoutCard(iid);
    clearTimeout(wheelTimers.get(iid));
    wheelTimers.set(iid, setTimeout(() => {
      table.send({ type: 'pos', iid, x: pose.x, y: pose.y, scale: +scale.toFixed(3) });
    }, 220));
  } else {
    scaleOverride = clamp(tableScale() * f, 0.4, 3);
    scaleOverrideT = Date.now();
    scheduleLayout('*');
    clearTimeout(wheelTimers.get('*'));
    wheelTimers.set('*', setTimeout(() => table.send({ type: 'cardScale', value: scaleOverride }), 250));
  }
}, { passive: false });

/* ------------------------------------------------------------------ */
/* Zone viewer: look at graveyard / exile / command, drag cards out    */
/* ------------------------------------------------------------------ */

let zoneView = null; // { zone, el }

function toggleZoneView(zone) {
  if (zoneView?.zone === zone) return closeZoneView();
  openZoneView(zone);
}

function openZoneView(zone) {
  closeZoneView();
  if (zone === 'hand') {
    if (isSolo()) { toggleDrawer(); return; }
    const n = table.zone('hand').length;
    toast(`${n} card${n === 1 ? '' : 's'} in hand — they're on your hand screen.`);
    return;
  }
  const el = h(`<section class="zview" aria-label="${ZONE_NAMES[zone]}">
    <div class="zview-head">
      <h3>${icon(zone)} ${ZONE_NAMES[zone]}</h3>
      <span class="hint muted">Drag a card onto the table · tap for options</span>
      <button class="icon-btn" data-close aria-label="Close">${icon('close')}</button>
    </div>
    <div class="zview-list"></div>
  </section>`);
  el.querySelector('[data-close]').addEventListener('click', closeZoneView);
  el.querySelector('.zview-list').addEventListener('pointerdown', onZoneCardDown);
  document.body.appendChild(el);
  zoneView = { zone, el, key: '' };
  refreshZoneView();
}

function closeZoneView() {
  if (!zoneView) return;
  zoneView.el.remove();
  zoneView = null;
}

function refreshZoneView() {
  if (!zoneView || !table.state) return;
  const { zone, el } = zoneView;
  let ids = [...table.zone(zone)];
  if (zone !== 'command') ids.reverse(); // newest first
  const key = ids.join(',');
  if (key === zoneView.key) return;
  zoneView.key = key;
  const list = el.querySelector('.zview-list');
  if (!ids.length) {
    list.innerHTML = `<div class="zview-empty">${ZONE_NAMES[zone]} is empty.</div>`;
    return;
  }
  list.innerHTML = ids.map((iid) => {
    const c = table.card(iid);
    const def = table.defs[c.sid];
    const tax = c.isCommander && c.casts ? `<span class="zc-tax">+${c.casts * 2}</span>` : '';
    return `<div class="zcard" data-iid="${iid}"><div class="cardface">${cardFaceHTML(def, null)}</div>${tax}</div>`;
  }).join('');
}

function onZoneCardDown(e) {
  const zc = e.target.closest('.zcard');
  if (!zc || (e.pointerType === 'mouse' && e.button !== 0)) return;
  if (e.pointerType === 'mouse') e.preventDefault();
  pointers.set(e.pointerId, {
    x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY,
    pendingIncoming: true, iid: zc.dataset.iid, type: e.pointerType, key: 'in:' + zc.dataset.iid,
    dock: !!zc.closest('.hand-dock'),
  });
}

function maybeStartIncoming(e, p) {
  const dx = p.x - p.sx;
  const dy = p.y - p.sy;
  if (Math.hypot(dx, dy) < 10) return;
  // On touch, sideways swipes scroll a zone strip; vertical drags pull the card out.
  // The solitaire hand doesn't scroll, so a drag in any direction picks the card up.
  if (p.type !== 'mouse' && !p.dock && Math.abs(dx) > Math.abs(dy)) return;
  p.pendingIncoming = false;
  p.started = true;
  const iid = p.iid;
  const c = table.card(iid);
  if (!c) return;
  if (p.dock) dockCards.querySelector(`[data-iid="${iid}"]`)?.classList.add('lifting');
  try { boardEl.setPointerCapture(e.pointerId); } catch {}
  const { W, H } = boardSize();
  const ghost = makeCardEl(iid);
  ghost.classList.add('ghost', 'lifted');
  ghost.querySelector('.face').innerHTML = cardFaceHTML(table.defs[c.sid], null);
  boardEl.appendChild(ghost);
  ghosts.set(iid, ghost);
  const g = {
    kind: 'incoming', key: p.key, iid, el: ghost, from: c.zone, pids: [e.pointerId],
    x: p.x / W, y: p.y / H, scale: 1, moved: true,
  };
  gestures.set(p.key, g);
  rebase(g);
  zoneView?.el.classList.add('drag-out');
  layoutGhost(iid);
  updateDragging();
}

function layoutGhost(iid) {
  const ghost = ghosts.get(iid);
  const g = gestures.get('in:' + iid);
  if (!ghost || !g) return;
  const { W, H } = boardSize();
  const w = baseWidth() * g.scale;
  const hh = w * CARD_RATIO;
  ghost.style.width = `${w}px`;
  ghost.style.height = `${hh}px`;
  ghost.style.zIndex = 6000;
  ghost.style.transform = `translate3d(${g.x * W - w / 2}px, ${g.y * H - hh / 2}px, 0)`;
}

function finishIncoming(g, cancelled, hot) {
  const ghost = ghosts.get(g.iid);
  const drop = () => { ghost?.remove(); ghosts.delete(g.iid); };
  dockCards.querySelector(`[data-iid="${g.iid}"]`)?.classList.remove('lifting');
  dockEl.classList.remove('hot');
  if (cancelled) { drop(); zoneView?.el.classList.remove('drag-out'); return; }
  closeZoneView();
  if (hot) {
    drop();
    if (hot !== g.from) { table.send({ type: 'move', iid: g.iid, to: hot }); pulseZone(hot); }
    return;
  }
  ghost?.classList.remove('lifted');
  table.send({ type: 'move', iid: g.iid, to: 'battlefield', x: +g.x.toFixed(4), y: +g.y.toFixed(4) });
  setTimeout(() => { if (ghosts.get(g.iid) === ghost) drop(); }, 2000);
}

/* ------------------------------------------------------------------ */
/* Menus                                                               */
/* ------------------------------------------------------------------ */

let menu = null; // { iid, kind: 'bf'|'zone', m }

const MOVE_TARGETS = [
  ['hand', 'Hand'], ['graveyard', 'Graveyard'], ['exile', 'Exile'], ['command', 'Command zone'],
  ['library:top', 'Top of library'], ['library:bottom', 'Bottom of library'],
];

function moveButtons(exclude) {
  return MOVE_TARGETS.filter(([k]) => k !== exclude).map(([k, label]) => {
    const z = k.split(':')[0];
    return `<button class="btn" data-move="${k}"><span class="dot" style="background:var(--z-${z})"></span>${label}</button>`;
  }).join('');
}

function bindMoves(root, iid, after) {
  root.querySelectorAll('[data-move]').forEach((b) => b.addEventListener('click', () => {
    const [to, index] = b.dataset.move.split(':');
    const extra = b.dataset.extra ? JSON.parse(b.dataset.extra) : {};
    table.send({ type: 'move', iid, to, index, ...extra });
    if (to !== 'battlefield' && to !== 'library') pulseZone(to);
    after?.();
  }));
}

function zoomCard(def, card) {
  const z = h(`<div class="zoom-view"><div class="cardface">${cardFaceHTML(def, card, { large: true })}</div></div>`);
  z.addEventListener('click', () => z.remove());
  document.body.appendChild(z);
}

function openCardMenu(iid) {
  const c = table.card(iid);
  if (!c?.bf) return;
  closeMenu();
  const def = table.defs[c.sid];
  const m = modal(`
    <div class="cmenu-body">
      <div class="cmenu-card"><div class="cardface">${cardFaceHTML(def, c, { large: true })}</div></div>
      <div class="cmenu-side"></div>
    </div>`, { className: 'cmenu', onClose: () => { if (menu?.m === m) menu = null; } });
  m.el.querySelector('.cmenu-card').addEventListener('click', () => zoomCard(def, table.card(iid)));
  menu = { iid, kind: 'bf', m };
  renderCardMenu();
}

function counterRow(kind, label, value) {
  return `<div class="counter-row" data-kind="${kind}">
    <span class="name">${label}</span>
    <button class="icon-btn" data-delta="-1" aria-label="Remove">&minus;</button>
    <span class="val">${value || 0}</span>
    <button class="icon-btn" data-delta="1" aria-label="Add">+</button>
  </div>`;
}

function renderCardMenu() {
  if (!menu || menu.kind !== 'bf') return;
  const { iid, m } = menu;
  const c = table.card(iid);
  if (!c?.bf) { closeMenu(); return; }
  const def = table.defs[c.sid] || {};
  const face = faceFor(def, c);
  const cnt = c.bf.counters || {};
  const t = def.typeLine || '';
  const isDfc = def.faces?.length > 1;
  const side = m.el.querySelector('.cmenu-side');
  side.innerHTML = `
    <h3>${esc(c.bf.faceDown ? 'Face-down card' : face.name || def.name)}</h3>
    <div class="type">${esc(c.bf.faceDown ? def.name + ' (hidden)' : face.typeLine || t)}${c.isToken ? ' · Token' : ''}${c.isCommander ? ' · Commander' : ''}</div>
    <div class="btn-grid">
      <button class="btn" data-act="tap">${icon('untap')} ${c.bf.tapped ? 'Untap' : 'Tap'}</button>
      ${isDfc || c.bf.faceDown ? `<button class="btn" data-act="transform">${icon('flip')} ${c.bf.faceDown ? 'Turn face up' : 'Transform'}</button>` : ''}
      ${!c.bf.faceDown ? `<button class="btn" data-act="faceDown">${icon('flip')} Face down</button>` : ''}
      <button class="btn" data-act="clone">${icon('token')} Token copy</button>
      ${c.bf.scale !== 1 ? `<button class="btn" data-act="resetSize">${icon('full')} Reset size</button>` : ''}
      <button class="btn" data-act="reveal">${icon('eye')} Show big</button>
    </div>
    <div class="section-label">Counters</div>
    ${/Creature/.test(t) || cnt.p1p1 ? counterRow('p1p1', '+1/+1', cnt.p1p1) : ''}
    ${cnt.m1m1 ? counterRow('m1m1', '−1/−1', cnt.m1m1) : ''}
    ${/Planeswalker/.test(t) || cnt.loyalty != null ? counterRow('loyalty', 'Loyalty', cnt.loyalty) : ''}
    ${/Battle/.test(t) || cnt.defense ? counterRow('defense', 'Defense', cnt.defense) : ''}
    ${counterRow('counter', 'Other counters', cnt.counter)}
    <div class="section-label">Move to</div>
    <div class="btn-grid">${moveButtons()}</div>
    <div class="modal-actions"><button class="btn" data-close-menu>Close</button></div>`;
  side.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
    const act = b.dataset.act;
    if (act === 'reveal') { showReveal([c.sid], 'Card'); return; }
    table.send({ type: act, iid });
    if (act === 'clone') closeMenu();
  }));
  side.querySelectorAll('.counter-row').forEach((row) => row.querySelectorAll('[data-delta]').forEach((b) =>
    b.addEventListener('click', () => table.send({ type: 'counter', iid, kind: row.dataset.kind, delta: +b.dataset.delta }))));
  bindMoves(side, iid, closeMenu);
  side.querySelector('[data-close-menu]').addEventListener('click', closeMenu);
  // Keep the big image in sync with transform / face-down.
  const img = m.el.querySelector('.cmenu-card .cardface');
  const key = `${c.bf.faceDown}|${c.bf.transformed}`;
  if (menu.faceKey && menu.faceKey !== key) img.innerHTML = cardFaceHTML(def, c, { large: true });
  menu.faceKey = key;
}

function openZoneCardMenu(iid) {
  const c = table.card(iid);
  if (!c) return;
  closeMenu();
  const def = table.defs[c.sid] || {};
  const zone = c.zone;
  const m = modal(`
    <div class="cmenu-body">
      <div class="cmenu-card"><div class="cardface">${cardFaceHTML(def, null, { large: true })}</div></div>
      <div class="cmenu-side">
        <h3>${esc(def.name)}</h3>
        <div class="type">${esc(def.typeLine)} · in ${esc(ZONE_NAMES[zone])}${c.isCommander && c.casts ? ` · tax +${c.casts * 2}` : ''}</div>
        <div class="section-label">Put onto the battlefield</div>
        <div class="btn-grid">
          <button class="btn primary" data-move="battlefield">${icon('battlefield')} Battlefield</button>
          <button class="btn" data-move="battlefield" data-extra='{"tapped":true}'>${icon('untap')} Tapped</button>
          <button class="btn" data-move="battlefield" data-extra='{"faceDown":true}'>${icon('flip')} Face down</button>
        </div>
        <div class="section-label">Move to</div>
        <div class="btn-grid">${moveButtons(zone)}</div>
        <div class="modal-actions"><button class="btn" data-close>Close</button></div>
      </div>
    </div>`, { className: 'cmenu', onClose: () => { if (menu?.m === m) menu = null; } });
  m.el.querySelector('.cmenu-card').addEventListener('click', () => zoomCard(def, null));
  menu = { iid, kind: 'zone', zone, m };
  bindMoves(m.el, iid, closeMenu);
}

function refreshMenu() {
  if (!menu) return;
  const c = table.card(menu.iid);
  if (menu.kind === 'bf') renderCardMenu();
  else if (!c || c.zone !== menu.zone) closeMenu();
}

function closeMenu() {
  if (!menu) return;
  const { m } = menu;
  menu = null;
  m.close();
}

/* ------------------------------------------------------------------ */
/* Reveal overlay                                                      */
/* ------------------------------------------------------------------ */

let revealEl = null;
function showReveal(sids, title = 'Revealed') {
  revealEl?.remove();
  const cards = sids.map((sid) => `<div class="cardface">${cardFaceHTML(table.defs[sid], null, { large: true })}</div>`).join('');
  revealEl = h(`<div class="reveal"><div class="reveal-inner"><h3>${esc(title)}</h3><div class="reveal-cards">${cards}</div><p class="muted">Tap to close</p></div></div>`);
  const el = revealEl;
  el.addEventListener('click', () => { el.remove(); if (revealEl === el) revealEl = null; });
  document.body.appendChild(el);
  clearTimeout(showReveal.t);
  showReveal.t = setTimeout(() => { el.remove(); if (revealEl === el) revealEl = null; }, 9000);
}

/* ------------------------------------------------------------------ */
/* HUD & settings                                                      */
/* ------------------------------------------------------------------ */

$('#btn-untap').innerHTML = icon('untap');
$('#btn-undo').innerHTML = icon('undo');
$('#btn-smaller').innerHTML = icon('minus');
$('#btn-bigger').innerHTML = icon('plus');
$('#btn-full').innerHTML = icon('full');
$('#btn-settings').innerHTML = icon('settings');
$('#btn-controls').innerHTML = icon('library');

$('#btn-controls').addEventListener('click', toggleDrawer);
$('#btn-untap').addEventListener('click', () => table.send({ type: 'untapAll' }));
$('#btn-undo').addEventListener('click', () => table.send({ type: 'undo' }));
const nudgeScale = (f) => {
  scaleOverride = clamp(tableScale() * f, 0.4, 3);
  scaleOverrideT = Date.now();
  render();
  table.send({ type: 'cardScale', value: scaleOverride });
};
$('#btn-smaller').addEventListener('click', () => nudgeScale(1 / 1.12));
$('#btn-bigger').addEventListener('click', () => nudgeScale(1.12));
$('#btn-full').addEventListener('click', toggleFullscreen);
$('#btn-settings').addEventListener('click', openSettings);
document.querySelectorAll('[data-life]').forEach((b) =>
  b.addEventListener('click', () => table.send({ type: 'life', delta: +b.dataset.life })));

function toggleFullscreen() {
  const d = document;
  if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
  else {
    const el = d.documentElement;
    (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el)?.catch?.(() => toast('Full screen not available here', 'warn'));
  }
}

/** Little picture of the felt showing where each zone sits. */
function zoneDiagram(key) {
  const L = ZONE_LAYOUTS[key];
  const bars = [];
  const put = (list, side) => list.forEach((z, i) => {
    const style = side === 'top'
      ? `left:${14 + i * 15}px;top:5px;width:13px;height:9px`
      : `${side}:5px;top:${24 - (list.length * 11 - 2) / 2 + i * 11}px;width:10px;height:9px`;
    bars.push(`<i style="${style};background:var(--z-${z})"></i>`);
  });
  if (L.pos === 'top') put(L.a, 'top');
  put(L.pos === 'top' ? [] : L.a, 'left');
  put(L.b, 'right');
  return `<span class="zdiag" aria-hidden="true">${bars.join('')}</span>`;
}

function segHTML(id, value, options) {
  return `<div class="seg" id="${id}">${options.map(([v, label]) =>
    `<button data-v="${v}" class="${value === v ? 'on' : ''}" aria-pressed="${value === v}">${label}</button>`).join('')}</div>`;
}

function bindSeg(root, id, onPick) {
  root.querySelectorAll(`#${id} button`).forEach((b) => b.addEventListener('click', () => {
    root.querySelectorAll(`#${id} button`).forEach((x) => {
      x.classList.toggle('on', x === b);
      x.setAttribute('aria-pressed', x === b);
    });
    onPick(b.dataset.v);
  }));
}

function openSettings() {
  const legend = DROP_ZONES.map((z) => `<span><i style="background:var(--z-${z})"></i>${ZONE_NAMES[z]}</span>`).join('');
  const m = modal(`
    <div class="modal-head"><h3>Board settings</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
    <div class="settings-list">
      <section class="set-group">
        <div class="section-label">How you play</div>
        ${segHTML('s-mode', settings.mode, [['phone', `${icon('hand')} Phone is my hand`], ['solo', `${icon('battlefield')} Solitaire on this tablet`]])}
        <p class="hint" id="s-mode-hint"></p>
      </section>

      <section class="set-group">
        <div class="section-label">Hand, Graveyard, Exile &amp; Command</div>
        <div class="ztiles" id="s-zones">
          ${Object.entries(ZONE_LAYOUTS).map(([k, L]) => `
            <button class="ztile ${settings.zones === k ? 'on' : ''}" data-zones="${k}" aria-pressed="${settings.zones === k}">
              ${zoneDiagram(k)}<span>${L.label}</span>
            </button>`).join('')}
        </div>
        <div class="zlegend">${legend}</div>
      </section>

      <div class="row"><span>Tap / untap a card with</span>
        ${segHTML('s-tap', settings.tapMode, [['double', 'Double tap'], ['single', 'Single tap']])}</div>
      <div class="row"><span>Show what you're doing on your phone<br><small class="muted">"Searching the library…", "Scrying 2…"</small></span>
        ${segHTML('s-activity', settings.showActivity ? 'on' : 'off', [['on', 'Show'], ['off', 'Hide']])}</div>
      <div class="row phone-only"><span>Room <b class="mono">${esc(room)}</b></span>
        <button class="btn" id="s-hand">${icon('qr')} Connect your phone</button></div>
      <div class="row"><span>${esc(table.state?.deckName || 'No deck loaded')}</span>
        <span class="row-btns">
          <button class="btn" id="s-load">Load deck…</button>
          <button class="btn" id="s-new">New game</button>
        </span></div>
      <div class="row end-row"><span><b>Finished playing?</b><br><small class="muted">Ends the game, deletes it from this tablet and removes it from your recent tables.</small></span>
        <button class="btn danger" id="s-end">${icon('close')} End game</button></div>
      <p class="hint">Gestures: drag to move · pinch a card to resize it · pinch the felt to resize every card ·
      ${settings.tapMode === 'double' ? 'double-tap' : 'tap'} to tap/untap · long-press for counters, flip and moves ·
      tap Graveyard / Exile / Command to pull cards back out.</p>
    </div>`, { className: 'settings' });

  const modeHint = () => {
    m.el.querySelector('#s-mode-hint').textContent = isSolo()
      ? 'Your hand runs along the bottom of the table. The Hand & deck button opens draw, scry, search, tokens and more.'
      : 'Your phone shows your hand and deck tools. Scan the QR code to connect it.';
  };
  modeHint();
  bindSeg(m.el, 's-mode', (v) => { setMode(v); modeHint(); });
  bindSeg(m.el, 's-tap', (v) => { settings.tapMode = v; saveSettings(); });
  bindSeg(m.el, 's-activity', (v) => { settings.showActivity = v === 'on'; saveSettings(); renderActivity(); });
  m.el.querySelectorAll('[data-zones]').forEach((b) => b.addEventListener('click', () => {
    settings.zones = b.dataset.zones;
    saveSettings();
    buildZones();
    layoutDock();
    m.el.querySelectorAll('[data-zones]').forEach((x) => {
      x.classList.toggle('on', x === b);
      x.setAttribute('aria-pressed', x === b);
    });
  }));
  m.el.querySelector('#s-hand').addEventListener('click', () => { m.close(); showJoinDialog(room, 'hand', 'Connect your phone'); });
  m.el.querySelector('#s-load').addEventListener('click', () => { m.close(); openDeckLoader(loadDeck); });
  m.el.querySelector('#s-new').addEventListener('click', async () => {
    m.close();
    if (await confirmDialog('Start a new game?', 'Every card goes back, the library is shuffled and you draw 7.', 'New game')) {
      table.send({ type: 'newGame' });
    }
  });
  m.el.querySelector('#s-end').addEventListener('click', async () => {
    m.close();
    const ok = await confirmDialog('End this game?',
      'The game is deleted from this tablet and removed from your recent tables. A linked phone is disconnected. This can\'t be undone.',
      'End game', 'Keep playing');
    if (ok) endGame();
  });
}

async function endGame() {
  closeDrawer(true);
  document.body.classList.add('ending');
  await table.endGame();
  location.replace('./'); // replaces this page in the browser history too
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); table.send({ type: 'undo' }); }
  else if (e.key === 'u') table.send({ type: 'untapAll' });
  else if (e.key === '+' || e.key === '=') nudgeScale(1.12);
  else if (e.key === '-') nudgeScale(1 / 1.12);
  else if (e.key === 'Escape') { closeZoneView(); closeMenu(); closeDrawer(); }
});

// iOS: stop page zoom / rubber-banding outside scrollable panels.
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('touchmove', (e) => {
  if (!e.target.closest?.('.zview-list, .modal, .setup')) e.preventDefault();
}, { passive: false });

// Keep the tablet screen awake while playing (works on https / localhost).
let wakeLock = null;
async function keepAwake() {
  try { if (!wakeLock && navigator.wakeLock) wakeLock = await navigator.wakeLock.request('screen'); wakeLock?.addEventListener('release', () => { wakeLock = null; }); } catch {}
}
document.addEventListener('pointerdown', keepAwake, { once: true });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

// The phone's private map of the table needs this board's shape.
const shareView = () => {
  const { W, H } = boardSize();
  if (W && H) table.setView({ aspect: +(W / H).toFixed(3) });
};

window.addEventListener('resize', () => {
  scheduleLayout('*');
  layoutDock();
  clearTimeout(shareView.t);
  shareView.t = setTimeout(shareView, 300);
});

/* ------------------------------------------------------------------ */
/* Wire up                                                             */
/* ------------------------------------------------------------------ */

buildZones();
table.on('state', render);
table.on('presence', renderPresence);
table.on('connection', renderPresence);
table.on('activity', renderActivity);
table.on('error', (msg) => toast(msg, 'error'));
table.on('event', (ev) => { if (ev.type === 'reveal') showReveal(ev.sids, ev.sids.length > 1 ? 'Revealed' : 'Revealed card'); });
applyMode();
shareView();
