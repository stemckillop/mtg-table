// Peer-to-peer link between the tablet (host) and the phone (controller), over WebRTC.
// PeerJS's free public broker is only used to introduce the two devices; after that,
// game data flows directly between them. Card images still load from Scryfall.

import { Engine, ActionError } from './core/engine.js';
import { toast } from './common.js';

const PEER_PREFIX = 'mtgtable-p2p-';
const hostIdFor = (room) => PEER_PREFIX + room;
const HEARTBEAT_MS = 4000;
const STALE_MS = 15000;

function requirePeer() {
  if (!window.Peer) throw new Error('PeerJS failed to load.');
  return window.Peer;
}

class Emitter {
  constructor() { this.handlers = {}; }
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); return this; }
  off(ev, fn) { this.handlers[ev] = (this.handlers[ev] || []).filter((f) => f !== fn); return this; }
  emit(ev, ...args) {
    // One broken listener (e.g. a closed solitaire panel) must not stop the others.
    for (const fn of [...(this.handlers[ev] || [])]) {
      try { fn(...args); } catch (e) { console.error(e); }
    }
  }
}

/** What the phone is busy with, as shown on the board ("Searching the library…"). */
const ACTIVITY_KINDS = ['search', 'scry', 'surveil', 'look', 'token'];
function cleanActivity(a) {
  if (!a || typeof a !== 'object' || !ACTIVITY_KINDS.includes(a.kind)) return null;
  const n = Number.isFinite(a.n) ? Math.max(0, Math.min(99, Math.round(a.n))) : null;
  return { kind: a.kind, n };
}

/** Shared helpers both screens use to read the game. */
class TableBase extends Emitter {
  card(iid) { return this.state?.cards[iid]; }
  def(iidOrCard) {
    const c = typeof iidOrCard === 'string' ? this.card(iidOrCard) : iidOrCard;
    return c ? this.defs[c.sid] : null;
  }
  zone(name) { return this.state?.zones[name] || []; }
}

/* ------------------------------------------------------------------ */
/* Tablet: runs the game and accepts the phone's connection            */
/* ------------------------------------------------------------------ */

export class HostTable extends TableBase {
  constructor(room) {
    super();
    this.room = room;
    this.role = 'board';
    this.peers = new Set();
    this.connected = false; // true while reachable through the broker
    this.activity = null;   // what the phone is doing right now, if anything
    this.view = { aspect: 1.6 }; // the board's shape, so the phone can draw a map of it
    this.ended = false;
    this.engine = new Engine(room, {
      onChange: () => this.#publish(),
      onEvent: (ev) => {
        this.emit('event', ev);
        this.#broadcast({ type: 'event', event: ev });
      },
    });
    this.#startPeer();
    this.heartbeatTimer = setInterval(() => this.#heartbeat(), HEARTBEAT_MS);
    queueMicrotask(() => this.#publish());
  }

  get state() { return this.engine.state; }
  get defs() { return this.engine.state.defs; }
  get canUndo() { return this.engine.canUndo; }
  get presence() { return { board: 1, hand: this.peers.size }; }

  /** Run an action; resolves when applied, rejects with a readable error. */
  run(action) {
    return this.engine.dispatch(action).catch((e) => { throw new Error(this.#errText(e)); });
  }

  send(action) {
    this.run(action).catch((e) => this.emit('error', e.message));
    return true;
  }

  loadDeck(source, life) { return this.engine.loadDeck(source, life); }

  /** The board's width / height, for the phone's private map of the table. */
  setView(view) {
    if (Math.abs((view.aspect || 0) - this.view.aspect) < 0.01) return;
    this.view = { aspect: view.aspect };
    this.#broadcast({ type: 'view', view: this.view });
  }

  /** End the game: tell the phone, delete the saved game and go offline. */
  async endGame() {
    if (this.ended) return;
    this.ended = true;
    this.engine.end();
    this.#broadcast({ type: 'ended' });
    clearInterval(this.heartbeatTimer);
    await new Promise((r) => setTimeout(r, 400)); // let the message reach the phone
    this.peer?.destroy();
  }

  #errText(e) { return e instanceof ActionError ? e.message : 'Action failed: ' + e.message; }

  #startPeer() {
    const Peer = requirePeer();
    this.peer?.destroy();
    const peer = new Peer(hostIdFor(this.room), { debug: 1 });
    this.peer = peer;
    peer.on('open', () => {
      this.connected = true;
      this.emit('connection', true);
    });
    peer.on('connection', (conn) => this.#accept(conn));
    peer.on('disconnected', () => {
      // Lost the broker. Existing phone links keep working; new ones need it back.
      this.connected = false;
      this.emit('connection', false);
      setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 2000);
    });
    peer.on('error', (err) => {
      if (err.type === 'unavailable-id') {
        // Usually our own previous session still holding the id for a few seconds.
        if (!this.warnedDup) toast('Waiting for this room to free up (is it open on another tablet?)…', 'warn', 5000);
        this.warnedDup = true;
        setTimeout(() => this.#startPeer(), 4000);
      } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
        this.connected = false;
        this.emit('connection', false);
        setTimeout(() => { if (peer.destroyed) this.#startPeer(); else if (peer.disconnected) peer.reconnect(); }, 4000);
      } else {
        console.warn('Peer error', err.type, err);
      }
    });
  }

  #accept(conn) {
    conn.on('open', () => {
      conn.defsRev = -1;
      conn.lastSeen = Date.now();
      this.peers.add(conn);
      this.#sendState(conn);
      this.#presenceChanged();
    });
    conn.on('data', (msg) => {
      conn.lastSeen = Date.now();
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ping') { conn.send({ type: 'pong' }); return; }
      if (msg.type === 'activity') { conn.activity = cleanActivity(msg.activity); this.#activityChanged(); return; }
      if (msg.type === 'action' && msg.action?.type) {
        this.engine.dispatch(msg.action).catch((e) => {
          conn.send({ type: 'error', message: this.#errText(e) });
          this.#sendState(conn);
        });
      }
    });
    const drop = () => {
      conn.activity = null;
      if (this.peers.delete(conn)) this.#presenceChanged();
      this.#activityChanged();
    };
    conn.on('close', drop);
    conn.on('error', drop);
  }

  #heartbeat() {
    const now = Date.now();
    for (const conn of this.peers) {
      if (now - conn.lastSeen > STALE_MS) {
        this.peers.delete(conn);
        conn.activity = null;
        conn.close();
        this.#presenceChanged();
        this.#activityChanged();
      }
    }
  }

  #activityChanged() {
    const a = [...this.peers].map((c) => c.activity).find(Boolean) || null;
    if (JSON.stringify(a) === JSON.stringify(this.activity)) return;
    this.activity = a;
    this.emit('activity', a);
  }

  #presenceChanged() {
    this.emit('presence', this.presence);
    this.#broadcast({ type: 'presence', presence: this.presence });
  }

  #sendState(conn) {
    if (!conn.open) return;
    const { defs, ...rest } = this.state;
    const msg = { type: 'state', state: rest, presence: this.presence, canUndo: this.canUndo, view: this.view };
    if (conn.defsRev !== this.state.defsRev) {
      msg.defs = defs;
      conn.defsRev = this.state.defsRev;
    }
    conn.send(msg);
  }

  #broadcast(msg) { for (const conn of this.peers) if (conn.open) conn.send(msg); }

  #publish() {
    this.emit('state', this.state);
    for (const conn of this.peers) this.#sendState(conn);
  }
}

/* ------------------------------------------------------------------ */
/* Phone: connects straight to the tablet                              */
/* ------------------------------------------------------------------ */

export class PeerClientTable extends TableBase {
  constructor(room) {
    super();
    this.room = room;
    this.role = 'hand';
    this.state = null;
    this.defs = {};
    this.presence = { board: 0, hand: 0 };
    this.canUndo = false;
    this.connected = false;
    this.lastSeen = 0;
    this.view = { aspect: 1.6 };
    this.ended = false;
    this.currentActivity = null;
    this.#start();
    this.heartbeatTimer = setInterval(() => this.#heartbeat(), HEARTBEAT_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !this.connected && !this.ended) this.#redial(0);
    });
  }

  /** Tell the board what we're busy with (null when done). */
  activity(a) {
    this.currentActivity = a || null;
    if (this.conn?.open) this.conn.send({ type: 'activity', activity: this.currentActivity });
  }

  send(action) {
    if (this.ended) { toast('This game has ended.', 'warn'); return false; }
    if (!this.conn?.open) {
      toast('Not connected to the tablet — reconnecting…', 'warn');
      this.#redial(0);
      return false;
    }
    this.conn.send({ type: 'action', action });
    return true;
  }

  #start() {
    const Peer = requirePeer();
    this.peer?.destroy();
    const peer = new Peer({ debug: 1 });
    this.peer = peer;
    peer.on('open', () => this.#dial());
    peer.on('disconnected', () => setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 2000));
    peer.on('error', (err) => {
      if (err.type === 'peer-unavailable') {
        // The tablet isn't online (yet). Keep trying quietly.
        this.#setTablet(false);
        this.#redial(3000);
      } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
        this.#redial(4000, true);
      } else {
        console.warn('Peer error', err.type, err);
        this.#redial(4000);
      }
    });
  }

  #dial() {
    if (!this.peer || this.peer.destroyed || this.peer.disconnected) { this.#start(); return; }
    this.conn?.close();
    const conn = this.peer.connect(hostIdFor(this.room), { reliable: true });
    this.conn = conn;
    conn.on('open', () => {
      if (this.conn !== conn) return;
      this.connected = true;
      this.lastSeen = Date.now();
      if (this.currentActivity) conn.send({ type: 'activity', activity: this.currentActivity });
      this.emit('connection', true);
    });
    conn.on('data', (msg) => {
      if (this.conn !== conn || !msg) return;
      this.lastSeen = Date.now();
      if (msg.type === 'state') {
        if (msg.defs) this.defs = msg.defs;
        this.state = msg.state;
        this.presence = msg.presence || this.presence;
        this.canUndo = !!msg.canUndo;
        if (msg.view) this.view = msg.view;
        this.emit('state', this.state);
      } else if (msg.type === 'view') {
        this.view = msg.view;
        this.emit('view', this.view);
      } else if (msg.type === 'ended') {
        this.#stop();
        this.emit('ended');
      } else if (msg.type === 'presence') {
        this.presence = msg.presence;
        this.emit('presence', this.presence);
      } else if (msg.type === 'event') {
        this.emit('event', msg.event);
      } else if (msg.type === 'error') {
        this.emit('error', msg.message);
      }
    });
    const lost = () => {
      if (this.conn !== conn) return;
      this.conn = null;
      if (this.connected) { this.connected = false; this.emit('connection', false); }
      this.#setTablet(false);
      this.#redial(1500);
    };
    conn.on('close', lost);
    conn.on('error', lost);
  }

  #setTablet(on) {
    if ((this.presence.board > 0) === on) return;
    this.presence = { ...this.presence, board: on ? 1 : 0 };
    this.emit('presence', this.presence);
  }

  #redial(ms, fresh = false) {
    clearTimeout(this.redialTimer);
    if (this.ended) return;
    this.redialTimer = setTimeout(() => { if (fresh) this.#start(); else this.#dial(); }, ms);
  }

  /** The tablet ended the game: stop reconnecting for good. */
  #stop() {
    this.ended = true;
    this.connected = false;
    clearTimeout(this.redialTimer);
    clearInterval(this.heartbeatTimer);
    const conn = this.conn;
    this.conn = null;
    conn?.close();
    this.peer?.destroy();
  }

  #heartbeat() {
    if (!this.conn?.open) return;
    this.conn.send({ type: 'ping' });
    if (Date.now() - this.lastSeen > STALE_MS) this.conn.close(); // triggers a redial
  }
}

/* ------------------------------------------------------------------ */
/* Solitaire: the controller runs on the tablet itself                 */
/* ------------------------------------------------------------------ */

/**
 * Same-device stand-in for PeerClientTable. The hand controller is loaded in a panel on
 * the board page and talks to the board's HostTable directly, with no network at all.
 */
export class LocalTable extends TableBase {
  constructor(host) {
    super();
    this.host = host;
    this.room = host.room;
    this.role = 'hand';
    this.local = true;
    this.connected = true;
    this.ended = false;
    this.subs = [];
    this.#listen('state', () => this.emit('state', this.state));
    addEventListener('pagehide', () => this.dispose());
  }

  get state() { return this.host.state; }
  get defs() { return this.host.defs; }
  get canUndo() { return this.host.canUndo; }
  get presence() { return { board: 1, hand: 1 }; }
  get view() { return this.host.view; }

  send(action) {
    this.host.run(action).catch((e) => this.emit('error', e.message));
    return true;
  }

  activity() {} // nobody else to tell: the board is right here

  #listen(ev, fn) { this.host.on(ev, fn); this.subs.push([ev, fn]); }

  dispose() {
    for (const [ev, fn] of this.subs) this.host.off(ev, fn);
    this.subs = [];
  }
}
