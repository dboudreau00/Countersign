'use strict';
/* Stored-XSS regression and credential-routing checks. */
const { doc, q, randKey, ENGINE_BASE } = require('../lib/common');
const { XLSX_MIME } = require('../lib/fixtures');
const { makeDefaults } = require('../lib/mocks');
const { file } = require('../lib/util');

const P = '"><img src=x onerror="window.__xss=1">';
const SHORT = '<img src=x onerror=__xss=9>';       // fits a sheet name
const LENGTHS_OK = { compliance: 80, technical: 250, narrative: 220, commercial: 150 };

module.exports = (test) => {
  async function clean(t, app, phase) {
    await app.page.waitForTimeout(120);
    const r = await app.page.evaluate(() => ({
      xss: window.__xss, imgs: document.querySelectorAll('img').length, injected: document.querySelectorAll('[onerror],[onload]').length,
      scripts: [...document.querySelectorAll('script')].filter((s) => s.textContent.includes('__xss')).length,
    }));
    const probes = app.requests.filter((x) => new URL(x.url).pathname === '/x').length;
    t.check(`${phase}: nothing ran, no element or handler was injected, the broken-image probe was never requested`,
      r.xss === undefined && !r.imgs && !r.injected && !r.scripts && !probes, JSON.stringify({ ...r, probes }));
  }

  test('xss.imported-workspace', async (t) => {
    const app = await t.app();
    await app.goto();
    const hostile = { group: P, unsupported: [P], quotes: [{ doc: 'fine.txt', text: P }], missing: [P, 'a' + P], srcSheet: P, srcRow: 1, srcFile: P, srcFp: P };
    await app.importWorkspace({
      app: 'countersign', version: 3, appVersion: P, rfp: P,
      docs: [
        { id: P, name: P, type: P, size: P, chars: 3, added: P, engineKey: P, text: 'hostile document about encryption and backups' },
        { id: 'd-ok', name: 'fine.txt', type: 'txt', size: 3, text: 'fine document about encryption' },
      ],
      questions: [
        { id: P, ref: P, text: P, type: P, status: P, answer: P, sources: [P], coverage: 0.1, ...hostile },
        { id: 'q2', ref: 'Q2', text: 'Second ' + P, type: 'compliance', status: 'generated', answer: '<script>window.__xss=2</script><svg onload=window.__xss=3>', sources: ['fine.txt', P], coverage: 0.05, ...hostile },
        { id: 'q3', ref: '<b>Q3</b>', text: '<u>Third</u>', type: '"><svg onload=window.__xss=4>', status: 'error', error: P, answer: '', sources: [], coverage: null, ...hostile },
      ],
      books: [{ fp: P, name: P, kind: P, maps: { [P]: { qCol: P, refCol: 0, ansCol: 1 } }, data: P }],
      meta: { title: P, company: P, rfpName: P },
      settings: { lengths: { compliance: P, technical: '"><svg onload=window.__xss=6>', narrative: '1"><b>', commercial: {} }, provider: P, model: P, base: P },
    });
    await app.waitLedger(3);
    await app.waitDocs(2);
    const exercise = async (phase) => {
      // every surface that shows imported data
      await app.goPage('workspace');
      for (let i = 0; i < 3; i++) await app.openRow(i);
      await app.page.click('#run-gaps');
      await app.waitToast(/your sources/i);
      await app.openRow(1);
      if (await app.page.locator('[data-src="0"]').count()) { await app.page.click('[data-src="0"]'); await app.page.click('#source-close'); }
      await app.goPage('export');
      await app.exportOptions({ fmt: 'docx', sources: true });
      await app.page.click('details.preview summary');
      await app.page.click('#rfp-menu-btn');
      await app.page.keyboard.press('Escape');
      await app.openSettings();
      await app.closeSettings();
      await app.goPage('bucket');
      await clean(t, app, phase);
    };
    await exercise('after import');
    const rows = await app.ledger();
    t.eq('hostile text is displayed as literal text', [rows[0].text, rows[0].ref, (await app.docRows())[0].name, await app.page.textContent('#ws-name')], [P, P, P, P]);
    t.match('a hostile type falls back to a known one, and lengths are numbers', rows.map((r) => r.type).join(' | '), /^((Compliance|Technical|Commercial|Narrative), about \d+ words( \| )?){3}$/);
    // the delete control must still work when an id is hostile
    await app.goPage('bucket');
    await app.page.click('#doc-list [data-del]');
    await app.waitDocs(1);
    t.eq('deleting the hostile-id document removes exactly that one', (await app.docRows()).map((d) => d.name), ['fine.txt']);
    await app.page.waitForTimeout(350);
    await app.saved();
    await app.reload();
    await exercise('after a reload from storage');
  });

  test('xss.model-output-rfp-text-and-sheet-names', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: [doc('kb.txt', 'encryption backups policies')], questions: [] });
    await app.goPage('workspace');
    await app.page.fill('#rfp-paste', 'Some RFP text that is long enough to be sent to the extraction step. ' + P);
    app.extractReply = [{ ref: P, q: 'Do you encrypt backups? ' + P, type: P }, { ref: '<i>2</i>', q: '<script>window.__xss=7</script> encryption', type: 'technical' }];
    app.answerText = () => '<img src=x onerror=window.__xss=8> **bold** <script>window.__xss=9</script> ISO 27001 ' + P;
    await app.extract();
    await app.waitLedger(2);
    await app.generateAll();
    await app.openRow(0); await app.openRow(1);
    await app.page.click('#run-gaps');
    await clean(t, app, 'extracted questions, answers and their claims');
    t.eq('the answer box carries the literal model text', (await app.ledger())[0].answer.slice(0, 34), '<img src=x onerror=window.__xss=8>');
    // a provider's error text, on the page and in Settings
    app.mock.anthropic = () => ({ status: 400, json: { error: { message: P } } });
    await app.page.evaluate(() => { S.questions[0].answer = ''; S.questions[0].status = 'draft'; });
    await app.generateRow(0);
    await app.openSettings();
    await app.page.click('#ai-test');
    await app.page.waitForFunction(() => !document.getElementById('ai-test').disabled);
    await app.closeSettings();
    await clean(t, app, 'a provider\'s error message');
    // a workbook's sheet names, headers, cells and file name
    const sheet = (name) => ({ name, aoa: [[P, 'Question ' + P, 'Response ' + P], ['1', 'Do you encrypt data? ' + P, null], ['2', 'Describe your backups. ' + P, null]] });
    const buf = Buffer.from(await t.lib.evaluate((s) => window.E2E.makeXlsx(s), [sheet(SHORT), sheet('B')]), 'base64');
    await app.openIntake();
    await app.rfpFile(file('<img src=x onerror=__xss=5>.xlsx', XLSX_MIME, buf));
    for (const v of [SHORT, 'B']) await app.page.selectOption('#map-sheet', v);
    await app.page.selectOption('#map-sheet', { index: 0 });
    await app.page.click('#map-import');
    await app.waitLedger(6);
    await app.goPage('export');
    await clean(t, app, 'a workbook\'s names, headers and cells');
    t.eq('the sheet name heads its group as text', await app.page.evaluate(() => { setFilter('all'); renderList(); return [...document.querySelectorAll('.q-sec')].some((e) => e.textContent === '<img src=x onerror=__xss=9>'); }), true);
  });

  test('xss.engine-replies', async (t) => {
    const app = await t.app();
    app.engineDocs = new Map([[P + '.txt', 'text ' + P]]);
    app.mock.engine = (req, a) => {
      const p = new URL(req.url).pathname;
      if (p === '/health') return { json: { ok: true, ready: true, docs: P, chunks: P, model: P, token_required: false } };
      if (p === '/answer') return { json: { answer: P, sources: [P + '.txt', P], quotes: [{ doc: P + '.txt', text: P }], coverage: P, missing_terms: [P], unsupported: [P] } };
      return makeDefaults(a).engine(req);
    };
    await app.goto();
    await app.seed({ docs: [], questions: [q('E1', 'Do you support SSO?')] });
    await app.configure({ provider: 'engine', base: ENGINE_BASE });
    await app.page.waitForFunction(() => document.querySelectorAll('#doc-list tbody tr').length === 1);
    await app.page.click('#doc-list [data-open]');
    await app.page.waitForSelector('#source-dialog[open]');
    await app.page.click('#source-close');
    await app.goPage('workspace');
    await app.generateRow(0);
    await app.openRow(0);
    await app.page.click('[data-src="0"]');
    await app.page.waitForSelector('#source-dialog[open]');
    await clean(t, app, 'document names, text, quotes, claims and health from an engine');
  });

  /* The workspace file is untrusted input. Its settings.base must not be able to redirect where
     the user's key, team token and document text are sent. */
  for (const [provider, field] of [['openai', 'Authorization bearer key'], ['proxy', 'X-Team-Token and the prompt (document excerpts)'], ['engine', 'team token and questions']]) {
    test(`security.import-cannot-redirect-${provider}-traffic`, async (t) => {
      const KEY = randKey('secret-'), evil = 'https://evil.e2e.test/v1';
      const app = await t.app({ expectUnexpected: true });
      await app.goto();
      await app.configure({ provider, key: KEY });          // no base: the default endpoint is in use
      await app.importWorkspace(app.workspaceJson({
        docs: [doc('secret-kb.txt', 'CONFIDENTIAL-DOC-TEXT about encryption policies')],
        questions: [q('S1', 'Describe your encryption policies.')],
        settings: { lengths: LENGTHS_OK, provider, model: 'x', base: evil },
      }));
      await app.waitLedger(1);
      await app.goPage('workspace');
      await app.page.click('#generate-all');
      await app.page.waitForTimeout(300);
      if (await app.settingsOpen()) await app.closeSettings();
      await app.settled();
      const toEvil = app.unexpected.filter((u) => /evil\.e2e\.test/.test(u.url));
      t.check(`a workspace file cannot point the app at another host (your ${field} would be sent there)`, toEvil.length === 0,
        toEvil.length ? `request went to ${toEvil[0].url} carrying ${JSON.stringify([toEvil[0].headers.authorization, toEvil[0].headers['x-team-token']])}` : 'no request left for an unexpected host');
      await app.openSettings();
      t.check('the endpoint field was not rewritten by the import', (await app.page.inputValue('#set-base')) !== evil);
    });
  }

  test('security.keys-stay-with-their-provider', async (t) => {
    const app = await t.app({ key: false });
    await app.goto();
    await app.seed({ docs: [], questions: [q('S1', 'Do you support SSO?')] });
    await app.configure({ provider: 'gemini', key: 'gemini-secret' });
    await app.configure({ provider: 'openai', base: 'https://llm.e2e.test/v1' });
    await app.openSettings();
    t.eq('another provider\'s key does not follow', await app.page.inputValue('#set-key'), '');
    t.eq('the key field is masked and kept out of password managers', await app.page.evaluate(() => { const k = document.getElementById('set-key'); return [k.type, k.autocomplete, k.hasAttribute('data-1p-ignore')]; }), ['password', 'off', true]);
    t.match('and says how long a key is kept', await app.page.textContent('#key-warning'), /until you close or reload this page/);
    await app.page.check('input[name="provider"][value="gemini"]');
    t.eq('coming back finds it again', await app.page.inputValue('#set-key'), 'gemini-secret');
    await app.closeSettings();
  });

  /* Every outside address the page itself names is pinned: a script or font that changed at the CDN is refused. */
  test('security.outside-files-are-pinned', async (t) => {
    const app = await t.app();
    await app.goto();
    const bad = await app.page.evaluate(() => [...document.querySelectorAll('script[src],link[href]')].filter((e) => /^https?:/.test(e.getAttribute('src') || e.getAttribute('href') || '') && !/^sha384-.{64}$/.test(e.integrity)).map((e) => e.outerHTML.slice(0, 120)));
    t.eq('every script tag carries a SHA-384 hash', bad, []);
    const pins = await app.page.evaluate(() => [...FONTS.map((f) => f.sri), PDFJS.libSri, PDFJS.workerSri]);
    t.check('so do the fonts and pdf.js', pins.length === 4 && pins.every((p) => /^sha384-.{64}$/.test(p)), pins.join(' '));
    const hosts = [...new Set(app.requests.map((r) => new URL(r.url).host))].filter((h) => h && h !== new URL(app.h.origin).host);
    t.check('loading the page talks to the two CDNs and nobody else', hosts.every((h) => /^(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|cdn\.sheetjs\.com)$/.test(h)), hosts.join(', '));
  });
};
