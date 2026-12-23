'use strict';
/* The page as people get it: from server.js with the real engine behind it and its content
   security policy on, and opened straight from disk. Only the AI provider is faked. */
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const { styledBook } = require('../lib/fixtures');
const { anthropicMessage } = require('../lib/mocks');
const { sleep } = require('../lib/util');

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

module.exports = (test, cfg) => {
  /* Starts server.js from the folder under test, with a fake provider that quotes the first
     source it is given. */
  async function serve(t, env = {}) {
    const root = path.resolve(process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : path.join(__dirname, '..', '..'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-served-')), calls = [];
    const provider = http.createServer((req, res) => {
      let text = '';
      req.on('data', (c) => { text += c; });
      req.on('end', () => {
        const body = JSON.parse(text), prompt = body.messages[0].content;
        calls.push({ headers: req.headers, body });
        const sentence = (/\[Source: [^\]]+\]\n([^.]+\.)/.exec(prompt) || [])[1] || 'We can confirm this on request.';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(anthropicMessage(sentence)));
      });
    });
    await new Promise((ok) => provider.listen(0, '127.0.0.1', ok));
    const port = await freePort();
    const child = spawn(process.execPath, ['--require', path.join(__dirname, '..', 'lib', 'redirect-fetch.js'), path.join(root, 'server.js')], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), ANTHROPIC_API_KEY: 'sk-server-side', KB_DIR: path.join(dir, 'kb'), DATA_FILE: path.join(dir, 'none.json'),
        LIB_DIR: path.join(os.tmpdir(), 'countersign-e2e-libs'), E2E_PROVIDER: `http://127.0.0.1:${provider.address().port}`, ...env } });
    let log = '';
    child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    const origin = `http://127.0.0.1:${port}`;
    // wait until the page points at local libraries: the first run fetches them
    for (let i = 0; i < 300; i++) {
      const html = await fetch(origin + '/').then((r) => r.text()).catch(() => '');
      if (html && !/"https:\/\/[^"]+"[^"<>]{1,40}"sha384-/.test(html)) break;
      await sleep(100);
    }
    return { origin, calls, dir, log: () => log, stop: () => { child.kill(); provider.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
  }

  test('served.full-flow', async (t) => {
    const srv = await serve(t);
    try {
      // the CDNs are out of reach: everything has to come from the server
      const app = await t.app({ key: false, passthrough: [srv.origin], block: [/cdnjs|jsdelivr|sheetjs/], initScript: { fn: () => { window.__csp = []; addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`)); } } });
      await app.goto(srv.origin + '/');
      await app.page.waitForFunction(() => engine.state === 'online');
      t.eq('the page starts on its own engine, with nothing to set up', [await app.page.textContent('#prov-label'), await app.page.textContent('#prov-sub'), await app.page.evaluate(() => S.settings.base)], ['Countersign Engine', 'Ready', srv.origin]);
      await app.uploadKb([t.F.kbTxt, t.F.kbPdf, t.F.kbDocx, t.F.kbXlsx]);
      await app.waitToast(/sent 4 sources/i);
      t.eq('files are read in the browser and kept by the server', fs.readdirSync(path.join(srv.dir, 'kb')).sort(), ['kb-onboarding.docx.txt', 'kb-retention.pdf.txt', 'kb-security.txt', 'kb-sla.xlsx.txt']);
      await app.goPage('workspace');
      await app.rfpFile(styledBook());
      await app.page.click('#map-import');
      await app.waitLedger(6);
      await app.addQuestion('Describe how Zyphron attestation is performed and by whom.');
      await app.generateAll();
      const rows = await app.ledger();
      t.check('every question is answered through the engine', rows.every((r) => r.answer && r.status === 'generated') && srv.calls.length === 7, JSON.stringify(rows.map((r) => r.status)));
      t.check('the key is the server\'s, and never reaches the browser', srv.calls.every((c) => c.headers['x-api-key'] === 'sk-server-side') && !(await app.page.content()).includes('sk-server-side'));
      const last = rows[6];
      t.eq('the answer comes from the right document, quoted', [last.src, /Zyphron attestation is performed quarterly/.test(last.answer), /Zyphron attestation is performed quarterly/.test(last.quotes[0])], ['kb-security.txt', true, true]);
      await app.openRow(6);
      await app.page.click('[data-src="0"]');
      await app.page.waitForSelector('#source-dialog[open] mark');
      await app.page.click('#source-close');
      await app.page.click('#run-gaps');
      await app.waitToast(/your sources don.t cover/i);
      await app.goPage('export');
      const filled = await app.downloadExport();
      t.eq('the issuer\'s file is filled in', [filled.name, !!(await t.readXlsx(filled.buffer)).sheets.Security.cells.D5], ['Halvorsen_Supplier_Questionnaire_completed.xlsx', true]);
      await app.exportOptions({ fmt: 'docx' });
      t.has('the Word export works', (await t.mammoth((await app.downloadExport()).buffer)).text, 'Zyphron attestation');
      t.eq('the content security policy stopped nothing the page needs', await app.page.evaluate(() => window.__csp), []);
      t.eq('and no CDN was asked for anything', app.blocked, []);
      t.check('the typefaces came from the server too', await app.page.evaluate(() => document.fonts.size === 2 && [...document.fonts].every((f) => f.status === 'loaded')));

      const colleague = await t.app({ key: false, passthrough: [srv.origin], block: [/cdnjs|jsdelivr|sheetjs/] });
      await colleague.goto(srv.origin + '/');
      await colleague.page.waitForFunction(() => document.querySelectorAll('#doc-list tbody tr').length === 4);
      t.eq('a colleague in another browser has the same sources at once', (await colleague.docRows()).map((d) => [d.name, d.tag]).sort(), [['kb-onboarding.docx', 'On the engine'], ['kb-retention.pdf', 'On the engine'], ['kb-security.txt', 'On the engine'], ['kb-sla.xlsx', 'On the engine']]);
    } finally { srv.stop(); }
  });

  test('served.injected-script-does-not-run', async (t) => {
    const srv = await serve(t);
    try {
      const app = await t.app({ key: false, passthrough: [srv.origin] });
      await app.goto(srv.origin + '/');
      const ran = await app.page.evaluate(async () => {
        const s = document.createElement('script'); s.textContent = 'window.__ran = 1'; document.body.append(s);
        const d = document.createElement('div'); d.innerHTML = '<img src="data:," onerror="window.__ran = 2">'; document.body.append(d);
        await new Promise((r) => setTimeout(r, 200));
        return window.__ran;
      });
      t.eq('even markup that got into the page could not run a script', ran, undefined);
    } finally { srv.stop(); }
  });

  test('served.without-a-key', async (t) => {
    const srv = await serve(t, { ANTHROPIC_API_KEY: '' });
    try {
      const app = await t.app({ key: false, passthrough: [srv.origin] });
      await app.goto(srv.origin + '/');
      t.eq('with no key on the server each person uses their own, as with index.html alone', [await app.page.textContent('#prov-label'), await app.page.textContent('#prov-sub')], ['Claude API', 'Needs an API key']);
      await app.configure({ key: 'sk-mine' });
      await app.goPage('workspace');
      await app.addQuestion('Do you support SSO?');
      await app.generateAll();
      t.eq('and drafts from the browser', [(await app.ledger())[0].status, app.calls.anthropic[0].headers['x-api-key'], srv.calls.length], ['generated', 'sk-mine', 0]);
    } finally { srv.stop(); }
  });

  test('served.opened-from-disk', async (t) => {
    const root = path.resolve(process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : path.join(__dirname, '..', '..'));
    // WebKit refuses pdf.js its worker on a page opened from disk (these are its words); the PDF
    // is then read without one
    const app = await t.app({ tolerate: /Cross-origin script load denied/ });
    await app.goto(pathToFileURL(path.join(root, 'index.html')).href);
    await app.uploadKb([t.F.kbTxt, t.F.kbPdf, t.F.kbDocx]);
    await app.waitDocs(3);
    await app.goPage('workspace');
    await app.addQuestion('Describe how Zyphron attestation is performed and by whom.');
    await app.generateAll();
    await app.saved();
    await app.reload();
    t.eq('a double click on index.html is enough: files are read, answers drafted, work kept', [(await app.docRows()).length, (await app.ledger())[0].status, (await app.ledger())[0].src], [3, 'generated', 'kb-security.txt']);
  });
};
