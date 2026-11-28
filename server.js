// MTG Table server: serves both screens, keeps game state per room, syncs over WebSockets.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { loadDeck, searchTokens, fetchCardById, cardCache } from './lib/deck.js';
import { emptyState, newGameFromDeck, applyAction, ActionError, customTokenDef, ZONES } from './lib/game.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC = path.join(__dirname, 'public');
const DATA = path.join(__dirname, 'data', 'rooms');
fs.mkdirSync(DATA, { recursive: true });

const HISTORY_LIMIT = 80;

/* ------------------------------------------------------------------ */
/* Rooms                                                               */
/* ------------------------------------------------------------------ */

const rooms = new Map(); // code -> { state, history, clients:Set, saveTimer }

const validRoom = (code) => typeof code === 'string' && /^[A-Z0-9]{3,12}$/.test(code);

function getRoom(code) {
  if (rooms.has(code)) return rooms.get(code);
  let state = null;
  const file = path.join(DATA, `${code}.json`);
  if (fs.existsSync(file)) {
    try {
      state = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const d of Object.values(state.defs || {})) cardCache.set(d.sid, d);
    } catch (e) {
      console.warn(`Could not read saved room ${code}:`, e.message);
    }
  }
  const room = { code, state: state || emptyState(code), history: [], clients: new Set(), saveTimer: null };
  rooms.set(code, room);
  return room;
}

function scheduleSave(room) {
  clearTimeout(room.saveTimer);
  room.saveTimer = setTimeout(() => {
    fs.writeFile(path.join(DATA, `${room.code}.json`), JSON.stringify(room.state), () => {});
  }, 800);
}

function presence(room) {
  const counts = { board: 0, hand: 0 };
  for (const ws of room.clients) if (counts[ws.role] != null) counts[ws.role]++;
  return counts;
}

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function sendState(room, ws) {
  const { defs, ...rest } = room.state;
  const msg = { type: 'state', state: rest, presence: presence(room), canUndo: room.history.length > 0 };
  if (ws.defsRev !== room.state.defsRev) {
    msg.defs = defs;
    ws.defsRev = room.state.defsRev;
  }
  send(ws, msg);
}

function broadcastState(room) {
  for (const ws of room.clients) sendState(room, ws);
  scheduleSave(room);
}

function broadcast(room, msg) {
  for (const ws of room.clients) send(ws, msg);
}

const snapshot = (s) => {
  const { defs, ...rest } = s;
  return JSON.parse(JSON.stringify(rest));
};

/** Ensure any token the action wants to create has a definition in the room. */
async function prepareAction(room, a) {
  const s = room.state;
  if (a.type !== 'createToken') return;
  if (a.custom) {
    const def = customTokenDef(a.custom);
    s.defs[def.sid] = def;
    s.defsRev++;
    a.sid = def.sid;
    return;
  }
  if (a.sid && !s.defs[a.sid]) {
    const def = cardCache.get(a.sid) || (await fetchCardById(a.sid));
    s.defs[def.sid] = def;
    s.defsRev++;
  }
}

/** A board sends back its saved copy when the server has lost the room (restart / host sleep). */
function restoreRoom(room, saved) {
  if (room.state.deckList.length) return; // the room already has a game: keep it
  const ok = saved && typeof saved === 'object' && saved.cards && saved.defs && Array.isArray(saved.deckList) &&
    saved.deckList.length && saved.zones && ZONES.every((z) => Array.isArray(saved.zones[z]));
  if (!ok) throw new ActionError('That saved game could not be restored.');
  const prev = room.state;
  room.state = {
    ...emptyState(room.code),
    ...saved,
    room: room.code,
    rev: (prev.rev || 0) + 1,
    defsRev: (prev.defsRev || 0) + 1,
  };
  room.history = [];
  console.log(`[${room.code}] restored "${room.state.deckName}" from a board backup`);
  broadcastState(room);
}

async function handleAction(room, a) {
  const s = room.state;
  if (a.type === 'restore') return restoreRoom(room, a.state);
  if (a.type === 'undo') {
    const prev = room.history.pop();
    if (!prev) throw new ActionError('Nothing to undo.');
    // Life, poison and table size are counters, not moves: keep their current values.
    const keep = { life: s.life, poison: s.poison, cardScale: s.cardScale, defsRev: s.defsRev, log: s.log };
    room.state = { ...prev, ...keep, defs: s.defs, rev: s.rev + 1 };
    room.state.log = [...keep.log, { t: Date.now(), msg: 'Undo' }];
    broadcastState(room);
    return;
  }
  await prepareAction(room, a);
  const before = snapshot(s);
  const { undoable, events } = applyAction(s, a);
  if (undoable) {
    room.history.push(before);
    if (room.history.length > HISTORY_LIMIT) room.history.shift();
  }
  broadcastState(room);
  for (const ev of events) broadcast(room, { type: 'event', event: ev });
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function lanUrls() {
  const urls = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue;
      // Skip common virtual adapters so the QR points at the real Wi-Fi/Ethernet address.
      const virtual = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|loopback|tailscale|zerotier/i.test(name);
      urls.push({ url: `http://${a.address}:${PORT}`, name, virtual });
    }
  }
  urls.sort((a, b) => a.virtual - b.virtual || (/^192\.168\./.test(b.url.slice(7)) - /^192\.168\./.test(a.url.slice(7))));
  return urls;
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  if (rel === '/board') rel = '/board.html';
  if (rel === '/hand') rel = '/hand.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  try {
    if (p === '/api/info') {
      return json(res, 200, { port: PORT, urls: lanUrls() });
    }
    if (p === '/api/qr') {
      const data = url.searchParams.get('data') || '';
      const svg = await QRCode.toString(data, { type: 'svg', margin: 1, color: { dark: '#0d1117', light: '#ffffff' } });
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      return res.end(svg);
    }
    if (p === '/api/tokens') {
      const q = (url.searchParams.get('q') || '').slice(0, 80);
      return json(res, 200, { tokens: q ? await searchTokens(q) : [] });
    }
    let m = p.match(/^\/api\/rooms\/([A-Z0-9]{3,12})$/);
    if (m && req.method === 'GET') {
      const room = getRoom(m[1]);
      const s = room.state;
      return json(res, 200, {
        code: room.code,
        deckName: s.deckName,
        hasDeck: s.deckList.length > 0,
        counts: Object.fromEntries(Object.entries(s.zones).map(([k, v]) => [k, v.length])),
        presence: presence(room),
      });
    }
    m = p.match(/^\/api\/rooms\/([A-Z0-9]{3,12})\/load$/);
    if (m && req.method === 'POST') {
      const body = await readBody(req);
      const deck = await loadDeck(body.source);
      const room = getRoom(m[1]);
      const oldDefsRev = room.state.defsRev || 0;
      room.state = newGameFromDeck(room.code, deck, { life: body.life ? parseInt(body.life, 10) : null });
      room.state.defsRev = oldDefsRev + 1;
      room.history = [];
      broadcastState(room);
      const commanders = deck.entries.filter((e) => e.board === 'commander').map((e) => e.def.name);
      const total = deck.entries.reduce((n, e) => n + e.qty, 0);
      console.log(`[${room.code}] loaded "${deck.name}" (${total} cards)`);
      return json(res, 200, { ok: true, deckName: deck.name, total, commanders, tokens: deck.tokenDefs.length, warnings: deck.warnings });
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
    return serveStatic(req, res, p);
  } catch (e) {
    console.warn('Request failed:', p, e.message);
    return json(res, 400, { error: e.message });
  }
});

/* ------------------------------------------------------------------ */
/* WebSockets                                                          */
/* ------------------------------------------------------------------ */

// Restores carry the whole game (~150 KB); cap messages well above that.
const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const code = (url.searchParams.get('room') || '').toUpperCase();
  if (url.pathname !== '/ws' || !validRoom(code)) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.role = url.searchParams.get('role') === 'board' ? 'board' : 'hand';
    ws.defsRev = -1;
    const room = getRoom(code);
    room.clients.add(ws);
    sendState(room, ws);
    broadcast(room, { type: 'presence', presence: presence(room) });

    // Serialise actions per room so async token lookups can't interleave.
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg.type === 'ping') return send(ws, { type: 'pong' });
      if (msg.type !== 'action' || !msg.action?.type) return;
      room.queue = (room.queue || Promise.resolve()).then(async () => {
        try {
          await handleAction(room, msg.action);
        } catch (e) {
          send(ws, { type: 'error', message: e instanceof ActionError ? e.message : 'Action failed: ' + e.message, reqId: msg.reqId });
          if (!(e instanceof ActionError)) console.warn(e);
          sendState(room, ws); // resync anything the client did optimistically
        }
      });
    });
    ws.on('close', () => {
      room.clients.delete(ws);
      broadcast(room, { type: 'presence', presence: presence(room) });
    });
  });
});

// Keep connections alive through idle Wi-Fi / proxies.
setInterval(() => {
  for (const room of rooms.values()) for (const ws of room.clients) if (ws.readyState === 1) ws.ping();
}, 25_000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  MTG Table running.\n`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const u of lanUrls()) console.log(`  On your network: ${u.url}${u.virtual ? '  (virtual adapter)' : ''}`);
  console.log(`\n  Open the address on your tablet (board) and phone (hand) — same Wi-Fi.\n`);
});
