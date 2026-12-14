// Server #1: serves the web interface and passes /api calls to Server #5.
// Uses only modules built into Node.js, so there is nothing to npm install.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 80);
const API = new URL(process.env.API_URL || 'http://server5:8080');
const ROOT = path.join(__dirname, 'public');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const SECURITY = {
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// Keeps connections to Server #5 open between requests.
const agent = new http.Agent({ keepAlive: true });

function proxy(req, res) {
  const headers = { ...req.headers, host: API.host, 'x-forwarded-for': req.socket.remoteAddress };
  const up = http.request(
    { agent, hostname: API.hostname, port: API.port || 80, method: req.method, path: req.url, headers },
    (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
      r.on('error', () => res.destroy());
    },
  );
  up.on('error', (err) => {
    if (res.destroyed) return;
    console.error(`${req.method} ${req.url}: ${err.message}`);
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'The web app cannot reach the sync service on Server 5.' }));
  });
  res.on('close', () => { if (!res.writableFinished) up.destroy(); });
  req.pipe(up);
}

function serveFile(req, res) {
  let name;
  try {
    name = decodeURIComponent(req.url.split('?')[0]);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const file = path.join(ROOT, name === '/' ? 'index.html' : name);
  if (!file.startsWith(ROOT + path.sep) || !TYPES[path.extname(file)]) {
    res.writeHead(404).end('Not found');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { ...SECURITY, 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) proxy(req, res);
  else if (req.method === 'GET' || req.method === 'HEAD') serveFile(req, res);
  else res.writeHead(405).end();
});
server.requestTimeout = 0; // large uploads may take longer than the 5 minute default
server.listen(PORT, () => console.log(`Web app on port ${PORT}, sync service at ${API.origin}`));
