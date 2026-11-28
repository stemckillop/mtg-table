// Deck import: Moxfield URLs or pasted deck lists, resolved to full card data via Scryfall.

const UA = 'MTGTable/1.0 (personal tabletop)';
// Browsers set their own User-Agent; only Node sends ours.
const IN_BROWSER = typeof window !== 'undefined';
const baseHeaders = () => (IN_BROWSER ? { Accept: 'application/json' } : { 'User-Agent': UA, Accept: 'application/json' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// In-memory card cache shared by every room: scryfall id -> card def.
export const cardCache = new Map();

/* ------------------------------------------------------------------ */
/* Scryfall                                                            */
/* ------------------------------------------------------------------ */

let lastScryfall = 0;
async function scryfall(url, init = {}) {
  // Scryfall asks for 50-100ms between requests.
  const wait = lastScryfall + 110 - Date.now();
  if (wait > 0) await sleep(wait);
  lastScryfall = Date.now();
  const res = await fetch(url, {
    ...init,
    headers: { ...baseHeaders(), ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok && res.status !== 404) {
    throw new Error(`Scryfall ${res.status}: ${body?.details || res.statusText}`);
  }
  return { status: res.status, body };
}

function imgs(uris) {
  if (!uris) return {};
  return { image: uris.normal || uris.large || uris.small, imageLarge: uris.large || uris.png || uris.normal };
}

/** Convert a Scryfall card object to the compact definition the table uses. */
export function toDef(sc) {
  const faces = Array.isArray(sc.card_faces) ? sc.card_faces : [];
  const facesHaveImages = faces.length > 1 && faces.every((f) => f.image_uris);
  const front = facesHaveImages ? faces[0] : sc;
  const def = {
    sid: sc.id,
    name: sc.name,
    frontName: faces[0]?.name || sc.name,
    typeLine: sc.type_line || faces.map((f) => f.type_line).join(' // ') || '',
    manaCost: sc.mana_cost ?? faces[0]?.mana_cost ?? '',
    cmc: sc.cmc ?? 0,
    colors: sc.colors || faces[0]?.colors || [],
    oracle: sc.oracle_text ?? faces.map((f) => f.oracle_text).join('\n//\n'),
    power: front.power ?? null,
    toughness: front.toughness ?? null,
    loyalty: front.loyalty ?? null,
    defense: front.defense ?? null,
    layout: sc.layout,
    isToken: sc.layout === 'token' || sc.layout === 'double_faced_token' || sc.layout === 'emblem' ||
      /\bToken\b/.test(sc.type_line || ''),
    ...imgs(facesHaveImages ? faces[0].image_uris : sc.image_uris),
    faces: facesHaveImages
      ? faces.map((f) => ({
          name: f.name,
          typeLine: f.type_line || '',
          manaCost: f.mana_cost || '',
          oracle: f.oracle_text || '',
          power: f.power ?? null,
          toughness: f.toughness ?? null,
          loyalty: f.loyalty ?? null,
          ...imgs(f.image_uris),
        }))
      : null,
    tokenIds: (sc.all_parts || [])
      .filter((p) => p.component === 'token' && p.id !== sc.id)
      .map((p) => p.id),
  };
  return def;
}

/** Placeholder for a card Scryfall could not find, so the deck still loads. */
export function textDef(name, extra = {}) {
  return {
    sid: 'text:' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    name,
    frontName: name,
    typeLine: extra.typeLine || '',
    manaCost: '',
    cmc: 0,
    colors: extra.colors || [],
    oracle: extra.oracle || '',
    power: extra.power ?? null,
    toughness: extra.toughness ?? null,
    loyalty: null,
    defense: null,
    layout: 'text',
    isToken: !!extra.isToken,
    image: null,
    imageLarge: null,
    faces: null,
    tokenIds: [],
  };
}

/**
 * Resolve identifiers via Scryfall's /cards/collection (75 per request).
 * Each identifier: { id } | { name } | { name, set } | { set, collector_number }.
 * Returns an array of defs (or null) aligned with the input.
 */
export async function resolveIdentifiers(identifiers) {
  const out = new Array(identifiers.length).fill(null);
  const pending = [];
  identifiers.forEach((idf, i) => {
    if (idf.id && cardCache.has(idf.id)) out[i] = cardCache.get(idf.id);
    else pending.push(i);
  });

  const keyOf = (idf) =>
    idf.id ? 'id:' + idf.id
      : idf.collector_number ? `sc:${idf.set}:${idf.collector_number}`.toLowerCase()
      : 'n:' + (idf.name || '').toLowerCase();

  // De-duplicate so each distinct identifier is requested once.
  const unique = new Map();
  for (const i of pending) {
    const k = keyOf(identifiers[i]);
    if (!unique.has(k)) unique.set(k, identifiers[i]);
  }
  const keys = [...unique.keys()];
  const resolved = new Map();

  for (let start = 0; start < keys.length; start += 75) {
    const batchKeys = keys.slice(start, start + 75);
    const { body } = await scryfall('https://api.scryfall.com/cards/collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifiers: batchKeys.map((k) => unique.get(k)) }),
    });
    // Match results back by content rather than relying on order.
    const byKey = new Map();
    for (const sc of body?.data || []) {
      const def = toDef(sc);
      cardCache.set(def.sid, def);
      byKey.set('id:' + sc.id, def);
      if (sc.set && sc.collector_number) byKey.set(`sc:${sc.set}:${sc.collector_number}`.toLowerCase(), def);
      const names = [sc.name, ...(sc.card_faces || []).map((f) => f.name)];
      for (const n of names) if (n && !byKey.has('n:' + n.toLowerCase())) byKey.set('n:' + n.toLowerCase(), def);
    }
    for (const k of batchKeys) if (byKey.has(k)) resolved.set(k, byKey.get(k));
  }
  for (const i of pending) {
    const def = resolved.get(keyOf(identifiers[i]));
    if (def) out[i] = def;
  }
  return out;
}

export async function fetchCardById(id) {
  if (cardCache.has(id)) return cardCache.get(id);
  const { status, body } = await scryfall(`https://api.scryfall.com/cards/${encodeURIComponent(id)}`);
  if (status !== 200 || !body) throw new Error('Card not found');
  const def = toDef(body);
  cardCache.set(def.sid, def);
  return def;
}

export async function searchTokens(q) {
  const query = `t:token ${q}`.trim();
  const url = `https://api.scryfall.com/cards/search?unique=art&order=name&q=${encodeURIComponent(query)}`;
  const { status, body } = await scryfall(url);
  if (status !== 200 || !body?.data) return [];
  // Exact name matches first ("Treasure" before "Dinosaur // Treasure"), then prefix matches.
  const ql = q.toLowerCase().trim();
  const rank = (sc) => {
    const n = sc.name.toLowerCase();
    return n === ql ? 0 : n.startsWith(ql) ? 1 : n.includes(ql) ? 2 : 3;
  };
  const sorted = body.data.map((sc, i) => ({ sc, i })).sort((a, b) => rank(a.sc) - rank(b.sc) || a.i - b.i);
  return sorted.slice(0, 40).map(({ sc }) => {
    const def = toDef(sc);
    cardCache.set(def.sid, def);
    return def;
  });
}

/* ------------------------------------------------------------------ */
/* Moxfield                                                            */
/* ------------------------------------------------------------------ */

export function extractMoxfieldId(input) {
  const s = (input || '').trim();
  const m = s.match(/moxfield\.com\/decks\/([A-Za-z0-9_-]+)/i);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{10,40}$/.test(s) && !/\s/.test(s)) return s;
  return null;
}

export class MoxfieldError extends Error {}

async function fetchMoxfield(id) {
  let reason = '';
  try {
    const res = await fetch(`https://api2.moxfield.com/v3/decks/all/${id}`, {
      headers: baseHeaders(),
    });
    if (res.ok) return await res.json();
    reason = res.status === 404 ? 'deck not found or not public'
      : res.status === 403 ? 'Moxfield declined the request from this server'
      : `HTTP ${res.status}`;
  } catch (e) {
    reason = IN_BROWSER ? 'Moxfield does not let web pages read decks directly' : e.message;
  }
  throw new MoxfieldError(
    `Couldn't load that link from Moxfield (${reason}). Paste the deck list instead: ` +
      `on the Moxfield deck page choose More → Export → Copy Plain Text, then paste it here.`
  );
}

function moxEntries(board, boardName) {
  if (!board) return [];
  // v3: { count, cards: { key: { quantity, card } } }   v2: { "Name": { quantity, card } }
  const cards = board.cards && typeof board.cards === 'object' && !Array.isArray(board.cards) && board.count !== undefined
    ? board.cards
    : board;
  return Object.values(cards)
    .filter((e) => e && e.card)
    .map((e) => ({
      qty: e.quantity || 1,
      name: e.card.name,
      sid: e.card.scryfall_id || null,
      set: e.card.set || null,
      cn: e.card.cn || null,
      board: boardName,
    }));
}

/* ------------------------------------------------------------------ */
/* Plain-text deck lists                                               */
/* ------------------------------------------------------------------ */

const HEADER_RE =
  /^\s*(?:\/\/\s*)?(commanders?|command zone|deck|main\s*deck|main\s*board|mainboard|main|sideboard|side\s*board|maybeboard|maybe|considering|companions?|tokens?|about)\s*:?\s*(?:\(\d+\))?\s*$/i;

function sectionFor(word) {
  const w = word.toLowerCase().replace(/\s+/g, '');
  if (w.startsWith('command')) return 'commander';
  if (w.startsWith('companion')) return 'companion';
  if (w === 'sideboard') return 'sideboard';
  if (w.startsWith('maybe') || w === 'considering') return 'maybe';
  if (w.startsWith('token')) return 'tokens';
  if (w === 'about') return 'about';
  return 'main';
}

export function parseDeckText(text) {
  const entries = [];
  let section = 'main';
  let sawHeader = false;
  let block = 0;
  let prevBlank = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      if (!prevBlank) block++;
      prevBlank = true;
      continue;
    }
    prevBlank = false;
    const h = line.match(HEADER_RE);
    if (h) {
      section = sectionFor(h[1]);
      sawHeader = true;
      continue;
    }
    if (section === 'about' || /^name\s/i.test(line)) continue;
    if (/^(\/\/|#)/.test(line)) continue;

    let m = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    let qty = 1;
    let rest = line;
    if (m) {
      qty = parseInt(m[1], 10);
      rest = m[2];
    }
    let isCmdr = false;
    if (/\*CMDR\*/i.test(rest) || /\[commander[^\]]*\]/i.test(rest)) isCmdr = true;
    // Strip foil/etched markers, Archidekt categories, tags.
    rest = rest
      .replace(/\*[A-Z]+\*/gi, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/\^[^^]*\^/g, '')
      .replace(/\s#\S+/g, '')
      .trim();
    let set = null;
    let cn = null;
    const sm = rest.match(/^(.*?)\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([A-Za-z0-9★\-]+))?\s*$/);
    if (sm) {
      rest = sm[1].trim();
      set = sm[2].toLowerCase();
      cn = sm[3] || null;
    }
    if (!rest) continue;
    entries.push({ qty, name: rest, sid: null, set, cn, board: isCmdr ? 'commander' : section, block });
  }

  // No explicit commander section: a final small block (MTGO style puts the
  // commander after a blank line / in the sideboard) holds commander candidates.
  const hasCommander = entries.some((e) => e.board === 'commander');
  if (!hasCommander && entries.length) {
    const lastBlock = Math.max(...entries.map((e) => e.block));
    const firstBlock = Math.min(...entries.map((e) => e.block));
    const tail = entries.filter((e) => e.block === lastBlock);
    const sb = entries.filter((e) => e.board === 'sideboard');
    let cands = [];
    if (sb.length && sb.length <= 2) cands = sb;
    else if (lastBlock !== firstBlock && tail.length <= 2 && tail.every((e) => e.qty === 1)) cands = tail;
    for (const c of cands) c.maybeCommander = true;
  }
  return { entries, sawHeader };
}

function isLegendaryCommanderish(def) {
  if (!def) return false;
  const t = def.typeLine || '';
  return (/Legendary/.test(t) && /(Creature|Planeswalker)/.test(t)) || /can be your commander/i.test(def.oracle || '');
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * Load a deck from a Moxfield link/id or a pasted list.
 * Returns { name, format, entries: [{ def, qty, board }], defs: { sid: def }, tokenDefs: [def], warnings }
 */
export async function loadDeck(source) {
  const src = (source || '').trim();
  if (!src) throw new Error('Paste a Moxfield deck link or a deck list.');

  const moxId = extractMoxfieldId(src);
  if (moxId && src.split(/\s+/).length === 1) {
    return deckFromMoxfieldJson(await fetchMoxfield(moxId));
  }
  const raw = parseDeckText(src).entries.filter((e) => e.board !== 'maybe' && e.board !== 'tokens');
  if (!raw.length) throw new Error('No cards found in that list.');
  return resolveDeck(raw, firstLineName(src), null);
}

function firstLineName(src) {
  const m = src.match(/^\s*(?:name|deck name)\s*[:\s]\s*(.+)$/im);
  return m ? m[1].trim().slice(0, 60) : 'Pasted deck';
}

/** Build a deck from a Moxfield API deck object (v3 `boards` or v2 top-level boards). */
export function deckFromMoxfieldJson(d) {
  const boards = d.boards || d;
  const raw = [
    ...moxEntries(boards.commanders, 'commander'),
    ...moxEntries(boards.companions, 'companion'),
    ...moxEntries(boards.mainboard, 'main'),
  ];
  if (!raw.length) throw new Error('That Moxfield deck has no cards.');
  return resolveDeck(raw, d.name || 'Moxfield deck', d.format || null);
}

async function resolveDeck(raw, name, format) {
  const identifiers = raw.map((e) =>
    e.sid ? { id: e.sid }
      : e.set && e.cn ? { set: e.set, collector_number: e.cn }
      : { name: e.name }
  );
  const defs = await resolveIdentifiers(identifiers);

  // A wrong set/collector number can resolve to a different card: trust the name.
  const norm = (s) => (s || '').split('//')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
  defs.forEach((d, i) => {
    if (d && !raw[i].sid && norm(d.name) !== norm(raw[i].name) && norm(d.frontName) !== norm(raw[i].name)) defs[i] = null;
  });

  // Second pass for anything missed: plain name, then front face name.
  const retry = [];
  defs.forEach((d, i) => { if (!d) retry.push(i); });
  if (retry.length) {
    const byName = await resolveIdentifiers(retry.map((i) => ({ name: raw[i].name })));
    byName.forEach((d, k) => { defs[retry[k]] = d; });
    const retry2 = retry.filter((i) => !defs[i] && raw[i].name.includes('//'));
    if (retry2.length) {
      const byFront = await resolveIdentifiers(retry2.map((i) => ({ name: raw[i].name.split('//')[0].trim() })));
      byFront.forEach((d, k) => { defs[retry2[k]] = d; });
    }
  }

  const warnings = [];
  const entries = [];
  raw.forEach((e, i) => {
    let def = defs[i];
    if (!def) {
      warnings.push(`Not found on Scryfall: ${e.name}`);
      def = textDef(e.name);
    }
    let board = e.board;
    if (e.maybeCommander) board = isLegendaryCommanderish(def) ? 'commander' : (board === 'sideboard' ? 'sideboard' : 'main');
    if (board === 'sideboard') return; // sideboards stay out of the game
    entries.push({ def, qty: e.qty, board });
  });

  const hasCommander = entries.some((e) => e.board === 'commander');
  if (!format) format = hasCommander ? 'commander' : 'constructed';

  const defMap = {};
  for (const e of entries) defMap[e.def.sid] = e.def;

  // Related tokens (Treasure, Soldier, emblems...) for one-tap token creation.
  const tokenIds = [...new Set(entries.flatMap((e) => e.def.tokenIds || []))].slice(0, 75);
  let tokenDefs = [];
  if (tokenIds.length) {
    try {
      tokenDefs = (await resolveIdentifiers(tokenIds.map((id) => ({ id })))).filter(Boolean);
      // Unique by name so we don't list five identical Treasure printings.
      const seen = new Set();
      tokenDefs = tokenDefs.filter((t) => {
        const k = `${t.name}|${t.power}|${t.toughness}|${t.colors.join('')}|${t.oracle}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    } catch (e) {
      warnings.push('Could not load related tokens: ' + e.message);
    }
  }

  return { name, format, entries, defs: defMap, tokenDefs, warnings };
}
