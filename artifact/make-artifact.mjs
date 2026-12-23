// Builds the Claude artifact edition of Countersign from the repository's index.html.
//
//   node artifact/make-artifact.mjs [path/to/index.html]
//
// Every patch must match its target exactly once, so an upstream change that moves the
// code stops the build instead of producing a half-patched page. The libraries the page
// needs are downloaded once, from the URLs index.html pins, into artifact/vendor, and
// must match the SRI hashes it pins. Output: artifact/dist, the page and its vendor/
// files (publish them together).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");
const srcPath = process.argv[2] || join(here, "..", "index.html");
let html = readFileSync(srcPath, "utf8").replace(/\r\n/g, "\n");

const fail = (msg) => { console.error("make-artifact: " + msg); process.exit(1); };
const shown = (p) => relative(process.cwd(), p) || p;
function patch(name, find, replace, count = 1){
  const n = html.split(find).length - 1;
  if(n !== count) fail(`patch "${name}" matched ${n} times, expected ${count}`);
  html = html.split(find).join(replace);
}

/* The artifact publisher refuses text files that contain terminal control characters or
   the replacement character U+FFFD, and SheetJS and the pdf.js worker keep both (ESC, C1,
   U+FFFD for unmapped codepage slots) inside string literals for their codepage and font
   tables. Every control and non-ASCII character inside a literal or comment is rewritten
   as its \uXXXX escape, which JavaScript reads as the same character. A small lexer finds
   the literal each one sits in; a control character anywhere else stops the build, and
   every rewritten string literal must evaluate to exactly what the original did. */
const isCtrl = (c) => (c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127 || (c >= 0x80 && c <= 0x9f);
// characters a text check reads as damage or as hidden text: replacement char, BOM,
// zero-width and bidi controls, line and paragraph separators
const isSuspect = (c) => isCtrl(c) || c === 0xFFFD || c === 0xFEFF || (c >= 0x200B && c <= 0x200F) ||
  (c >= 0x2028 && c <= 0x202E) || c === 0x2060 || (c >= 0x2066 && c <= 0x2069);
function escapeControls(src, name){
  const esc = (c) => "\\u" + c.toString(16).padStart(4, "0");
  const escapeIt = (c) => isCtrl(c) || c > 0x7e;
  const KW = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
  const n = src.length, changed = [];
  let out = "", i = 0, prev = "start", depth = 0, replaced = 0;
  const stack = [];   // brace depth at each open template ${
  // copies one literal from `start` (a quote, a backtick, a template's closing } or a /),
  // escaping control characters; a template stops early at ${
  function literal(start, kind){
    const quote = src[start];
    let j = start + 1, text = quote, had = false, inClass = false;
    for(;;){
      if(j >= n) fail(`${name}: ${kind} at ${start} runs off the end`);
      const ch = src[j], c = src.charCodeAt(j);
      if(ch === "\\"){
        const nc = src.charCodeAt(j + 1);
        if(escapeIt(nc)){ text += esc(nc); had = true; replaced++; j += 2; continue; }   // identity escape
        text += ch + src[j + 1]; j += 2; continue;
      }
      if(escapeIt(c)){ text += esc(c); had = true; replaced++; j++; continue; }
      if(kind === "regex"){
        if(ch === "\n") fail(`${name}: line break in a regex at ${start}`);
        if(ch === "[") inClass = true;
        else if(ch === "]") inClass = false;
        else if(ch === "/" && !inClass){
          text += ch; j++;
          while(j < n && /[a-z]/i.test(src[j])) text += src[j++];
          break;
        }
      } else if(kind === "template"){
        if(ch === "`"){ text += ch; j++; break; }
        if(ch === "$" && src[j + 1] === "{"){ text += "${"; j += 2; return { end: j, text, had, open: true }; }
      } else {
        if(ch === quote){ text += ch; j++; break; }
        if(ch === "\n") fail(`${name}: line break in a string at ${start}`);
      }
      text += ch; j++;
    }
    return { end: j, text, had, open: false };
  }
  const take = (r, kind, start) => {
    if(r.had) changed.push({ kind, orig: src.slice(start, r.end), text: r.text, at: start });
    out += r.text; i = r.end;
  };
  const copyComment = (end) => {
    for(let k = i; k < end; k++){ const cc = src.charCodeAt(k); if(escapeIt(cc)){ out += esc(cc); replaced++; } else out += src[k]; }
    i = end;
  };
  while(i < n){
    const ch = src[i], c = src.charCodeAt(i);
    if(ch === "/" && src[i + 1] === "/"){ const e = src.indexOf("\n", i); copyComment(e < 0 ? n : e); continue; }
    if(ch === "/" && src[i + 1] === "*"){
      const e = src.indexOf("*/", i + 2);
      if(e < 0) fail(`${name}: unterminated comment at ${i}`);
      copyComment(e + 2); continue;
    }
    if(ch === '"' || ch === "'"){ const s = i; take(literal(i, "string"), "string", s); prev = "lit"; continue; }
    if(ch === "`"){
      // a tag (String.raw, a function call) reads the raw text, so only untagged templates may change
      const tagged = prev === "ident" || prev === "close" || prev === "lit";
      const s = i, r = literal(i, "template"); take(r, tagged ? "tagged" : "template", s);
      if(r.open) stack.push({ depth, tagged });
      prev = r.open ? "punct" : "lit"; continue;   // after ${ an expression starts
    }
    if(ch === "/"){
      if(prev === "start" || prev === "punct" || prev === "kw"){ const s = i; take(literal(i, "regex"), "regex", s); prev = "lit"; continue; }
      out += ch; i++; prev = "punct"; continue;   // division: an operand follows
    }
    if(ch === "{"){ depth++; out += ch; i++; prev = "punct"; continue; }
    if(ch === "}"){
      if(stack.length && stack[stack.length - 1].depth === depth){
        const { tagged } = stack.pop();
        const s = i, r = literal(i, "template"); take(r, tagged ? "tagged" : "template", s);
        if(r.open) stack.push({ depth, tagged });
        prev = r.open ? "punct" : "lit"; continue;
      }
      depth--; out += ch; i++; prev = "punct"; continue;
    }
    if(ch === ")" || ch === "]"){ out += ch; i++; prev = "close"; continue; }
    if(/[A-Za-z_$]/.test(ch) || c > 0x9f){
      let k = i; while(k < n && (/[A-Za-z0-9_$]/.test(src[k]) || src.charCodeAt(k) > 0x9f)) k++;
      const word = src.slice(i, k); out += word; i = k; prev = KW.has(word) ? "kw" : "ident"; continue;
    }
    if(/[0-9]/.test(ch)){
      let k = i; while(k < n && /[0-9A-Za-z_.]/.test(src[k])) k++;
      out += src.slice(i, k); i = k; prev = "num"; continue;
    }
    if(isCtrl(c)) fail(`${name}: control character U+${c.toString(16)} outside a literal at ${i}`);
    out += ch; i++;
    if(!/\s/.test(ch)) prev = "punct";
  }
  // every rewritten literal reads back as the original did
  for(const l of changed){
    if(l.kind === "tagged") fail(`${name}: escaped character in a tagged template at ${l.at}; check it by hand`);
    if(l.kind === "template"){
      // a chunk runs from ` or } to ${ or `: close it into a whole template and compare the strings
      const whole = (t) => "`" + t.replace(/^[`}]/, "").replace(/(\$\{|`)$/, "") + "`";
      if(vm.runInNewContext(whole(l.orig)) !== vm.runInNewContext(whole(l.text)))
        fail(`${name}: template at ${l.at} reads differently after escaping`);
    } else if(l.kind === "string"){
      const a = vm.runInNewContext("(" + l.orig + ")"), b = vm.runInNewContext("(" + l.text + ")");
      if(a !== b) fail(`${name}: string at ${l.at} reads differently after escaping`);
    } else {
      const a = vm.runInNewContext(l.orig), b = vm.runInNewContext(l.text);
      if(a.flags !== b.flags) fail(`${name}: regex at ${l.at} changed its flags`);
      // every BMP code unit, plus an astral character for patterns built from surrogates
      for(let cp = 0; cp <= 0xFFFF + 1; cp++){
        const t = cp > 0xFFFF ? String.fromCodePoint(0x1F600) : String.fromCharCode(cp);
        a.lastIndex = b.lastIndex = 0;
        if(a.test(t) !== b.test(t)) fail(`${name}: regex at ${l.at} matches U+${cp.toString(16)} differently after escaping`);
      }
    }
  }
  let left = 0; for(let k = 0; k < out.length; k++) if(isSuspect(out.charCodeAt(k))) left++;
  if(left) fail(`${name}: ${left} control or replacement characters left after escaping`);
  return { text: out, replaced, literals: changed.length };
}

// --- vendored libraries: the artifact frame loads scripts only from a few CDNs and blocks
// fetch() everywhere, so these are published next to the page, byte-identical to the pins
// apart from the control-character escapes above
const sri = (buf) => "sha384-" + createHash("sha384").update(buf).digest("base64");
const pinned = (re, what) => { const m = html.match(re); if(!m) fail("pin not found in index.html: " + what); return { url: m[1], want: m[2] }; };
const VENDOR = [
  ["vendor/xlsx/xlsx.full.min.js", pinned(/<script src="(https:\/\/cdn\.sheetjs\.com\/[^"]+\/xlsx\.full\.min\.js)" integrity="(sha384-[^"]+)"/, "SheetJS"), "script"],
  ["vendor/pdfjs/pdf.min.mjs", pinned(/lib: "(https:\/\/[^"]+\/pdf\.min\.mjs)",\s*libSri: "(sha384-[^"]+)"/, "pdf.js"), "module"],
  ["vendor/pdfjs/pdf.worker.min.mjs", pinned(/worker: "(https:\/\/[^"]+\/pdf\.worker\.min\.mjs)",\s*workerSri: "(sha384-[^"]+)"/, "pdf.js worker"), "module"],
];
// a copy already in artifact/vendor is used when it matches the pin; otherwise the pinned
// URL is fetched, and nothing is kept unless it matches
async function vendorBytes(file, { url, want }){
  const path = join(here, file);
  if(existsSync(path)){
    const bytes = readFileSync(path);
    if(sri(bytes) === want) return bytes;
    console.log(`make-artifact: ${shown(path)} does not match the pin, downloading it again`);
  }
  console.log("make-artifact: downloading " + url);
  let res;
  try{ res = await fetch(url, { signal: AbortSignal.timeout(120000) }); }
  catch(e){ fail(`couldn't download ${url} (${e.message}). Save it as ${shown(path)} and build again`); }
  if(!res.ok) fail(`${url} answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if(sri(bytes) !== want) fail(`${url} is ${sri(bytes)}, index.html pins ${want}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return bytes;
}
const shipped = {};
for(const [file, pin, type] of VENDOR){
  const bytes = await vendorBytes(file, pin);
  const text = bytes.toString("utf8");
  if(!Buffer.from(text, "utf8").equals(bytes)) fail(`${file} is not valid UTF-8`);
  const r = escapeControls(text, file);
  const out = join(dist, file);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, r.text);
  if(type === "script") new vm.Script(r.text, { filename: file });          // still parses
  else {
    const chk = spawnSync(process.execPath, ["--check", out], { encoding: "utf8" });
    if(chk.status !== 0) fail(`${file} no longer parses: ${chk.stderr}`);
  }
  shipped[file] = { sri: sri(Buffer.from(r.text, "utf8")), replaced: r.replaced, literals: r.literals, bytes: Buffer.byteLength(r.text) };
}

// --- page skeleton: the publisher wraps the page in its own <html>/<head>/<body>
patch("doctype and head open",
`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Countersign: RFP Response Studio</title>
`, `<title>Countersign</title>
<meta name="claude:search" content="Countersign drafts answers to RFPs, RFIs and security questionnaires from the documents you add to it. Load policies, product documents and past answers, import the questionnaire, review each drafted answer beside the passage it cites, then export to Word, Excel or the issuer's own spreadsheet. A list of questions on the left, the answer on the right. Also known as an RFP response tool or proposal assistant.">
`);
const libs = html.match(/(<script src="https:\/\/cdnjs[^\n]+\n<script src="https:\/\/cdn\.sheetjs[^\n]+\n<script src="https:\/\/cdn\.jsdelivr[^\n]+\n)<style>/);
if(!libs) fail("library script tags not found before <style>");
patch("library tags out of the head", libs[1] + "<style>", "<style>");
const libTags = libs[1].replace(
  /<script src="https:\/\/cdn\.sheetjs\.com\/xlsx-0\.20\.3\/package\/dist\/xlsx\.full\.min\.js" integrity="[^"]+" crossorigin="anonymous"><\/script>/,
  `<script src="vendor/xlsx/xlsx.full.min.js" integrity="${shipped["vendor/xlsx/xlsx.full.min.js"].sri}"></script>`);
if(libTags === libs[1]) fail("SheetJS tag not rewritten");
patch("head close, body open", "</style>\n</head>\n<body>\n", "</style>\n" + libTags);
patch("body and html close", "</script>\n</body>\n</html>", "</script>");
patch("lang", "const MISSING_LIBS = [];", `document.documentElement.lang = "en";      // the publisher's html tag carries none
const MISSING_LIBS = [];`);

// --- one screen high inside the frame's safe-area padding
patch("shell height", ".shell{display:flex;height:100vh;height:100dvh}", ".shell{display:flex;height:100%}");

// --- one provider, and no file next to the page
for(const v of ["claude-key", "gemini", "openai", "proxy", "engine"]){
  const m = html.match(new RegExp(`\\n *<label class="chip"><input type="radio" name="provider" value="${v}"><span>[^<]*</span></label>`));
  if(!m) fail("provider chip not found: " + v);
  patch("provider chip " + v, m[0], "");
}
patch("always inside Claude", "const IN_CLAUDE = !!(window.claude || window.storage);", "const IN_CLAUDE = true;");
patch("only the built-in provider", `  } else if(IN_CLAUDE) S.settings.provider = "claude";
`, `  }
  // the frame blocks every other address, so Claude through the viewer's account is the one provider
  Object.assign(S.settings, { provider: "claude", base: "", model: "" });
`);
patch("provider hint", `claude: "Runs on your Claude account. No key needed.",`,
  `claude: "Runs on your Claude account. Claude asks for your permission before the first draft.",`);
patch("workspace file copy", " in one file, without keys. Next to index.html it loads for new visitors.</p>", " in one file, to keep or to move to another copy of Countersign.</p>");
patch("load from site hidden", `id="ws-fetch">`, `id="ws-fetch" hidden>`);
patch("no directory file on a first visit", "  if(firstVisit) await fetchDirectoryFile(true);       // a copy of the app may ship with a knowledge base\n", "");
patch("drop note", `    : "Files stay in this browser. A draft sends only the passages it needs to your AI provider.";`,
  `    : backend.name === "account" ? "Read in this browser and saved to your Claude account, where only you can see them."
    : "Files stay in this browser. A draft sends only the passages it needs to Claude.";`);

// --- pdf.js from the artifact's own files; the typefaces by address, because the frame blocks fetch()
const from = html.indexOf("/* pdf.js has shipped only as ES modules since v4"), to = html.indexOf('const APP_VERSION = "');
const fonts = [...html.slice(from, to).matchAll(/family: "([^"]+)", weight: "([^"]+)", url: "([^"]+)"/g)].map(([, family, weight, url]) => ({ family, weight, url }));
if(from < 0 || to < from || fonts.length !== 2) fail("pdf.js loader or fonts not found");
html = html.slice(0, from) + String.raw`/* pdf.js has shipped only as ES modules since v4, so it is imported on first use. Both files
   are published next to this page, checked against the repository's SRI pins when the edition
   is built (make-artifact.mjs). */
const PDFJS = { lib: "vendor/pdfjs/pdf.min.mjs", worker: "vendor/pdfjs/pdf.worker.min.mjs" };
let pdfjsPromise = null;
function loadPdfjs(){
  if(!pdfjsPromise){
    pdfjsPromise = (async () => {
      const lib = await import(new URL(PDFJS.lib, document.baseURI).href);
      lib.GlobalWorkerOptions.workerSrc = new URL(PDFJS.worker, document.baseURI).href;
      return lib;
    })().catch(err => { pdfjsPromise = null; throw err; });
  }
  return pdfjsPromise;
}
const FONTS = ${JSON.stringify(fonts)};
async function loadFonts(){
  for(const f of FONTS){
    try{ document.fonts.add(await new FontFace(f.family, "url(" + f.url + ")", { weight: f.weight }).load()); }
    catch(e){ /* the system font stays */ }
  }
}

` + html.slice(to);

// --- saving: the viewer's private store in Claude, then this browser, then memory
patch("account storage", "async function chooseBackend(){\n  if(window.storage && window.storage.get) return claudeBackend();\n  return ", String.raw`/* Inside Claude, work is saved to the artifact's own store under the viewer's private
   data/users/<id>/ path, which nobody else who opens the artifact can read, the owner
   included. A stored document holds at most 256 KB, so a long value is split into parts
   written under a fresh version, then published by writing the key's head document; a
   reader never sees half a value. This browser's storage is the fallback when the store
   is unavailable here (signed out, outside Claude) or refuses a write. */
const DB_PART_BYTES = 240000;
const _utf8 = new TextEncoder();
function splitForDb(v){
  const parts = [];
  let i = 0;
  while(i < v.length){
    let n = Math.min(180000, v.length - i);
    for(;;){
      let end = i + n;
      const c = v.charCodeAt(end - 1);
      if(end < v.length && c >= 0xD800 && c <= 0xDBFF) end--;   // keep surrogate pairs whole
      const part = v.slice(i, end);
      if(n <= 1000 || _utf8.encode(JSON.stringify({ v: part })).length <= DB_PART_BYTES){ parts.push(part); i = end; break; }
      n = Math.floor(n / 2);
    }
  }
  return parts.length ? parts : [""];
}
async function dbTry(fn){
  try{ return await fn(); }
  catch(e){
    if(!e || e.code !== "unavailable") throw e;
    await sleep(300 + Math.random() * 700);   // once, as the store asks
    return fn();
  }
}
function dbBackend(col){
  const head = k => col.doc(k);
  const part = (k, ver, i) => col.doc(k + "~" + ver + "~" + i);
  async function dropParts(k, snap, keepVer){
    const d = snap && snap.exists ? snap.data() : null;
    if(!d || typeof d.n !== "number" || typeof d.ver !== "string" || d.ver === keepVer) return;
    for(let i = 0; i < d.n; i++){ try{ await part(k, d.ver, i).delete(); }catch(e){} }
  }
  return {
    name: "account", label: "your Claude account",
    async get(k){
      for(let attempt = 0; attempt < 2; attempt++){
        const snap = await dbTry(() => head(k).get());
        if(!snap.exists){
          // nothing in the cache is not the same as nothing in the account
          if(snap.metadata && snap.metadata.fromCache) throw new Error("no answer from your Claude account");
          return null;
        }
        const d = snap.data();
        if(typeof d.v === "string") return d.v;
        if(typeof d.n !== "number" || typeof d.ver !== "string") return null;
        const parts = await Promise.all(Array.from({ length: d.n }, (_, i) => dbTry(() => part(k, d.ver, i).get())));
        if(parts.every(p => p.exists && typeof p.data().v === "string")) return parts.map(p => p.data().v).join("");
        // replaced by another tab or device while this read was in flight: read the new head
      }
      throw new Error("could not read " + k + " from your Claude account");
    },
    async set(k, v){
      const before = await dbTry(() => head(k).get());
      const parts = splitForDb(String(v));
      let ver = "";
      if(parts.length === 1){
        await dbTry(() => head(k).set({ v: parts[0] }));
      } else {
        ver = uid();
        let written = 0;
        try{
          for(const p of parts){ const i = written; await dbTry(() => part(k, ver, i).set({ v: p })); written++; }
          await dbTry(() => head(k).set({ n: parts.length, ver }));
        }catch(e){
          for(let i = 0; i < written; i++){ try{ await part(k, ver, i).delete(); }catch(e2){} }
          throw e;
        }
      }
      await dropParts(k, before, ver);
    },
    async del(k){
      const before = await dbTry(() => head(k).get());
      await dbTry(() => head(k).delete());
      await dropParts(k, before, "");
    }
  };
}
function storeFlag(v){ try{ if(v) localStorage.setItem("cs-store-mode", v); return localStorage.getItem("cs-store-mode"); }catch(e){ return null; } }
async function accountBackend(){
  if(!(window.claude && typeof window.claude.use === "function")) return null;
  if(storeFlag() === "browser") return null;         // this account could not save here on an earlier visit
  try{
    // a view that nobody answers can take a minute to say so
    const [db, user] = await Promise.race([Promise.all([window.claude.use("db"), window.claude.use("user")]), sleep(10000).then(() => [])]);
    // the private subtree inherits the shared write level, so a view-only member cannot save
    const id = db && user && (await user.can("data.write")) !== false ? await user.id() : "";
    if(id) return dbBackend(db.collection("data/users/" + id));
  }catch(e){ console.warn("Claude storage unavailable", e); }
  toast("Your Claude storage isn't available in this view, so work is kept in this browser");
  return null;
}
/* A refused write ends saving to the account for this visit, and the flag keeps later visits
   on this browser, so they open the work saved here. */
async function accountRefused(e){
  const code = e && e.code;
  if(code === "quota_exceeded"){
    toast("Your Claude storage for Countersign is full. Export the workspace file in Settings, then remove sources you no longer need", true);
    return false;
  }
  if(!["invalid_argument", "not_granted", "revoked", "capability_disabled", "capability_removed"].includes(code)) return false;
  backend = (await browserBackend()) || localBackend() || memoryBackend();
  storeFlag("browser"); showStorage();
  toast("Your Claude account isn't saving for this page, so work is kept in this browser", true);
  // everything this tab holds goes to the new place, not only what is being saved right now
  _kbIds = new Set(); _kbRev = "";
  if(S.docs.length) persistDocs();
  if(rfpId){
    const id = rfpId, now = new Date().toISOString();
    changeRfps(list => (list.some(r => r.id === id) ? list : [{ id, name: rfpTitle(), at: now, total: S.questions.length, approved: 0 }, ...list]));
    setTimeout(() => { if(rfpId === id){ persistQs(); store.save(rfpKey("meta"), S.meta); store.save(rfpKey("books"), S.books); } }, 0);
  }
  return true;
}
async function chooseBackend(){
  if(window.storage && window.storage.get) return claudeBackend();
  return (await accountBackend()) || `);
patch("save falls back from the account", `    catch(e){ store.notSaved(key, e); return false; }
`, `    catch(e){
      if(backend.name === "account" && await accountRefused(e)) try{ await backend.set(key, json); return true; }catch(e2){ e = e2; }
      store.notSaved(key, e);
      return false;
    }
`);
patch("storage copy", `    : "Export the workspace file for a copy, or to move to another computer.";
}`, `    : backend.name === "account" ? "Each person who opens Countersign has their own work, which nobody else can see."
    : "Export the workspace file for a copy, or to move to another computer.";
}`);

// --- AI: the viewer's own Claude account through the sample capability
patch("sample provider", "async function askAIOnce(prompt, { maxTokens = ANSWER_TOKENS, stop } = {}){\n", String.raw`/* The frame blocks every outbound request, so Claude answers through the viewer's own
   account (the sample capability). A failure that will repeat (permission, account, usage
   limit) is fatal: it ends a run, and nothing is retried automatically. */
const sampleCap = (window.claude && typeof window.claude.use === "function")
  ? window.claude.use("sample").catch(() => null) : Promise.resolve(null);
const SAMPLE_STOP = new Set(["not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed", "session_expired", "rate_limited"]);
function sampleMessage(code){
  switch(code){
    case "not_granted": return "Claude isn't allowed for this page. Allow it from the page's Permissions menu, then draft again";
    case "sampling_disabled": return "Claude isn't available for this account";
    case "session_expired": return "Your Claude session expired. Sign in again, then draft again";
    case "rate_limited": return "Claude's usage limit has been reached for now. Wait a while, then draft again";
    case "prompt_too_large": return "This request is too long for Claude. Shorten the RFP text or split it";
    case "refused": return "Claude declined this request. Rephrase the question";
    case "empty_completion": return "Claude returned no text. Try again, or ask for less";
    case "upstream_error": return "Claude didn't finish answering. Try again";
    default: return "Claude couldn't answer (" + (code || "unknown error") + ")";
  }
}
async function askClaudeSample(prompt, stop){
  const sample = await sampleCap;
  if(!sample) throw new CallError("Claude isn't available here. Open Countersign in Claude to draft answers", { fatal: true });
  const c = new AbortController(), halt = () => c.abort();
  if(stop){ if(stop.aborted) throw new Stopped(); stop.addEventListener("abort", halt); }
  try{ return (await sample(prompt, { modelTier: "default", signal: c.signal })).text; }
  catch(e){
    if(stop && stop.aborted) throw new Stopped();
    throw new CallError(sampleMessage(e && e.code), { fatal: SAMPLE_STOP.has(e && e.code) });
  }finally{ if(stop) stop.removeEventListener("abort", halt); }
}
async function askAIOnce(prompt, { maxTokens = ANSWER_TOKENS, stop } = {}){
  if(S.settings.provider === "claude") return askClaudeSample(prompt, stop);
`);
patch("one draft at a time", "const DRAFT_WIDTH = 3;", "const DRAFT_WIDTH = 1;");
patch("one part at a time", "await inParallel(parts, 3, async (part, i) => {", "await inParallel(parts, 1, async (part, i) => {");

// --- files: the frame ignores download links, so saves go through the viewer's prompt
patch("save through downloads", `/* Resolves true once the browser has been handed the file. */
async function saveFile(blob, name){
`, String.raw`/* The frame ignores download links, so a file goes through the viewer's save prompt
   (the downloads capability). Outside Claude a plain link still works. Resolves true once saved. */
const downloadsCap = (window.claude && typeof window.claude.use === "function")
  ? window.claude.use("downloads").catch(() => null) : Promise.resolve(null);
async function saveFile(blob, name){
  const downloads = await downloadsCap;
  if(downloads){
    try{ await downloads.save({ filename: name, data: blob }); return true; }
    catch(e){
      const code = e && e.code;
      if(code === "declined") toast("Export cancelled");
      else if(code === "rate_limited") toast("A save prompt is already open. Finish it, then export again", true);
      else toast("Couldn't save " + name + (code ? " (" + code + ")" : ""), true);
      return false;
    }
  }
  if(window.claude){ toast("Saving files isn't available in this view", true); return false; }
`);

// --- theme: the viewer can set data-theme on this page; its choice wins over the OS setting
patch("theme from the viewer", `let theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";`,
  `const hostTheme = () => { const t = document.documentElement.dataset.theme; return t === "dark" || t === "light" ? t : null; };
let theme = hostTheme() || (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");`);
patch("theme follows the viewer", `applyTheme();
$("theme-toggle").onclick`, `applyTheme();
new MutationObserver(() => { const t = hostTheme(); if(t && t !== theme){ theme = t; applyTheme(); } })
  .observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
$("theme-toggle").onclick`);

// --- nothing the frame blocks may remain
const leftovers = [
  ["cdn.sheetjs.com", /cdn\.sheetjs\.com/], ["blob module loader", /blobModule|fetchPinned/], ["XLSX.writeFile", /XLSX\.writeFile/],
  ["prompt() or confirm()", /[^.\w](?:prompt|confirm|alert)\(/], ["100vh", /100d?vh/], ["document tags", /<\/?(html|head|body)[\s>]|<!DOCTYPE/i],
];
for(const [what, re] of leftovers) if(re.test(html)) fail("left in the page: " + what);
for(let k = 0; k < html.length; k++) if(isSuspect(html.charCodeAt(k))) fail("control or replacement character in the page at " + k);
new vm.Script(html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>")), { filename: "index.html" });      // still parses

mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, "index.html"), html);
console.log("make-artifact: wrote " + shown(join(dist, "index.html")) + ", " + Buffer.byteLength(html) + " bytes");
for(const [file, s] of Object.entries(shipped))
  console.log(`  ${shown(join(dist, file))}: ${s.bytes} bytes, ${s.replaced} characters escaped in ${s.literals} literals, ${s.sri}`);
