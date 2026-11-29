// The game "server", running inside the tablet's browser. Holds the authoritative state,
// undo history and persistence; the phone talks to it over a peer-to-peer connection.

import { emptyState, newGameFromDeck, applyAction, ActionError, customTokenDef, ZONES } from './game.js';
import { loadDeck, fetchCardById, cardCache } from './deck.js';
import { tableKey as storeKey, noteTable, forgetTable, pruneTables } from './store.js';

const HISTORY_LIMIT = 80;

const snapshot = (s) => {
  const { defs, ...rest } = s;
  return JSON.parse(JSON.stringify(rest));
};

export class Engine {
  /** onChange(): state changed. onEvent(ev): transient event (e.g. reveal). */
  constructor(room, { onChange, onEvent } = {}) {
    this.room = room;
    this.onChange = onChange || (() => {});
    this.onEvent = onEvent || (() => {});
    this.history = [];
    this.queue = Promise.resolve();
    this.state = this.#load() || emptyState(room);
    for (const d of Object.values(this.state.defs || {})) cardCache.set(d.sid, d);
    pruneTables(room);
  }

  #load() {
    try {
      const s = JSON.parse(localStorage.getItem(storeKey(this.room)) || 'null');
      const ok = s && s.cards && s.defs && Array.isArray(s.deckList) && s.zones && ZONES.every((z) => Array.isArray(s.zones[z]));
      return ok ? { ...emptyState(this.room), ...s, room: this.room } : null;
    } catch {
      return null;
    }
  }

  #saveSoon() {
    if (this.ended) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      if (this.ended) return;
      try { localStorage.setItem(storeKey(this.room), JSON.stringify(this.state)); } catch {}
      if (this.state.deckList?.length) noteTable(this.room, this.state.deckName);
    }, 600);
  }

  /** Finish the game for good: stop saving and delete it from this device. */
  end() {
    this.ended = true;
    clearTimeout(this.saveTimer);
    this.history = [];
    forgetTable(this.room);
  }

  #changed() {
    this.#saveSoon();
    this.onChange();
  }

  /** Run one action. Actions are serialised so async token lookups can't interleave. */
  dispatch(a) {
    const run = this.queue.then(() => this.#apply(a));
    this.queue = run.catch(() => {});
    return run;
  }

  async #apply(a) {
    if (this.ended) throw new ActionError('This game has ended.');
    const s = this.state;
    if (a.type === 'undo') {
      const prev = this.history.pop();
      if (!prev) throw new ActionError('Nothing to undo.');
      // Life, poison and table size are counters, not moves: keep their current values.
      this.state = {
        ...prev,
        life: s.life, poison: s.poison, cardScale: s.cardScale,
        defs: s.defs, defsRev: s.defsRev, rev: s.rev + 1,
        log: [...s.log, { t: Date.now(), msg: 'Undo' }],
      };
      this.#changed();
      return;
    }
    if (a.type === 'createToken') {
      if (a.custom) {
        const def = customTokenDef(a.custom);
        s.defs[def.sid] = def;
        s.defsRev++;
        a = { ...a, sid: def.sid };
      } else if (a.sid && !s.defs[a.sid]) {
        const def = cardCache.get(a.sid) || (await fetchCardById(a.sid));
        s.defs[def.sid] = def;
        s.defsRev++;
      }
    }
    const before = snapshot(s);
    const { undoable, events } = applyAction(s, a);
    if (undoable) {
      this.history.push(before);
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }
    this.#changed();
    for (const ev of events) this.onEvent(ev);
  }

  /** Load a deck (Moxfield link or pasted list) and deal a new game. */
  async loadDeck(source, life) {
    const deck = await loadDeck(source);
    const prevDefsRev = this.state.defsRev || 0;
    this.state = newGameFromDeck(this.room, deck, { life: life ? parseInt(life, 10) : null });
    this.state.defsRev = prevDefsRev + 1;
    this.history = [];
    this.#changed();
    return {
      deckName: deck.name,
      total: deck.entries.reduce((n, e) => n + e.qty, 0),
      commanders: deck.entries.filter((e) => e.board === 'commander').map((e) => e.def.name),
      tokens: deck.tokenDefs.length,
      warnings: deck.warnings,
    };
  }

  get canUndo() { return this.history.length > 0; }
}

export { ActionError };
