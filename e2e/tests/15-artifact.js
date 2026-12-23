'use strict';
/* The Claude artifact edition: built by artifact/make-artifact.mjs and served as the publisher
   serves it, under the frame's rules, with a stand-in for Claude's runtime. */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { styledBook } = require('../lib/fixtures');
const { DOCS, Q_COVERED, Q_ARCH, Q_GAP, q } = require('../lib/common');

const REPO = path.join(__dirname, '..', '..');
/* What the publisher's guide lists: scripts and fonts from a few CDNs, no fetch to other
   hosts, no browser dialogs, no downloads by link. */
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; style-src 'unsafe-inline'; font-src data: https://cdn.jsdelivr.net; img-src data: blob:; connect-src 'self'; worker-src 'self' blob:; sandbox allow-scripts allow-same-origin allow-forms";

/* Claude's runtime: db documents in sessionStorage (it survives a reload), sample, downloads. */
function runtime(opts) {
  const P = '__db:', fail = (code) => Object.assign(new Error(code), { code });
  window.__sample = []; window.__saved = []; window.__writes = 0;
  const docRef = (p) => ({
    get: async () => { if (opts.failOnce && p.endsWith(opts.failOnce) && !sessionStorage.getItem('failed')) { sessionStorage.setItem('failed', '1'); throw fail('internal'); } if (opts.offline) return { exists: false, metadata: { fromCache: true } }; const v = sessionStorage.getItem(P + p); return { exists: v !== null, data: () => JSON.parse(v), metadata: { fromCache: false } }; },
    set: async (v) => { if (opts.refuse) throw fail(opts.refuse); const s = JSON.stringify(v); if (new TextEncoder().encode(s).length > 262144) throw fail('invalid_argument'); window.__writes++; sessionStorage.setItem(P + p, s); },
    delete: async () => { sessionStorage.removeItem(P + p); },
  });
  if (opts.stored && !sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const [k, v] of Object.entries(opts.stored)) sessionStorage.setItem(P + 'data/users/viewer1/' + k, JSON.stringify({ v: JSON.stringify(v) })); }
  const caps = {
    db: { collection: (c) => ({ doc: (d) => docRef(c + '/' + d) }) },
    user: { id: async () => 'viewer1', can: async () => opts.canWrite !== false },
    sample: async (prompt, o) => {
      window.__sample.push(prompt);
      if (window.__delay) await new Promise((ok, no) => { const t = setTimeout(ok, window.__delay); o.signal.addEventListener('abort', () => { clearTimeout(t); no(fail('aborted')); }); });
      if (window.__refuse) throw fail(window.__refuse);
      return { text: /RFP analyst/.test(prompt) ? '[{"ref":"1.1","q":"Do you encrypt backups?","type":"compliance"}]' : 'Attestation is performed quarterly by Orbital Assurance Labs.', truncated: false };
    },
    downloads: { save: async ({ filename, data }) => { if (window.__decline) throw fail('declined'); const b = new Uint8Array(await data.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); window.__saved.push({ filename, data: btoa(s) }); } },
  };
  window.claude = { use: async (name) => caps[name] || null };
}

module.exports = (test) => {
  let built = null;
  const build = () => (built = built || (() => { execFileSync(process.execPath, [path.join(REPO, 'artifact', 'make-artifact.mjs')], { stdio: 'pipe' }); return fs.readFileSync(path.join(REPO, 'artifact', 'dist', 'index.html'), 'utf8'); })());
  async function open(t, opts = {}) {
    // the viewer's theme arrives on the root element; an older publisher put the page in its own body
    const root = `<html lang="en"${opts.theme ? ` data-theme="${opts.theme}"` : ''}>`;
    const page = build().replace('<html lang="en">', root);
    const body = opts.wrapped ? `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${page}</body></html>` : page;
    const app = await t.app({ key: false, inClaude: false, initScript: { fn: runtime, arg: opts }, context: opts.context });
    await app.page.route('**/artifact/dist/index.html', (r) => r.fulfill({ status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': CSP }, body }));
    await app.goto('/artifact/dist/index.html');
    return app;
  }

  test('artifact.full-flow', async (t) => {
    const app = await open(t);
    t.eq('it starts ready, with Claude as the only provider', [await app.page.textContent('#prov-label'), await app.page.textContent('#prov-sub'), await app.page.$$eval('input[name="provider"]', (e) => e.map((x) => x.value))], ['Claude', 'Ready', ['claude']]);
    t.eq('work is kept in the viewer\'s account', await app.page.textContent('#store-label'), 'Saved in your Claude account');
    await app.uploadKb([t.F.kbTxt, t.F.kbPdf, t.F.kbDocx, t.F.kbXlsx]);
    await app.waitDocs(4);
    t.pass('PDF, DOCX and XLSX are read inside the frame');
    await app.goPage('workspace');
    await app.rfpFile(styledBook());
    await app.page.click('#map-import');
    await app.waitLedger(6);
    await app.openIntake();
    await app.page.fill('#rfp-paste', 'Pasted text with one more question in it. 1.1 Do you encrypt backups?');
    await app.extract();
    await app.waitLedger(7);
    await app.generateAll();
    t.eq('every question is drafted by the viewer\'s own Claude', [(await app.ledger()).every((r) => r.status === 'generated'), (await app.page.evaluate(() => window.__sample.length))], [true, 8]);
    t.eq('no request leaves for anywhere but the CDNs', app.requests.map((r) => new URL(r.url)).filter((u) => /^https?:$/.test(u.protocol) && u.origin !== app.h.origin && !/^(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)$/.test(u.host)).map((u) => u.href), []);
    await app.goPage('export');
    await app.page.click('#download-btn');
    await app.waitToast(/^wrote 6 answers/i);
    const saved = await app.page.evaluate(() => window.__saved);
    t.eq('the issuer\'s file goes through Claude\'s save prompt', [saved[0].filename, !!(await t.readXlsx(Buffer.from(saved[0].data, 'base64'))).sheets.Security.cells.D5], ['Halvorsen_Supplier_Questionnaire_completed.xlsx', true]);
    await app.page.evaluate(() => { window.__decline = true; });
    await app.exportOptions({ fmt: 'docx' });
    await app.page.click('#download-btn');
    await app.waitToast(/export cancelled/i);
    t.check('a declined save is not reported as saved', !(await app.toastSeen(/^saved/i)));
    await app.saved();
    await app.reload();
    t.eq('a reload brings everything back from the account', [(await app.docRows()).length, (await app.ledger()).filter((r) => r.answer).length], [4, 7]);
    t.check('the typefaces load', await app.page.evaluate(() => document.fonts.size === 2));
  });

  test('artifact.opens-work-from-1.0', async (t) => {
    const stored = { 'cs-docs-meta': { gen: 4, shards: 2, count: 2, at: 1 }, 'cs-docs-g4-0': [DOCS()[0]], 'cs-docs-g4-1': [DOCS()[1]],
      'cs-questions': [{ ...Q_COVERED(), answer: 'Kept from 1.0.', status: 'approved' }, Q_ARCH()], 'cs-meta': { title: 'Response to Halvorsen Freight' } };
    const app = await open(t, { stored, failOnce: 'cs-docs-g4-1' });
    const keys = () => app.page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('__db:')).map((k) => k.split('/').pop()).sort());
    t.match('a part of the account that does not answer is said', (await app.waitToast(/could not be read/)).text, /still there: reload/);
    t.eq('and nothing is written or deleted', [await app.page.evaluate(() => window.__writes), await keys()], [0, Object.keys(stored).sort()]);
    await app.reload();
    await app.waitDocs(2);
    t.eq('the next visit brings all of it', [(await app.docRows()).map((d) => d.name).sort(), (await app.ledger()).map((r) => [r.answer, r.stamp])], [['kb-architecture.md', 'kb-security.txt'], [['Kept from 1.0.', 'Approved'], ['', 'To draft']]]);
    await app.saved();
    t.eq('then the old copy goes', (await keys()).filter((k) => k in stored), []);
  });

  test('artifact.large-values-are-split', async (t) => {
    const app = await open(t);
    const big = 'Zürich “policy” text about encryption and access reviews. '.repeat(12000);
    await app.importWorkspace(app.workspaceJson({ docs: [{ id: 'big', name: 'big.txt', type: 'txt', size: big.length, text: big }], questions: [Q_COVERED()] }));
    await app.waitDocs(1);
    await app.page.waitForTimeout(400);
    await app.saved();
    t.check('a document over 256 KB is stored in parts', await app.page.evaluate(() => Object.keys(sessionStorage).filter((k) => /cs-doc-big~/.test(k)).length) >= 3);
    await app.reload();
    t.eq('and read back whole', await app.page.evaluate(() => S.docs[0].text.length), big.length);
  });

  test('artifact.limits-and-stop', async (t) => {
    const app = await open(t);
    await app.seed({ docs: DOCS(), questions: [Q_COVERED(), Q_ARCH(), Q_GAP(), q('D1', 'Another?')] });
    await app.goPage('workspace');
    await app.page.evaluate(() => { window.__refuse = 'rate_limited'; });
    await app.page.click('#generate-all');
    await app.settled();
    t.match('a usage limit ends the run after one call, and says so', (await app.waitToast(/drafting stopped/i)).text, /usage limit has been reached.*3 questions not drafted/);
    t.eq('one call only', await app.page.evaluate(() => window.__sample.length), 1);
    await app.page.evaluate(() => { window.__refuse = ''; window.__delay = 5000; });
    await app.page.click('#generate-all');
    await app.page.waitForFunction(() => S.questions.some((x) => x.status === 'working'));
    await app.page.click('#stop-run');
    await app.settled(4000);
    t.pass('Stop reaches Claude and ends the call that is under way');
  });

  test('artifact.where-it-cannot-save-to-the-account', async (t) => {
    const app = await open(t, { canWrite: false });
    await app.waitToast(/isn.t available in this view/i);
    t.eq('someone who may only view keeps their work in the browser', await app.page.textContent('#store-label'), 'Saved in this browser');
    const refused = await open(t, { refuse: 'not_granted' });
    await refused.seed({ docs: DOCS(), questions: [Q_COVERED()] });
    await refused.waitToast(/isn.t saving for this page/i);
    await refused.page.waitForTimeout(500);
    await refused.saved();
    await refused.reload();
    t.eq('a refused write moves everything to the browser, and it is there after a reload', [(await refused.docRows()).length, (await refused.ledger()).length], [2, 1]);
    const offline = await open(t, { offline: true });
    await offline.waitToast(/could not be read/i);
    t.eq('an account that does not answer is not taken for an empty one', await offline.page.evaluate(() => window.__writes), 0);
  });

  test('artifact.is-a-complete-page', async (t) => {
    const facts = (app) => app.page.evaluate(() => ({ mode: document.compatMode, charset: document.characterSet, lang: document.documentElement.lang,
      viewport: [...document.querySelectorAll('meta[name="viewport"]')].map((m) => m.content), title: document.title, shell: document.querySelector('.shell').getBoundingClientRect().height - innerHeight }));
    const want = { mode: 'CSS1Compat', charset: 'UTF-8', lang: 'en', viewport: ['width=device-width, initial-scale=1.0'], title: 'Countersign', shell: 0 };
    t.eq('served as it is, it has its doctype, charset, language and viewport', await facts(await open(t)), want);
    t.eq('and loses none of them inside a publisher\'s own page', await facts(await open(t, { wrapped: true })), want);
  });

  test('artifact.follows-the-viewers-theme', async (t) => {
    const app = await open(t, { theme: 'dark' }), theme = () => app.page.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor]);
    t.eq('it starts in the viewer\'s theme', await theme(), ['dark', 'rgb(17, 17, 16)']);
    await app.page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await app.page.waitForFunction(() => document.getElementById('theme-label').textContent === 'Dark mode');
    t.eq('and follows a change', (await theme())[0], 'light');
    const box = await app.page.evaluate(() => { document.body.style.height = '100%'; return document.querySelector('.shell').getBoundingClientRect().height - innerHeight; });
    t.check('the page is one screen high', Math.abs(box) <= 1, String(box));
  });
};
