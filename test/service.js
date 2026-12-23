/**
 * Behaviour checks for server.js: the page it serves, the libraries it keeps, its settings and
 * how it starts and stops. No network and no browser: the libraries come from a fake CDN here.
 *
 *   node test/service.js
 */
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "countersign-service-"));
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : ": " + detail}`); };
const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function request(port, urlPath, { method = "GET", headers = {}, body } = {}) {
  return new Promise((done) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers, agent: false }, (res) => {
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("end", () => { const raw = Buffer.concat(parts); done({ status: res.statusCode, headers: res.headers, raw, text: raw.toString("utf8") }); });
    });
    r.on("error", (e) => done({ status: 0, headers: {}, raw: Buffer.alloc(0), text: e.message }));
    r.end(body);
  });
}

/* A fake CDN and a copy of the app whose pinned files point at it. */
const sha384 = (b) => "sha384-" + crypto.createHash("sha384").update(b).digest("base64");
async function appCopy(name, { broken = [] } = {}) {
  const dir = path.join(WORK, name), files = new Map(), asked = [];
  const cdn = http.createServer((req, res) => { asked.push(req.url); const b = files.get(req.url); res.writeHead(b ? 200 : 404); res.end(b); });
  await new Promise((done) => cdn.listen(0, "127.0.0.1", done));
  let n = 0;
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8").replace(/"https?:\/\/[^"]+"([^"<>]{1,40})"sha384-[^"]{64}"/g, (m, between) => {
    const at = `/f${n}/lib${n}.${/fontsource|woff2/.test(m) ? "woff2" : /pdf/.test(m) ? "mjs" : "js"}`, body = Buffer.from(`library ${n} `.repeat(200));
    files.set(at, broken.includes(n) ? Buffer.from("something else") : body);
    n++;
    return `"http://127.0.0.1:${cdn.address().port}${at}"${between}"${sha384(body)}"`;
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), html);
  for (const f of ["server.js", "engine.js"]) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  return { dir, asked, count: n, close: () => new Promise((done) => { cdn.close(done); cdn.closeAllConnections && cdn.closeAllConnections(); }) };
}
/* Runs server.js; resolves when it answers, or with its exit code when it ends by itself. */
async function run(dir, env, args = []) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HOST|PORT|KB_DIR|LIB_DIR|DATA_FILE|PROVIDER|MODEL|.*_API_KEY|COUNTERSIGN.*|ALLOW.*)$/.test(k)));
  const child = spawn(process.execPath, [path.join(dir, "server.js"), ...args], { env: { ...clean, ...env }, cwd: WORK });
  const p = { child, log: "", code: undefined };
  child.stdout.on("data", (d) => { p.log += d; }); child.stderr.on("data", (d) => { p.log += d; });
  const ended = new Promise((done) => child.on("close", (code) => { p.code = code; done(); }));
  p.ended = ended;
  const port = env.PORT || p.port;
  for (let i = 0; i < 100 && p.code === undefined; i++) {
    if (port && !args.length && (await request(port, "/health")).status === 200 && /Access/.test(p.log)) break;
    await Promise.race([ended, sleep(80)]);
  }
  p.stop = async () => { child.kill(); await ended; };
  return p;
}
const settled = async (port, want) => { for (let i = 0; i < 60; i++) { const r = await request(port, "/"); if ((r.text.match(/"lib\/[^"]+"/g) || []).length === want) return r; await sleep(60); } return request(port, "/"); };

async function thePage() {
  const app = await appCopy("page"), port = await freePort();
  const p = await run(app.dir, { PORT: port, ANTHROPIC_API_KEY: "sk-secret" });
  const page = await settled(port, app.count);
  check("seven pinned files are found in the page", app.count === 7, String(app.count));
  check("all of them are served from here once fetched", (page.text.match(/"lib\/[^"]+"/g) || []).length === 7 && !/"http:\/\/127/.test(page.text));
  check("the page starts on this server's engine", page.text.includes('provider:"engine", key:"", base:location.origin'));
  check("the key is not in the page", !page.text.includes("sk-secret"));
  const csp = page.headers["content-security-policy"] || "", script = page.text.slice(page.text.lastIndexOf("<script>") + 8, page.text.lastIndexOf("</script>"));
  check("the policy allows this exact script and no inline script besides", csp.includes(`'sha256-${crypto.createHash("sha256").update(script).digest("base64")}'`) && !/script-src[^;]*unsafe/.test(csp) && /default-src 'none'/.test(csp) && /frame-ancestors 'none'/.test(csp), csp);
  check("with every library here, no CDN is allowed", !/127\.0\.0\.1/.test(csp.split("connect-src")[0]), csp);
  check("headers", page.headers["x-content-type-options"] === "nosniff" && page.headers["x-frame-options"] === "DENY" && page.headers["cache-control"] === "no-cache");
  const again = await request(port, "/", { headers: { "if-none-match": page.headers.etag } });
  check("an unchanged page costs a 304", again.status === 304 && !again.raw.length);
  const zip = await request(port, "/index.html", { headers: { "accept-encoding": "gzip" } });
  check("it is compressed for browsers that ask", zip.headers["content-encoding"] === "gzip" && zlib.gunzipSync(zip.raw).toString("utf8") === page.text && zip.raw.length < page.raw.length / 2);
  const head = await request(port, "/", { method: "HEAD" });
  check("HEAD sends no body", head.status === 200 && !head.raw.length && +head.headers["content-length"] === page.raw.length);
  const names = page.text.match(/lib\/[^"]+/g), js = await request(port, "/" + names.find((x) => /\.js$/.test(x))), font = await request(port, "/" + names.find((x) => /woff2$/.test(x)));
  check("libraries carry the right type and may be cached for good", /^text\/javascript/.test(js.headers["content-type"]) && font.headers["content-type"] === "font/woff2" && /immutable/.test(js.headers["cache-control"]));
  const outside = await Promise.all(["/lib/../engine.js", "/lib/..%2fengine.js", "/engine.js", "/.env", "/lib/", "/lib/nope.js"].map((u) => request(port, u)));
  check("nothing else in the folder can be read", outside.every((r) => r.status === 404), outside.map((r) => r.status).join(" "));
  const health = JSON.parse((await request(port, "/health")).text);
  check("the engine answers on the same address", health.ok && health.ready && health.model === "claude-sonnet-5-5");
  const ingest = await request(port, "/ingest", { method: "POST", headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ name: "a.txt", text: "Backups run hourly." }) });
  check("and takes documents from its own page", ingest.status === 200 && fs.existsSync(path.join(app.dir, "kb", "a.txt")), ingest.text);
  await p.stop();
  // the CDN is gone: the kept copies are used, and checked again
  await app.close();
  const kept = fs.readdirSync(path.join(app.dir, "lib")), spoiled = path.join(app.dir, "lib", kept[0]);
  fs.writeFileSync(spoiled, "changed on disk");
  const q = await run(app.dir, { PORT: port, ANTHROPIC_API_KEY: "sk-secret" }), later = await settled(port, 6);
  check("kept libraries are used without the CDN, except one that was changed on disk", (later.text.match(/"lib\/[^"]+"/g) || []).length === 6 && !later.text.includes(kept[0]) && /1 of 7 page libraries could not be fetched/.test(q.log), q.log);
  await q.stop();
}

async function theLibraries() {
  const app = await appCopy("libs", { broken: [2] }), ok = await appCopy("libs-ok");
  const p = await run(app.dir, {}, ["--fetch-libs"]);
  check("--fetch-libs says what is missing and fails", p.code === 1 && /6 of 7 libraries/.test(p.log) && /is not the expected file/.test(p.log), p.log);
  check("a file with the wrong hash is not kept", fs.readdirSync(path.join(app.dir, "lib")).length === 6);
  const port = await freePort(), s = await run(app.dir, { PORT: port }), page = await settled(port, 6);
  check("the page keeps that one's CDN address, and the policy allows that CDN", (page.text.match(/"http:\/\/127\.0\.0\.1:\d+\/f2/g) || []).length === 1 && /script-src[^;]*http:\/\/127\.0\.0\.1/.test(page.headers["content-security-policy"]));
  await s.stop();
  const libDir = path.join(WORK, "elsewhere"), r = await run(ok.dir, { LIB_DIR: libDir }, ["--fetch-libs"]);
  check("LIB_DIR says where they go", r.code === 0 && fs.readdirSync(libDir).length === 7, r.log);
  await Promise.all([app.close(), ok.close()]);
}

async function theSettings() {
  const app = await appCopy("settings"), port = await freePort(), other = await freePort();
  fs.writeFileSync(path.join(app.dir, ".env"), `# a comment\nPORT=${port}\nexport PROVIDER="gemini"\nGEMINI_API_KEY='g-key'\nMODEL=from-file\n\nnot a setting\n`);
  const p = await run(app.dir, { PORT: port, MODEL: "from-environment" });
  let h = JSON.parse((await request(port, "/health")).text);
  check(".env is read, quotes and all, and the environment wins", h.provider === "gemini" && h.ready && h.model === "from-environment", JSON.stringify(h));
  const twice = await run(app.dir, { PORT: port }, ["--no-open"]);
  check("started a second time, it points at the one that runs", twice.code === 0 && /already running at http:\/\/127\.0\.0\.1/.test(twice.log), twice.log);
  await p.stop();
  fs.unlinkSync(path.join(app.dir, ".env"));
  const blocker = http.createServer((q, r) => r.end("hello")).listen(other, "127.0.0.1");
  const busy = await run(app.dir, { PORT: other }, ["--no-open"]);
  check("a port that another program holds is said in plain words", busy.code === 1 && /Port \d+ is already in use\. Stop the other program, or set PORT/.test(busy.log), busy.log);
  blocker.close();
  const open = await run(app.dir, { PORT: port, HOST: "0.0.0.0" }, ["--no-open"]);
  check("it refuses to listen on the network without a token", open.code === 1 && /without COUNTERSIGN_TOKEN/.test(open.log), open.log);
  const team = await run(app.dir, { PORT: port, HOST: "0.0.0.0", COUNTERSIGN_TOKEN: "a-long-enough-token" });
  h = await request(port, "/search", { method: "POST", headers: { "content-type": "application/json" }, body: '{"query":"backups"}' });
  check("with one it does, and asks for it", h.status === 401 && /with a team token/.test(team.log), team.log);
  await team.stop();
  const none = await run(app.dir, { PORT: port }), page = await request(port, "/");
  check("without a key the page leaves the choice to each person", page.text.includes('provider:"claude-key", key:""') && !page.text.includes('provider:"engine", key:""') && /each person's own key/.test(none.log));
  await none.stop();
  // a service manager on Windows has no signal to send: it closes stdin
  const svc = await run(app.dir, { PORT: port, COUNTERSIGN_STOP_ON_STDIN: "1" });
  svc.child.stdin.end();
  await Promise.race([svc.ended, sleep(6000)]);
  check("closing its input stops it cleanly", svc.code === 0 && /Stopping/.test(svc.log), `${svc.code} ${svc.log}`);
  await app.close();
}

async function runFromNpx() {
  const app = await appCopy(path.join("cache", "node_modules", "countersign")), home = path.join(WORK, "home"), port = await freePort();
  fs.mkdirSync(path.join(home, ".countersign"), { recursive: true });
  fs.writeFileSync(path.join(home, ".countersign", ".env"), "ANTHROPIC_API_KEY=sk-from-home\n");
  fs.writeFileSync(path.join(WORK, ".env"), "HOST=0.0.0.0\n");            // of whatever project it was started in: not ours
  const p = await run(app.dir, { PORT: port, HOME: home, USERPROFILE: home });
  await settled(port, 7);
  const r = await request(port, "/ingest", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "a.txt", text: "Backups run hourly." }) });
  check("run from npm's cache, everything is kept in ~/.countersign", r.status === 200 && fs.existsSync(path.join(home, ".countersign", "kb", "a.txt")) && fs.readdirSync(path.join(home, ".countersign", "lib")).length === 7 && !fs.existsSync(path.join(app.dir, "kb")), p.log);
  check("and its settings are read from there, not from the current folder", JSON.parse((await request(port, "/health")).text).ready && /this computer only/.test(p.log), p.log);
  await p.stop();
  await app.close();
}

(async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")), page = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  check("package.json and the page name the same version", page.includes(`APP_VERSION = "${pkg.version}"`), pkg.version);
  check("there are no dependencies", !pkg.dependencies && !pkg.devDependencies);
  await Promise.all([thePage(), theLibraries(), theSettings(), runFromNpx()]);
  fs.rmSync(WORK, { recursive: true, force: true });
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); fs.rmSync(WORK, { recursive: true, force: true }); process.exit(1); });
