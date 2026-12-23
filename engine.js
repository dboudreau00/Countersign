/**
 * Countersign Engine: standalone RAG server (Node 18+, zero dependencies)
 * -------------------------------------------------------------------------
 * A self-contained answer engine: holds your API key, holds your knowledge
 * base, and turns questions into documentation-grounded answers over HTTP.
 * Anything can call it: the Countersign web app, a CRM, a chat bot, curl.
 * server.js serves the web app and this engine together on one port.
 *
 * Knowledge base sources (all optional, combined):
 *   1. countersign-data.json  a workspace exported from the web app
 *                             (the app parses PDF/DOCX/XLSX in the browser,
 *                             so this is how binary formats get in)
 *   2. kb/ directory          plain .txt / .md / .csv files
 *   3. POST /ingest           push documents at runtime (persisted to kb/)
 *
 * Run:
 *   ANTHROPIC_API_KEY=sk-ant-... COUNTERSIGN_TOKEN=secret node engine.js
 *
 * Env:
 *   PORT=8790                 listen port
 *   HOST=127.0.0.1            listen address; any other address requires a token
 *                             unless ALLOW_NO_TOKEN=1
 *   KB_DIR=./kb               directory of plain-text sources
 *   DATA_FILE=./countersign-data.json
 *   PROVIDER=claude           claude (ANTHROPIC_API_KEY) or gemini (GEMINI_API_KEY); every
 *                             endpoint keeps the Anthropic Messages shape either way
 *   MODEL=claude-sonnet-5-5   generation model (gemini-flash-latest for gemini)
 *   COUNTERSIGN_TOKEN=...     shared secret; required on every POST when set
 *   COUNTERSIGN_TOKENS=...    a token per person, "ana:TOKEN,ben:TOKEN:read"; a read token
 *                             cannot change the knowledge base
 *   RATE_LIMIT=120            model calls per minute for each caller (0 = no limit)
 *   TRUST_PROXY=1             behind a reverse proxy: tell callers apart by X-Forwarded-For
 *   ALLOW_ORIGIN=*            CORS origin for browser callers; with neither this nor a token
 *                             set, requests from other origins are refused
 *   CONCURRENCY=2             parallel upstream calls for /batch (1 to 4)
 *   MAX_DOCS=500  MAX_TOTAL_CHARS=60000000  MAX_DOC_CHARS=2000000   knowledge base limits
 *
 * Endpoints (JSON in, JSON out; X-Team-Token header when a token is set):
 *   GET  /health   -> { ok, ready, docs, chunks, provider, model, token_required }
 *   POST /search   -> { query, k? }            => top chunks, no AI call
 *   POST /answer   -> { question, tone?, type?, max_words? }
 *                                              => grounded answer, its sources with excerpts,
 *                                                 coverage and unsupported claims
 *   POST /batch    -> { questions: [...] }     => the same for a whole RFP, streamed
 *   POST /docs     -> { name? }                => the documents, or one document's text
 *   POST /ingest   -> { name, text }           => add/replace a document
 *   POST /forget   -> { name }                 => remove a document
 *   POST /proxy    -> raw Anthropic /v1/messages pass-through (web-app compat)
 */

const http = require("http");
const net = require("net");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

/* ---------------- config ---------------- */
const envInt = (k, d) => { const n = parseInt(process.env[k], 10); return Number.isFinite(n) && n > 0 ? n : d; };
const PROVIDER     = (process.env.PROVIDER || "claude").trim().toLowerCase();
const PROVIDERS    = { claude: { keyVar: "ANTHROPIC_API_KEY", model: "claude-sonnet-5-5" },
                       gemini: { keyVar: "GEMINI_API_KEY",    model: "gemini-flash-latest" } };
if (!Object.hasOwn(PROVIDERS, PROVIDER)) { console.error(`PROVIDER must be claude or gemini, not "${PROVIDER}"`); process.exit(1); }
const KEY_VAR      = PROVIDERS[PROVIDER].keyVar;
const API_KEY      = process.env[KEY_VAR] || "";
const PORT         = parseInt(process.env.PORT || "8790", 10);
const HOST         = process.env.HOST || "127.0.0.1";
const KB_DIR       = process.env.KB_DIR || path.join(__dirname, "kb");
const DATA_FILE    = process.env.DATA_FILE || path.join(__dirname, "countersign-data.json");
const MODEL        = process.env.MODEL || PROVIDERS[PROVIDER].model;
// /ingest can be called by anyone holding a full token; without ceilings, unique names grow
// the index and kb/ until the process runs out of memory or disk. Same defaults as the app.
const MAX_DOCS        = envInt("MAX_DOCS", 500);
const MAX_TOTAL_CHARS = envInt("MAX_TOTAL_CHARS", 60_000_000);
const MAX_DOC_CHARS   = envInt("MAX_DOC_CHARS", 2_000_000);     // about 300,000 words
const MAX_BODY_BYTES   = 1_500_000;
const MAX_INGEST_BYTES = Math.max(MAX_BODY_BYTES, MAX_DOC_CHARS * 4);   // a whole document, escaped, in any script
const MAX_QUESTION_CHARS = 4000;
const CONCURRENCY    = Math.min(Math.max(parseInt(process.env.CONCURRENCY || "2", 10) || 2, 1), 4);
const MAX_BATCH      = 100;
// Current Claude models think before answering and thinking tokens count against
// max_tokens, so an answer-sized cap can be spent before any text is written.
const ANSWER_MAX_TOKENS = 8192;
const PROXY_MAX_TOKENS = 16384; // ceiling for the raw /proxy pass-through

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

/* ==== answer core ====================================================================
   How a question is matched to the documentation, and how an answer is checked against it.
   index.html and engine.js carry this block character for character. Edit it in engine.js,
   run `node test/core.js --write` and the page follows; `node test/core.js` fails if the two
   drift. It uses no DOM and no Node API.

   Matching is lexical on purpose: it needs no key and no vector store, and eval/run.js can
   score it. Three things bridge different wording: word families ("notify", "notified",
   "notification"), concepts ("disaster recovery", "DR", "failover"), and a low weight for
   words that say what kind of detail is wanted ("frequency", "approach") and not the topic.
======================================================================================= */
const CHUNK_SIZE      = 1100;    // characters per retrieval chunk
const CHUNK_OVERLAP   = 200;     // each chunk also carries the start of the next one
const CONTEXT_BUDGET  = 11000;   // characters of documentation sent with one question
const MAX_CHUNKS      = 12;
const MAX_QUERY_TERMS = 80;      // scoring cost grows with (terms x chunks)
const GAP_BELOW       = 0.4;     // coverage under this is reported as a gap

const wordSet = (s) => new Set(s.trim().split(/\s+/));
const table = (o) => Object.assign(Object.create(null), o);   // no prototype: "constructor" is a word, not a key

/* Every word left out of this list can reach the gap report as "documentation to add", so
   instruction verbiage goes in, but "level" (service level), "type" (SOC 2 Type II) and
   "number" (certificate number) carry topic signal and stay searchable. */
const STOP = wordSet(`the a an and or of to in for with on is are does do your our you we can how what which
  will be by as at from that this it its any all provide describe please detail such other
  state outline confirm explain list specify identify give including included include
  whether have has had been being was were would should must shall may might able
  used make makes made take taken hold holds held ensure kindly
  each every both either also more most much many few less least own same than then
  there their they them these those when where who whom why while about above below
  into onto over under between during after before within without across per via
  if but not only just still even ever never always currently
  relevant applicable appropriate additional further brief often several general important
  could get got out up off let one another other others something anything everything please yes etc`);
/* Words that name the kind of detail wanted, or that any sentence might use, not the subject
   itself. They still help to find a chunk, but one that no document uses says little about
   whether the topic is covered. */
const SOFT = wordSet(`approach process procedure method methodology overview summary description capability functionality
  feature option typical standard frequency frequently cadence regime mechanism arrangement measure timeline timeframe
  time duration elapsed detail evidence scope period current latest recent common native overall key main specific
  name number kind example information material party firm commission independent conduct perform undertake commit
  commitment rely apply miss missed enforce maintain place organization company business solution platform product
  support vendor supplier bidder proposer respondent client customer user happen quickly offer available use share
  carry follow define contain cover handle address meet manage work plan set start end full part role team member
  receive reach agree accept relate various ready
  new old good better best high low big small large long short early late soon fast slow quick easy hard simple clear
  certain sure possible different same similar separate whole entire total average normal usual regular
  keep tell ask say speak show find look see know think want need wish try go come leave stay return bring put run move
  turn change become seem allow enable help assist add create build write read open close call pay buy sell choose
  select prefer expect consider believe suggest recommend require request demand grow increase reduce lower raise
  cause effect affect result reason purpose aim goal objective success fail lose lost win gain save spend
  number amount level rate degree extent range limit share half quarter rest way manner case instance
  area field sector industry market world country local global national international
  operate serious record person people man woman staff someone anyone everyone everybody
  day week month year today date moment hour minute second first last next previous past future
  again back away together apart around near far here everywhere quite rather almost enough too well badly
  practice practices experience ability skill knowledge understanding view opinion idea thing matter issue point
  undergo hire hired behalf physically automatically manually directly fully partly`);

/* ---------- words ---------- */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const CJK_SPLIT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
// "Section 3", "Question 7": numbered references, not topics
const REF_WORDS = wordSet(`section sections question questions requirement requirements req item items part
  clause appendix annex page step table figure exhibit attachment chapter paragraph point no number q`);
const ROMAN = table({ i: "1", ii: "2", iii: "3", iv: "4" });

const SPELLING = table({ centre: "center", centres: "center", licence: "license", licences: "license", programme: "program",
  programmes: "program", defence: "defense", offence: "offense", catalogue: "catalog", catalogues: "catalog", cheque: "check" });
/* Forms no suffix rule joins, and words a rule would wrongly join to another ("renewable"
   energy is not a contract "renewal", data "integrity" is not an "integration"). */
const IRREGULAR = table({ retention: "retain", maintenance: "maintain", tenancy: "tenant", subscription: "subscribe",
  resolution: "resolve", response: "respond", destruction: "destroy", expiry: "expire", recovery: "recover",
  delivery: "deliver", discovery: "discover", storage: "store", transmission: "transmit", automatic: "automate", customize: "custom", privacy: "private",
  financial: "finance", weekly: "week", yearly: "year", hourly: "hour", daily: "day", supplier: "supply",
  issuer: "issue", auditor: "audit", assessor: "assess", approver: "approve", reviewer: "review", manager: "manage",
  developer: "develop", administrator: "administration", operator: "operate" });
const KEEP = wordSet(`environmental integrity production internal external renewable portable responsible personal general several
  important process access business address less analysis basis status campus virus corpus chaos canvas atlas bias
  aws sms dns ios saas paas iaas https tls gps`);
// [suffix, what replaces it, letters that must be left]
const SUFFIXES = [["ification", "ify", 2], ["ificate", "ify", 2], ["ization", "ize", 3], ["ability", "able", 2], ["ibility", "ible", 2],
  ["ation", "", 4], ["ative", "", 4], ["ator", "", 4], ["ate", "", 4], ["ment", "", 3], ["ual", "", 5], ["al", "", 5],
  ["able", "", 4], ["ible", "", 4], ["ancy", "", 5], ["ency", "", 5], ["ance", "", 5], ["ence", "", 5], ["ant", "", 5], ["ent", "", 5],
  ["ity", "", 4], ["ous", "", 5], ["ion", "", 5], ["ly", "", 5]];

function computeStem(w) {
  // joined numbers, percentages and CJK pairs are matched exactly as written
  if (!/^\p{L}+$/u.test(w) || CJK.test(w)) return w;
  w = SPELLING[w] || w;
  // one spelling for -ise/-ize, -yse/-yze and -our/-or; both sides pass through here, so a
  // word this rewrites needlessly ("exercise") still matches itself
  w = w.replace(/^(.{3,})is(e|ed|es|ing|ation|ations|able)$/, "$1iz$2").replace(/^(.{2,})ys(e|ed|es|ing)$/, "$1yz$2")
       .replace(/^(.{3,})our(s|ed|ing|al)?$/, "$1or$2");
  w = stripInflection(w);
  for (let pass = 0; pass < 4; pass++) {
    if (KEEP.has(w)) return w;
    if (IRREGULAR[w]) { w = IRREGULAR[w]; continue; }
    const rule = SUFFIXES.find(([s, , min]) => w.endsWith(s) && w.length - s.length >= min);
    if (!rule) break;
    w = restoreE(w.slice(0, -rule[0].length) + rule[1]);
  }
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);       // "price" meets "pricing"
  if (w.length > 5 && w.endsWith("ll")) w = w.slice(0, -1);      // "cancelled" meets "cancel"
  return w.length > 3 && w.endsWith("y") ? w.slice(0, -1) + "i" : w;   // "comply" meets "compliant"
}
const restoreE = (w) => (/(at|bl|iz)$/.test(w) ? w + "e" : w);   // "isolat(ed)" is "isolate"
function stripInflection(w) {
  if (KEEP.has(w) || IRREGULAR[w]) return w;
  if (w.length > 4 && (w.endsWith("ies") || w.endsWith("ied"))) return w.slice(0, -3) + "y";
  // "es" is a plural only after a sibilant (processes, boxes, matches); elsewhere it is "s"
  // after a word ending in "e" (services, types), so one letter goes
  if (w.length > 4 && w.endsWith("es")) w = /(s|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2) : w.slice(0, -1);
  else if (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  const base = (s) => (/([^aeiouslz])\1$/.test(s) ? s.slice(0, -1) : restoreE(s));   // "planned" is "plan"
  if (w.length > 5 && w.endsWith("ing")) return base(w.slice(0, -3));
  if (w.length > 4 && w.endsWith("eed")) return w.slice(0, -1);  // "agreed" meets "agree"
  if (w.length > 4 && w.endsWith("ed")) return base(w.slice(0, -2));
  return w;
}
// A word's stem and whether documents are indexed under it, worked out once per word.
const isNumberish = (w) => /\d/.test(w) && /[\p{L}%]/u.test(w);
const lexicon = new Map();
function lookUp(w) {
  let e = lexicon.get(w);
  if (!e) {
    if (lexicon.size > 200000) lexicon.clear();
    lexicon.set(w, e = { stem: computeStem(w), topic: CJK.test(w) || isNumberish(w) || (w.length > 2 && !STOP.has(w)) });
  }
  return e;
}
const stem = (w) => lookUp(w).stem;

/* The words of a text, in order. Letters and digits of any script are word characters, so
   accented words stay whole ("zürich"). Han and kana are written without spaces, so a run
   of them becomes overlapping character pairs. */
const lowText = (s) => String(s).normalize("NFKC").toLowerCase();
function splitWords(low) {
  const out = [];
  for (const run of low.split(/[^\p{L}\p{N}]+/u)) {
    if (!run) continue;
    if (!CJK.test(run)) { out.push(run); continue; }
    for (const part of run.match(CJK_SPLIT)) {
      if (!CJK.test(part)) { out.push(part); continue; }
      if (part.length === 1) out.push(part);
      for (let i = 0; i + 1 < part.length; i++) out.push(part.slice(i, i + 2));
    }
  }
  return out;
}
/* A short number after a word ("SOC 2", "TLS 1.3", "Type II") also yields a joined token
   ("soc2", "tls1.3", "type2"): the bare number is too short to index, and "SOC 1" must not
   look like "SOC 2". A percentage ("99.9%") is kept whole. */
function numberTokens(low) {
  const out = [];
  const joined = (word, num, separated) => {
    if (STOP.has(word) || REF_WORDS.has(word) || CJK.test(word)) return;
    // "soc2" written without a space is already a token of its own
    if (separated || num.includes(".")) out.push(word + num.replace(/\.0+$/, ""));
  };
  for (const m of low.matchAll(/(?<![\p{L}\p{N}])(\p{L}+)([ -]?)(\d{1,2}(?:\.\d{1,2})?)(?![\p{L}\p{N}]|\.\d|\s?%)/gu))
    joined(m[1], m[3], !!m[2]);
  for (const m of low.matchAll(/(?<![\p{L}\p{N}])(type|tier|level|phase|class|stage)[ -](iv|i{1,3})(?![\p{L}\p{N}])/gu))
    joined(m[1], ROMAN[m[2]], true);
  for (const m of low.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s?%/g)) out.push(m[1] + "%");
  return out;
}

/* ---------- concepts ----------
   Left of "<": names for one thing, interchangeable in a question and in a document. Right
   of it: narrower terms that count as evidence when a DOCUMENT uses them, and never the
   other way round: a policy that says "SAML" answers a question about single sign-on, but
   one that says "single sign-on" does not answer "Do you support SAML?". */
const CONCEPTS = `
  single sign on | sso | federated identity | identity federation < saml | oidc | openid connect | entra id | azure ad | okta | active directory | sign in with
  multi factor authentication | multi factor | mfa | two factor authentication | two factor | second factor | 2fa | two step verification < totp | webauthn | passkey
  penetration test | pen test | pentest | ethical hacking | intrusion test | external security test
  disaster recovery | dr | failover | fail over | bcdr < warm standby | hot standby
  warm standby | warm site | standby site | secondary site | failover site
  business continuity | bcp | continuity plan
  recovery time objective | rto | time to recover | restore service | service restored | back online
  recovery point objective | rpo | maximum data loss | data lost | lose data
  uptime | availability | downtime | outage | sla | service level
  service level agreement | sla | service level | service credit
  service credit | compensation | penalty | financial remedy | refund
  subprocessor | sub processor | subcontractor | sub contractor | fourth party | process on your behalf
  data residency | data location | data sovereignty | hosting region | hosting location | data stored | data hosted | data center location | data physically | data reside < region
  encryption at rest | encrypt at rest | data at rest < aes 256 | aes256 | disk encryption
  data in transit | encryption in transit | encrypt in transit | in transit | in flight | in motion | over the internet | over the network < tls | https
  key management | encryption key | key rotation < kms | hsm | byok
  incident response | incident management | security incident | security breach | data breach | breach notification | breach
  notify | notification | notice | inform | tell us | told | alert customer
  vulnerability management | vulnerability scan | patch management | patch | vulnerability remediation
  vulnerability | security flaw | security weakness | security hole | security bug | security defect
  remediate | fix | resolve | repair | correct
  backup | back up | snapshot < point in time recovery | copy database | database copy | copy of the database
  delete | deletion | erase | erasure | purge | destroy | disposal | dispose | sanitize | wipe
  contract termination | termination | end of contract | contract end | end of the agreement | end of the contract | offboarding | exit plan | leave | stop using
  data export | export data | data portability | extract data | data out | copy of our data
  audit log | audit trail | activity log | event log | access log | record of access | who accessed
  access control | role based access | least privilege | permission | access right | user right | privilege < rbac
  access review | recertify | recertification | reviewed every quarter | entitlement review
  user provisioning | joiner mover leaver | user lifecycle | deprovisioning | starter and leaver | joiner and leaver | leaver < scim
  password | credential | login
  personal data | personal information | pii | personally identifiable information
  data processing agreement | data processing addendum | dpa
  international transfer | cross border transfer | transfer mechanism < standard contractual clause | scc
  price | pricing | cost | fee | charge | rate card
  licensing | license | subscription | licensing model < per user | per seat | named user
  volume discount | discount | price break | tiered pricing
  payment terms | invoice | invoicing | billing < net 30 | net 45 | net 60
  contract term | contract length | term length | minimum term | initial term | contract duration < first contract | contract runs
  implementation | onboarding | rollout | roll out | go live | deployment plan | launch < customer is live | live in
  training | enablement | user education | e learning
  help desk | helpdesk | service desk | technical support | customer support | support model | support ticket | ticket
  severity | priority | criticality | urgency
  support hours | hours of coverage | hours of operation | hours of support | around the clock < 24x7 | 24 7 | business hour | working day | staffed from
  response time | response target | first response | time to respond | acknowledgement
  customer success | account manager | account management | relationship manager
  customer reference | reference customer | case study | referee
  integration | connector | plugin | plug in
  api | web service | application programming interface < rest interface | graphql
  webhook | callback | outbound event
  rate limit | throttle | request quota | api quota | cap on the number | number of api call | maximum number of request
  hosting | cloud provider | infrastructure provider < aws | azure | gcp | amazon web services | google cloud
  multi tenant | tenant isolation | data segregation | logical separation | tenant separation | data separate | separate customer | isolate
  scalability | autoscale | peak load | elasticity | scale
  monitoring | observability | alerting < siem | day and night | round the clock | watch the service
  change management | change control | release management | release process < staged release | rollback | roll back | peer review
  maintenance | maintenance window | planned downtime | scheduled downtime
  secure development | secure coding | sdlc | code review < static analysis | sast | dast | dependency scan
  background check | background screening | employment screening | vetting | vet | criminal record check < dbs check | right to work
  insurance | liability cover | indemnity cover
  accessibility | screen reader | assistive technology < wcag | vpat | section 508
  on premises | on premise | on prem | self hosted | private cloud | own data center
  sandbox | test environment | staging environment | trial environment | demo environment
  expiry date | expiration date | expire | valid until | valid through
  custom role | custom permission | role customization | customize role
  machine learning | artificial intelligence | generative ai | llm
  sustainability | carbon | net zero | environmental
  mobile app | mobile application | phone | smartphone < ios | android | iphone
  security training | security awareness | awareness training
  endpoint protection | antivirus | anti malware < edr
  data loss prevention | dlp
  third party | external party | external | independent
  information security management | isms < iso 27001
  financial statement | annual report | financial stability | years in business
  vulnerability disclosure | responsible disclosure | bug bounty`.trim().split("\n").map((line) => {
    const [names, narrower] = line.split("<").map((s) => s.split("|").map((p) => p.trim()).filter(Boolean));
    return { names, narrower: narrower || [] };
  });
const FILLERS = wordSet("the a an our your their its my his her any all this that these those");
const phraseKey = (p) => splitWords(lowText(p)).filter((w, i) => !i || !FILLERS.has(w)).map(stem).join(" ");
const PHRASES = new Map();       // stemmed phrase -> [{ id, asks }]
const PHRASE_STARTS = new Map(); // first stem -> the longest phrase starting with it, in words
CONCEPTS.forEach(({ names, narrower }, i) => {
  for (const [list, asks] of [[names, true], [narrower, false]]) for (const p of list) {
    const key = phraseKey(p), first = key.split(" ")[0];
    if (!PHRASES.has(key)) PHRASES.set(key, []);
    PHRASES.get(key).push({ id: "~" + i, asks });
    PHRASE_STARTS.set(first, Math.max(PHRASE_STARTS.get(first) || 0, key.split(" ").length));
  }
});
/* Calls visit(conceptId, firstWord, lastWord, asks) for every known phrase in a list of
   stems. Articles and possessives do not break a phrase: "export their data". */
function findConcepts(stems, visit) {
  for (let i = 0; i < stems.length; i++) {
    const longest = PHRASE_STARTS.get(stems[i]);
    if (!longest) continue;
    let key = stems[i];
    for (let n = 1, j = i; ; n++) {
      const hits = PHRASES.get(key);
      if (hits) for (const h of hits) visit(h.id, i, j, h.asks);
      if (n >= longest) break;
      do j++; while (j < stems.length && FILLERS.has(stems[j]));
      if (j >= stems.length) break;
      key += " " + stems[j];
    }
  }
}

/* What a document chunk is indexed under: stem or concept -> how often. */
function termFreqs(text) {
  const low = lowText(text), words = splitWords(low).map(lookUp), stems = words.map((w) => w.stem), tf = new Map();
  const add = (t) => tf.set(t, (tf.get(t) || 0) + 1);
  for (const w of words) if (w.topic) add(w.stem);
  numberTokens(low).forEach(add);
  findConcepts(stems, (id) => add(id));
  return tf;
}
/* What a question asks for. `terms` are its content words by stem, each with the word as the
   user wrote it: a stem such as "mobil" is no use in a gap report. `concepts` lists the known
   phrases in it with the stems they are made of. */
function readQuestion(question) {
  const low = lowText(question), words = splitWords(low), stems = words.map(stem);
  const terms = new Map(), concepts = new Map();
  // written with a digit or in capitals: a standard, a version or a named thing, not a word
  const named = new Set((String(question).match(/[\p{L}\p{N}.]*(?:\p{Lu}[\p{L}\p{N}]*\p{Lu}|\d)[\p{L}\p{N}]*/gu) || []).map(lowText));
  const add = (t, raw, soft) => { if (!terms.has(t)) terms.set(t, { raw, soft, named: named.has(raw) || /\d/.test(raw) }); };
  // two-letter words are noise unless a concept knows them ("dr")
  words.forEach((w, i) => {
    if (lookUp(w).topic || (PHRASES.has(w) && !STOP.has(w))) add(stems[i], w, SOFT.has(w) || SOFT_STEMS.has(stems[i]));
  });
  numberTokens(low).forEach((w) => add(w, w, false));
  findConcepts(stems, (id, from, to, asks) => {
    if (!asks) return;
    const c = concepts.get(id) || { stems: new Set(), raw: words.slice(from, to + 1).join(" ") };
    for (let i = from; i <= to; i++) c.stems.add(stems[i]);
    concepts.set(id, c);
  });
  return { terms, concepts };
}
const SOFT_STEMS = new Set([...SOFT].map(stem));

/* ---------- index ----------
   Postings by term, so a question only visits the chunks that contain one of its words. A
   posting is one number (chunk id x 64 + count), lists that grow move to 32-bit arrays, and
   chunk text is cut from the document when it is needed. Removing a document leaves its
   chunk ids behind as holes, skipped on read and swept once they outnumber the live ones. */
function appendTo(list, n) {     // list: { n, at }, a plain array while short
  if (list.n === list.at.length && list.n >= 64) {
    const bigger = new Uint32Array(Math.ceil(list.n * 1.5));
    bigger.set(list.at);
    list.at = bigger;
  }
  list.at[list.n++] = n;
}
function createIndex() {
  const docs = new Map();        // key -> { name, text, ids }
  let chunks = [], postings = new Map(), live = 0, words = 0;

  function add(key, name, text) {
    if (docs.has(key)) remove(key);
    const doc = { name, text, ids: [] };
    for (let i = 0; i < text.length; i += CHUNK_SIZE) {
      const id = chunks.length, tf = termFreqs(text.slice(i, i + CHUNK_SIZE + CHUNK_OVERLAP));
      let size = 0;
      for (const [term, n] of tf) {
        size += n;
        let list = postings.get(term);
        if (!list) postings.set(term, list = { n: 0, at: [] });
        appendTo(list, id * 64 + Math.min(n, 63));
      }
      chunks.push({ key, at: i, size });
      doc.ids.push(id); live++; words += size;
    }
    docs.set(key, doc);
  }
  function remove(key) {
    const doc = docs.get(key);
    if (!doc) return false;
    for (const id of doc.ids) { words -= chunks[id].size; chunks[id] = null; live--; }
    docs.delete(key);
    if (chunks.length > 2000 && live < chunks.length / 2) sweep();
    return true;
  }
  function sweep() {
    const moved = new Map(), kept = [];
    chunks.forEach((ch, id) => { if (ch) { moved.set(id, kept.length); kept.push(ch); } });
    for (const doc of docs.values()) doc.ids = doc.ids.map((id) => moved.get(id));
    for (const [term, list] of postings) {
      const next = { n: 0, at: [] };
      for (let i = 0; i < list.n; i++) { const id = moved.get(list.at[i] >>> 6); if (id !== undefined) appendTo(next, id * 64 + list.at[i] % 64); }
      if (next.n) postings.set(term, next); else postings.delete(term);
    }
    chunks = kept;
  }
  function clear() { docs.clear(); chunks = []; postings = new Map(); live = 0; words = 0; }

  function chunksWith(term) {    // how many live chunks hold the term
    const list = postings.get(term);
    let n = 0;
    if (list) for (let i = 0; i < list.n; i++) if (chunks[list.at[i] >>> 6]) n++;
    return n;
  }
  const chunkText = (ch) => docs.get(ch.key).text.slice(ch.at, ch.at + CHUNK_SIZE + CHUNK_OVERLAP);

  /* BM25: a word repeated ten times does not count ten times, and a rare word outweighs a
     common one. */
  function rank(weights) {
    const scores = new Float64Array(chunks.length), hit = [], avg = live ? words / live : 1;
    for (const [term, weight] of weights) {
      const list = postings.get(term);
      if (!list) continue;
      const df = chunksWith(term);
      const idf = Math.log(1 + (live - df + 0.5) / (df + 0.5)) * weight;
      for (let i = 0; i < list.n; i++) {
        const id = list.at[i] >>> 6, ch = chunks[id], tf = list.at[i] % 64;
        if (!ch) continue;
        if (!scores[id]) hit.push(id);
        scores[id] += idf * tf * 2.2 / (tf + 1.2 * (0.7 + 0.3 * ch.size / avg));
      }
    }
    return hit.sort((a, b) => scores[b] - scores[a] || a - b).map((id) => [id, scores[id]]);
  }

  function retrieve(question, opts) {
    const { budget = CONTEXT_BUDGET, maxChunks = MAX_CHUNKS } = opts || {};
    const { terms, concepts } = readQuestion(question);
    const weights = new Map();
    for (const [t, { soft }] of [...terms].slice(0, MAX_QUERY_TERMS)) weights.set(t, soft ? 0.5 : 1);
    for (const id of concepts.keys()) weights.set(id, 1);
    const picked = [];
    let used = 0, best = 0;
    for (const [id, score] of rank(weights)) {
      if (!best) best = score;
      // far weaker than the best match: background noise that would only be cited by accident
      if (score < best * 0.25 && picked.length >= 2) break;
      const text = chunkText(chunks[id]);
      if (used + text.length > budget) continue;
      picked.push({ key: chunks[id].key, doc: docs.get(chunks[id].key).name, score, text });
      used += text.length;
      if (picked.length >= maxChunks) break;
    }

    /* Coverage: how much of what the question asks about the documentation mentions at all.
       Terms are weighted by rarity, because a plain count hides the gap that matters: "Do you
       hold ISO 14001 certification?" shares "iso" and "certification" with an ISO 27001
       policy, and the one term that decides the answer ("14001") is the absent one. A term in
       many chunks is generic and counts for little; one in none counts in full. A term is
       also covered when the documentation has its concept under another name. */
    const df = new Map([...terms.keys()].map((t) => [t, chunksWith(t)]));
    const inKB = new Set([...concepts].filter(([id]) => chunksWith(id) > 0).map(([id]) => id));
    const viaConcept = (t) => [...inKB].some((id) => concepts.get(id).stems.has(t));
    let covered = 0, total = 0;
    const missing = [], found = [];
    for (const [t, { raw, soft, named }] of terms) {
      const n = df.get(t), known = n > 0 || viaConcept(t);
      // "SOC 1": the pair decides, and a policy about SOC 2 also contains the word "soc"
      if (known && !soft && [...terms.keys()].some((x) => x !== t && x.startsWith(t) && /^[\d.]+$/.test(x.slice(t.length)))) continue;
      const w = known ? (soft ? 0.2 : 1) / (1 + Math.max(n, 1)) : soft ? 0.1 : named ? 2 : 1;
      total += w;
      if (known) { covered += w; found.push([t, w]); } else missing.push({ raw, soft });
    }
    // a whole phrase the documentation has, under this name or another, is evidence of its own
    for (const id of concepts.keys()) {
      total += 0.5;
      if (inKB.has(id)) { covered += 0.5; found.push([id, 0.5]); }
    }
    /* One passage that holds most of what was found is evidence; the same words scattered
       over unrelated passages ("scanned" here, "forms" there) are much less. */
    let focus = 0;
    for (const c of picked) {
      const has = termFreqs(c.text);
      const here = found.reduce((a, [t, w]) => a + (has.has(t) || [...inKB].some((id) => has.has(id) && concepts.get(id).stems.has(t)) ? w : 0), 0);
      focus = Math.max(focus, covered ? here / covered : 0);
    }
    const coverage = picked.length && total ? covered / total * (0.5 + 0.5 * focus) : 0;
    return {
      context: picked.map((c) => `[Source: ${c.doc}]\n${c.text}`).join("\n\n---\n\n"),
      ranked: picked,
      sources: [...new Set(picked.map((c) => c.doc))],
      quotes: quotesFor(picked, weights),
      coverage,
      // topics first: "soc1" is documentation to add, "frequency" on its own is not
      missing: [...missing.filter((m) => !m.soft), ...missing.filter((m) => m.soft)].map((m) => m.raw),
      missingTopics: missing.filter((m) => !m.soft).map((m) => m.raw),
    };
  }

  /* The sources an answer draws on. A chunk that was sent to the model is not a citation:
     documents are taken in order of how much of the answer's own vocabulary they explain,
     until the next one adds next to nothing. An answer that shares nothing with any of them
     keeps the retrieval order, so a reviewer still sees what the model was given. */
  function cite(answer, picked) {
    const weights = new Map();
    for (const t of termFreqs(answer).keys()) {
      const n = chunksWith(t);
      if (n) weights.set(t, Math.log(1 + live / n) * (SOFT_STEMS.has(t) ? 0.3 : 1));
    }
    const byDoc = new Map();
    for (const c of picked) {
      const seen = byDoc.get(c.doc) || new Set();
      for (const t of termFreqs(c.text).keys()) if (weights.has(t)) seen.add(t);
      byDoc.set(c.doc, seen);
    }
    const left = new Map([...weights].filter(([t]) => [...byDoc.values()].some((s) => s.has(t))));
    const total = [...left.values()].reduce((a, w) => a + w, 0);
    const cited = [];
    while (total && byDoc.size && cited.length < 6) {
      let top = null, gain = 0;
      for (const [doc, seen] of byDoc) {
        let g = 0;
        for (const t of seen) g += left.get(t) || 0;
        if (g > gain) { top = doc; gain = g; }
      }
      if (!top || (cited.length && gain < total * 0.1)) break;
      cited.push(top);
      for (const t of byDoc.get(top)) left.delete(t);
      byDoc.delete(top);
    }
    if (!cited.length) return { sources: [...new Set(picked.map((c) => c.doc))], quotes: null };
    const kept = picked.filter((c) => cited.includes(c.doc)).sort((a, b) => cited.indexOf(a.doc) - cited.indexOf(b.doc));
    return { sources: cited, quotes: quotesFor(kept, weights) };
  }

  /* Does any document contain this claim? Used for claims the retrieved chunks do not back,
     so a fact that sits elsewhere in the knowledge base is not reported as invented. */
  function mentions(claim) {
    for (const { text } of docs.values()) if (claim.re.test(normClaim(text)) || (claim.alt && claim.alt.test(text))) return true;
    return false;
  }

  return { add, remove, clear, retrieve, cite, mentions, docs,
           has: (key) => docs.has(key), get size() { return docs.size; }, get chunks() { return live; } };
}

/* ---------- excerpts ----------
   The sentence of each document that best matches, shown under its citation so a reviewer
   can see what grounded the answer without opening the file. */
function quotesFor(picked, weights) {
  const best = new Map();
  for (const c of picked) {
    const q = excerptOf(c.text, weights);
    const prior = best.get(c.doc);
    if (q && (!prior || q.score > prior.score)) best.set(c.doc, q);
  }
  return [...best].map(([doc, q]) => ({ doc, text: q.text }));
}
const SENTENCE_BREAK = new RegExp([
  "(?<=[.!?])\\s+(?=[\\p{Lu}\\p{N}\"“(])",                       // the end of a sentence
  "\\n{2,}|\\n(?=\\s*(?:[-*•#]|\\d+[.)]))",                     // a paragraph or a list item
  "(?<=(?:^|\\n)(?:\\d+(?:\\.\\d+)*\\.?\\s+)?[^\\n.,;:!?]{2,60})\\n(?=[\\p{Lu}\"“(])",   // a heading: a short line with no punctuation
].join("|"), "u");
function excerptOf(text, weights) {
  let best = null;
  for (const part of String(text).split(SENTENCE_BREAK)) {
    const s = part.replace(/\s+/g, " ").replace(/^[-*•#\s]+/, "").trim();
    if (s.length < 12) continue;
    let score = 0;
    for (const t of termFreqs(s).keys()) score += weights.get(t) || 0;
    // a long run of text gathers matches by size alone
    score /= 1 + Math.max(0, s.length - 240) / 240;
    if (!/[.!?”"]$/.test(s)) score *= 0.85;      // a heading names the topic, a sentence says something about it
    if (score > (best ? best.score : 0)) best = { text: s, score };
  }
  if (best && best.text.length > 240) best.text = best.text.slice(0, 240).replace(/\s+\S*$/, "") + "…";
  return best;
}

/* ---------- claims ----------
   Pulls the specific claims out of an answer (figures, durations, percentages, standards
   such as "ISO 27001", acronyms, proper nouns) and checks each against the material it may
   come from: the retrieved documentation and the question itself. An unsupported specific is
   the kind of invention that sinks a response: a made-up SLA, a certification you do not
   hold, a partner that does not exist. It is lexical: a false claim with no specifics in it
   ("we are fully compliant") passes, so every answer still needs a human read.

   One fact gets written many ways: "AES-256-GCM" and "AES 256 GCM", "1,000", "1000" and
   "1k", "three regions" and "3 regions", "4 hours" and "4 business hours", a full stop after
   "TLS 1.1", a cell under a "Minimum seats" column, a spelled-out name whose acronym is in
   the text ("Consumer Price Index" for "CPI"), and the other way round ("RTO" for "recovery
   time objective"). */
const UNITS = "(?:%|percent|ms|milliseconds?|seconds?|minutes?|hours?|days?|weeks?|months?|years?|" +
  "characters?|chars?|users?|seats?|requests?|events?|roles?|regions?|zones?|replicas?|bit|gb|tb|mb|x)";
const WORD_NUMBERS = table({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, twenty: 20, thirty: 30, sixty: 60, ninety: 90 });
const NUMBER_WORDS = Object.fromEntries(Object.entries(WORD_NUMBERS).map(([w, n]) => [String(n), w]));
/* Acronyms that are vocabulary, not claims. "Our SLA is 99.999%" invents the figure, not the
   word SLA. Standards, products and controls (SAML, SCIM, KMS, ISO, SOC, TLS...) are
   deliberately not here: asserting one of those is a claim. */
const GENERIC_ACRONYMS = new Set(("SLA SLAS API APIS SAAS RFP RFI RFQ IT HR UI UX SDK SDKS URL HTTP HTTPS SSO MFA PDF CSV " +
  "DOCX XLSX NDA FAQ KPI KPIS QA UAT ROI TCO CI CD IAM PII DR BCP DPA DPO GDPR CRM ERP ETA TBC TBD OK AM PM US USA UK EU").split(" "));

/* Acronyms an answer may use where a document spells the name out. This way round takes a
   list: over a whole knowledge base, the initials of some few words in a row spell anything. */
const SPELLED_OUT = table({
  AES: "advanced encryption standard", BYOK: "bring your own key", CDN: "content delivery network",
  DAST: "dynamic application security testing", DLP: "data loss prevention", EDR: "endpoint detection and response",
  HSM: "hardware security module", IDS: "intrusion detection system", IPS: "intrusion prevention system",
  ISMS: "information security management system", KMS: "key management (?:service|system)",
  MDM: "mobile device management", MSA: "master services agreement", OIDC: "openid connect",
  PAM: "privileged access management", PITR: "point in time recovery", RBAC: "role based access control",
  RPO: "recovery point objective", RTO: "recovery time objective", SAML: "security assertion markup language",
  SAST: "static application security testing", SCC: "standard contractual clauses?",
  SCIM: "system for cross domain identity management", SDLC: "(?:software|secure|system) development life ?cycle",
  SIEM: "security information and event management", SOW: "statement of work", TAM: "technical account manager",
  TLS: "transport layer security", TOTP: "time based one time password", VPC: "virtual private cloud",
  VPN: "virtual private network", WAF: "web application firewall", WCAG: "web content accessibility guidelines",
});

const normClaim = (s) => String(s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ");
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SEP = "[\\s-]*";               // "AES-256-GCM", "AES 256" and "AES256" are the same claim
const QUAL = "(?:[a-z]+[\\s-]+)?";   // one qualifier between figure and unit: "4 business hours"
const NUM_END = "(?!\\d|\\.\\d)";    // not the start of a longer number; "TLS 1.1." ends a sentence

/* Every way a figure gets written: 10000 = 10,000 = 10 000 = 10k, 3 = three. */
function numAlt(n) {
  const [int, frac] = n.split(".");
  const grouped = int.replace(/\B(?=(?:\d{3})+$)/g, "[,\\s]?");
  const alts = [grouped + (frac ? "\\." + reEscape(frac) : "")];
  if (!frac && NUMBER_WORDS[int]) alts.push(NUMBER_WORDS[int]);
  if (!frac && /000$/.test(int) && int.length <= 6) alts.push(int.slice(0, -3) + "\\s?k(?![a-z])");
  if (!frac && /000000$/.test(int)) alts.push(int.slice(0, -6) + "\\s?m(?![a-z])");
  return alts.length > 1 ? "(?:" + alts.join("|") + ")" : alts[0];
}
function splitSentences(text) {
  return String(text || "")
    .replace(/\s*\n\s*(?:[-*•]|\d+[.)])\s+/g, ". ")    // a list item is a sentence of its own
    .replace(/([^.!?:\s])[ \t]*\n\s*\n/g, "$1. ")      // so is a paragraph that ends without punctuation
    .replace(/[*_`]+/g, "")                            // markdown emphasis is not part of a claim
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"(])/).map((s) => s.trim()).filter(Boolean);
}
/* The context and the question, plus every cell of a comma-separated table paired with its
   column header, so a "5" in the "Minimum seats" column supports the claim "5 seats". */
function supportText(context, question) {
  const pairs = [];
  let header = null;
  // a header has short cells with no sentence punctuation; a prose line with commas does not
  const looksLikeHeader = (cells) => cells.length >= 4 && cells.every((c) => c.trim().length <= 40 && !/[.!?] /.test(c));
  for (const line of String(context || "").split(/\r?\n/)) {
    const cells = line.split(",");
    if (header && cells.length === header.length) {
      cells.forEach((cell, i) => {
        const h = header[i].trim(), v = cell.trim();
        if (h && v) pairs.push(v + " " + h + ". " + h + " " + v + ".");
      });
    } else header = looksLikeHeader(cells) ? cells : null;
  }
  if (/\b24\s?[x/]\s?7\b/i.test(context + " " + question)) pairs.push("24 hours a day, 7 days a week");
  return [String(context || ""), String(question || ""), ...pairs].join("\n");
}
/* Each claim is { token, kind, re, alt }: `re` tests normalised text, and the optional `alt`
   tests the raw text (an acronym must appear in capitals to count). */
function extractClaims(sentence) {
  const found = new Map();
  const add = (token, kind, re, alt) => { if (!found.has(token)) found.set(token, { token, kind, re, alt }); };
  // 1. name and number: ISO 27001, SOC 2, TLS 1.3, AES-256. The number belongs to the pair, or
  //    "ISO 14001" would be reported twice.
  const consumed = [];
  for (const m of sentence.matchAll(/\b([A-Z][A-Za-z]{1,14})[ -](\d[\d.]*[A-Za-z]?)\b/g)) {
    const before = sentence.slice(0, m.index).trim();
    // "Requires 5 seats" at the start of a sentence is prose; ISO, SOC and TLS keep their
    // capitals wherever they sit, so all-caps names count everywhere
    if ((!before || /[.!?:]$/.test(before)) && !/^[A-Z0-9]+$/.test(m[1])) continue;
    add(m[1] + " " + m[2], "standard", new RegExp("\\b" + reEscape(m[1].toLowerCase()) + SEP + reEscape(m[2].toLowerCase()) + NUM_END));
    consumed.push([m.index, m.index + m[0].length]);
  }
  // 2. numbers with a unit or percent ("24 hours", "15-minute"), decimals, and any figure of
  //    three digits or more
  const numRe = new RegExp("(?<![A-Za-z\\d.-])(\\d[\\d,]*(?:\\.\\d+)?)(?:[\\s-]?(?:[a-z]+[\\s-])?(" + UNITS + "))?(?![\\d,.]*\\d)", "gi");
  for (const m of sentence.matchAll(numRe)) {
    if (consumed.some(([s, e]) => m.index >= s && m.index < e)) continue;
    const n = m[1].replace(/,/g, ""), unit = m[2] ? m[2].toLowerCase() : "";
    if (!unit && !n.includes(".") && n.length < 3) continue;   // "2 of", "three roles": too weak to be evidence
    if (unit === "%" || unit === "percent") add(n + "%", "figure", new RegExp("(?<![\\d.])" + numAlt(n) + "\\s?(?:%|percent)"));
    else if (unit) add(n + " " + unit, "figure", new RegExp("(?<![\\d.])" + numAlt(n) + SEP + QUAL + reEscape(unit.replace(/s$/, ""))));
    else add(n, "figure", new RegExp("(?<![\\d.])" + numAlt(n) + NUM_END));
  }
  // 3. word numbers with a unit: "four hours", "three business days"
  const wordRe = new RegExp("\\b(" + Object.keys(WORD_NUMBERS).join("|") + ")\\s+(?:[a-z]+\\s+)?(" + UNITS + ")\\b", "gi");
  for (const m of sentence.matchAll(wordRe)) {
    const n = String(WORD_NUMBERS[m[1].toLowerCase()]), unit = m[2].toLowerCase();
    add(n + " " + unit, "figure", new RegExp("(?<![\\d.])" + numAlt(n) + SEP + QUAL + reEscape(unit.replace(/s$/, ""))));
  }
  // 4. acronyms: SAML, SCIM, KMS, SIEM, S3
  for (const m of sentence.matchAll(/\b([A-Z]{2,6}\d{0,2})\b/g)) {
    if (GENERIC_ACRONYMS.has(m[1]) || consumed.some(([s, e]) => m.index >= s && m.index < e)) continue;
    const spelled = SPELLED_OUT[m[1]] ? "|" + SPELLED_OUT[m[1]].replace(/ (?!\?)/g, "[\\s-]+") : "";
    add(m[1], "acronym", new RegExp("\\b(?:" + reEscape(m[1].toLowerCase()) + spelled + ")\\b"));
  }
  // 5. proper nouns away from the start of a sentence: Okta, Cure53, Microsoft Entra ID. Two or
  //    more capitalised words are also supported by their acronym in capitals.
  for (const m of sentence.matchAll(/\b([A-Z][a-z]+(?:-[A-Za-z]+)*(?:\s(?:[A-Z][a-z]+(?:-[A-Za-z]+)*|[A-Z]{2,}))*)\b/g)) {
    const before = sentence.slice(0, m.index).trim();
    if (!before || /[.!?:]$/.test(before)) continue;
    if (/^(?:The|Our|We|Yes|No|Partially|This|These|It|All|Each|Every)$/.test(m[1])) continue;
    const phrase = "\\b" + reEscape(m[1].toLowerCase()).replace(/[ -]+/g, "[\\s-]+") + "\\b";
    const caps = m[1].split(/[\s-]+/).filter((w) => /^[A-Z]/.test(w));
    const initials = caps.length >= 3 ? caps.map((w) => w[0]).join("") : "";
    add(m[1], "name", new RegExp(phrase), initials ? new RegExp("\\b" + initials + "\\b") : null);
  }
  return [...found.values()];
}
/* checkClaims(answer, context, question, index?) -> { claims: [{ token, kind, supported }],
   unsupported: [token], sentences, flagged }. With an index, a claim the context lacks is
   looked up in the whole knowledge base before it is reported. */
function checkClaims(answer, context, question, index) {
  const support = supportText(context, question), low = normClaim(support);
  const sentences = splitSentences(answer), seen = new Map();
  let flagged = 0;
  for (const s of sentences) {
    let bad = false;
    for (const c of extractClaims(s)) {
      if (!seen.has(c.token)) {
        const supported = c.re.test(low) || !!(c.alt && c.alt.test(support)) || !!(index && index.mentions(c));
        seen.set(c.token, { token: c.token, kind: c.kind, supported });
      }
      if (!seen.get(c.token).supported) bad = true;
    }
    if (bad) flagged++;
  }
  const claims = [...seen.values()];
  return { claims, unsupported: claims.filter((c) => !c.supported).map((c) => c.token), sentences: sentences.length, flagged };
}

/* ---------- prompt ---------- */
const TYPE_RULES = table({
  compliance: 'This is a COMPLIANCE question: open with a one-word verdict ("Yes.", "No." or "Partially."), then substantiate in a short paragraph. Only answer "Yes" if the reference material supports it.',
  technical: "This is a TECHNICAL question: be concrete about architecture, standards and mechanisms; evaluators are engineers. Avoid marketing language.",
  commercial: "This is a COMMERCIAL question: describe the pricing/licensing model and flexibility without quoting exact figures unless they appear in the reference material.",
  narrative: "This is a NARRATIVE question: tell a credible, client-focused story about capability and approach.",
});
function buildPrompt(question, retrieval, opts) {
  // the tone lands inside the instructions: one short line of plain text, whatever was sent
  const tone = (typeof opts.tone === "string" ? opts.tone.replace(/\s+/g, " ").trim().slice(0, 80) : "") || "professional and precise";
  const words = Math.min(Math.max(parseInt(opts.max_words, 10) || 220, 20), 500);
  const typeRule = (typeof opts.type === "string" && TYPE_RULES[opts.type]) || "";
  return `You are a senior proposal writer for a SaaS vendor, drafting an answer to one RFP question.

Write in first-person plural ("we", "our platform"), tone: ${tone}. Target about ${words} words. ${typeRule} Be specific and confident; never invent certifications, customers, SLAs or numbers that are not in the reference material. If the reference material doesn't cover something, answer at the level it supports and note what can be confirmed on request. Respond with the answer text only: no headings, no preamble.

REFERENCE MATERIAL FROM OUR DOCUMENTATION:
${retrieval.context || "(No matching documentation found. Write a competent generic SaaS response and clearly hedge specifics.)"}

RFP QUESTION${opts.ref ? ` (${String(opts.ref).slice(0, 60)})` : ""}: ${question}`;
}
/* ==== end of answer core ============================================================= */

/* ================================================================
   Knowledge base
================================================================ */
const KB = createIndex();        // document key -> text, chunked and indexed (see the answer core)
const kbFiles = new Map();       // document key -> the kb/ file that backs it (documents from DATA_FILE have none)

/* Names the boot scanner deliberately skips: persisting a document under one of them
   would clobber a folder doc and the document itself would vanish on the next restart. */
const RESERVED_NAMES = /^(README\.txt|countersign-data\.json)$/i;
/* The file name a pushed document is stored under. Replacing characters or cutting a long
   name loses information, so two different names ("Policy (2024).pdf", "Policy [2024].pdf")
   could land on one file and silently overwrite each other: such names get a short hash
   of the original. Applying it to its own output changes nothing. */
const canonicalName = (name) => {
  const raw = String(name);
  const cleaned = raw.replace(/[^a-zA-Z0-9 ._~-]/g, "_");
  const ext = (/\.(txt|md|csv|json)$/i.exec(cleaned) || [""])[0];
  let stem = cleaned.slice(0, cleaned.length - ext.length);
  if (cleaned !== raw || stem.length > 120 || !stem) {
    const tag = crypto.createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 8);
    stem = (stem || "doc").slice(0, 111) + "~" + tag;
  }
  const named = stem + (ext || ".txt");
  return RESERVED_NAMES.test(named) ? "_" + named : named;
};
// The name the scheme above replaced, so files stored by an older engine are still found.
const legacyName = (name) => {
  const safe = String(name).replace(/[^a-zA-Z0-9 ._-]/g, "_").slice(0, 120) || "doc";
  const named = /\.(txt|md|csv|json)$/i.test(safe) ? safe : safe + ".txt";
  return RESERVED_NAMES.test(named) ? "_" + named : named;
};
function addDoc(name, text, persist) {
  // CRLF and LF copies of one file must chunk identically: chunks are cut by length
  text = String(text).replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim();
  const rawChars = text.length;
  text = text.slice(0, MAX_DOC_CHARS);
  if (!text) return false;
  // persisted docs are stored under their canonical filename, so use the same
  // key in memory: /forget and re-ingest then behave identically across restarts
  const key = persist ? canonicalName(name) : String(name);
  // A pushed document replaces any copy loaded under its original name (from DATA_FILE,
  // or a kb/ file whose name is not canonical) or stored under the older naming scheme;
  // keeping both indexes the text twice.
  if (persist) {
    for (const prior of new Set([String(name), legacyName(name)])) {
      if (prior === key || !KB.remove(prior)) continue;
      const old = kbFiles.get(prior);
      if (old && old !== key) { try { fs.unlinkSync(path.join(KB_DIR, old)); } catch (e) {} }
      kbFiles.delete(prior);
    }
  }
  KB.add(key, key, text);
  let persisted = null;
  if (persist) {
    try {
      fs.mkdirSync(KB_DIR, { recursive: true });
      writeAtomic(path.join(KB_DIR, key), text);
      kbFiles.set(key, key);
      persisted = true;
    } catch (e) { console.warn("[kb] persist failed:", e.message); persisted = false; }
  }
  return { key, persisted, chars: text.length, truncated: rawChars > text.length };
}

function loadKnowledgeBase() {
  // 1. workspace export from the web app
  const fromData = new Map();   // canonical name -> DATA_FILE document name
  const loaded = (name, stored) => {
    if (stored && stored.truncated) console.warn(`[kb] ${name}: only the first ${MAX_DOC_CHARS} characters are indexed`);
    return stored;
  };
  let raw = null;
  try { raw = fs.readFileSync(DATA_FILE, "utf8"); } catch (e) { /* file absent is fine */ }
  if (raw !== null) {
    let ws = null;
    try { ws = JSON.parse(raw); } catch (e) { console.warn(`[kb] ${path.basename(DATA_FILE)} is not valid JSON and was ignored: ${e.message}`); }
    if (ws && Array.isArray(ws.docs)) {
      for (const d of ws.docs) if (d && d.name && d.text && loaded(d.name, addDoc(d.name, d.text, false))) {
        fromData.set(canonicalName(d.name), String(d.name));
        fromData.set(legacyName(d.name), String(d.name));
      }
      console.log(`[kb] loaded ${ws.docs.length} docs from ${path.basename(DATA_FILE)}`);
    } else if (ws) console.warn(`[kb] ${path.basename(DATA_FILE)} has no docs array and was ignored`);
  }
  // 2. plain-text directory
  let names = [];
  try { names = fs.readdirSync(KB_DIR); } catch (e) { /* dir absent is fine */ }
  for (const f of names) {
    if (!/\.(txt|md|csv|json)$/i.test(f)) continue;
    if (/^countersign-data\.json$/i.test(f) || /^README\.txt$/i.test(f)) continue; // workspace exports & folder docs aren't KB sources
    try {
      if (!loaded(f, addDoc(f, fs.readFileSync(path.join(KB_DIR, f), "utf8"), false))) continue;
    } catch (e) { console.warn(`[kb] skipped ${f}: ${e.message}`); continue; }   // one unreadable entry must not end the scan
    kbFiles.set(f, f);
    // a pushed copy of a DATA_FILE document supersedes it
    const dup = fromData.get(f) ?? fromData.get(canonicalName(f));
    if (dup !== undefined && dup !== f) KB.remove(dup);
  }
  console.log(`[kb] indexed ${KB.size} docs -> ${KB.chunks} chunks`);
}

/* Write a kb/ file through a temporary name and a rename, so a process ended mid-write
   (a service stop, a power cut) leaves the old file or the new one, never half of one.
   The loader only reads .txt/.md/.csv/.json names, so a stray temporary file is never
   indexed. Windows can refuse the rename while a scanner holds the file: write in place then. */
function writeAtomic(file, text) {
  const tmp = `${file}.tmp${process.pid}`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) {}
    fs.writeFileSync(file, text);
  }
}

/* ================================================================
   Generation
================================================================ */
/* Gemini behind the same Messages API shape, so the routes and the web app need no change.
   Thought parts are dropped; safety and recitation stops become a refusal. */
const GEMINI_REFUSALS = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"]);
const blockText = (c) => typeof c === "string" ? c
  : Array.isArray(c) ? c.map((b) => (b && b.type === "text" && typeof b.text === "string" ? b.text : "")).join("") : "";

async function callGemini(body) {
  const request = {
    contents: body.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: blockText(m.content) }] })),
    generationConfig: { maxOutputTokens: body.max_tokens },
    ...(body.system ? { systemInstruction: { parts: [{ text: blockText(body.system) }] } } : {}),
  };
  let r, text;
  try {
    // key in a header, never the query string, so it stays out of URLs and logs
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(120_000),
    });
    text = await r.text();
  } catch (err) {
    return { status: 504, text: JSON.stringify({ error: { type: "timeout", message: "Upstream timed out or aborted: " + err.message } }) };
  }
  let data;
  try { data = JSON.parse(text); } catch (e) { return { status: 502, text: JSON.stringify({ error: { type: "api_error", message: "Bad upstream response" } }) }; }
  if (r.status !== 200) {
    const message = (data.error && data.error.message) || "Gemini API error " + r.status;
    return { status: r.status, text: JSON.stringify({ error: { type: "api_error", message } }) };
  }
  const cand = (data.candidates || [])[0] || {};
  const reason = cand.finishReason || (data.promptFeedback && data.promptFeedback.blockReason) || "";
  const out = ((cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
  const refused = GEMINI_REFUSALS.has(reason) || (!cand.content && !!(data.promptFeedback && data.promptFeedback.blockReason));
  const usage = data.usageMetadata || {};
  return { status: 200, text: JSON.stringify({
    type: "message", role: "assistant", model: MODEL,
    content: out ? [{ type: "text", text: out }] : [],
    stop_reason: refused ? "refusal" : reason === "MAX_TOKENS" ? "max_tokens" : "end_turn",
    ...(refused ? { stop_details: { category: reason.toLowerCase() } } : {}),
    usage: { input_tokens: usage.promptTokenCount || 0, output_tokens: usage.candidatesTokenCount || 0 },
  }) };
}

async function callClaude(body) {
  if (PROVIDER === "gemini") return callGemini(body);
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    const text = await r.text();
    return { status: r.status, text };
  } catch (err) {
    return { status: 504, text: JSON.stringify({ error: { type: "timeout", message: "Upstream timed out or aborted: " + err.message } }) };
  }
}

/* Text of a Messages API response. A refusal, or a response that spent its whole
   budget before writing text, is an error: returning "" as an answer hides it. */
function answerText(data) {
  const text = (data.content || []).map(b => (b.type === "text" ? b.text : "")).join("").trim();
  if (data.stop_reason === "refusal") {
    const category = data.stop_details && data.stop_details.category;
    throw new Error("Model declined to answer" + (category ? " (" + category + ")" : ""));
  }
  if (!text) throw new Error(data.stop_reason === "max_tokens"
    ? "Model ran out of output tokens before answering" : "Model returned an empty answer");
  return text;
}

/* An answer with what a reviewer needs beside it: the sources it draws on, the sentence that
   grounds each, how much of the question the documentation covers, and any specific claim
   (a figure, a standard, a name) that no document backs. */
const round2 = (x) => Math.round(x * 100) / 100;
function reviewed(question, answer, retrieval) {
  const cited = KB.cite(answer, retrieval.ranked);
  return {
    answer,
    sources: cited.sources,
    quotes: cited.quotes || retrieval.quotes,
    coverage: round2(retrieval.coverage),
    chunks_used: retrieval.ranked.length,
    missing_terms: retrieval.missingTopics,
    unsupported: checkClaims(answer, retrieval.context, question, KB).unsupported,
  };
}

/* ================================================================
   HTTP server
================================================================ */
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
const fail = (res, code, message, headers) => send(res, code, { error: { type: "engine_error", message } }, headers);

const questionOk = (q) => typeof q === "string" && q.trim().length >= 3 && q.length <= MAX_QUESTION_CHARS;
const messagesOk = (m) => Array.isArray(m) && m.length > 0 && m.every((x) => x && typeof x === "object" && !Array.isArray(x));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NEEDS_MODEL = new Set(["/answer", "/batch", "/proxy"]);
const CHANGES_KB  = new Set(["/ingest", "/forget"]);

const routes = {
  "/answer": async (res, body) => {
    if (!questionOk(body.question))
      return fail(res, 400, `Provide { question: string } of at most ${MAX_QUESTION_CHARS} characters`);
    const retrieval = KB.retrieve(body.question);
    const up = await callClaude({
      model: MODEL,
      max_tokens: ANSWER_MAX_TOKENS,
      messages: [{ role: "user", content: buildPrompt(body.question, retrieval, { type: body.type, tone: body.tone, max_words: body.max_words }) }],
    });
    if (up.status !== 200) return send(res, up.status, up.text);
    let data;
    try { data = JSON.parse(up.text); } catch (e) { return fail(res, 502, "Bad upstream response"); }
    let answer;
    try { answer = answerText(data); } catch (e) { return fail(res, 502, e.message); }
    send(res, 200, { ...reviewed(body.question, answer, retrieval), model: MODEL });
  },

  "/search": async (res, body) => {
    if (typeof body.query !== "string" || body.query.length > MAX_QUESTION_CHARS)
      return fail(res, 400, `Provide { query: string } of at most ${MAX_QUESTION_CHARS} characters`);
    const k = Math.min(Math.max(parseInt(body.k, 10) || 5, 1), 20);
    // the budget must follow k, or a large k silently returned fewer chunks
    const r = KB.retrieve(body.query, { budget: (CHUNK_SIZE + CHUNK_OVERLAP) * k, maxChunks: k });
    send(res, 200, {
      query: body.query,
      coverage: round2(r.coverage),
      sources: r.sources,
      quotes: r.quotes,
      missing_terms: r.missingTopics,
      chunks: r.ranked.map((c) => `[Source: ${c.doc}]\n${c.text}`),
    });
  },

  "/docs": async (res, body) => {
    // the list, or one document's text: what a reviewer opens from a citation
    if (body.name === undefined)
      return send(res, 200, { docs: [...KB.docs].map(([name, d]) => ({ name, chars: d.text.length })) });
    const key = typeof body.name === "string" && [body.name, canonicalName(body.name), legacyName(body.name)].find((n) => KB.has(n));
    if (!key) return fail(res, 404, "No such document");
    send(res, 200, { name: key, text: KB.docs.get(key).text });
  },

  "/ingest": async (res, body, caller) => {
    if (typeof body.name !== "string" || !body.name.trim() || typeof body.text !== "string")
      return fail(res, 400, "Provide { name: string, text: string } (parse binary formats client-side or via the web app)");
    // a document already indexed under any of its names is an update, not a new one
    const prior = [...new Set([body.name, canonicalName(body.name), legacyName(body.name)])].filter((n) => KB.has(n));
    if (!prior.length && KB.size >= MAX_DOCS)
      return fail(res, 413, `The knowledge base is full (${MAX_DOCS} documents). Forget one first, or raise MAX_DOCS`);
    let total = 0;
    for (const [key, d] of KB.docs) if (!prior.includes(key)) total += d.text.length;
    if (total + Math.min(body.text.length, MAX_DOC_CHARS) > MAX_TOTAL_CHARS)
      return fail(res, 413, `The knowledge base would exceed ${MAX_TOTAL_CHARS} characters. Forget documents first, or raise MAX_TOTAL_CHARS`);
    const stored = addDoc(body.name, body.text, true);
    if (!stored) return fail(res, 400, "Document text is empty");
    console.log(`[kb] ${caller.name} stored ${stored.key} (${stored.chars} characters)`);
    // report truncation and persistence honestly: a silent ok:true here means the
    // caller believes the whole document is indexed and will survive a restart
    send(res, 200, {
      ok: true, name: stored.key, chars: stored.chars,
      truncated: stored.truncated, max_doc_chars: MAX_DOC_CHARS,
      persisted: stored.persisted,
      docs: KB.size, chunks: KB.chunks,
    });
  },

  "/forget": async (res, body, caller) => {
    // A missing name must not fall through to canonicalName("") -> "doc.txt" and
    // delete an unrelated document.
    if (typeof body.name !== "string" || !body.name.trim())
      return fail(res, 400, "Provide { name: string }");
    // Resolve the key we actually removed, and only unlink the file backing THAT key.
    // A document from the workspace export has no file, so forgetting it never removes
    // a same-named file that belongs to a different document.
    const key = [body.name, canonicalName(body.name), legacyName(body.name)].find((n) => KB.remove(n));
    if (!key) return fail(res, 404, "No such document");
    let removedFile = false;
    const file = kbFiles.get(key);
    if (file) {
      try { fs.unlinkSync(path.join(KB_DIR, file)); removedFile = true; } catch (e) {}
      kbFiles.delete(key);
    }
    console.log(`[kb] ${caller.name} removed ${key}`);
    send(res, 200, { ok: true, name: key, docs: KB.size, file_removed: removedFile });
  },

  "/batch": async (res, body, caller) => {
    const items = Array.isArray(body.questions) ? body.questions : null;
    if (!items || !items.length)
      return fail(res, 400, "Provide { questions: [{ question, ref?, id?, type?, tone?, max_words? }] }");
    if (items.length > MAX_BATCH) return fail(res, 400, `Max ${MAX_BATCH} questions per batch`);
    for (const [i, it] of items.entries())
      if (!questionOk(it && it.question))
        return fail(res, 400, `questions[${i}].question must be a string of 3-${MAX_QUESTION_CHARS} characters`);

    const streaming = body.stream !== false;   // default: stream NDJSON lines as answers complete
    const t0 = Date.now();
    let closed = false;
    res.on("close", () => { closed = true; });

    const results = [];
    const emit = (obj) => {
      if (streaming) { if (!closed) res.write(JSON.stringify(obj) + "\n"); }
      else if (obj.kind === "answer" || obj.kind === "error") results.push(obj);
    };

    if (streaming) {
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Access-Control-Allow-Origin": ALLOW_ORIGIN,
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",             // nginx would hold the answers back until the end
        "X-Content-Type-Options": "nosniff",
      });
      emit({ kind: "start", total: items.length, model: MODEL, concurrency: CONCURRENCY });
    }

    let cursor = 0, ok = 0, failed = 0;
    // the caller's rate limit sets the pace of a batch; it does not fail part of it
    async function paced() {
      for (let wait; !closed && (wait = waitFor(caller)); ) await sleep(wait * 1000);
      return !closed;
    }

    async function processItem(i) {
      const it = items[i];
      const t = Date.now();
      const retrieval = KB.retrieve(it.question);
      // per-item values override the batch-level defaults (documented in ENGINE.md)
      const opts = { type: it.type ?? body.type, tone: it.tone ?? body.tone, max_words: it.max_words ?? body.max_words };
      const payload = () => ({
        model: MODEL, max_tokens: ANSWER_MAX_TOKENS,
        messages: [{ role: "user", content: buildPrompt(it.question, retrieval, opts) }],
      });
      const failure = (status, message) => {
        failed++;
        emit({ kind: "error", index: i, id: it.id, ref: it.ref, question: it.question, status, message });
      };
      let up = await callClaude(payload());
      if ((up.status === 429 || up.status >= 500) && !closed) {   // one retry on rate-limit/overload
        await sleep(2000);
        if (!(await paced())) return;
        up = await callClaude(payload());
      }
      if (up.status !== 200) {
        let message = "Upstream " + up.status;
        try { message += ": " + JSON.parse(up.text).error.message; } catch (e) {}
        return failure(up.status, message);
      }
      let answer;
      try { answer = answerText(JSON.parse(up.text)); }
      catch (e) { return failure(502, e instanceof SyntaxError ? "Bad upstream response" : e.message); }
      ok++;
      emit({ kind: "answer", index: i, id: it.id, ref: it.ref, question: it.question, ...reviewed(it.question, answer, retrieval), ms: Date.now() - t });
    }

    async function worker() {
      while (cursor < items.length && await paced()) {
        const i = cursor++;
        if (i < items.length) await processItem(i);
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));

    const done = { kind: "done", total: items.length, succeeded: ok, failed, elapsed_ms: Date.now() - t0 };
    if (streaming) { if (!closed) { res.write(JSON.stringify(done) + "\n"); res.end(); } }
    else send(res, 200, { ...done, results: results.sort((a, b) => a.index - b.index) });
  },

  "/proxy": async (res, body) => {  // web-app compatibility: raw pass-through
    if (!messagesOk(body.messages)) return fail(res, 400, "Body must be Anthropic /v1/messages JSON");
    const up = await callClaude({
      model: MODEL,
      // The cap must stay above the app's largest request (question extraction returns a long
      // JSON array); 1024 truncated that JSON mid-array.
      // a missing, zero, negative or non-numeric max_tokens falls back to the cap (the API rejects < 1)
      max_tokens: Math.min(Math.max(parseInt(body.max_tokens, 10) || 0, 0) || PROXY_MAX_TOKENS, PROXY_MAX_TOKENS),
      messages: body.messages,
      ...(typeof body.system === "string" ? { system: body.system } : {}),
    });
    send(res, up.status, up.text);
  },
};

function handle(req, res) {
  const url = req.url.split("?")[0];
  const refusal = browserRefusal(req);
  if (refusal) return fail(res, 403, refusal);
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": ALLOW_ORIGIN,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Team-Token",
      "Access-Control-Max-Age": "86400",
    });
    return res.end();
  }
  if (req.method === "GET" && url === "/health")
    return send(res, 200, { ok: true, ready: !!API_KEY, docs: KB.size, chunks: KB.chunks, provider: PROVIDER, model: MODEL, token_required: TOKEN_REQUIRED });
  if (req.method !== "POST" || !Object.hasOwn(routes, url)) return fail(res, 404, "Unknown endpoint");
  if (!API_KEY && NEEDS_MODEL.has(url)) return fail(res, 500, "Server not configured: set " + KEY_VAR);
  const caller = callerOf(req);
  if (!caller) return setTimeout(() => fail(res, 401, "Missing or wrong team token"), WRONG_TOKEN_DELAY);
  if (CHANGES_KB.has(url) && !caller.write) return fail(res, 403, "This token can ask questions but cannot change the knowledge base");
  // A cross-site page can POST text/plain without a CORS preflight. Requiring JSON forces
  // the preflight, so ALLOW_ORIGIN actually decides who can change the knowledge base.
  if (!/^application\/json\b/i.test(req.headers["content-type"] || ""))
    return fail(res, 415, "Send the body as Content-Type: application/json");

  const maxBytes = url === "/ingest" ? MAX_INGEST_BYTES : MAX_BODY_BYTES;
  let size = 0;
  const chunks = [];
  req.on("data", (c) => {
    size += c.length;
    if (res.writableEnded) {                     // 413 already sent: drain so the client can read it,
      if (size > maxBytes * 8) req.destroy();    // but hard-stop a runaway upload
      return;
    }
    if (size > maxBytes) {
      chunks.length = 0;
      fail(res, 413, "Request too large");       // destroying here would RST before the 413 arrives
      return;
    }
    chunks.push(c);
  });
  req.on("end", async () => {
    if (res.writableEnded) return;
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
    catch { return fail(res, 400, "Invalid JSON"); }
    // `null`, `[]` and bare scalars all parse fine but would blow up on property access
    if (body === null || typeof body !== "object" || Array.isArray(body))
      return fail(res, 400, "Body must be a JSON object");
    if (NEEDS_MODEL.has(url) && url !== "/batch") {
      const wait = waitFor(caller);
      if (wait) return fail(res, 429, `Rate limit of ${RATE_LIMIT} model calls a minute reached. Try again in ${wait} s`, { "Retry-After": String(wait) });
    }
    try { await routes[url](res, body, caller); }
    catch (err) {
      if (res.headersSent) { try { res.end(); } catch (e) {} }
      else if (!res.writableEnded) fail(res, 502, "Engine error: " + err.message);
    }
  });
}

if (require.main === module) {
  if (!isLoopback(HOST) && !TOKEN_REQUIRED && !ALLOW_NO_TOKEN) {
    console.error(`Refusing to listen on ${HOST} without COUNTERSIGN_TOKEN: anyone who can reach the port ` +
      "could spend your API key and rewrite the knowledge base. Set COUNTERSIGN_TOKEN, or ALLOW_NO_TOKEN=1 to accept that.");
    process.exit(1);
  }
  loadKnowledgeBase();
  http.createServer(handle)
    .on("error", (e) => {
      console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is already in use. Stop the other program, or set PORT to another number` : e.message);
      process.exit(1);
    })
    .listen(PORT, HOST, () =>
      console.log(
        `Countersign Engine on http://${HOST}:${PORT}  ·  ${KB.size} docs / ${KB.chunks} chunks` +
        (TOKEN_REQUIRED ? "  ·  token required" : "  ·  WARNING: no team token set" +
          (ORIGIN_CONFIGURED ? "" : " (browser requests from other origins are refused)")) +
        (API_KEY ? "" : `  ·  WARNING: ${KEY_VAR} is not set, so answers will fail`)
      )
    );
} else {
  // Required as a module: server.js mounts the request handler, and the eval harness uses the
  // pipeline without touching the filesystem or opening a port.
  module.exports = { handle, loadKnowledgeBase, addDoc, KB, isLoopback, TOKEN_REQUIRED, ALLOW_NO_TOKEN, PROVIDER, KEY_VAR, HAS_KEY: !!API_KEY,
    MODEL, ANSWER_MAX_TOKENS, callClaude, answerText, buildPrompt, checkClaims, extractClaims, splitSentences, supportText, readQuestion, stem };
}
