'use strict';
/* App driver: one browser context + page per App, with every outside host routed. */
const fs = require('fs');
const path = require('path');
const { makeDefaults } = require('./mocks');
const { sleep } = require('./util');

const ALLOWED_CDN = /^(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|cdn\.sheetjs\.com)$/;

const CORS = (reqHeaders) => ({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': reqHeaders || '*',   // echoed: "*" does not cover Authorization
  'access-control-expose-headers': '*',
});

/* Records every message the page shows (it queues them, one at a time). Optionally shortens
   the display time so a chain of messages does not stall a test; one with an action (Undo)
   stays long enough to be clicked. */
const INIT_SCRIPT = (fast) => `(() => {
  window.__toasts = [];
  window.__rejections = [];
  window.addEventListener('unhandledrejection', (e) => {
    window.__rejections.push(String((e.reason && (e.reason.stack || e.reason.message)) || e.reason));
  });
  window.addEventListener('error', (e) => {
    if (e instanceof ErrorEvent) window.__rejections.push('uncaught: ' + e.message + (e.filename ? ' @' + e.filename.split('/').pop() + ':' + e.lineno : ''));
  }, true);
  const st = window.setTimeout;
  if (${fast ? 'true' : 'false'}) window.setTimeout = function (fn, ms, ...a) {
    if (fn && fn.name === 'nextToast') ms = ms === 8000 ? 1500 : Math.min(ms, 30);
    return st.call(this, fn, ms, ...a);
  };
  const attach = () => {
    const t = document.getElementById('toast-text');
    if (!t || t.__rec) return !!t;
    t.__rec = true;
    new MutationObserver(() => {
      const txt = t.textContent;
      // the class is set in the same turn, just after the text
      if (txt) Promise.resolve().then(() => window.__toasts.push({ text: txt, err: /\\berr\\b/.test(t.parentNode.className), action: (document.getElementById('toast-action').hidden ? '' : document.getElementById('toast-action').textContent), at: Date.now() }));
    }).observe(t, { childList: true, characterData: true, subtree: true });
    return true;
  };
  if (!attach()) {
    const mo = new MutationObserver(() => { if (attach()) mo.disconnect(); });
    mo.observe(document, { childList: true, subtree: true });
  }
})();`;

class App {
  constructor(h, t, opts = {}) {
    this.h = h; this.t = t; this.opts = opts;
    this.name = opts.name || 'app';
    this.consoleMsgs = []; this.pageErrors = []; this.requests = [];
    this.calls = { anthropic: [], gemini: [], openai: [], proxy: [], engine: [] };
    this.unexpected = []; this.blocked = [];
    this.dialogs = [];                             // browser dialogs: the page asks in the page, so there must be none
    this.hosts = { openai: [], proxy: [], engine: ['http://127.0.0.1:18851'] };
    this.block = opts.block || [];                 // regexes of URLs to abort
    this.mock = makeDefaults(this);
    this.mock.proxyFile = null;                    // set to 'passthrough' to let proxy.php hit the server
    this.extractReply = undefined;
    this.answerText = undefined;
  }

  async init() {
    const { browser } = this.h;
    this.ctx = await browser.newContext({
      acceptDownloads: true, viewport: { width: 1280, height: 900 },
      colorScheme: 'light', serviceWorkers: 'block', ...(this.opts.context || {}),
    });
    await this.ctx.addInitScript(INIT_SCRIPT(this.opts.realToasts ? false : !this.h.cfg.realToasts));
    // Claude's own pages carry window.claude; only there does the page offer the keyless provider
    if (this.opts.inClaude) await this.ctx.addInitScript(() => { window.claude = {}; });
    if (this.opts.initScript) await this.ctx.addInitScript(this.opts.initScript.fn, this.opts.initScript.arg);
    this.page = await this.ctx.newPage();
    this.page.setDefaultTimeout(20000);
    this.page.on('console', (m) => {
      const loc = m.location() || {};
      this.consoleMsgs.push({ type: m.type(), text: m.text(), url: loc.url || '' });
    });
    this.page.on('pageerror', (e) => this.pageErrors.push(String((e && e.stack) || e)));
    this.page.on('request', (r) => this.requests.push({ url: r.url(), method: r.method(), type: r.resourceType() }));
    this.page.on('dialog', (d) => { this.dialogs.push({ type: d.type(), message: d.message() }); d.dismiss().catch(() => {}); });
    await this.ctx.route('**/*', (route) => this._route(route).catch((e) => {
      try { route.abort('failed'); } catch (_) { /* already handled */ }
      this.routeErrors = (this.routeErrors || []).concat(String(e));
    }));
    return this;
  }

  /* ------------------------------------------------------------------ routing */
  async _route(route) {
    const req = route.request();
    const u = new URL(req.url());
    const h = this.h;
    if (/^(data|blob|file):$/.test(u.protocol)) return route.continue();
    if (this.block.some((re) => re.test(req.url()))) { this.blocked.push(req.url()); return route.abort('blockedbyclient'); }
    if ((this.opts.passthrough || []).includes(u.origin)) return route.continue();        // a real server started by the test
    if (u.origin === h.origin) {
      if (u.pathname === '/proxy.php' && this.mock.proxyFile !== 'passthrough') return this._serve('proxy', route, this.mock.proxy);
      if (u.pathname === '/countersign-data.json' && this.directoryFile) {
        const d = typeof this.directoryFile === 'function' ? this.directoryFile() : this.directoryFile;
        if (d) {
          this.directoryFetches = (this.directoryFetches || 0) + 1;
          return route.fulfill({ status: 200, headers: { 'content-type': d.contentType || 'application/json', 'cache-control': 'no-store' }, body: typeof d.body === 'string' ? d.body : JSON.stringify(d.body) });
        }
      }
      return route.continue();
    }
    if (ALLOWED_CDN.test(u.hostname)) return this._cdn(route, req.url());
    if (u.hostname === 'api.anthropic.com') return this._serve('anthropic', route, this.mock.anthropic);
    if (u.hostname === 'generativelanguage.googleapis.com') return this._serve('gemini', route, this.mock.gemini);
    if (u.hostname === 'api.openai.com' || this.hosts.openai.includes(u.origin)) return this._serve('openai', route, this.mock.openai);
    if (this.hosts.proxy.includes(u.origin)) return this._serve('proxy', route, this.mock.proxy);
    if (this.hosts.engine.includes(u.origin)) return this._serve('engine', route, this.mock.engine);
    this.unexpected.push({ url: req.url(), method: req.method(), headers: req.headers() });
    return route.abort('blockedbyclient');
  }

  async _cdn(route, url) {
    if (this.h.cfg.noCdnCache) return route.continue();
    const cache = this.h.cdn;
    let p = cache.get(url);
    if (!p) {
      p = (async () => {
        const r = await route.fetch();
        return { status: r.status(), type: r.headers()['content-type'] || 'application/javascript', body: await r.body() };
      })();
      cache.set(url, p);
      p.catch(() => cache.delete(url));
    }
    let got;
    try { got = await p; } catch (e) { return route.abort('failed'); }
    return route.fulfill({ status: got.status, headers: { 'content-type': got.type, 'access-control-allow-origin': '*' }, body: got.body });
  }

  async _serve(kind, route, handler) {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS(req.headers()['access-control-request-headers']) });
    const text = req.postData() || '';
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not json */ }
    const list = this.calls[kind];
    const rec = { kind, url: req.url(), path: new URL(req.url()).pathname, method: req.method(), headers: req.headers(), text, json, index: list.length, t: Date.now() };
    list.push(rec);
    const spec = (await handler(rec, this)) || {};
    if (spec.abort) return route.abort(spec.abort);
    if (spec.delay) await sleep(spec.delay);
    return route.fulfill({
      status: spec.status || 200,
      headers: { ...CORS(), 'content-type': spec.contentType || 'application/json', ...(spec.headers || {}) },
      body: spec.text !== undefined ? spec.text : JSON.stringify(spec.json === undefined ? {} : spec.json),
    });
  }

  /* ------------------------------------------------------------------ navigation */
  async goto(p = '/index.html') {
    await this.page.goto(/^\w+:/.test(p) ? p : this.h.origin + p, { waitUntil: 'load' });
    await this.booted();
    return this;
  }
  async booted() {
    await this.page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 15000 });
    // most tests are not about keys: give the page one, as a user would after each load
    if (this.opts.key !== false && !this.opts.inClaude) await this.page.evaluate(() => { if (S.settings.provider === 'claude-key' && !S.settings.key) { S.settings.key = 'sk-e2e-default'; syncProvider(); } });
    await this.page.waitForTimeout(100);
  }
  async reload() {
    await this.page.reload({ waitUntil: 'load' });
    await this.booted();
  }
  async goPage(name) { await this.page.click('#nav-' + name); }

  /* ------------------------------------------------------------------ toasts */
  toasts() { return this.page.evaluate(() => (window.__toasts || []).slice()); }
  async toastSeen(re) { return (await this.toasts()).find((x) => re.test(x.text)) || null; }
  async waitToast(re, timeout = 15000) {
    const end = Date.now() + timeout;
    for (;;) {
      const hit = await this.toastSeen(re);
      if (hit) return hit;
      if (Date.now() > end) {
        const seen = (await this.toasts()).map((x) => x.text);
        throw new Error(`toast ${re} not shown within ${timeout}ms; toasts so far: ${JSON.stringify(seen)}`);
      }
      await sleep(80);
    }
  }
  async clearToasts() { await this.page.evaluate(() => { window.__toasts.length = 0; }); }

  /* ------------------------------------------------------------------ bucket */
  async uploadKb(files) {
    await this.page.setInputFiles('#file-input', files.map((f) => ({ name: f.name, mimeType: f.mimeType, buffer: f.buffer })));
  }
  async docRows() {
    return this.page.evaluate(() => [...document.querySelectorAll('#doc-list tbody tr')].map((tr) => {
      const c = tr.querySelectorAll('td');
      return { name: tr.querySelector('.dn').textContent.trim(), type: c[1].textContent.trim(), words: c[2].textContent.trim(), size: c[3].textContent.trim(), added: c[4].textContent.trim(), tag: (tr.querySelector('.tag') || { textContent: '' }).textContent };
    }));
  }
  async waitDocs(n, timeout = 30000) {
    await this.page.waitForFunction((n) => {
      const rows = document.querySelectorAll('#doc-list tbody tr');
      return rows.length === n && !S.docs.some((d) => d._loading);
    }, n, { timeout });
  }
  removeButton(name) { return this.page.locator(`#doc-list [data-del][aria-label="Remove ${name}"]`); }
  async undo() { await this.page.click('#toast-action'); }

  /* ------------------------------------------------------------------ in-page dialogs */
  /* Answers the dialog that is open or about to be, and returns its text. `fill` maps field
     ids to values. */
  async dialog(accept, fill = {}) {
    await this.page.waitForSelector('dialog.dlg[open]');
    const text = await this.page.textContent('dialog.dlg[open]');
    for (const [id, v] of Object.entries(fill)) await this.page.fill('#dlg-' + id, v);
    await this.page.click(accept ? '#dlg-ok' : '#dlg-cancel');
    await this.page.waitForSelector('dialog.dlg', { state: 'detached' });
    return text;
  }

  /* ------------------------------------------------------------------ settings */
  /* Settings apply as they are changed; closing the sheet is all that is left to do. */
  async configure({ provider, key, base, model, lengths, tone } = {}) {
    const p = this.page;
    await this.openSettings();
    if (provider) await p.check(`input[name="provider"][value="${provider}"]`);
    const setIf = async (sel, val) => {
      if (val === undefined) return;
      if (await p.isVisible(sel)) await p.fill(sel, val);
      else if (val !== '') throw new Error(`settings field ${sel} is not visible for provider ${provider}`);
    };
    await setIf('#set-key', key);
    await setIf('#set-base', base);
    await setIf('#set-model', model);
    for (const [k, v] of Object.entries(lengths || {})) await p.selectOption('#len-' + k, String(v));
    if (tone !== undefined) await p.selectOption('#tone-select', { index: tone });
    await this.closeSettings();
  }
  async openSettings() {
    if (!(await this.settingsOpen())) await this.page.click('#open-settings');
    await this.page.waitForFunction(() => document.getElementById('settings-dialog').open);
  }
  settingsOpen() { return this.page.evaluate(() => document.getElementById('settings-dialog').open); }
  async closeSettings() {
    await this.page.click('#settings-close');
    await this.page.waitForFunction(() => !document.getElementById('settings-dialog').open);
  }
  provider() { return this.page.$eval('input[name="provider"]:checked', (r) => r.value).catch(() => null); }

  /* ------------------------------------------------------------------ workspace */
  workspaceJson({ docs = [], questions = [], settings, ...more } = {}) {
    return { app: 'countersign', version: 3, appVersion: 'e2e', exportedAt: new Date().toISOString(), docs, questions, ...(settings ? { settings } : {}), ...more };
  }
  async importWorkspace(obj, { raw } = {}) {
    const buffer = Buffer.from(raw !== undefined ? raw : JSON.stringify(obj));
    await this.page.setInputFiles('#ws-import-input', { name: 'countersign-data.json', mimeType: 'application/json', buffer });
  }
  /* Seed docs + questions through the real import control, then wait for the UI to reflect it. */
  async seed({ docs = [], questions = [], settings } = {}) {
    await this.importWorkspace(this.workspaceJson({ docs, questions, settings }));
    await this.page.waitForFunction(([nd, nq]) => {
      const dn = document.querySelectorAll('#doc-list tbody tr').length;
      const q = +document.querySelector('[data-filter="all"] .n').textContent;
      return dn === nd && q === nq;
    }, [docs.length, questions.length], { timeout: 15000 });
    await this.saved();
  }
  /* Everything the page still had to write is in storage. */
  async saved() {
    await this.page.waitForFunction(() => !_docsTimer && !_docsSaving && !_qsSaving && !_metaDirty, null, { timeout: 30000, polling: 50 });
    await this.page.evaluate(() => _rfpsQueue);
  }

  /* ------------------------------------------------------------------ ledger */
  /* Every question, in ledger order. The list gives ref, text, the visible status and
     coverage; the answer panel gives the answer, type and citations, so each row is opened
     in turn (in the page, in one go) and the original selection is put back afterwards.
     `status` is the stored status the row carries (draft, working, generated, approved,
     error); `stamp` is what the list shows (To draft, Needs review, Gap, ...). */
  async ledger(page = this.page) {
    return page.evaluate(() => {
      const all = document.querySelector('[data-filter="all"]');
      if (all.getAttribute('aria-pressed') !== 'true') all.click();
      const items = () => [...document.querySelectorAll('#ledger [data-qid]')];
      const cur = items().find((b) => b.getAttribute('aria-current') === 'true');
      const rows = items().map((b) => {
        const cov = b.querySelector('.q-cov');
        return {
          id: b.dataset.qid, ref: b.querySelector('.q-num').textContent, text: b.querySelector('.q-text').textContent,
          status: b.dataset.status, stamp: b.querySelector('.q-stamp').textContent,
          cov: cov ? cov.textContent : null, covPct: cov ? parseInt(cov.textContent, 10) : null,
        };
      });
      for (const r of rows) {
        items().find((b) => b.dataset.qid === r.id).click();
        const p = document.getElementById('answer-panel');
        const ta = p.querySelector('textarea[data-ans]');
        const sel = p.querySelector('select[data-type]');
        const meter = p.querySelector('.cov');
        r.answer = ta ? ta.value : '';
        r.type = sel ? sel.selectedOptions[0].textContent : '';
        r.src = [...p.querySelectorAll('[data-src]')].map((x) => x.textContent).join(', ');
        r.quotes = [...p.querySelectorAll('.cite-quote')].map((x) => x.textContent);
        r.tone = meter ? meter.className : '';
      }
      if (cur) { const b = items().find((x) => x.dataset.qid === cur.dataset.qid); if (b) b.click(); }
      return rows;
    });
  }
  questionCount() { return this.page.evaluate(() => +document.querySelector('[data-filter="all"] .n').textContent); }
  async waitLedger(n, timeout = 15000) {
    await this.page.waitForFunction((n) => +document.querySelector('[data-filter="all"] .n').textContent === n, n, { timeout });
  }
  async filter(name) { await this.page.click(`[data-filter="${name}"]`); }
  /* Opens question i (of the whole ledger) in the answer panel and returns the panel. */
  async openRow(i, page = this.page) {
    if (await page.isVisible('#close-intake')) await page.click('#close-intake');
    if ((await page.getAttribute('[data-filter="all"]', 'aria-pressed')) !== 'true') await page.click('[data-filter="all"]');
    await page.locator('#ledger [data-qid]').nth(i).click();
    return page.locator('#answer-panel');
  }
  /* Refs listed under the Gaps filter, and the suggested topics shown above them. */
  async gaps() {
    await this.filter('gap');
    return this.page.evaluate(() => ({
      refs: [...document.querySelectorAll('#ledger [data-qid] .q-num')].map((x) => x.textContent.trim()),
      topics: [...document.querySelectorAll('#gap-list .kw')].map((x) => x.textContent.trim()),
    }));
  }
  /* The RFP intake is the Responses page while there are no questions; afterwards it opens
     from "Add questions" in the header. */
  async openIntake() {
    if (!(await this.page.isVisible('#extract-btn'))) await this.page.click('#open-intake');
  }
  async addQuestion(text) {
    const before = await this.questionCount();
    await this.openIntake();
    await this.page.click('#add-q-btn');
    await this.dialog(true, { questions: text });
    await this.waitLedger(before + 1);
  }
  /* Settled means nothing is being drafted and everything is saved. */
  async settled(timeout = 40000) {
    await this.page.waitForFunction(() => !run.active && !S.questions.some((q) => q.status === 'working'), null, { timeout, polling: 50 });
    await this.saved();
  }
  async generateAll() {
    await this.page.click('#generate-all');
    await this.settled();
  }
  async generateRow(i) {
    const panel = await this.openRow(i);
    await panel.locator('[data-gen]').click();
    await this.settled();
  }
  async editAnswer(i, text, page = this.page) {
    const panel = await this.openRow(i, page);
    if (!(await panel.locator('textarea[data-ans]').count())) await panel.locator('[data-write]').click();
    const ta = panel.locator('textarea[data-ans]');
    await ta.fill(text);
    await ta.blur();
    await page.waitForFunction(() => !_qsSaving, null, { polling: 50 });
  }
  async approve(i) {
    const panel = await this.openRow(i);
    await panel.locator('[data-approve]').click();
  }

  /* ------------------------------------------------------------------ rfp intake */
  async rfpFile(f) {
    await this.page.setInputFiles('#rfp-file-input', { name: f.name, mimeType: f.mimeType, buffer: f.buffer });
    await this.page.waitForFunction((n) => intake.name === n && !intake.reading, f.name, { timeout: 30000 });
  }
  async extract() {
    await this.openIntake();
    await this.page.click('#extract-btn');
    await this.page.waitForTimeout(30);
    await this.page.waitForFunction(() => !intake.stop, null, { timeout: 30000, polling: 50 });
    await this.saved();
  }

  /* ------------------------------------------------------------------ export */
  async exportOptions({ title, company, approvedOnly, sources, gaps, fmt } = {}) {
    const p = this.page;
    if (title !== undefined) await p.fill('#exp-title', title);
    if (company !== undefined) await p.fill('#exp-company', company);
    if (fmt) await p.click(`.fmt-card[data-fmt="${fmt}"]`);
    if (approvedOnly !== undefined) await p.setChecked('#exp-approved-only', approvedOnly);
    if (sources !== undefined) await p.setChecked('#exp-sources', sources);
    if (gaps !== undefined) await p.setChecked('#exp-gaps', gaps);
  }
  async download(trigger, timeout = 30000) {
    const [dl] = await Promise.all([this.page.waitForEvent('download', { timeout }), trigger()]);
    const file = await dl.path();
    return { name: dl.suggestedFilename(), buffer: fs.readFileSync(file) };
  }
  async downloadExport() { return this.download(() => this.page.click('#download-btn')); }
  async exportWorkspace() {
    await this.openSettings();
    const d = await this.download(() => this.page.click('#ws-export'));
    await this.closeSettings();
    return { ...d, json: JSON.parse(d.buffer.toString('utf8')) };
  }

  /* ------------------------------------------------------------------ diagnostics */
  consoleErrors({ ignore = [] } = {}) {
    return this.consoleMsgs.filter((m) => m.type === 'error').filter((m) => {
      // a fresh visitor asks for the optional site-directory workspace file; a 404 is the normal answer
      if (/countersign-data\.json/.test(m.url)) return false;
      if (/favicon\.ico/.test(m.url)) return false;
      return !ignore.some((re) => re.test(m.text) || re.test(m.url));
    });
  }
  /* Everything the page has stored, by key: IndexedDB, plus what is left in localStorage. */
  async storageDump(page = this.page) {
    return page.evaluate(async () => {
      const out = {};
      try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); out['local:' + k] = localStorage.getItem(k); } } catch (e) { /* blocked */ }
      if (!(await indexedDB.databases()).some((d) => d.name === 'countersign')) return out;
      const db = await new Promise((ok, no) => { const r = indexedDB.open('countersign'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      const tx = db.transaction('kv'), s = tx.objectStore('kv');
      const [keys, vals] = await Promise.all([s.getAllKeys(), s.getAll()].map((r) => new Promise((ok) => { r.onsuccess = () => ok(r.result); })));
      keys.forEach((k, i) => { out[k] = vals[i]; });
      db.close();
      return out;
    });
  }
  /* The saved questions of the open RFP. */
  async storedQuestions(page = this.page) {
    const id = await page.evaluate(() => rfpId), v = (await this.storageDump(page))['cs-rfp-' + id];
    return v ? JSON.parse(v) : null;
  }
  /* Uncaught exceptions plus unhandled promise rejections (an async click handler that throws
     is a rejection, which Playwright's pageerror event can report late). */
  async pageIssues() {
    const rej = await this.page.evaluate(() => window.__rejections || []).catch(() => []);
    return [...new Set([...this.pageErrors, ...rej])];
  }
  async close() {
    try { await this.ctx.close(); } catch (e) { /* already closed */ }
  }
  async shot(file) {
    try { await this.page.screenshot({ path: file, fullPage: false }); } catch (e) { /* page gone */ }
  }
}

module.exports = { App, ALLOWED_CDN };
