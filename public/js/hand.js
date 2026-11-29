// Hand screen: your hand, every zone, and library tools (draw, scry, surveil, search, mill…).
// Runs on the phone (linked to the tablet), or inside the board's side panel in solitaire.

import {
  getRoomCode, icon, esc, cardFaceHTML, faceFor, toast, h, modal, pickNumber, confirmDialog,
  pressable, ZONE_NAMES,
} from './common.js';
import { PeerClientTable, LocalTable } from './net.js';
import { searchTokens } from './core/deck.js';

const room = getRoomCode();
if (!room) location.replace('./');

// Solitaire: the board page loads this screen in a panel and shares its game directly.
const localHost = (() => {
  try {
    if (!new URLSearchParams(location.search).has('local') || window.parent === window) return null;
    return window.parent.mtgHost || null;
  } catch { return null; }
})();
const LOCAL = !!localHost;
if (LOCAL) document.body.classList.add('local');
// Otherwise the phone talks straight to the tablet, which runs the game.
const table = LOCAL ? new LocalTable(localHost) : new PeerClientTable(room);

const $ = (s) => document.querySelector(s);
const TABS = ['hand', 'library', 'battlefield', 'graveyard', 'exile', 'command'];

const prefs = (() => { try { return JSON.parse(localStorage.getItem('mtgtable.hand') || '{}'); } catch { return {}; } })();
prefs.tab = TABS.includes(prefs.tab) ? prefs.tab : 'hand';
prefs.size ||= 'm';
prefs.handView = prefs.handView === 'fan' ? 'fan' : 'grid';    // separate cards, or one overlapping row
prefs.bfView = prefs.bfView === 'table' ? 'table' : 'grid';    // permanents as cards, or a map of the table
const savePrefs = () => { try { localStorage.setItem('mtgtable.hand', JSON.stringify(prefs)); } catch {} };
document.body.classList.add(`size-${prefs.size}`);

/** How a zone tab is drawn right now. */
function viewMode(z) {
  if (z === 'hand') return prefs.handView;
  if (z === 'battlefield' && !LOCAL) return prefs.bfView; // solitaire already shows the table
  return 'grid';
}

const def = (iid) => table.def(iid) || {};
const subs = new Set(); // open dialogs that re-render on state changes
let prevHand = null;

/* ------------------------------------------------------------------ */
/* Header, tabs, footer                                                */
/* ------------------------------------------------------------------ */

$('#btn-undo').innerHTML = icon('undo');
$('#btn-more').innerHTML = icon('more');
$('#btn-undo').addEventListener('click', () => table.send({ type: 'undo' }));
$('#btn-more').addEventListener('click', openMore);
pressable($('#life-minus'), () => table.send({ type: 'life', delta: -1 }), () => table.send({ type: 'life', delta: -5 }));
pressable($('#life-plus'), () => table.send({ type: 'life', delta: 1 }), () => table.send({ type: 'life', delta: 5 }));
$('#life').addEventListener('click', openLifeDialog);

const ACT_ICONS = { draw: 'draw', nextTurn: 'next', scry: 'eye', search: 'search', token: 'token' };
document.querySelectorAll('.act').forEach((b) => {
  b.querySelector('.act-ic').innerHTML = icon(ACT_ICONS[b.dataset.do]);
  b.addEventListener('click', () => runTool(b.dataset.do));
});

function renderTabs() {
  const s = table.state;
  const nav = $('#tabs');
  if (!nav.children.length) {
    nav.innerHTML = TABS.map((z) => `<button class="tab" role="tab" data-zone="${z}">${icon(z)}<span>${ZONE_NAMES[z]}</span><span class="n">0</span></button>`).join('');
    nav.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
      prefs.tab = b.dataset.zone;
      savePrefs();
      render();
      $('#content').scrollTop = 0;
    }));
  }
  nav.querySelectorAll('.tab').forEach((b) => {
    const z = b.dataset.zone;
    b.classList.toggle('on', z === prefs.tab);
    b.setAttribute('aria-selected', z === prefs.tab);
    b.querySelector('.n').textContent = s ? s.zones[z].length : 0;
  });
}

function renderHeader() {
  const s = table.state;
  $('#deck-name').textContent = s?.deckName || 'No deck loaded';
  const board = table.presence.board > 0;
  const link = LOCAL ? 'Solitaire' : `Room ${room}`;
  const status = LOCAL ? '' : ` · ${table.ended ? 'Game ended' : board ? 'Board linked' : 'Board not connected'}`;
  $('#room-line').textContent = `${link} · Turn ${s?.turn || 1}${status}${s?.poison ? ` · ☠ ${s.poison}` : ''}`;
  $('#conn').classList.toggle('on', table.connected);
  $('#life').textContent = s?.life ?? 40;
  $('#btn-undo').disabled = !table.canUndo;
}

/* ------------------------------------------------------------------ */
/* Card grids                                                          */
/* ------------------------------------------------------------------ */

function cardTile(iid, { zone, fresh } = {}) {
  const c = table.card(iid);
  const d = table.defs[c.sid];
  let badges = '';
  if (zone === 'battlefield') {
    if (c.bf?.faceDown) badges += '<span class="badge">FACE DOWN</span>';
    else if (c.bf?.tapped) badges += '<span class="badge">TAPPED</span>';
    if (c.isToken) badges += '<span class="badge tax">TOKEN</span>';
  }
  if (c.isCommander && c.casts) badges += `<span class="badge tax">TAX +${c.casts * 2}</span>`;
  else if (c.isCommander && zone !== 'battlefield') badges += '<span class="badge tax">CMDR</span>';
  const cls = `hcard${zone === 'battlefield' && c.bf?.tapped ? ' is-tapped' : ''}${fresh ? ' fresh' : ''}`;
  // Owners may always look at their own face-down cards.
  const face = cardFaceHTML(d, zone === 'battlefield' ? { ...c, bf: { ...c.bf, faceDown: false } } : null);
  return { key: iid, cls, html: `<div class="cardface">${face}</div>${badges}` };
}

/** Keyed grid render so images don't reload on every update. */
function renderGrid(container, items, onTap) {
  const existing = new Map([...container.children].map((el) => [el.dataset.key, el]));
  let prev = null;
  for (const it of items) {
    let el = existing.get(it.key);
    if (!el) {
      el = document.createElement('button');
      el.dataset.key = it.key;
      el.addEventListener('click', () => onTap(el.dataset.key));
    }
    existing.delete(it.key);
    if (el._html !== it.html) { el.innerHTML = it.html; el._html = it.html; }
    if (el.className !== it.cls) el.className = it.cls;
    const want = prev ? prev.nextSibling : container.firstChild;
    if (want !== el) container.insertBefore(el, want);
    prev = el;
  }
  for (const el of existing.values()) el.remove();
}

/* ------------------------------------------------------------------ */
/* Main content                                                        */
/* ------------------------------------------------------------------ */

let viewKey = null;
let miniBoard = null; // private map of the table (Battlefield → Table)

function setView(content, key, html) {
  viewKey = key;
  miniBoard?.destroy();
  miniBoard = null;
  content.classList.toggle('is-table', key.endsWith(':table'));
  content.innerHTML = html;
}

function render() {
  renderHeader();
  renderTabs();
  const content = $('#content');
  if (table.ended) { renderEnded(content); return; }
  const s = table.state;
  if (!s) return;

  if (!s.deckList.length) {
    // The tablet loads the deck; the phone just waits for it.
    const board = table.presence.board > 0;
    const key = `welcome:${board}`;
    if (viewKey !== key) {
      setView(content, key, '');
      content.innerHTML = `<div class="welcome">
        <h2>${board ? 'Connected to the tablet' : 'Waiting for the tablet'}</h2>
        <p class="muted">${board
          ? 'Load your deck on the tablet. Your hand appears here as soon as the cards are on the table.'
          : `Open the board on your tablet, then scan its QR code with this phone. Room <b class="mono">${esc(room)}</b>.`}</p>
        <p class="phone-wait"><i class="conn-dot ${board ? 'on' : ''}"></i>${board ? 'Tablet linked' : 'No tablet yet'}</p>
      </div>`;
    }
    return;
  }

  const z = prefs.tab;
  const mode = viewMode(z);
  const key = `${z}:${mode}`;
  if (viewKey !== key) {
    setView(content, key, z === 'library' ? libraryHTML()
      : mode === 'fan' ? `<div class="zone-bar"></div><div class="fan"></div><p class="fan-hint">Slide along your hand to peek · tap a card for options</p>`
      : mode === 'table' ? `<div class="zone-bar"></div><div class="mini"></div>`
      : `<div class="zone-bar"></div><div class="grid"></div>`);
    if (z === 'library') bindLibrary(content);
    if (mode === 'fan') bindFan(content.querySelector('.fan'));
    if (mode === 'table') miniBoard = new MiniBoard(content.querySelector('.mini'));
  }
  if (z === 'library') { updateLibrary(content); }
  else renderZone(content, z);
  for (const fn of subs) fn();

  prevHand = new Set(s.zones.hand);
}

function renderEnded(content) {
  if (viewKey === 'ended') return;
  document.querySelectorAll('.modal-wrap, .zoom-view').forEach((el) => el.remove());
  document.body.classList.add('ended');
  setView(content, 'ended', `<div class="welcome">
    <h2>This game has ended</h2>
    <p class="muted">The game was ended on the tablet and deleted from it. To play again, start a new table on the tablet and scan its QR code.</p>
    <a class="btn primary" href="./">Back to start</a>
  </div>`);
}

const VIEW_CHOICES = {
  hand: [['grid', 'Separate'], ['fan', 'Overlap']],
  battlefield: [['grid', 'Cards'], ['table', 'Table']],
};

function zoneBarHTML(z, n, mode) {
  const label = z === 'battlefield' ? `${n} permanent${n === 1 ? '' : 's'}` : `${n} card${n === 1 ? '' : 's'}`;
  const extra = {
    hand: `<button class="btn small" data-zact="revealHand">${icon('eye')} Reveal</button>`,
    battlefield: `<button class="btn small" data-zact="untapAll">${icon('untap')} Untap all</button>`,
    graveyard: `<button class="btn small" data-zact="shuffleIn">${icon('shuffle')} Shuffle into library</button>`,
  }[z] || '';
  const allBtn = n && z !== 'battlefield' ? `<button class="btn small" data-zact="all">Move all…</button>` : '';
  const choices = z === 'battlefield' && LOCAL ? null : VIEW_CHOICES[z];
  const seg = choices
    ? `<div class="seg view-seg" role="group" aria-label="Layout">${choices.map(([v, l]) =>
      `<button data-view="${v}" class="${mode === v ? 'on' : ''}" aria-pressed="${mode === v}">${l}</button>`).join('')}</div>`
    : '';
  return `<h2>${label}</h2>${seg}${n ? extra : ''}${allBtn}`;
}

function renderZone(content, z) {
  const s = table.state;
  const mode = viewMode(z);
  let ids = [...s.zones[z]];
  if (z === 'graveyard' || z === 'exile') ids.reverse();
  const bar = content.querySelector('.zone-bar');
  const barHTML = zoneBarHTML(z, ids.length, mode);
  if (bar._html !== barHTML) {
    bar.innerHTML = barHTML;
    bar._html = barHTML;
    bar.querySelectorAll('[data-zact]').forEach((b) => b.addEventListener('click', () => zoneAction(z, b.dataset.zact)));
    bar.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
      if (z === 'hand') prefs.handView = b.dataset.view;
      else prefs.bfView = b.dataset.view;
      savePrefs();
      render();
    }));
  }
  if (mode === 'table') { miniBoard?.render(); return; }
  const box = content.querySelector(mode === 'fan' ? '.fan' : '.grid');
  if (!ids.length) {
    box.style.height = '';
    box.innerHTML = `<div class="empty-zone">${z === 'hand' ? 'Your hand is empty.' : `Nothing in ${ZONE_NAMES[z].toLowerCase()}.`}${z === 'hand' ? `<br><button class="btn" data-empty-draw>${icon('draw')} Draw a card</button>` : ''}</div>`;
    box.querySelector('[data-empty-draw]')?.addEventListener('click', () => table.send({ type: 'draw', n: 1 }));
    return;
  }
  box.querySelector('.empty-zone')?.remove();
  const items = ids.map((iid) => cardTile(iid, { zone: z, fresh: z === 'hand' && prevHand && !prevHand.has(iid) }));
  if (mode === 'fan') {
    // A slide along the fan only peeks; a plain tap opens the card.
    renderGrid(box, items, (iid) => { if (Date.now() - fanSlideAt > 450) openCardSheet(iid); });
    layoutFan(box);
  } else {
    renderGrid(box, items, (iid) => openCardSheet(iid));
  }
}

/* ------------------------------------------------------------------ */
/* Hand as one overlapping row                                          */
/* ------------------------------------------------------------------ */

let fanSlideAt = 0;

/** Overlap the hand so it fits the screen width, with a gentle fan. */
function layoutFan(fan) {
  const cards = [...fan.querySelectorAll(':scope > .hcard')];
  const n = cards.length;
  if (!n) { fan.style.height = ''; return; }
  const C = fan.clientWidth;
  let w = Math.min({ s: 130, m: 165, l: 210 }[prefs.size] || 165, C * 0.62);
  let step = n > 1 ? Math.min((C - w) / (n - 1), w * 0.7) : 0;
  const MIN_STEP = 26; // always show a sliver of every card
  if (n > 1 && step < MIN_STEP) {
    w = Math.max(84, C - MIN_STEP * (n - 1));
    step = Math.max(12, (C - w) / (n - 1));
  }
  const left0 = Math.max(0, (C - (w + step * (n - 1))) / 2);
  const mid = (n - 1) / 2;
  const tilt = Math.min(3, 20 / n);
  const dyOf = (d) => Math.min(w * 0.22, d * d * tilt * 0.9);
  cards.forEach((el, i) => {
    const d = i - mid;
    el.style.width = `${w}px`;
    el.style.left = `${left0 + i * step}px`;
    el.style.zIndex = String(i + 1);
    el.style.setProperty('--rot', `${(d * tilt).toFixed(2)}deg`);
    el.style.setProperty('--dy', `${dyOf(d).toFixed(1)}px`);
  });
  fan._layout = { left0, step, n };
  // Room for the lifted card above, and the lowest (outermost) card below.
  fan.style.height = `${w * 1.396 + 30 + dyOf(mid) + 18}px`;
}

/**
 * Slide a finger (or the mouse) along the fan to lift each card in turn, like fanning a real
 * hand; tap to open the lifted card. Cards are picked by their visible strip, not by what's on
 * top, so a lifted card doesn't block its neighbours.
 */
function bindFan(fan) {
  let drag = null;
  const cards = () => fan.querySelectorAll(':scope > .hcard');
  const slotAt = (x) => {
    const L = fan._layout;
    if (!L) return null;
    const rx = x - fan.getBoundingClientRect().left - L.left0;
    const i = Math.max(0, Math.min(L.n - 1, L.step ? Math.floor(rx / L.step) : 0));
    return cards()[i] || null;
  };
  const peek = (el) => {
    for (const c of fan.querySelectorAll('.hcard.peek')) if (c !== el) c.classList.remove('peek');
    el?.classList.add('peek');
  };
  fan.addEventListener('pointerdown', (e) => {
    // Tapping the card that's already lifted means that card, wherever on it you touch.
    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.fan > .hcard');
    const target = hit?.classList.contains('peek') ? hit : slotAt(e.clientX);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, target };
    peek(target);
  });
  fan.addEventListener('pointermove', (e) => {
    if (drag && e.pointerId === drag.id) {
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8) drag.moved = true;
      if (drag.moved) { drag.target = slotAt(e.clientX); peek(drag.target); }
    } else if (!drag && e.pointerType === 'mouse') {
      peek(slotAt(e.clientX)); // hover
    }
  });
  fan.addEventListener('pointerleave', (e) => { if (!drag && e.pointerType === 'mouse') peek(null); });
  const up = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    fanSlideAt = Date.now(); // decided here, so the button's own click is ignored
    if (e.type === 'pointercancel' || d.moved || !d.target) return; // a slide only lifts cards
    openCardSheet(d.target.dataset.key);
  };
  fan.addEventListener('pointerup', up);
  fan.addEventListener('pointercancel', up);
}

/* ------------------------------------------------------------------ */
/* Private map of the table                                             */
/* ------------------------------------------------------------------ */

const COUNTER_TEXT = {
  p1p1: (n) => `+${n}/+${n}`, m1m1: (n) => `−${n}/−${n}`, loyalty: (n) => `◆${n}`, defense: (n) => `⛨${n}`, counter: (n) => `●${n}`,
};
const countersText = (counters) => Object.entries(counters || {})
  .filter(([, v]) => v).map(([k, v]) => (COUNTER_TEXT[k] || ((n) => `${k} ${n}`))(v)).join(' ');

/**
 * The battlefield laid out exactly as on the tablet, drawn on the phone so you can look at
 * cards up close without anyone seeing what you're reading. Pinch / drag / tap.
 */
class MiniBoard {
  constructor(root) {
    this.root = root;
    root.innerHTML = `
      <div class="mini-vp" role="img" aria-label="Map of the table">
        <div class="mini-world"><div class="mini-lands"></div></div>
        <div class="mini-empty hidden">No permanents on the battlefield yet.</div>
        <div class="mini-tools">
          <button class="icon-btn" data-z="out" aria-label="Zoom out">${icon('minus')}</button>
          <button class="icon-btn" data-z="fit" aria-label="Show the whole table">${icon('full')}</button>
          <button class="icon-btn" data-z="in" aria-label="Zoom in">${icon('plus')}</button>
        </div>
      </div>
      <p class="mini-hint">${icon('eye')}<span>Only you can see this. Pinch to zoom, drag to look around, tap a card to inspect it.</span></p>`;
    this.vp = root.querySelector('.mini-vp');
    this.world = root.querySelector('.mini-world');
    this.els = new Map();
    this.zoom = 1;
    this.tx = 0;
    this.ty = 0;
    this.pointers = new Map();
    this.gesture = null;
    this.lastTap = 0;
    this.#bind();
    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(this.vp);
    this.render();
  }

  destroy() { this.ro.disconnect(); }

  #geom() {
    const vw = this.vp.clientWidth;
    const vh = this.vp.clientHeight;
    const a = table.view?.aspect || 1.6;
    const fitW = Math.max(1, Math.min(vw, vh * a));
    return { vw, vh, fitW, fitH: fitW / a, W: fitW * this.zoom, H: (fitW / a) * this.zoom };
  }

  /** Zoom to `z`, keeping the point under (px, py) in the viewport still. */
  zoomAt(z, px, py) {
    const g = this.#geom();
    const u = (px - this.tx) / g.W;
    const v = (py - this.ty) / g.H;
    this.zoom = Math.min(8, Math.max(1, z));
    const W = g.fitW * this.zoom;
    const H = g.fitH * this.zoom;
    this.tx = px - u * W;
    this.ty = py - v * H;
    this.layout();
  }

  #bind() {
    const vp = this.vp;
    vp.querySelectorAll('[data-z]').forEach((b) => b.addEventListener('click', () => {
      const { vw, vh } = this.#geom();
      if (b.dataset.z === 'fit') { this.zoom = 1; this.layout(); }
      else this.zoomAt(this.zoom * (b.dataset.z === 'in' ? 1.6 : 1 / 1.6), vw / 2, vh / 2);
    }));
    const local = (e) => { const r = vp.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const startGesture = () => {
      const ps = [...this.pointers.values()];
      if (ps.length >= 2) {
        const [a, b] = ps;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const g = this.#geom();
        this.gesture = {
          kind: 'pinch', d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), z0: this.zoom,
          u: (mx - this.tx) / g.W, v: (my - this.ty) / g.H, moved: true,
        };
      } else if (ps.length === 1) {
        const p = ps[0];
        this.gesture = { kind: 'pan', x: p.x, y: p.y, tx: this.tx, ty: this.ty, moved: this.gesture?.moved || false };
      } else this.gesture = null;
    };
    vp.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.mini-tools')) return;
      try { vp.setPointerCapture(e.pointerId); } catch {}
      this.pointers.set(e.pointerId, local(e));
      if (this.pointers.size === 1) this.gesture = null;
      startGesture();
    });
    vp.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, local(e));
      const g = this.gesture;
      if (!g) return;
      const ps = [...this.pointers.values()];
      if (g.kind === 'pinch' && ps.length >= 2) {
        const [a, b] = ps;
        const geo = this.#geom();
        this.zoom = Math.min(8, Math.max(1, g.z0 * Math.hypot(a.x - b.x, a.y - b.y) / g.d0));
        const W = geo.fitW * this.zoom;
        const H = geo.fitH * this.zoom;
        this.tx = (a.x + b.x) / 2 - g.u * W;
        this.ty = (a.y + b.y) / 2 - g.v * H;
        this.layout();
      } else if (g.kind === 'pan') {
        const p = ps[0];
        if (!g.moved && Math.hypot(p.x - g.x, p.y - g.y) > 6) g.moved = true;
        if (!g.moved) return;
        this.tx = g.tx + p.x - g.x;
        this.ty = g.ty + p.y - g.y;
        this.layout();
      }
    });
    const up = (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.delete(e.pointerId);
      const g = this.gesture;
      if (this.pointers.size) { startGesture(); if (this.gesture) this.gesture.moved = true; return; }
      this.gesture = null;
      if (e.type === 'pointercancel' || !g || g.moved) return;
      // A tap: open the card under the finger, or double-tap the felt to zoom.
      const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.mcard');
      if (hit && table.card(hit.dataset.iid)?.bf) { openCardSheet(hit.dataset.iid); return; }
      const now = Date.now();
      if (now - this.lastTap < 350) {
        const p = local(e);
        if (this.zoom > 1.2) { this.zoom = 1; this.layout(); } else this.zoomAt(2.6, p.x, p.y);
        this.lastTap = 0;
      } else this.lastTap = now;
    };
    vp.addEventListener('pointerup', up);
    vp.addEventListener('pointercancel', up);
    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = local(e);
      this.zoomAt(this.zoom * Math.exp(-e.deltaY * 0.0015), p.x, p.y);
    }, { passive: false });
  }

  render() {
    const s = table.state;
    if (!s) return;
    const seen = new Set();
    for (const iid of s.zones.battlefield) {
      const c = s.cards[iid];
      if (!c?.bf) continue;
      seen.add(iid);
      let el = this.els.get(iid);
      if (!el) {
        el = h(`<div class="mcard" data-iid="${iid}"><div class="mface"></div><span class="mchips"></span></div>`);
        this.world.appendChild(el);
        this.els.set(iid, el);
      }
      // Your own face-down cards: you may always look at them.
      const faceKey = `${c.sid}|${c.bf.transformed}`;
      if (el._faceKey !== faceKey) {
        el.querySelector('.mface').innerHTML = cardFaceHTML(table.defs[c.sid], { ...c, bf: { ...c.bf, faceDown: false } });
        el._faceKey = faceKey;
      }
      el.classList.toggle('tapped', !!c.bf.tapped);
      el.classList.toggle('facedown', !!c.bf.faceDown);
      const chips = countersText(c.bf.counters);
      if (el._chips !== chips) { el.querySelector('.mchips').textContent = chips; el._chips = chips; }
    }
    for (const [iid, el] of this.els) if (!seen.has(iid)) { el.remove(); this.els.delete(iid); }
    this.root.querySelector('.mini-empty').classList.toggle('hidden', seen.size > 0);
    this.layout();
  }

  layout() {
    const s = table.state;
    const { vw, vh, W, H } = this.#geom();
    this.tx = W <= vw ? (vw - W) / 2 : Math.min(0, Math.max(vw - W, this.tx));
    this.ty = H <= vh ? (vh - H) / 2 : Math.min(0, Math.max(vh - H, this.ty));
    this.world.style.width = `${W}px`;
    this.world.style.height = `${H}px`;
    this.world.style.transform = `translate(${this.tx}px, ${this.ty}px)`;
    if (!s) return;
    const unit = Math.min(W, H * 1.6) * 0.075 * (s.cardScale || 1); // same sizing as the board
    s.zones.battlefield.forEach((iid, i) => {
      const el = this.els.get(iid);
      const bf = s.cards[iid]?.bf;
      if (!el || !bf) return;
      const w = unit * (bf.scale || 1);
      const hh = w * 1.396;
      el.style.width = `${w}px`;
      el.style.height = `${hh}px`;
      el.style.transform = `translate(${bf.x * W - w / 2}px, ${bf.y * H - hh / 2}px)`;
      el.style.zIndex = String(10 + i);
      el.style.fontSize = `${Math.max(7, w * 0.12)}px`;
    });
  }
}

async function zoneAction(z, act) {
  const s = table.state;
  if (act === 'untapAll') return table.send({ type: 'untapAll' });
  if (act === 'revealHand') return table.send({ type: 'reveal', iids: s.zones.hand });
  if (act === 'shuffleIn') return table.send({ type: 'moveAll', from: z, to: 'library', shuffle: true });
  if (act === 'all') {
    const targets = ['hand', 'battlefield', 'graveyard', 'exile', 'command'].filter((t) => t !== z);
    const m = modal(`
      <div class="modal-head"><h3>Move all ${s.zones[z].length} from ${ZONE_NAMES[z]}</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
      <div class="menu-list">
        <button class="btn" data-t="library" data-shuffle="1">${icon('shuffle')} Shuffle into library</button>
        <button class="btn" data-t="library" data-index="bottom">${icon('library')} Bottom of library</button>
        ${targets.map((t) => `<button class="btn" data-t="${t}">${icon(t)} ${ZONE_NAMES[t]}</button>`).join('')}
      </div>`, { className: 'compact' });
    m.el.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => {
      table.send({ type: 'moveAll', from: z, to: b.dataset.t, shuffle: !!b.dataset.shuffle, index: b.dataset.index });
      m.close();
    }));
  }
}

/* ------------------------------------------------------------------ */
/* Library tools                                                       */
/* ------------------------------------------------------------------ */

const TOOLS = [
  ['Draw', [
    ['draw', 'draw', 'Draw 1', 'Top card to hand'],
    ['drawX', 'draw', 'Draw X', 'Draw several cards'],
    ['nextTurn', 'next', 'Next turn', 'Untap everything, draw 1'],
  ]],
  ['Look', [
    ['scry', 'eye', 'Scry X', 'Top or bottom, any order'],
    ['surveil', 'graveyard', 'Surveil X', 'Top or graveyard'],
    ['look', 'eye', 'Look at top X', 'Send each anywhere'],
    ['revealTop', 'eye', 'Reveal top X', 'Show on the board'],
    ['search', 'search', 'Search library', 'Find any card (tutor)'],
  ]],
  ['Move', [
    ['mill', 'graveyard', 'Mill X', 'Top X to graveyard'],
    ['exileTop', 'exile', 'Exile top X', 'Top X to exile'],
    ['shuffle', 'shuffle', 'Shuffle', 'Randomise the library'],
    ['token', 'token', 'Create token', 'Deck tokens, search or custom'],
  ]],
  ['Game', [
    ['mulligan', 'shuffle', 'Mulligan', 'Hand back, shuffle, draw 7', 'warn'],
    ['newGame', 'untap', 'New game', 'Reset everything, draw 7', 'warn'],
  ]],
];

function libraryHTML() {
  return `<div class="lib-head"><span class="big" id="lib-count">0</span><span class="muted">cards in library</span></div>
    ${TOOLS.map(([group, tools]) => `<div class="group-label">${group}</div><div class="tool-grid">
      ${tools.map(([id, ic, label, sub, cls]) => `<button class="tool ${cls || ''}" data-tool="${id}">${icon(ic)}<b>${label}</b><small>${sub}</small></button>`).join('')}
    </div>`).join('')}`;
}

function bindLibrary(content) {
  content.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => runTool(b.dataset.tool)));
}

function updateLibrary(content) {
  content.querySelector('#lib-count').textContent = table.zone('library').length;
}

async function runTool(id) {
  const s = table.state;
  if (!s?.deckList.length) { toast('Load a deck on the tablet first.', 'warn'); return; }
  switch (id) {
    case 'draw': return table.send({ type: 'draw', n: 1 });
    case 'drawX': { const n = await pickNumber('Draw how many?'); if (n) table.send({ type: 'draw', n }); return; }
    case 'nextTurn': return table.send({ type: 'nextTurn' });
    case 'scry': { const n = await pickNumber('Scry how many?'); if (n) openLook('scry', n); return; }
    case 'surveil': { const n = await pickNumber('Surveil how many?'); if (n) openLook('surveil', n); return; }
    case 'look': { const n = await pickNumber('Look at the top…', { max: 10 }); if (n) openLook('look', n); return; }
    case 'revealTop': { const n = await pickNumber('Reveal how many from the top?'); if (n) table.send({ type: 'revealTop', n }); return; }
    case 'search': return openSearch();
    case 'mill': { const n = await pickNumber('Mill how many?'); if (n) table.send({ type: 'mill', n }); return; }
    case 'exileTop': { const n = await pickNumber('Exile how many from the top?'); if (n) table.send({ type: 'exileTop', n }); return; }
    case 'shuffle': table.send({ type: 'shuffle' }); toast('Library shuffled'); return;
    case 'token': return openTokens();
    case 'mulligan':
      if (await confirmDialog('Mulligan?', 'Your hand is shuffled back and you draw 7. Then put cards on the bottom from your hand.', 'Mulligan')) {
        table.send({ type: 'mulligan' });
        prefs.tab = 'hand'; savePrefs(); render();
      }
      return;
    case 'newGame':
      if (await confirmDialog('Start a new game?', 'Every card returns, the library is shuffled and you draw 7.', 'New game')) {
        table.send({ type: 'newGame' });
        prefs.tab = 'hand'; savePrefs(); render();
      }
  }
}

/* ------------------------------------------------------------------ */
/* Card sheet: everything you can do with one card                     */
/* ------------------------------------------------------------------ */

const DOT = (z) => `<span class="dot" style="background:var(--z-${z})"></span>`;

function sheetButtons(c) {
  const z = c.zone;
  const b = [];
  const mv = (to, label, extra = {}, cls = '') =>
    b.push(`<button class="btn ${cls}" data-to="${to}" data-extra='${JSON.stringify(extra)}'>${DOT(to)}${label}</button>`);
  if (z === 'hand') {
    mv('battlefield', `${icon('battlefield')} Play to battlefield`, {}, 'primary wide');
    mv('battlefield', 'Face down', { faceDown: true });
    mv('graveyard', 'Discard');
    mv('exile', 'Exile');
    mv('command', 'Command zone');
    mv('library', 'Top of library', { index: 'top' });
    mv('library', 'Bottom of library', { index: 'bottom' });
    mv('library', 'Shuffle into library', { shuffle: true });
    b.push(`<button class="btn" data-act="reveal">${icon('eye')} Reveal on board</button>`);
  } else if (z === 'library') {
    mv('hand', `${icon('hand')} Put into hand`, {}, 'primary wide');
    mv('battlefield', 'Battlefield');
    mv('battlefield', 'Battlefield tapped', { tapped: true });
    mv('graveyard', 'Graveyard');
    mv('exile', 'Exile');
    mv('library', 'Top of library', { index: 'top' });
    mv('library', 'Bottom of library', { index: 'bottom' });
    b.push(`<button class="btn" data-act="reveal">${icon('eye')} Reveal on board</button>`);
  } else if (z === 'battlefield') {
    b.push(`<button class="btn primary wide" data-act="tap">${icon('untap')} ${c.bf?.tapped ? 'Untap' : 'Tap'}</button>`);
    mv('hand', 'Return to hand');
    mv('graveyard', 'Graveyard');
    mv('exile', 'Exile');
    mv('command', 'Command zone');
    mv('library', 'Top of library', { index: 'top' });
    mv('library', 'Bottom of library', { index: 'bottom' });
    const d = def(c.iid);
    if (d.faces?.length > 1 || c.bf?.faceDown) b.push(`<button class="btn" data-act="transform">${icon('flip')} ${c.bf?.faceDown ? 'Turn face up' : 'Transform'}</button>`);
    b.push(`<button class="btn" data-act="clone">${icon('token')} Token copy</button>`);
  } else {
    mv('battlefield', `${icon('battlefield')} Put onto battlefield`, {}, 'primary wide');
    if (z !== 'hand') mv('hand', 'Hand');
    if (z !== 'graveyard') mv('graveyard', 'Graveyard');
    if (z !== 'exile') mv('exile', 'Exile');
    if (z !== 'command') mv('command', 'Command zone');
    mv('library', 'Top of library', { index: 'top' });
    mv('library', 'Bottom of library', { index: 'bottom' });
    mv('library', 'Shuffle into library', { shuffle: true });
    mv('battlefield', 'Battlefield face down', { faceDown: true });
    b.push(`<button class="btn" data-act="reveal">${icon('eye')} Reveal on board</button>`);
  }
  if (!c.isToken) b.push(`<button class="btn" data-act="setCommander">${icon('command')} ${c.isCommander ? 'Not a commander' : 'Make commander'}</button>`);
  return b.join('');
}

function openCardSheet(iid, { onDone } = {}) {
  const c = table.card(iid);
  if (!c) return;
  const d = def(iid);
  let showBack = !!c.bf?.transformed;
  const faceHTML = () => {
    const fake = d.faces?.length > 1 ? { bf: { transformed: showBack } } : null;
    return cardFaceHTML(d, fake, { large: true });
  };
  const zoneNote = c.zone === 'library' ? ` · ${table.zone('library').indexOf(iid) + 1} from top` : '';
  const m = modal(`
    <div class="sheet-body">
      <div class="sheet-card"><div class="cardface">${faceHTML()}</div>${d.faces?.length > 1 ? '<span class="flip-hint">Tap to flip</span>' : ''}</div>
      <div class="sheet-side">
        <h3>${esc(d.name)}</h3>
        <div class="type">${esc(d.typeLine)} · ${esc(ZONE_NAMES[c.zone])}${zoneNote}</div>
        <div class="btn-grid">${sheetButtons(c)}</div>
        ${d.oracle ? `<div class="oracle">${esc(d.oracle)}</div>` : ''}
      </div>
    </div>`, { className: 'sheet' });
  const cardBox = m.el.querySelector('.sheet-card');
  cardBox.addEventListener('click', () => {
    if (d.faces?.length > 1) { showBack = !showBack; cardBox.querySelector('.cardface').innerHTML = faceHTML(); }
    else zoom(d);
  });
  m.el.querySelectorAll('[data-to]').forEach((btn) => btn.addEventListener('click', () => {
    table.send({ type: 'move', iid, to: btn.dataset.to, ...JSON.parse(btn.dataset.extra || '{}') });
    m.close();
    onDone?.();
  }));
  m.el.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', () => {
    const act = btn.dataset.act;
    if (act === 'reveal') { table.send({ type: 'reveal', iids: [iid] }); toast('Revealed on the board'); }
    else table.send({ type: act, iid });
    m.close();
    onDone?.();
  }));
}

function zoom(d, card = null) {
  const z = h(`<div class="zoom-view"><div class="cardface">${cardFaceHTML(d, card, { large: true })}</div></div>`);
  z.addEventListener('click', () => z.remove());
  document.body.appendChild(z);
}

/* ------------------------------------------------------------------ */
/* Scry / surveil / look at top X                                      */
/* ------------------------------------------------------------------ */

const LOOK_MODES = {
  scry: { title: 'Scry', dests: ['top', 'bottom'], hint: 'Keep on top (in this order) or send to the bottom.' },
  surveil: { title: 'Surveil', dests: ['top', 'graveyard'], hint: 'Keep on top (in this order) or put into your graveyard.' },
  look: { title: 'Look at the top', dests: ['top', 'bottom', 'hand', 'battlefield', 'graveyard', 'exile'], hint: 'Choose where each card goes. Cards kept on top stay in this order.' },
};
const DEST_LABEL = { top: 'Top', bottom: 'Bottom', hand: 'Hand', battlefield: 'Battlefield', graveyard: 'Graveyard', exile: 'Exile' };

function openLook(mode, n) {
  const cfg = LOOK_MODES[mode];
  const top = table.zone('library').slice(0, n);
  if (!top.length) { toast('Your library is empty.', 'warn'); return; }
  const rows = top.map((iid) => ({ iid, dest: 'top' }));
  const m = modal(`
    <div class="modal-head"><h3>${cfg.title} ${rows.length}</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
    <p class="hint" style="margin:-4px 0 10px">${cfg.hint} First row = top of library.</p>
    <div class="look-list"></div>
    <div class="look-foot">
      ${mode === 'look' ? '<label><input type="checkbox" id="rand"> Bottom cards in random order</label>' : '<span style="flex:1"></span>'}
      ${mode !== 'look' ? `<button class="btn" data-all="${cfg.dests[1]}">All ${DEST_LABEL[cfg.dests[1]].toLowerCase()}</button>` : ''}
      <button class="btn primary" id="look-ok">Done</button>
    </div>`, { className: 'full', onClose: () => table.activity(null) });
  table.activity({ kind: mode, n: rows.length });
  const list = m.el.querySelector('.look-list');

  const draw = () => {
    let topIdx = 0;
    list.innerHTML = rows.map((r, i) => {
      const d = def(r.iid);
      const pos = r.dest === 'top' ? `Top #${++topIdx}` : DEST_LABEL[r.dest];
      return `<div class="look-row" data-i="${i}">
        <div class="cardface" data-zoom>${cardFaceHTML(d, null)}</div>
        <div class="meta"><span class="pos">${pos}</span><b>${esc(d.name)}</b>
          <div class="dest">${cfg.dests.map((k) => `<button data-dest="${k}" class="${r.dest === k ? 'on' : ''}">${DEST_LABEL[k]}</button>`).join('')}</div>
        </div>
        <div class="order">
          <button class="icon-btn" data-up ${i === 0 ? 'disabled' : ''} aria-label="Move up">▲</button>
          <button class="icon-btn" data-down ${i === rows.length - 1 ? 'disabled' : ''} aria-label="Move down">▼</button>
        </div>
      </div>`;
    }).join('');
  };
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.look-row');
    if (!row) return;
    const i = +row.dataset.i;
    const b = e.target.closest('button');
    if (e.target.closest('[data-zoom]')) return zoom(def(rows[i].iid));
    if (!b) return;
    if (b.dataset.dest) rows[i].dest = b.dataset.dest;
    else if (b.hasAttribute('data-up') && i > 0) [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]];
    else if (b.hasAttribute('data-down') && i < rows.length - 1) [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]];
    draw();
  });
  m.el.querySelector('[data-all]')?.addEventListener('click', (e) => {
    for (const r of rows) r.dest = e.currentTarget.dataset.all;
    draw();
  });
  m.el.querySelector('#look-ok').addEventListener('click', () => {
    table.send({
      type: 'resolveLook', items: rows, label: cfg.title,
      randomBottom: !!m.el.querySelector('#rand')?.checked,
    });
    m.close();
  });
  draw();
}

/* ------------------------------------------------------------------ */
/* Search library                                                      */
/* ------------------------------------------------------------------ */

const TYPE_FILTERS = ['All', 'Creature', 'Land', 'Basic', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Legendary'];

function openSearch() {
  let q = '';
  let type = 'All';
  const m = modal(`
    <div class="modal-head"><h3>Search library <span class="muted" id="s-count"></span></h3>
      <button class="btn primary small" id="s-done">${icon('shuffle')} Done &amp; shuffle</button>
      <button class="icon-btn" data-close aria-label="Close without shuffling">${icon('close')}</button></div>
    <div class="search-tools">
      <input type="search" placeholder="Card name, type or rules text…" autocomplete="off" id="s-q">
      <div class="chips">${TYPE_FILTERS.map((t) => `<button data-type="${t}" class="${t === 'All' ? 'on' : ''}">${t}</button>`).join('')}</div>
    </div>
    <div class="search-results"><div class="grid"></div></div>`,
  { className: 'full', onClose: () => { subs.delete(update); table.activity(null); } });
  table.activity({ kind: 'search' });

  const grid = m.el.querySelector('.grid');
  function update() {
    const lib = table.zone('library');
    m.el.querySelector('#s-count').textContent = `(${lib.length})`;
    const groups = new Map();
    for (const iid of lib) {
      const c = table.card(iid);
      const d = table.defs[c.sid] || {};
      if (type !== 'All' && !(d.typeLine || '').includes(type)) continue;
      if (q) {
        const hay = `${d.name} ${d.typeLine} ${d.oracle}`.toLowerCase();
        if (!q.split(/\s+/).every((w) => hay.includes(w))) continue;
      }
      const g = groups.get(d.name) || { iids: [], d };
      g.iids.push(iid);
      groups.set(d.name, g);
    }
    const sorted = [...groups.values()].sort((a, b) => a.d.name.localeCompare(b.d.name));
    if (!sorted.length) {
      grid.innerHTML = `<div class="empty-zone">No matching cards.</div>`;
      return;
    }
    grid.querySelector('.empty-zone')?.remove();
    renderGrid(grid, sorted.map((g) => ({
      key: g.iids[0],
      cls: 'hcard',
      html: `<div class="cardface">${cardFaceHTML(g.d, null)}</div>${g.iids.length > 1 ? `<span class="count">×${g.iids.length}</span>` : ''}`,
    })), (iid) => openCardSheet(iid));
  }
  subs.add(update);
  m.el.querySelector('#s-q').addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); update(); });
  m.el.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => {
    type = b.dataset.type;
    m.el.querySelectorAll('[data-type]').forEach((x) => x.classList.toggle('on', x === b));
    update();
  }));
  m.el.querySelector('#s-done').addEventListener('click', () => {
    table.send({ type: 'shuffle' });
    toast('Library shuffled');
    m.close();
  });
  update();
}

/* ------------------------------------------------------------------ */
/* Tokens                                                              */
/* ------------------------------------------------------------------ */

function openTokens() {
  let count = 1;
  let tapped = false;
  const deckTokens = (table.state?.tokenSids || []).map((sid) => table.defs[sid]).filter(Boolean);
  const tokenTile = (d) => ({ key: d.sid, cls: 'hcard', html: `<div class="cardface">${cardFaceHTML(d, null)}</div>` });
  const m = modal(`
    <div class="modal-head"><h3>Create token</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
    <div class="token-count">
      <span>How many</span>
      <div class="stepper"><button class="icon-btn" data-step="-1">&minus;</button><span id="t-count">1</span><button class="icon-btn" data-step="1">+</button></div>
      <label style="display:inline-flex;gap:8px;align-items:center"><input type="checkbox" id="t-tapped"> Tapped</label>
    </div>
    ${deckTokens.length ? `<div class="group-label">From your deck</div><div class="grid" id="t-deck"></div>` : ''}
    <div class="group-label">Search all tokens</div>
    <form id="t-search" style="display:flex;gap:8px"><input type="search" placeholder="Treasure, Zombie, 1/1 Soldier…" id="t-q"><button class="btn">Search</button></form>
    <div class="grid" id="t-results" style="margin-top:10px"></div>
    <div class="group-label">Custom token</div>
    <form class="custom-token" id="t-custom">
      <label class="field-label">Name<input type="text" name="name" placeholder="Spirit" required></label>
      <label class="field-label">P/T<input type="text" name="pt" placeholder="1/1"></label>
      <label class="field-label">Colors<input type="text" name="color" placeholder="W"></label>
      <button class="btn">Create</button>
    </form>`, { className: 'full', onClose: () => table.activity(null) });
  table.activity({ kind: 'token' });

  const create = (sid) => {
    table.send({ type: 'createToken', sid, count, tapped });
    const d = table.defs[sid] || results.get(sid);
    toast(`Created ${count} ${d?.name || 'token'}${count > 1 ? 's' : ''}`, 'ok');
    m.close();
  };
  const results = new Map();
  if (deckTokens.length) renderGrid(m.el.querySelector('#t-deck'), deckTokens.map(tokenTile), create);
  m.el.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
    count = Math.max(1, Math.min(20, count + +b.dataset.step));
    m.el.querySelector('#t-count').textContent = count;
  }));
  m.el.querySelector('#t-tapped').addEventListener('change', (e) => { tapped = e.target.checked; });
  m.el.querySelector('#t-search').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = m.el.querySelector('#t-q').value.trim();
    const box = m.el.querySelector('#t-results');
    if (!q) return;
    box.innerHTML = '<div class="empty-zone">Searching Scryfall…</div>';
    try {
      const tokens = await searchTokens(q); // straight from Scryfall
      box.innerHTML = '';
      if (!tokens?.length) { box.innerHTML = '<div class="empty-zone">No tokens found.</div>'; return; }
      for (const t of tokens) results.set(t.sid, t);
      renderGrid(box, tokens.map(tokenTile), create);
    } catch {
      box.innerHTML = '<div class="empty-zone">Search failed — are you online?</div>';
    }
  });
  m.el.querySelector('#t-custom').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    table.send({ type: 'createToken', custom: { name: f.name.value, pt: f.pt.value, color: f.color.value }, count, tapped });
    toast(`Created ${count} ${f.name.value}`, 'ok');
    m.close();
  });
}

/* ------------------------------------------------------------------ */
/* Menus                                                               */
/* ------------------------------------------------------------------ */

function openLifeDialog() {
  const s = table.state;
  const m = modal(`
    <div class="modal-head"><h3>Life &amp; counters</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
    <form id="life-form" style="display:flex;gap:8px;margin-bottom:12px">
      <input type="number" inputmode="numeric" value="${s?.life ?? 40}" id="life-in">
      <button class="btn primary">Set life</button>
    </form>
    <div class="num-grid" style="grid-template-columns:repeat(4,1fr)">
      ${[-10, -5, -3, -1, 1, 3, 5, 10].map((d) => `<button class="num-btn" data-d="${d}">${d > 0 ? '+' : ''}${d}</button>`).join('')}
    </div>
    <div class="menu-row" style="margin-top:14px"><span>Poison counters</span>
      <div class="stepper"><button class="icon-btn" data-p="-1">&minus;</button><span id="p-val">${s?.poison || 0}</span><button class="icon-btn" data-p="1">+</button></div>
    </div>`, { className: 'compact', onClose: () => subs.delete(upd) });
  const upd = () => { m.el.querySelector('#p-val').textContent = table.state?.poison || 0; };
  subs.add(upd);
  m.el.querySelector('#life-form').addEventListener('submit', (e) => {
    e.preventDefault();
    table.send({ type: 'life', value: parseInt(m.el.querySelector('#life-in').value, 10) || 0 });
    m.close();
  });
  m.el.querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', () => {
    table.send({ type: 'life', delta: +b.dataset.d });
    m.close();
  }));
  m.el.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => table.send({ type: 'poison', delta: +b.dataset.p })));
}

function openMore() {
  const m = modal(`
    <div class="modal-head"><h3>Table</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
    <div class="menu-list">
      <button class="btn" data-m="new">${icon('untap')} New game</button>
      <button class="btn" data-m="log">${icon('log')} Game log</button>
      <button class="btn" data-m="life">${icon('heart')} Life &amp; poison</button>
      <div class="menu-row"><span>Card size</span>
        <div class="seg">${['s', 'm', 'l'].map((v) => `<button data-size="${v}" class="${prefs.size === v ? 'on' : ''}">${v.toUpperCase()}</button>`).join('')}</div>
      </div>
      ${LOCAL ? '' : `<p class="hint">Room <b class="mono">${esc(room)}</b> · <a href="./">Switch room</a></p>`}
    </div>`, { className: 'compact' });
  m.el.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', async () => {
    m.close();
    const a = b.dataset.m;
    if (a === 'new') runTool('newGame');
    if (a === 'log') openLog();
    if (a === 'life') openLifeDialog();
  }));
  m.el.querySelectorAll('[data-size]').forEach((b) => b.addEventListener('click', () => {
    document.body.classList.remove(`size-${prefs.size}`);
    prefs.size = b.dataset.size;
    savePrefs();
    document.body.classList.add(`size-${prefs.size}`);
    m.el.querySelectorAll('[data-size]').forEach((x) => x.classList.toggle('on', x === b));
  }));
}

function openLog() {
  const m = modal(`
    <div class="modal-head"><h3>Game log</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
    <ul class="log"></ul>`, { onClose: () => subs.delete(upd) });
  const upd = () => {
    const items = [...(table.state?.log || [])].reverse();
    m.el.querySelector('.log').innerHTML = items.length
      ? items.map((l) => `<li><time>${new Date(l.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time><span>${esc(l.msg)}</span></li>`).join('')
      : '<li class="muted">Nothing yet.</li>';
  };
  subs.add(upd);
  upd();
}

/* ------------------------------------------------------------------ */
/* Wire up                                                             */
/* ------------------------------------------------------------------ */

table.on('state', render);
table.on('presence', render);
table.on('connection', renderHeader);
table.on('view', () => miniBoard?.layout());
table.on('ended', render);
table.on('error', (msg) => toast(msg, 'error'));
window.addEventListener('resize', () => {
  const fan = $('#content .fan');
  if (fan) layoutFan(fan);
});
render();
