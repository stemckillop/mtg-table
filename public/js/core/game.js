// Authoritative game state and the actions both screens can send.

// Runs in the browser (tablet) and in Node.
const randomUUID = () => {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  // crypto.randomUUID needs https; plain-http LAN addresses fall back to getRandomValues.
  return [...c.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
};

export const ZONES = ['library', 'hand', 'battlefield', 'graveyard', 'exile', 'command'];
export const ZONE_LABEL = {
  library: 'library', hand: 'hand', battlefield: 'the battlefield',
  graveyard: 'the graveyard', exile: 'exile', command: 'the command zone',
};

const iidGen = () => randomUUID().slice(0, 8);

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function emptyState(room) {
  return {
    room,
    rev: 0,
    defsRev: 0,
    deckName: null,
    format: null,
    startingLife: 40,
    life: 40,
    poison: 0,
    turn: 0,
    mulligans: 0,
    cardScale: 1,
    defs: {},
    cards: {},
    zones: Object.fromEntries(ZONES.map((z) => [z, []])),
    tokenSids: [],
    deckList: [],
    log: [],
  };
}

/** Build a fresh game from a loaded deck. */
export function newGameFromDeck(room, deck, opts = {}) {
  const s = emptyState(room);
  s.deckName = deck.name;
  s.format = deck.format;
  s.startingLife = opts.life || (deck.format === 'commander' || deck.format === 'brawl' ? 40 : 20);
  s.defs = { ...deck.defs };
  for (const t of deck.tokenDefs || []) s.defs[t.sid] = t;
  s.tokenSids = (deck.tokenDefs || []).map((t) => t.sid);
  s.deckList = deck.entries.map((e) => ({ sid: e.def.sid, qty: e.qty, board: e.board }));
  s.defsRev = 1;
  dealNewGame(s);
  return s;
}

/** Put every deck card back where it starts, shuffle, draw 7. */
export function dealNewGame(s) {
  s.cards = {};
  s.zones = Object.fromEntries(ZONES.map((z) => [z, []]));
  for (const e of s.deckList) {
    for (let i = 0; i < e.qty; i++) {
      const iid = iidGen();
      const isCommander = e.board === 'commander';
      const zone = e.board === 'commander' || e.board === 'companion' ? 'command' : 'library';
      s.cards[iid] = { iid, sid: e.sid, zone, isCommander, isCompanion: e.board === 'companion', isToken: false, casts: 0, bf: null };
      s.zones[zone].push(iid);
    }
  }
  shuffle(s.zones.library);
  s.life = s.startingLife;
  s.poison = 0;
  s.turn = 1;
  s.mulligans = 0;
  s.log = [];
  drawN(s, 7);
  addLog(s, `New game — ${s.deckName || 'deck'} shuffled, drew 7.`);
}

function addLog(s, msg) {
  s.log.push({ t: Date.now(), msg });
  if (s.log.length > 120) s.log.splice(0, s.log.length - 120);
}

function nameOf(s, iid) {
  const c = s.cards[iid];
  if (!c) return 'a card';
  const def = s.defs[c.sid];
  if (c.zone === 'battlefield' && c.bf?.faceDown) return 'a face-down card';
  return def?.name || 'a card';
}

function drawN(s, n) {
  let drawn = 0;
  for (let i = 0; i < n && s.zones.library.length; i++) {
    const iid = s.zones.library.shift();
    s.cards[iid].zone = 'hand';
    s.zones.hand.push(iid);
    drawn++;
  }
  return drawn;
}

/* ------------------------------------------------------------------ */
/* Battlefield placement                                               */
/* ------------------------------------------------------------------ */

// Board coordinates are card *centres* as fractions (0..1) of the board size.
const ROWS = { other: 0.34, creature: 0.57, land: 0.82 };

function rowFor(def) {
  const t = def?.typeLine || '';
  if (/\bLand\b/.test(t) && !/\bCreature\b/.test(t)) return 'land';
  if (/\bCreature\b/.test(t)) return 'creature';
  return 'other';
}

function autoPlace(s, iid) {
  const def = s.defs[s.cards[iid].sid];
  const baseY = ROWS[rowFor(def)];
  const step = 0.085 * (s.cardScale || 1);
  const occupied = s.zones.battlefield
    .filter((id) => id !== iid && s.cards[id]?.bf)
    .map((id) => s.cards[id].bf);
  for (let ring = 0; ring < 4; ring++) {
    const y = baseY + ring * 0.035;
    for (let x = 0.07; x <= 0.93; x += step) {
      const clash = occupied.some((b) => Math.abs(b.x - x) < step * 0.7 && Math.abs(b.y - y) < 0.08);
      if (!clash) return { x: +x.toFixed(4), y: +y.toFixed(4) };
    }
  }
  return { x: 0.5 + (Math.random() - 0.5) * 0.1, y: baseY };
}

function startingCounters(def) {
  const counters = {};
  if (def?.loyalty && /\d+/.test(def.loyalty)) counters.loyalty = parseInt(def.loyalty, 10);
  if (def?.defense && /\d+/.test(def.defense)) counters.defense = parseInt(def.defense, 10);
  return counters;
}

const clamp01 = (v) => Math.min(0.99, Math.max(0.01, v));

/* ------------------------------------------------------------------ */
/* Moving cards                                                        */
/* ------------------------------------------------------------------ */

function removeFromZone(s, iid) {
  const c = s.cards[iid];
  const arr = s.zones[c.zone];
  const i = arr.indexOf(iid);
  if (i >= 0) arr.splice(i, 1);
}

/**
 * Move a card to a zone.
 * opts.index: for library, 'top' | 'bottom' | number. opts.x/y: battlefield position.
 */
function moveCard(s, iid, to, opts = {}) {
  const c = s.cards[iid];
  if (!c || !ZONES.includes(to)) return false;
  const from = c.zone;
  if (from === to && to !== 'battlefield' && to !== 'library') return false;

  removeFromZone(s, iid);

  // Tokens stop existing once they leave the battlefield.
  if (c.isToken && to !== 'battlefield') {
    delete s.cards[iid];
    return true;
  }

  if (to === 'battlefield') {
    const def = s.defs[c.sid];
    if (from !== 'battlefield' || !c.bf) {
      const pos = opts.x != null && opts.y != null ? { x: clamp01(opts.x), y: clamp01(opts.y) } : null;
      c.bf = {
        x: 0.5, y: 0.5,
        scale: 1,
        tapped: !!opts.tapped,
        faceDown: !!opts.faceDown,
        transformed: false,
        counters: opts.faceDown ? {} : startingCounters(def),
        arrived: Date.now(),
      };
      c.zone = 'battlefield';
      Object.assign(c.bf, pos || autoPlace(s, iid));
      if (from === 'command' && c.isCommander) c.casts = (c.casts || 0) + 1;
    } else if (opts.x != null && opts.y != null) {
      c.bf.x = clamp01(opts.x);
      c.bf.y = clamp01(opts.y);
    }
    s.zones.battlefield.push(iid);
  } else {
    c.bf = null;
    if (to === 'library') {
      const lib = s.zones.library;
      const idx = opts.index;
      if (idx === 'bottom') lib.push(iid);
      else if (typeof idx === 'number') lib.splice(Math.max(0, Math.min(lib.length, idx)), 0, iid);
      else lib.unshift(iid);
    } else {
      s.zones[to].push(iid);
    }
  }
  c.zone = to;
  return true;
}

function describeMove(s, iids, from, to, opts) {
  const n = iids.length;
  const what = n === 1 ? s.lastMovedName : `${n} cards`;
  let where = ZONE_LABEL[to];
  if (to === 'library') where = opts.index === 'bottom' ? 'the bottom of the library' : 'the top of the library';
  if (to === 'library' && opts.shuffle) where = 'the library (shuffled)';
  const fromTxt = from ? ` from ${from === 'battlefield' ? 'the battlefield' : ZONE_LABEL[from]}` : '';
  return `${what}${fromTxt} → ${where}`;
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

export class ActionError extends Error {}

const need = (cond, msg) => { if (!cond) throw new ActionError(msg); };

/**
 * Apply an action to the state in place.
 * Returns { changed, undoable, events } where events are transient broadcasts (e.g. reveal).
 */
export function applyAction(s, a) {
  const events = [];
  const card = (iid) => { const c = s.cards[iid]; need(c, 'That card is no longer there.'); return c; };
  const bfCard = (iid) => { const c = card(iid); need(c.zone === 'battlefield' && c.bf, 'That card is not on the battlefield.'); return c; };
  let undoable = true;

  switch (a.type) {
    case 'move': {
      const iids = (a.iids || [a.iid]).filter((id) => s.cards[id]);
      need(iids.length, 'Nothing to move.');
      const from = s.cards[iids[0]].zone;
      s.lastMovedName = nameOf(s, iids[0]);
      const opts = { index: a.index, x: a.x, y: a.y, faceDown: a.faceDown, tapped: a.tapped };
      // Moving several to the top keeps their listed order (first listed ends on top).
      const order = a.to === 'library' && a.index !== 'bottom' ? [...iids].reverse() : iids;
      for (const iid of order) {
        moveCard(s, iid, a.to, opts);
        if (a.to === 'battlefield' && iids.length > 1 && a.x != null) {
          opts.x += 0.02; opts.y += 0.02;
        }
      }
      if (a.to === 'library' && a.shuffle) shuffle(s.zones.library);
      addLog(s, describeMove(s, iids, from, a.to, a));
      delete s.lastMovedName;
      break;
    }
    case 'moveAll': {
      need(ZONES.includes(a.from) && ZONES.includes(a.to), 'Bad zone.');
      const iids = [...s.zones[a.from]];
      need(iids.length, 'That zone is empty.');
      for (const iid of iids) moveCard(s, iid, a.to, { index: a.index });
      if (a.to === 'library' && a.shuffle) shuffle(s.zones.library);
      addLog(s, `${iids.length} cards from ${ZONE_LABEL[a.from]} → ${ZONE_LABEL[a.to]}${a.shuffle ? ' (shuffled)' : ''}`);
      break;
    }
    case 'pos': {
      const c = bfCard(a.iid);
      if (a.x != null) c.bf.x = clamp01(a.x);
      if (a.y != null) c.bf.y = clamp01(a.y);
      if (a.scale != null) c.bf.scale = Math.min(3, Math.max(0.4, +a.scale));
      // Bring to front.
      const bf = s.zones.battlefield;
      bf.splice(bf.indexOf(a.iid), 1);
      bf.push(a.iid);
      break;
    }
    case 'tap': {
      const c = bfCard(a.iid);
      c.bf.tapped = a.value != null ? !!a.value : !c.bf.tapped;
      addLog(s, `${c.bf.tapped ? 'Tapped' : 'Untapped'} ${nameOf(s, a.iid)}`);
      break;
    }
    case 'untapAll': {
      let n = 0;
      for (const iid of s.zones.battlefield) {
        const b = s.cards[iid].bf;
        if (b?.tapped) { b.tapped = false; n++; }
      }
      addLog(s, `Untapped ${n} permanent${n === 1 ? '' : 's'}`);
      break;
    }
    case 'transform': {
      const c = bfCard(a.iid);
      const def = s.defs[c.sid];
      if (c.bf.faceDown) {
        c.bf.faceDown = false;
        c.bf.counters = { ...startingCounters(def), ...c.bf.counters };
        addLog(s, `Turned ${nameOf(s, a.iid)} face up`);
      } else if (def?.faces?.length > 1) {
        c.bf.transformed = !c.bf.transformed;
        addLog(s, `Transformed ${def.faces[c.bf.transformed ? 1 : 0].name}`);
      } else {
        need(false, 'That card has no back face.');
      }
      break;
    }
    case 'faceDown': {
      const c = bfCard(a.iid);
      c.bf.faceDown = a.value != null ? !!a.value : !c.bf.faceDown;
      addLog(s, c.bf.faceDown ? 'Turned a card face down' : `Turned ${nameOf(s, a.iid)} face up`);
      break;
    }
    case 'counter': {
      const c = bfCard(a.iid);
      const kind = String(a.kind || 'counter').slice(0, 20);
      const v = (c.bf.counters[kind] || 0) + (a.delta || 0);
      if (v === 0 && kind !== 'loyalty') delete c.bf.counters[kind];
      else c.bf.counters[kind] = v;
      break;
    }
    case 'resetSize': {
      bfCard(a.iid).bf.scale = 1;
      break;
    }
    case 'draw': {
      const n = Math.max(1, Math.min(60, a.n || 1));
      const d = drawN(s, n);
      need(d > 0, 'Your library is empty.');
      addLog(s, `Drew ${d} card${d === 1 ? '' : 's'}`);
      break;
    }
    case 'mill': {
      const n = Math.max(1, Math.min(60, a.n || 1));
      const names = [];
      for (let i = 0; i < n && s.zones.library.length; i++) {
        const iid = s.zones.library[0];
        names.push(nameOf(s, iid));
        moveCard(s, iid, 'graveyard');
      }
      need(names.length, 'Your library is empty.');
      addLog(s, `Milled ${names.length}: ${names.join(', ')}`);
      break;
    }
    case 'exileTop': {
      const n = Math.max(1, Math.min(60, a.n || 1));
      const names = [];
      for (let i = 0; i < n && s.zones.library.length; i++) {
        const iid = s.zones.library[0];
        names.push(nameOf(s, iid));
        moveCard(s, iid, 'exile');
      }
      need(names.length, 'Your library is empty.');
      addLog(s, `Exiled top ${names.length}: ${names.join(', ')}`);
      break;
    }
    case 'shuffle': {
      shuffle(s.zones.library);
      addLog(s, 'Shuffled library');
      break;
    }
    case 'resolveLook': {
      // items: [{ iid, dest }] in display order. dest: top|bottom|hand|battlefield|graveyard|exile|command
      const items = (a.items || []).filter((it) => s.cards[it.iid]?.zone === 'library');
      need(items.length, 'Those cards are no longer on top of your library.');
      for (const it of items) removeFromZone(s, it.iid);
      const tops = items.filter((it) => it.dest === 'top').map((it) => it.iid);
      let bottoms = items.filter((it) => it.dest === 'bottom').map((it) => it.iid);
      if (a.randomBottom) shuffle(bottoms);
      s.zones.library.unshift(...tops);
      s.zones.library.push(...bottoms);
      const summary = { top: tops.length, bottom: bottoms.length };
      for (const it of items) {
        if (it.dest === 'top' || it.dest === 'bottom') continue;
        const c = s.cards[it.iid];
        c.zone = 'library'; // moveCard expects it to be in a zone list; re-add then move
        s.zones.library.push(it.iid);
        moveCard(s, it.iid, it.dest, {});
        summary[it.dest] = (summary[it.dest] || 0) + 1;
      }
      const parts = Object.entries(summary).filter(([, v]) => v).map(([k, v]) => `${v} → ${k}`);
      addLog(s, `${a.label || 'Looked at'} ${items.length}: ${parts.join(', ')}`);
      break;
    }
    case 'life': {
      if (a.value != null) s.life = Math.round(+a.value);
      else s.life += Math.round(a.delta || 0);
      undoable = false;
      break;
    }
    case 'poison': {
      s.poison = Math.max(0, s.poison + Math.round(a.delta || 0));
      undoable = false;
      break;
    }
    case 'cardScale': {
      s.cardScale = Math.min(3, Math.max(0.4, +a.value || 1));
      undoable = false;
      break;
    }
    case 'createToken': {
      const def = s.defs[a.sid];
      need(def, 'Unknown token.');
      const count = Math.max(1, Math.min(20, a.count || 1));
      const iids = [];
      for (let i = 0; i < count; i++) {
        const iid = iidGen();
        s.cards[iid] = { iid, sid: def.sid, zone: 'command', isToken: true, isCommander: false, casts: 0, bf: null };
        s.zones.command.push(iid); // temporary, moveCard relocates it
        const pos = a.x != null ? { x: a.x + i * 0.02, y: a.y + i * 0.02 } : {};
        moveCard(s, iid, 'battlefield', pos);
        if (s.cards[iid]) s.cards[iid].bf.tapped = !!a.tapped;
        iids.push(iid);
      }
      addLog(s, `Created ${count} ${def.name} token${count === 1 ? '' : 's'}`);
      break;
    }
    case 'clone': {
      const src = bfCard(a.iid);
      const iid = iidGen();
      s.cards[iid] = { iid, sid: src.sid, zone: 'command', isToken: true, isCommander: false, casts: 0, bf: null };
      s.zones.command.push(iid);
      moveCard(s, iid, 'battlefield', { x: src.bf.x + 0.03, y: src.bf.y + 0.03 });
      s.cards[iid].bf.scale = src.bf.scale;
      addLog(s, `Created a token copy of ${nameOf(s, a.iid)}`);
      break;
    }
    case 'setCommander': {
      const c = card(a.iid);
      c.isCommander = a.value != null ? !!a.value : !c.isCommander;
      if (c.isCommander && c.zone !== 'command') moveCard(s, a.iid, 'command');
      addLog(s, `${nameOf(s, a.iid)} ${c.isCommander ? 'is now a commander' : 'is no longer a commander'}`);
      break;
    }
    case 'mulligan': {
      for (const iid of [...s.zones.hand]) moveCard(s, iid, 'library', { index: 'bottom' });
      shuffle(s.zones.library);
      drawN(s, 7);
      s.mulligans += 1;
      addLog(s, `Mulligan #${s.mulligans} — drew 7. Put ${s.mulligans} on the bottom.`);
      break;
    }
    case 'nextTurn': {
      for (const iid of s.zones.battlefield) {
        const b = s.cards[iid].bf;
        if (b) b.tapped = false;
      }
      s.turn += 1;
      const d = drawN(s, 1);
      addLog(s, `Turn ${s.turn}: untapped${d ? ', drew a card' : ' (library empty!)'}`);
      break;
    }
    case 'newGame': {
      need(s.deckList.length, 'Load a deck first.');
      dealNewGame(s);
      break;
    }
    case 'reveal': {
      const iids = (a.iids || [a.iid]).filter((id) => s.cards[id]);
      need(iids.length, 'Nothing to reveal.');
      events.push({ type: 'reveal', iids, sids: iids.map((id) => s.cards[id].sid) });
      addLog(s, `Revealed ${iids.map((id) => s.defs[s.cards[id].sid]?.name).join(', ')}`);
      undoable = false;
      break;
    }
    case 'revealTop': {
      const n = Math.max(1, Math.min(20, a.n || 1));
      const iids = s.zones.library.slice(0, n);
      need(iids.length, 'Your library is empty.');
      events.push({ type: 'reveal', iids, sids: iids.map((id) => s.cards[id].sid) });
      addLog(s, `Revealed top ${iids.length}: ${iids.map((id) => s.defs[s.cards[id].sid]?.name).join(', ')}`);
      undoable = false;
      break;
    }
    default:
      throw new ActionError(`Unknown action: ${a.type}`);
  }
  s.rev += 1;
  return { undoable, events };
}

/** Make a custom token definition (no image) from a name and stats. */
export function customTokenDef({ name, pt, color, text }) {
  const nm = String(name || 'Token').slice(0, 40);
  const [p, t] = String(pt || '').split('/').map((x) => x?.trim());
  const colorMap = { W: 'W', U: 'U', B: 'B', R: 'R', G: 'G' };
  const colors = String(color || '').toUpperCase().split('').filter((c) => colorMap[c]);
  return {
    sid: 'custom:' + randomUUID().slice(0, 8),
    name: nm,
    frontName: nm,
    typeLine: p != null && t != null && p !== '' ? 'Token Creature' : 'Token',
    manaCost: '',
    cmc: 0,
    colors,
    oracle: String(text || '').slice(0, 300),
    power: p || null,
    toughness: t || null,
    loyalty: null,
    defense: null,
    layout: 'text',
    isToken: true,
    image: null,
    imageLarge: null,
    faces: null,
    tokenIds: [],
  };
}
