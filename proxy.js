/**
 * Countersign: Anthropic API proxy (Node 18+, zero dependencies)
 * ---------------------------------------------------------------------
 * Holds the API key server-side; the app's "Team proxy" provider posts
 * Anthropic-format requests here and this forwards them.
 *
 * Run:
 *   ANTHROPIC_API_KEY=sk-ant-... node proxy.js
 *
 * Optional env:
 *   PORT=8787                     listen port (default 8787)
 *   HOST=127.0.0.1                listen address; any other address requires a
 *                                 token unless ALLOW_NO_TOKEN=1
 *   COUNTERSIGN_TOKEN=secret      shared team passphrase (recommended)
 *   COUNTERSIGN_TOKENS=...        a token per person instead: "ana:TOKEN,ben:TOKEN"
 *   RATE_LIMIT=120                requests per minute for each caller (0 = no limit)
 *   TRUST_PROXY=1                 behind a reverse proxy: tell callers apart by
 *                                 X-Forwarded-For
 *   ALLOW_ORIGIN=https://you.com  CORS origin if the HTML is served from a
 *                                 different host/port than this proxy
 *                                 (default: *, tighten this in production; with
 *                                 neither this nor a token set, requests from other
 *                                 origins are refused)
 *
 * In the app: Settings, "Team proxy", URL: http://yourhost:8787/proxy
 * (If you reverse-proxy it behind the same domain as the HTML, CORS is a non-issue.)
 */

const http = require("http");
const net = require("net");
const crypto = require("crypto");

const API_KEY        = process.env.ANTHROPIC_API_KEY || "";
const PORT           = parseInt(process.env.PORT || "8787", 10);
const HOST           = process.env.HOST || "127.0.0.1";
const ALLOWED_MODELS = ["claude-sonnet-5-5", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-sonnet-4-6", "claude-haiku-4-5", "claude-haiku-4-5-20251001"];
const DEFAULT_MODEL  = "claude-sonnet-5-5";
// Must stay above what the app asks for on its largest call (question extraction returns a
// long JSON array, and thinking tokens count against the cap); a 1024 cap silently
// truncated that JSON.
const MAX_TOKENS_CAP = 16384;
const MAX_BODY_BYTES = 400_000;

/* ==== gate ===========================================================================
   Who may call, and how often. proxy.js and engine.js carry this block character for
   character, so each stays a single file: edit it in engine.js, then run
   `node test/core.js --write`.
======================================================================================= */
const TEAM_TOKEN     = process.env.COUNTERSIGN_TOKEN || "";
const ALLOW_NO_TOKEN = process.env.ALLOW_NO_TOKEN === "1";
const ALLOW_ORIGIN   = process.env.ALLOW_ORIGIN || "*";
const ORIGIN_CONFIGURED = !!process.env.ALLOW_ORIGIN;
const TRUST_PROXY    = process.env.TRUST_PROXY === "1";
const RATE_LIMIT     = /^\d+$/.test(process.env.RATE_LIMIT || "") ? +process.env.RATE_LIMIT : 120;   // model calls a minute, 0 = no limit
const WRONG_TOKEN_DELAY = 500;   // ms before a wrong token is answered, which slows guessing

// both sides are hashed, so the compare takes the same time whatever the token or its length
const sha = (s) => crypto.createHash("sha256").update(String(s || ""), "utf8").digest();

/* COUNTERSIGN_TOKEN is one shared token with full access. COUNTERSIGN_TOKENS gives people
   their own, "ana:TOKEN,ben:TOKEN:read": taking a name out revokes that person alone, and a
   read token can ask questions but not change the knowledge base. A malformed entry stops
   the server: guessing what it meant could open more than was intended. */
function readCallers() {
  const callers = TEAM_TOKEN ? [{ name: "team", hash: sha(TEAM_TOKEN), write: true }] : [];
  for (const entry of (process.env.COUNTERSIGN_TOKENS || "").split(/[,\s]+/).filter(Boolean)) {
    const [name, token, role, ...rest] = entry.split(":");
    if (!/^[\w.@-]{1,60}$/.test(name) || !token || rest.length || (role !== undefined && role !== "read") || callers.some((c) => c.name === name))
      throw new Error(`COUNTERSIGN_TOKENS: the entry for "${name.slice(0, 20)}" must be name:token or name:token:read, with each name used once`);
    if (token.length < 12) throw new Error(`COUNTERSIGN_TOKENS: the token for "${name}" is shorter than 12 characters`);
    callers.push({ name, hash: sha(token), write: role !== "read" });
  }
  return callers;
}
const CALLERS = (() => { try { return readCallers(); } catch (e) { console.error(e.message); process.exit(1); } })();
if (TEAM_TOKEN && TEAM_TOKEN.length < 12) console.warn("COUNTERSIGN_TOKEN is shorter than 12 characters and could be guessed. Use a longer one");
const TOKEN_REQUIRED = CALLERS.length > 0;

/* A bucket holds up to `limit` calls and refills at `limit` a minute. Returns 0 when the call
   may go ahead, or the seconds until it may. */
const buckets = new Map();
function spend(key, limit) {
  if (!limit) return 0;
  const now = Date.now(), b = buckets.get(key) || { left: limit, at: now };
  b.left = Math.min(limit, b.left + (now - b.at) / 60000 * limit);
  b.at = now;
  buckets.set(key, b);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.at > 60000) buckets.delete(k);
  if (b.left >= 1) { b.left -= 1; return 0; }
  return Math.max(1, Math.ceil((1 - b.left) / limit * 60));
}
/* Behind a reverse proxy every request comes from the proxy's own address. TRUST_PROXY=1
   uses the address that proxy appended last; anything before it is the caller's own claim. */
const addressOf = (req) => (TRUST_PROXY && String(req.headers["x-forwarded-for"] || "").split(",").pop().trim()) || req.socket.remoteAddress || "?";

/* With no token and no ALLOW_ORIGIN, the only protection is that the port is local, and a web
   page open in the operator's own browser can still reach a local port. So refuse browser
   requests from other origins, and Host names that are not loopback (a DNS name rebound to
   127.0.0.1). curl, scripts and same-machine tools send no Origin and are unaffected. */
const isLoopback = (h) => h === "localhost" || h === "::1" || (net.isIPv4(h) && h.startsWith("127."));
function browserRefusal(req) {
  if (TOKEN_REQUIRED || ORIGIN_CONFIGURED) return null;
  const rawHost = String(req.headers.host || "").toLowerCase();
  const host = rawHost.startsWith("[") ? rawHost.slice(1, rawHost.indexOf("]")) : rawHost.split(":")[0];
  if (isLoopback(HOST) && host && !isLoopback(host))
    return "Host " + host + " is not allowed. Set COUNTERSIGN_TOKEN to serve other host names";
  const origin = req.headers.origin;
  // same host either way: a page served over HTTPS in front of this server is same-origin too
  if (origin && origin !== "http://" + req.headers.host && origin !== "https://" + req.headers.host)
    return "Requests from web pages need COUNTERSIGN_TOKEN or ALLOW_ORIGIN on the server";
  return null;
}

/* The caller behind a request, or null for a missing or wrong token. Someone on the shared
   token, or with none required, is known by address. No lock-out after wrong tokens: behind
   a proxy everyone shares one address, and a stranger could shut the whole team out. */
function callerOf(req) {
  const from = { name: "address " + addressOf(req), write: true };
  if (!TOKEN_REQUIRED) return from;
  const given = sha(req.headers["x-team-token"]);
  let caller = null;
  for (const c of CALLERS) if (crypto.timingSafeEqual(given, c.hash)) caller = c;   // no early exit
  return caller && caller.name === "team" ? from : caller;
}
const waitFor = (caller) => spend(caller.name, RATE_LIMIT);   // seconds until the next model call, 0 = now
/* ==== end of gate ==================================================================== */

function send(res, code, obj, headers) {
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": ALLOW_ORIGIN,
    "Access-Control-Expose-Headers": "Retry-After",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(typeof obj === "string" ? obj : JSON.stringify(obj));
}
const fail = (res, code, message, headers) =>
  send(res, code, { error: { type: "proxy_error", message } }, headers);

const server = http.createServer((req, res) => {
  const refusal = browserRefusal(req);
  if (refusal) return fail(res, 403, refusal);
  // CORS preflight
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": ALLOW_ORIGIN,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Team-Token",
      "Access-Control-Max-Age": "86400",
    });
    return res.end();
  }
  // Accept /proxy at any mount point ("/", "/proxy", "/rfp/proxy", trailing slash)
  // so an nginx location block can sit at a subpath, as proxy.php already does.
  const urlPath = (req.url.split("?")[0] || "/").replace(/\/+$/, "") || "/";
  if (req.method !== "POST" || !(urlPath === "/" || urlPath.endsWith("/proxy")))
    return fail(res, req.method === "POST" ? 404 : 405, "POST /proxy only");
  if (!API_KEY) return fail(res, 500, "Server not configured: set ANTHROPIC_API_KEY");
  const caller = callerOf(req);
  if (!caller) return setTimeout(() => fail(res, 401, "Missing or wrong team token"), WRONG_TOKEN_DELAY);
  // text/plain needs no CORS preflight; requiring JSON makes ALLOW_ORIGIN meaningful
  if (!/^application\/json\b/i.test(req.headers["content-type"] || ""))
    return fail(res, 415, "Send the body as Content-Type: application/json");

  let size = 0;
  const chunks = [];
  req.on("data", (c) => {
    size += c.length;
    if (res.writableEnded) {                     // 413 already sent: drain so the client can read it,
      if (size > MAX_BODY_BYTES * 8) req.destroy();  // but hard-stop a runaway upload
      return;
    }
    if (size > MAX_BODY_BYTES) {
      chunks.length = 0;
      fail(res, 413, "Request too large");       // destroying here would RST before the 413 arrives
      return;
    }
    chunks.push(c);
  });
  req.on("end", async () => {
    if (res.writableEnded) return;
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { return fail(res, 400, "Invalid JSON"); }
    const m = body?.messages;
    if (!Array.isArray(m) || !m.length || !m.every((x) => x && typeof x === "object" && !Array.isArray(x)))
      return fail(res, 400, "Body must be Anthropic /v1/messages JSON");
    const wait = waitFor(caller);
    if (wait) return fail(res, 429, `Rate limit of ${RATE_LIMIT} requests a minute reached. Try again in ${wait} s`, { "Retry-After": String(wait) });

    const payload = {
      model: ALLOWED_MODELS.includes(body.model) ? body.model : DEFAULT_MODEL,
      // a missing, zero, negative or non-numeric max_tokens falls back to the cap (the API rejects < 1)
      max_tokens: Math.min(Math.max(parseInt(body.max_tokens, 10) || 0, 0) || MAX_TOKENS_CAP, MAX_TOKENS_CAP),
      messages: body.messages,
    };
    if (typeof body.system === "string") payload.system = body.system;

    try {
      const upstream = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": API_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(120_000),
      });
      send(res, upstream.status, await upstream.text());
    } catch (err) {
      fail(res, 502, "Upstream request failed: " + err.message);
    }
  });
});

if (!isLoopback(HOST) && !TOKEN_REQUIRED && !ALLOW_NO_TOKEN) {
  console.error(`Refusing to listen on ${HOST} without COUNTERSIGN_TOKEN: anyone who can reach the port ` +
    "could spend your API key. Set COUNTERSIGN_TOKEN, or ALLOW_NO_TOKEN=1 to accept that.");
  process.exit(1);
}
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is already in use. Stop the other program, or set PORT to another number` : e.message);
  process.exit(1);
});
server.listen(PORT, HOST, () =>
  console.log(
    `Countersign proxy on http://${HOST}:${PORT}/proxy` +
    (TOKEN_REQUIRED ? " (team token required)" : " (WARNING: no team token set" +
      (ORIGIN_CONFIGURED ? ")" : "; browser requests from other origins are refused)"))
  )
);
