#!/usr/bin/env node
'use strict';
/*
  Countersign on one address: the page and the answer engine from one process, so there is no
  CORS, proxy or engine URL to set up. Node 18 or later, no dependencies.

    node server.js               http://127.0.0.1:8790; opens the browser when run by hand
    node server.js --no-open     leaves the browser alone
    node server.js --fetch-libs  downloads the page's libraries into LIB_DIR and exits

  With an API key the server drafts for everyone who opens it, from one shared knowledge base.
  Without one, each person adds their own key in Settings and works in their own browser, as
  with index.html alone.

  Settings come from the environment, or from a .env file next to this script (.env.example
  lists them all). Beyond engine.js's own:
    HOST, PORT   default 127.0.0.1:8790. Any other HOST needs COUNTERSIGN_TOKEN(S)
    LIB_DIR      where the page's libraries are kept, default ./lib

  Run with npx, the script lives in a cache that npm may clear, so there .env, the knowledge
  base and the libraries are in ~/.countersign instead.
*/
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

const HOME = /[\\/]node_modules[\\/]/.test(__dirname) ? path.join(os.homedir(), '.countersign') : __dirname;
const flag = (name) => process.argv.includes(name);
if (flag('--help') || flag('-h')) {
  console.log(fs.readFileSync(__filename, 'utf8').split('/*\n')[1].split('\n*/')[0].replace(/^ {2}/gm, ''));
  process.exit(0);
}

/* KEY=VALUE lines. What the environment already has wins. */
function loadEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}
loadEnv(path.join(HOME, '.env'));
const setting = (name, or) => (process.env[name] = process.env[name] || or);
const HOST = setting('HOST', '127.0.0.1'), PORT = parseInt(setting('PORT', '8790'), 10);
const KB_DIR = setting('KB_DIR', path.join(HOME, 'kb')), LIB_DIR = setting('LIB_DIR', path.join(HOME, 'lib'));
setting('DATA_FILE', path.join(HOME, 'countersign-data.json'));

/* ---------- the page's libraries ----------
   index.html names each file it takes from a CDN together with its SHA-384. Those same files
   are kept here and served from this address, so a browser that cannot reach a CDN still has
   every feature. Only a file with the right hash is kept or served; one that cannot be
   fetched stays on its CDN address in the page. */
const source = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const version = (/APP_VERSION = "([^"]+)"/.exec(source) || [])[1] || '';
const LIB_TYPES = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2' };
const libs = [...source.matchAll(/"(https?:\/\/[^"]+)"[^"<>]{1,40}"sha384-([A-Za-z0-9+/=]{64})"/g)].map(([, url, hash]) => ({
  url, hash, name: Buffer.from(hash, 'base64').toString('hex').slice(0, 12) + '-' + path.posix.basename(new URL(url).pathname), body: null,
}));
/* Plain http(s), not fetch: on Windows, Node's fetch can take the whole process down when a
   connection closes under a large download, or when process.exit() meets one it kept open. */
function download(url, ms) {
  return new Promise((done, fail) => {
    const req = (url.startsWith('https:') ? https : http).get(url, { agent: false, timeout: ms }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => (res.statusCode === 200 ? done(Buffer.concat(parts)) : fail(new Error(`HTTP ${res.statusCode} from ${new URL(url).host}`))));
      res.on('error', fail);
    });
    req.on('timeout', () => req.destroy(new Error('no answer from ' + new URL(url).host)));
    req.on('error', fail);
  });
}
const intact = (lib, body) => crypto.createHash('sha384').update(body).digest('base64') === lib.hash;
async function getLib(lib) {
  const file = path.join(LIB_DIR, lib.name);
  try { const kept = fs.readFileSync(file); if (intact(lib, kept)) { lib.body = kept; return true; } } catch (e) { /* not here yet */ }
  const body = await download(lib.url, 20000);
  if (!intact(lib, body)) throw new Error(`${lib.url} is not the expected file`);
  lib.body = body;
  try {                                    // a read-only folder only means fetching it again next time
    fs.mkdirSync(LIB_DIR, { recursive: true });
    fs.writeFileSync(file + '.tmp', body);
    fs.renameSync(file + '.tmp', file);
  } catch (e) { lib.unsaved = e.message; }
  return true;
}
async function getLibs() {
  const missed = [];
  await Promise.all(libs.map((lib) => getLib(lib).catch((e) => missed.push(`${lib.name}: ${e.message || e.code}`))));
  return missed;
}

if (flag('--fetch-libs')) {
  getLibs().then((missed) => {
    const unsaved = libs.filter((l) => l.unsaved);
    console.log(`${libs.length - missed.length} of ${libs.length} libraries are in ${LIB_DIR}`);
    for (const m of missed.concat(unsaved.map((l) => `${l.name}: ${l.unsaved}`))) console.error('  ' + m);
    process.exitCode = missed.length || unsaved.length ? 1 : 0;
  });
} else start();

function start() {
  const engine = require('./engine.js');
  // the same rule engine.js applies on its own: an open port spends the API key
  if (!engine.isLoopback(HOST) && !engine.TOKEN_REQUIRED && !engine.ALLOW_NO_TOKEN) {
    console.error(`Refusing to listen on ${HOST} without COUNTERSIGN_TOKEN: anyone who can reach the port ` +
      'could spend your API key and rewrite the knowledge base. Set COUNTERSIGN_TOKEN, or ALLOW_NO_TOKEN=1 to accept that.');
    process.exit(1);
  }

  /* ---------- the page ----------
     When this server can draft, a new visitor starts on it. Settings a browser has saved still
     win, so someone who picked another provider keeps it. The address is taken from the page's
     own, so it also works under a path behind a reverse proxy. */
  const DEFAULTS = 'settings: { provider:"claude-key", key:"", base:"",';
  const ON_ENGINE = 'settings: { provider:"engine", key:"", base:location.origin + location.pathname.replace(/\\/[^/]*$/, ""),';
  if (!source.includes(DEFAULTS)) { console.error('index.html and server.js are from different versions'); process.exit(1); }
  const start = engine.HAS_KEY ? source.replace(DEFAULTS, ON_ENGINE) : source;
  let page;
  function buildPage() {
    let html = start;
    for (const lib of libs) if (lib.body) html = html.replaceAll(`"${lib.url}"`, `"lib/${lib.name}"`);
    const cdns = [...new Set(libs.filter((l) => !l.body).map((l) => new URL(l.url).origin))].join(' ');
    const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
    page = asset(html, 'text/html; charset=utf-8', {
      'Cache-Control': 'no-cache',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      // the page's own script and the pinned libraries run, and nothing else; calls may go to
      // any provider, because each person can choose their own in Settings
      'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${crypto.createHash('sha256').update(script).digest('base64')}' 'self' blob: ${cdns}; ` +
        `worker-src blob:; style-src 'unsafe-inline'; img-src data:; font-src 'self'; connect-src 'self' https: http:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    });
  }
  function asset(body, type, headers) {
    const raw = Buffer.from(body);
    return { raw, zip: null, headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding', ...headers,
      ETag: `"${crypto.createHash('sha256').update(raw).digest('base64url').slice(0, 22)}"` } };
  }
  function serve(req, res, a) {
    if (req.headers['if-none-match'] === a.headers.ETag) { res.writeHead(304, a.headers); return res.end(); }
    const zipped = /\bgzip\b/.test(req.headers['accept-encoding'] || '') && !/font/.test(a.headers['Content-Type']);
    const body = zipped ? a.zip || (a.zip = zlib.gzipSync(a.raw)) : a.raw;
    res.writeHead(200, { ...a.headers, 'Content-Length': body.length, ...(zipped ? { 'Content-Encoding': 'gzip' } : {}) });
    res.end(req.method === 'HEAD' ? undefined : body);
  }
  buildPage();

  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (url === '/' || url === '/index.html') return serve(req, res, page);
      const lib = url.startsWith('/lib/') && libs.find((l) => l.body && l.name === url.slice(5));
      if (lib) return serve(req, res, lib.asset || (lib.asset = asset(lib.body, LIB_TYPES[path.extname(lib.name)] || 'application/octet-stream', { 'Cache-Control': 'public, max-age=31536000, immutable' })));
    }
    return engine.handle(req, res);
  });

  const anywhere = HOST === '0.0.0.0' || HOST === '::';
  const address = `http://${anywhere ? '127.0.0.1' : HOST.includes(':') ? `[${HOST}]` : HOST}:${PORT}`;
  // only for a person at a terminal on this machine, never under a service manager or in a container
  const openIt = () => { if (process.stdout.isTTY && !flag('--no-open') && !process.env.CI && (engine.isLoopback(HOST) || anywhere)) openBrowser(address); };
  server.on('error', async (e) => {
    if (e.code !== 'EADDRINUSE') { console.error(e.message); process.exit(1); }
    const running = await download(address + '/health', 2000).then((b) => JSON.parse(b)).catch(() => ({}));
    if (running.ok && running.docs !== undefined) { console.log(`Countersign is already running at ${address}`); openIt(); return; }
    console.error(`Port ${PORT} is already in use. Stop the other program, or set PORT to another number`);
    process.exitCode = 1;
  });
  engine.loadKnowledgeBase();
  server.listen(PORT, HOST, () => {
    const elsewhere = !anywhere ? '' : fs.existsSync('/.dockerenv') ? ', or the port this container is published on' : `, or http://${os.hostname()}:${PORT} from another computer`;
    console.log([
      `Countersign ${version}`,
      `  Open       ${address}${elsewhere}`,
      `  AI         ${engine.HAS_KEY ? `${engine.PROVIDER}, ${engine.MODEL}, with the key on this server` : `each person's own key, added in Settings. For a shared one, set ${engine.KEY_VAR} in ${path.join(HOME, '.env')}`}`,
      `  Documents  ${engine.KB.size} in ${KB_DIR}`,
      `  Access     ${engine.TOKEN_REQUIRED ? 'with a team token' : engine.isLoopback(HOST) ? 'this computer only' : 'OPEN to anyone who can reach it: no team token is set'}`,
    ].join('\n'));
    const fetched = getLibs().then((missed) => {
      buildPage();
      if (missed.length) console.warn(`${missed.length} of ${libs.length} page libraries could not be fetched (${missed[0]}). Browsers will ask the CDNs for them; "node server.js --fetch-libs" on a connected machine fills ${LIB_DIR}`);
    });
    // with the libraries in place the first visit needs no CDN, but nobody waits long for that
    Promise.race([fetched, new Promise((r) => setTimeout(r, 4000))]).then(openIt);
  });

  /* A service manager stops us: finish what is under way, then exit. systemd sends SIGTERM.
     Windows has no such signal, so the Windows service host closes our stdin instead. */
  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log('Stopping: finishing requests that are under way');
    server.close(() => process.exit(0));
    if (server.closeIdleConnections) server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();   // a stuck client must not block a stop
  }
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, shutdown);
  if (process.env.COUNTERSIGN_STOP_ON_STDIN === '1') {
    for (const ev of ['end', 'close', 'error']) process.stdin.on(ev, shutdown);
    process.stdin.resume();
  }
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const p = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsVerbatimArguments: true });
  p.on('error', () => { /* no browser here: the address is on screen */ });
  p.unref();
}
