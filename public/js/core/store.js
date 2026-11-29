// Saved tables live in this browser's storage: one key per room, plus a small index
// (last played time and deck name) used for the "recent tables" list and for pruning.

const PREFIX = 'mtgtable.room.';
const INDEX_KEY = 'mtgtable.index';
const LAST_KEY = 'mtgtable.room';
/** How many saved tables one device keeps. Older ones are deleted so storage never fills up. */
export const KEEP_TABLES = 6;

export const tableKey = (room) => PREFIX + room;

function readIndex() {
  try { return JSON.parse(localStorage.getItem(INDEX_KEY) || '{}') || {}; } catch { return {}; }
}
function writeIndex(ix) {
  try { localStorage.setItem(INDEX_KEY, JSON.stringify(ix)); } catch {}
}

/** Record that a table with a deck was just played. */
export function noteTable(room, deckName) {
  const ix = readIndex();
  ix[room] = { t: Date.now(), deckName: deckName || null };
  writeIndex(ix);
}

/** Every saved table on this device, most recently played first. */
export function savedTables() {
  const ix = readIndex();
  const rooms = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) rooms.push(k.slice(PREFIX.length));
    }
  } catch {}
  return rooms.map((room) => {
    if (ix[room]) return { room, t: ix[room].t || 0, deckName: ix[room].deckName || null, hasDeck: !!ix[room].deckName };
    // Saved before the index existed: read the deck name from the game itself.
    let deckName = null;
    let hasDeck = false;
    try {
      const s = JSON.parse(localStorage.getItem(tableKey(room)) || 'null');
      deckName = s?.deckName || null;
      hasDeck = !!s?.deckList?.length;
    } catch {}
    return { room, t: 0, deckName, hasDeck };
  }).sort((a, b) => b.t - a.t);
}

/** Delete a table's saved game and drop it from the recent list. */
export function forgetTable(room) {
  try { localStorage.removeItem(tableKey(room)); } catch {}
  const ix = readIndex();
  delete ix[room];
  writeIndex(ix);
  try { if (localStorage.getItem(LAST_KEY) === room) localStorage.removeItem(LAST_KEY); } catch {}
}

/** Keep the open table plus the most recent others; delete the rest. */
export function pruneTables(keepRoom) {
  savedTables()
    .filter((t) => t.room !== keepRoom)
    .slice(KEEP_TABLES - 1)
    .forEach((t) => forgetTable(t.room));
}
