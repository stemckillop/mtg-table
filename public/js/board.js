// Board screen: the battlefield. Touch-first: drag, pinch to scale, double-tap to tap,
// long-press for options, drop on the floating zones to send cards away.

import {
  Table, getRoomCode, icon, esc, cardFaceHTML, faceFor, toast, h, modal, confirmDialog,
  openDeckLoader, showJoinDialog, ZONE_NAMES, newRoomCode, deckFormHTML, bindDeckForm,
  lanBase, screenURL, qrImg,
} from './common.js';

// The tablet owns the table: with no room in the URL, resume the last one or start a new one.
let room = getRoomCode();
if (!room) {
  let saved = null;
  try { saved = localStorage.getItem('mtgtable.room'); } catch {}
  room = saved && /^[A-Z0-9]{3,12}$/.test(saved) ? saved : newRoomCode();
  history.replaceState(null, '', `/board.html?room=${room}`);
}
try { localStorage.setItem('mtgtable.room', room); } catch {}
const table = new Table(room, 'board');

const $ = (s) => document.querySelector(s);
const boardEl = $('#board');
const zonesEl = $('#zones');

const DROP_ZONES = ['hand', 'graveyard', 'exile', 'command'];
const CARD_RATIO = 1.396;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const near = (a, b, eps = 0.002) => Math.abs((a ?? 0) - (b ?? 0)) < eps;

const settings = (() => {
  try { return JSON.parse(localStorage.getItem('mtgtable.board') || '{}'); } catch { return {}; }
})();
settings.tapMode ||= 'double';
const saveSettings = () => { try { localStorage.setItem('mtgtable.board', JSON.stringify(settings)); } catch {} };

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

function buildZones() {
  zonesEl.innerHTML = DROP_ZONES.map((z) => `
    <div class="zone" data-zone="${z}" role="button" aria-label="${ZONE_NAMES[z]}">
      <div class="zthumb">${icon(z)}</div>
      <div class="zinfo"><span class="zlabel">${ZONE_NAMES[z]}</span><span class="zcount">0</span></div>
      <span class="ztax"></span>
    </div>`).join('');
  zonesEl.querySelectorAll('.zone').forEach((el) =>
    el.addEventListener('click', () => toggleZoneView(el.dataset.zone)));
}

function renderZones() {
  const s = table.state;
  for (const z of DROP_ZONES) {
    const el = zonesEl.querySelector(`[data-zone=${z}]`);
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
  for (const el of zonesEl.children) {
    const r = el.getBoundingClientRect();
    const pad = 14;
    if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) return el.dataset.zone;
  }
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
  const on = table.connected && table.presence.hand > 0;
  const el = $('#presence');
  el.querySelector('.conn-dot').classList.toggle('on', on);
  el.querySelector('b').textContent = !table.connected ? 'Offline' : on ? 'Phone linked' : 'No phone';
  renderSetup();
}

/* ------------------------------------------------------------------ */
/* Setup: load the deck here, connect the phone by QR                  */
/* ------------------------------------------------------------------ */

let setupBuilt = false;
let nudgeDismissed = false;
let handURL = null;
lanBase().then((base) => { handURL = screenURL(base, room, 'hand'); renderSetup(); });

function renderSetup() {
  const s = table.state;
  const hasDeck = !!s?.deckList.length;
  const phone = table.connected && table.presence.hand > 0;
  if (!setupBuilt) {
    setupBuilt = true;
    $('#setup-deck').innerHTML = deckFormHTML();
    bindDeckForm($('#setup-deck'), room, () => {});
    $('#setup-room').textContent = room;
    $('#nudge-close').innerHTML = icon('close');
    $('#nudge-close').addEventListener('click', () => { nudgeDismissed = true; renderSetup(); });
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
  $('#phone-nudge').classList.toggle('hidden', !hasDeck || phone || nudgeDismissed || !handURL);
}

/* ------------------------------------------------------------------ */
/* Backup: the tablet keeps a copy of the game and puts it back if the */
/* server lost it (restart, or a free host going to sleep).            */
/* ------------------------------------------------------------------ */

const BACKUP_KEY = `mtgtable.backup.${room}`;
let backupTimer = null;
let restoreChecked = false;

function backupSoon() {
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    const s = table.state;
    if (!s?.deckList.length) return;
    try {
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ t: Date.now(), state: s, defs: table.defs }));
      // Drop backups of other tables older than a week.
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!k?.startsWith('mtgtable.backup.') || k === BACKUP_KEY) continue;
        const t = JSON.parse(localStorage.getItem(k) || '{}').t || 0;
        if (Date.now() - t > 7 * 864e5) localStorage.removeItem(k);
      }
    } catch {}
  }, 1200);
}

function maybeRestore() {
  if (restoreChecked || !table.state) return;
  restoreChecked = true;
  if (table.state.deckList.length) return;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(BACKUP_KEY) || 'null'); } catch {}
  if (!saved?.state?.deckList?.length || !saved.defs) return;
  table.send({ type: 'restore', state: { ...saved.state, defs: saved.defs } });
  toast(`Restored your game (${saved.state.deckName || 'deck'}) from this tablet`, 'ok', 4000);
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
  });
}

function maybeStartIncoming(e, p) {
  const dx = p.x - p.sx;
  const dy = p.y - p.sy;
  if (Math.hypot(dx, dy) < 10) return;
  // On touch, sideways swipes scroll the strip; vertical drags pull the card out.
  if (p.type !== 'mouse' && Math.abs(dx) > Math.abs(dy)) return;
  p.pendingIncoming = false;
  p.started = true;
  const iid = p.iid;
  const c = table.card(iid);
  if (!c) return;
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

function openSettings() {
  const m = modal(`
    <div class="modal-head"><h3>Board settings</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
    <div class="settings-list">
      <div class="row"><span>Tap / untap a card with</span>
        <div class="seg" id="tapmode">
          <button data-v="double" class="${settings.tapMode === 'double' ? 'on' : ''}">Double tap</button>
          <button data-v="single" class="${settings.tapMode === 'single' ? 'on' : ''}">Single tap</button>
        </div>
      </div>
      <div class="row"><span>Room <b class="mono">${esc(room)}</b></span>
        <button class="btn" id="s-hand">${icon('qr')} Connect your phone</button></div>
      <div class="row"><span>${esc(table.state?.deckName || 'No deck loaded')}</span>
        <span style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" id="s-load">Load deck…</button>
          <button class="btn" id="s-new">New game</button>
        </span></div>
      <p class="hint">Gestures: drag to move · pinch a card to resize it · pinch the felt to resize every card ·
      ${settings.tapMode === 'double' ? 'double-tap' : 'tap'} to tap/untap · long-press for counters, flip and moves ·
      tap Graveyard / Exile / Command to pull cards back out.</p>
    </div>`, { className: 'compact' });
  m.el.querySelectorAll('#tapmode button').forEach((b) => b.addEventListener('click', () => {
    settings.tapMode = b.dataset.v;
    saveSettings();
    m.el.querySelectorAll('#tapmode button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  m.el.querySelector('#s-hand').addEventListener('click', () => { m.close(); showJoinDialog(room, 'hand', 'Connect your phone'); });
  m.el.querySelector('#s-load').addEventListener('click', () => { m.close(); openDeckLoader(room); });
  m.el.querySelector('#s-new').addEventListener('click', async () => {
    m.close();
    if (await confirmDialog('Start a new game?', 'Every card goes back, the library is shuffled and you draw 7.', 'New game')) {
      table.send({ type: 'newGame' });
    }
  });
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); table.send({ type: 'undo' }); }
  else if (e.key === 'u') table.send({ type: 'untapAll' });
  else if (e.key === '+' || e.key === '=') nudgeScale(1.12);
  else if (e.key === '-') nudgeScale(1 / 1.12);
  else if (e.key === 'Escape') { closeZoneView(); closeMenu(); }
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

window.addEventListener('resize', () => scheduleLayout('*'));

/* ------------------------------------------------------------------ */
/* Wire up                                                             */
/* ------------------------------------------------------------------ */

buildZones();
table.on('state', () => { render(); maybeRestore(); backupSoon(); });
table.on('presence', renderPresence);
table.on('connection', (on) => { if (on) restoreChecked = false; renderPresence(); });
table.on('error', (msg) => toast(msg, 'error'));
table.on('event', (ev) => { if (ev.type === 'reveal') showReveal(ev.sids, ev.sids.length > 1 ? 'Revealed' : 'Revealed card'); });
