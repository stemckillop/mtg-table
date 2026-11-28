// Shared client code: room connection, card rendering, small UI helpers.

export const ZONE_NAMES = {
  library: 'Library', hand: 'Hand', battlefield: 'Battlefield',
  graveyard: 'Graveyard', exile: 'Exile', command: 'Command',
};

export const ICONS = {
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-1V4a1.5 1.5 0 0 1 3 0v7m0-.5V5.5a1.5 1.5 0 0 1 3 0V13m0-4.5a1.5 1.5 0 0 1 3 0V15a7 7 0 0 1-7 7h-1.5a7 7 0 0 1-5.6-2.8L3.2 16a1.6 1.6 0 0 1 2.4-2.1L8 16"/>',
  graveyard: '<path d="M6 21V10a6 6 0 0 1 12 0v11"/><path d="M3 21h18"/><path d="M12 8v6M9.5 10.5h5"/>',
  exile: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  command: '<path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z"/><path d="M5 19h14"/>',
  library: '<rect x="5" y="3" width="13" height="18" rx="2"/><path d="M8 3v18"/>',
  battlefield: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 9h3v6H8zM13 9h3v6h-3z"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  untap: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  shuffle: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  draw: '<rect x="6" y="2" width="12" height="16" rx="2"/><path d="M12 22v-6m-3 3 3 3 3-3"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  heart: '<path d="M12 21s-7.5-4.6-9.5-9.3C1 8 3.3 4 7 4c2.2 0 3.7 1.2 5 3 1.3-1.8 2.8-3 5-3 3.7 0 6 4 4.5 7.7C19.5 16.4 12 21 12 21z"/>',
  next: '<path d="M5 5l7 7-7 7M13 5l7 7-7 7"/>',
  token: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M7 12h10"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h2M20 14v2"/>',
  log: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  flip: '<path d="M7 4v16M17 4v16"/><path d="M7 8h10M7 16h10"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};

export function icon(name, cls = '') {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function getRoomCode() {
  const code = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  return /^[A-Z0-9]{3,12}$/.test(code) ? code : null;
}

export function newRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/* ------------------------------------------------------------------ */
/* Connection                                                          */
/* ------------------------------------------------------------------ */

export class Table {
  constructor(room, role) {
    this.room = room;
    this.role = role;
    this.state = null;
    this.defs = {};
    this.presence = { board: 0, hand: 0 };
    this.canUndo = false;
    this.handlers = {};
    this.connected = false;
    this.retry = 0;
    this.connect();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !this.connected) this.connect();
    });
  }

  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); return this; }
  emit(ev, ...args) { for (const fn of this.handlers[ev] || []) fn(...args); }

  connect() {
    clearTimeout(this.retryTimer);
    if (this.ws && this.ws.readyState <= 1) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?room=${this.room}&role=${this.role}`);
    this.ws = ws;
    ws.onopen = () => { this.connected = true; this.retry = 0; this.emit('connection', true); };
    ws.onclose = () => {
      this.connected = false;
      this.emit('connection', false);
      this.retryTimer = setTimeout(() => this.connect(), Math.min(5000, 500 * 2 ** this.retry++));
    };
    ws.onerror = () => ws.close();
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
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
    };
  }

  send(action) {
    if (!this.ws || this.ws.readyState !== 1) {
      toast('Not connected — reconnecting…', 'warn');
      this.connect();
      return false;
    }
    this.ws.send(JSON.stringify({ type: 'action', action }));
    return true;
  }

  card(iid) { return this.state?.cards[iid]; }
  def(iidOrCard) {
    const c = typeof iidOrCard === 'string' ? this.card(iidOrCard) : iidOrCard;
    return c ? this.defs[c.sid] : null;
  }
  zone(name) { return this.state?.zones[name] || []; }
}

/* ------------------------------------------------------------------ */
/* Card rendering                                                      */
/* ------------------------------------------------------------------ */

/** Face to show for a card instance: honours transform/face-down on the battlefield. */
export function faceFor(def, card, { forceFront = false } = {}) {
  if (!def) return { name: '?', image: null };
  const bf = card?.bf;
  if (bf?.faceDown && !forceFront) return { back: true, name: 'Face-down card' };
  if (def.faces && def.faces.length > 1) {
    const f = def.faces[bf?.transformed && !forceFront ? 1 : 0];
    return { ...f, name: f.name };
  }
  return def;
}

const COLOR_CLASS = { W: 'w', U: 'u', B: 'b', R: 'r', G: 'g' };

function textCardHTML(face, def) {
  const colors = (def.colors || []).map((c) => COLOR_CLASS[c]).filter(Boolean);
  const cls = colors.length === 1 ? colors[0] : colors.length > 1 ? 'm' : 'c';
  const pt = face.power != null && face.toughness != null ? `${face.power}/${face.toughness}` : '';
  return `<div class="textcard tc-${cls}">
    <div class="tc-name">${esc(face.name || def.name)}</div>
    <div class="tc-type">${esc(face.typeLine || def.typeLine || '')}</div>
    <div class="tc-text">${esc(face.oracle || def.oracle || '')}</div>
    ${pt ? `<div class="tc-pt">${esc(pt)}</div>` : ''}
  </div>`;
}

/** Inner HTML for a card face (image, text placeholder, or card back). */
export function cardFaceHTML(def, card, { large = false, forceFront = false } = {}) {
  if (!def) return '<div class="cardback"><span>?</span></div>';
  const face = faceFor(def, card, { forceFront });
  if (face.back) return '<div class="cardback"><span>MTG<br>TABLE</span></div>';
  const src = large ? face.imageLarge || face.image : face.image;
  if (src) return `<img src="${esc(src)}" alt="${esc(face.name)}" draggable="false" loading="lazy">`;
  return textCardHTML(face, def);
}

export function cardImageURL(def, card, large = false) {
  const face = faceFor(def, card);
  if (face.back) return null;
  return large ? face.imageLarge || face.image : face.image;
}

/* ------------------------------------------------------------------ */
/* UI helpers                                                          */
/* ------------------------------------------------------------------ */

let toastWrap;
export function toast(msg, kind = 'info', ms = 2600) {
  if (!toastWrap) {
    toastWrap = document.createElement('div');
    toastWrap.className = 'toasts';
    document.body.appendChild(toastWrap);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = msg;
  toastWrap.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

/** Modal dialog. Returns { el, close }. `onClose` runs once when dismissed. */
export function modal(html, { onClose, className = '', dismissable = true } = {}) {
  const wrap = h(`<div class="modal-wrap ${className}"><div class="modal" role="dialog">${html}</div></div>`);
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  let closed = false;
  const close = (val) => {
    if (closed) return;
    closed = true;
    wrap.classList.remove('open');
    setTimeout(() => wrap.remove(), 200);
    onClose?.(val);
  };
  if (dismissable) {
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  }
  wrap.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close()));
  return { el: wrap.querySelector('.modal'), wrap, close };
}

/** Quick number picker: resolves to a number or null. */
export function pickNumber(title, { max = 10, initial } = {}) {
  return new Promise((resolve) => {
    let val = null;
    const nums = Array.from({ length: max }, (_, i) => i + 1);
    const m = modal(
      `<div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
       <div class="num-grid">${nums.map((n) => `<button class="num-btn${n === initial ? ' primary' : ''}" data-n="${n}">${n}</button>`).join('')}</div>
       <form class="num-custom"><input type="number" min="1" max="99" inputmode="numeric" placeholder="Other…"><button class="btn">Go</button></form>`,
      { onClose: () => resolve(val), className: 'compact' }
    );
    m.el.querySelectorAll('[data-n]').forEach((b) =>
      b.addEventListener('click', () => { val = +b.dataset.n; m.close(); }));
    m.el.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = parseInt(m.el.querySelector('input').value, 10);
      if (v > 0) { val = v; m.close(); }
    });
  });
}

export function confirmDialog(title, body, okLabel = 'OK', cancelLabel = 'Cancel') {
  return new Promise((resolve) => {
    let val = false;
    const m = modal(
      `<div class="modal-head"><h3>${esc(title)}</h3></div>
       ${body ? `<p class="muted">${esc(body)}</p>` : ''}
       <div class="modal-actions"><button class="btn" data-close>${esc(cancelLabel)}</button><button class="btn primary" data-ok>${esc(okLabel)}</button></div>`,
      { onClose: () => resolve(val), className: 'compact' }
    );
    m.el.querySelector('[data-ok]').addEventListener('click', () => { val = true; m.close(); });
  });
}

/** Deck loader dialog (Moxfield link or pasted list). Resolves true when a deck loaded. */
export function openDeckLoader(room) {
  return new Promise((resolve) => {
    let loaded = false;
    const m = modal(
      `<div class="modal-head"><h3>Load a deck</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
       ${deckFormHTML()}`,
      { onClose: () => resolve(loaded) }
    );
    bindDeckForm(m.el, room, () => { loaded = true; m.close(); });
  });
}

export function deckFormHTML() {
  return `<form class="deck-form">
    <label class="field-label">Moxfield link or deck list</label>
    <textarea name="source" rows="6" spellcheck="false" placeholder="https://moxfield.com/decks/…&#10;&#10;— or paste a list —&#10;1 Sol Ring&#10;1 Command Tower&#10;…"></textarea>
    <div class="deck-form-row">
      <label class="field-label inline">Starting life
        <select name="life"><option value="">Auto</option><option>40</option><option>30</option><option>25</option><option>20</option></select>
      </label>
      <button class="btn primary" type="submit">Load deck</button>
    </div>
    <p class="form-status muted"></p>
    <p class="hint"><b>Most reliable:</b> on your Moxfield deck page choose <b>More → Export → Copy plain text</b> (or <i>Copy for MTGA</i>) and paste it here. A public deck link is tried too, but Moxfield sometimes refuses those requests. Commanders go under a <code>Commander</code> heading, or after a blank line at the end.</p>
  </form>`;
}

export function bindDeckForm(root, room, onDone) {
  const form = root.querySelector('.deck-form');
  const status = form.querySelector('.form-status');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    const source = form.source.value.trim();
    if (!source) { status.textContent = 'Paste a Moxfield link or a deck list first.'; return; }
    btn.disabled = true;
    status.className = 'form-status muted';
    status.textContent = 'Loading cards from Moxfield / Scryfall…';
    try {
      const code = typeof room === 'function' ? room() : room;
      const res = await fetch(`/api/rooms/${code}/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source, life: form.life.value || null }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Load failed');
      const cmd = body.commanders.length ? ` Commander: ${body.commanders.join(' & ')}.` : '';
      toast(`Loaded ${body.deckName} — ${body.total} cards.${cmd}`, 'ok', 4000);
      if (body.warnings?.length) toast(body.warnings.slice(0, 3).join(' · '), 'warn', 6000);
      onDone?.(body);
    } catch (err) {
      status.className = 'form-status error';
      status.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}

/** Full-screen URL of the other screen for this room. */
export function screenURL(base, room, page) {
  return `${base.replace(/\/$/, '')}/${page}.html?room=${room}`;
}

export async function lanBase() {
  if (!/^(localhost|127\.|\[::1\])/.test(location.hostname)) return location.origin;
  try {
    const info = await (await fetch('/api/info')).json();
    const real = info.urls.find((u) => !u.virtual) || info.urls[0];
    return real ? real.url : location.origin;
  } catch {
    return location.origin;
  }
}

export function qrImg(url, size = 180) {
  return `<img class="qr" width="${size}" height="${size}" src="/api/qr?data=${encodeURIComponent(url)}" alt="QR code for ${esc(url)}">`;
}

/** Show a QR + link to open the other screen. */
export async function showJoinDialog(room, page, label) {
  const base = await lanBase();
  const url = screenURL(base, room, page);
  modal(
    `<div class="modal-head"><h3>${esc(label)}</h3><button class="icon-btn" data-close>${icon('close')}</button></div>
     <div class="join">
       ${qrImg(url, 200)}
       <div>
         <p>Scan with the other device (same Wi-Fi), or open:</p>
         <p class="mono">${esc(url)}</p>
         <p class="muted">Room code <b class="mono">${esc(room)}</b></p>
       </div>
     </div>`,
    { className: 'compact' }
  );
}

/** Long-press helper for buttons (fires `onLong` after 450ms, otherwise `onTap`). */
export function pressable(el, onTap, onLong) {
  let timer = null;
  let fired = false;
  el.addEventListener('pointerdown', () => {
    fired = false;
    timer = setTimeout(() => { fired = true; onLong?.(); }, 450);
  });
  const cancel = () => clearTimeout(timer);
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('click', (e) => {
    if (fired) { e.preventDefault(); return; }
    onTap?.(e);
  });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
