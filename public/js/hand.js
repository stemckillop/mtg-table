// Hand screen: your hand, every zone, and library tools (draw, scry, surveil, search, mill…).

import {
  getRoomCode, icon, esc, cardFaceHTML, faceFor, toast, h, modal, pickNumber, confirmDialog,
  pressable, ZONE_NAMES,
} from './common.js';
import { PeerClientTable } from './net.js';
import { searchTokens } from './core/deck.js';

const room = getRoomCode();
if (!room) location.replace('./');
// The phone talks straight to the tablet, which runs the game.
const table = new PeerClientTable(room);

const $ = (s) => document.querySelector(s);
const TABS = ['hand', 'library', 'battlefield', 'graveyard', 'exile', 'command'];

const prefs = (() => { try { return JSON.parse(localStorage.getItem('mtgtable.hand') || '{}'); } catch { return {}; } })();
prefs.tab = TABS.includes(prefs.tab) ? prefs.tab : 'hand';
prefs.size ||= 'm';
const savePrefs = () => { try { localStorage.setItem('mtgtable.hand', JSON.stringify(prefs)); } catch {} };
document.body.classList.add(`size-${prefs.size}`);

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
  $('#room-line').textContent = `Room ${room} · Turn ${s?.turn || 1} · ${board ? 'Board linked' : 'Board not connected'}${s?.poison ? ` · ☠ ${s.poison}` : ''}`;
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

function render() {
  renderHeader();
  renderTabs();
  const s = table.state;
  if (!s) return;
  const content = $('#content');

  if (!s.deckList.length) {
    // The tablet loads the deck; the phone just waits for it.
    const board = table.presence.board > 0;
    const key = `welcome:${board}`;
    if (viewKey !== key) {
      viewKey = key;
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
  if (viewKey !== z) {
    viewKey = z;
    content.innerHTML = z === 'library' ? libraryHTML() : `<div class="zone-bar"></div><div class="grid"></div>`;
    if (z === 'library') bindLibrary(content);
  }
  if (z === 'library') { updateLibrary(content); }
  else renderZone(content, z);
  for (const fn of subs) fn();

  prevHand = new Set(s.zones.hand);
}

function zoneBarHTML(z, n) {
  const label = z === 'battlefield' ? `${n} permanent${n === 1 ? '' : 's'}` : `${n} card${n === 1 ? '' : 's'}`;
  const extra = {
    hand: `<button class="btn small" data-zact="revealHand">${icon('eye')} Reveal</button>`,
    battlefield: `<button class="btn small" data-zact="untapAll">${icon('untap')} Untap all</button>`,
    graveyard: `<button class="btn small" data-zact="shuffleIn">${icon('shuffle')} Shuffle into library</button>`,
  }[z] || '';
  const allBtn = n && z !== 'battlefield' ? `<button class="btn small" data-zact="all">Move all…</button>` : '';
  return `<h2>${label}</h2>${n ? extra : ''}${allBtn}`;
}

function renderZone(content, z) {
  const s = table.state;
  let ids = [...s.zones[z]];
  if (z === 'graveyard' || z === 'exile') ids.reverse();
  const bar = content.querySelector('.zone-bar');
  const barHTML = zoneBarHTML(z, ids.length);
  if (bar._html !== barHTML) {
    bar.innerHTML = barHTML;
    bar._html = barHTML;
    bar.querySelectorAll('[data-zact]').forEach((b) => b.addEventListener('click', () => zoneAction(z, b.dataset.zact)));
  }
  const grid = content.querySelector('.grid');
  if (!ids.length) {
    grid.innerHTML = `<div class="empty-zone">${z === 'hand' ? 'Your hand is empty.' : `Nothing in ${ZONE_NAMES[z].toLowerCase()}.`}${z === 'hand' ? `<br><button class="btn" data-empty-draw>${icon('draw')} Draw a card</button>` : ''}</div>`;
    grid.querySelector('[data-empty-draw]')?.addEventListener('click', () => table.send({ type: 'draw', n: 1 }));
    return;
  }
  grid.querySelector('.empty-zone')?.remove();
  const items = ids.map((iid) => cardTile(iid, { zone: z, fresh: z === 'hand' && prevHand && !prevHand.has(iid) }));
  renderGrid(grid, items, (iid) => openCardSheet(iid));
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
    </div>`, { className: 'full' });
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
  { className: 'full', onClose: () => subs.delete(update) });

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
    </form>`, { className: 'full' });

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
      <p class="hint">Room <b class="mono">${esc(room)}</b> · <a href="./">Switch room</a></p>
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
table.on('error', (msg) => toast(msg, 'error'));
render();
