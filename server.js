// Local test server for the peer-to-peer edition. The game itself needs no server:
// the tablet runs it and the phone connects directly. This only serves the files in
// public/ to devices on your network (any static host works just as well).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC = path.join(__dirname, 'public');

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

function lanUrls() {
  const urls = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || /^169\.254\./.test(a.address)) continue;
      const virtual = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|loopback|tailscale|zerotier/i.test(name);
      urls.push({ url: `http://${a.address}:${PORT}`, name, virtual });
    }
  }
  return urls.sort((a, b) => a.virtual - b.virtual);
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  // Lets a page opened as "localhost" put the computer's network address in its QR code.
  if (pathname === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ port: PORT, urls: lanUrls() }));
  }
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  MTG Table (peer-to-peer) running.\n`);
  console.log(`  This computer:   http://localhost:${PORT}`);
  for (const u of lanUrls()) console.log(`  On your network: ${u.url}${u.virtual ? '  (virtual adapter)' : ''}`);
  console.log(`\n  Open it on the tablet. The phone connects to the tablet directly.\n`);
});
