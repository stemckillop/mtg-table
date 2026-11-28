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
  emit(ev, ...args) { for (const fn of this.handlers[ev] || []) fn(...args); }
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
    this.engine = new Engine(room, {
      onChange: () => this.#publish(),
      onEvent: (ev) => {
        this.emit('event', ev);
        this.#broadcast({ type: 'event', event: ev });
      },
    });
    this.#startPeer();
    setInterval(() => this.#heartbeat(), HEARTBEAT_MS);
    queueMicrotask(() => this.#publish());
  }

  get state() { return this.engine.state; }
  get defs() { return this.engine.state.defs; }
  get canUndo() { return this.engine.canUndo; }
  get presence() { return { board: 1, hand: this.peers.size }; }

  send(action) {
    this.engine.dispatch(action).catch((e) => this.emit('error', this.#errText(e)));
    return true;
  }

  loadDeck(source, life) { return this.engine.loadDeck(source, life); }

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
      if (msg.type === 'action' && msg.action?.type) {
        this.engine.dispatch(msg.action).catch((e) => {
          conn.send({ type: 'error', message: this.#errText(e) });
          this.#sendState(conn);
        });
      }
    });
    const drop = () => {
      if (this.peers.delete(conn)) this.#presenceChanged();
    };
    conn.on('close', drop);
    conn.on('error', drop);
  }

  #heartbeat() {
    const now = Date.now();
    for (const conn of this.peers) {
      if (now - conn.lastSeen > STALE_MS) { this.peers.delete(conn); conn.close(); this.#presenceChanged(); }
    }
  }

  #presenceChanged() {
    this.emit('presence', this.presence);
    this.#broadcast({ type: 'presence', presence: this.presence });
  }

  #sendState(conn) {
    if (!conn.open) return;
    const { defs, ...rest } = this.state;
    const msg = { type: 'state', state: rest, presence: this.presence, canUndo: this.canUndo };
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
    this.#start();
    setInterval(() => this.#heartbeat(), HEARTBEAT_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !this.connected) this.#redial(0);
    });
  }

  send(action) {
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
        this.emit('state', this.state);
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
    this.redialTimer = setTimeout(() => { if (fresh) this.#start(); else this.#dial(); }, ms);
  }

  #heartbeat() {
    if (!this.conn?.open) return;
    this.conn.send({ type: 'ping' });
    if (Date.now() - this.lastSeen > STALE_MS) this.conn.close(); // triggers a redial
  }
}
