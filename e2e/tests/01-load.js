'use strict';
/* Page load, the first visit, navigation, theme, settings. */
const REQUIRED_IDS = [
  'dropzone', 'file-input', 'doc-list', 'doc-count', 'to-workspace', 'ws-export', 'ws-import', 'ws-import-input', 'ws-fetch',
  'engine-push', 'rfp-upload-btn', 'rfp-file-input', 'rfp-paste', 'extract-btn', 'extract-stop', 'add-q-btn', 'sheet-map',
  'map-sheet', 'map-ref', 'map-q', 'map-ans', 'map-header', 'map-import', 'tone-select', 'generate-all', 'stop-run', 'ledger',
  'run-gaps', 'gap-list', 'download-btn', 'exp-title', 'exp-company', 'exp-approved-only', 'exp-sources', 'exp-gaps',
  'exp-preview', 'fmt-roundtrip', 'open-settings', 'settings-dialog', 'set-provider', 'set-key', 'set-base', 'set-model', 'ai-test',
  'settings-close', 'theme-toggle', 'toast', 'answer-panel', 'open-intake', 'close-intake', 'doc-search', 'q-search', 'resp-view', 'intake',
  'rfp-menu-btn', 'rfp-menu', 'source-dialog', 'ai-banner', 'reuse-btn',
];
const PASTE = 'Section 1. 1.1 Do you encrypt customer data at rest? 1.2 Describe your disaster recovery architecture. 2.1 Provide your pricing model.';

module.exports = (test) => {
  test('load.boot', async (t) => {
    const app = await t.app({ key: false });
    await app.goto();
    t.match('page title names the product', await app.page.title(), /countersign/i);
    const errs = app.consoleErrors();
    t.check('zero console errors', errs.length === 0, errs.length ? JSON.stringify(errs.slice(0, 3)) : 'no console.error output');
    const warns = app.consoleMsgs.filter((m) => m.type === 'warning');
    t.check('zero console warnings', warns.length === 0, warns.length ? JSON.stringify(warns.slice(0, 3)) : 'none');
    const issues = await app.pageIssues();
    t.check('zero page errors (uncaught exceptions and unhandled promise rejections)', issues.length === 0, issues.length ? issues[0].slice(0, 300) : 'none');
    const missing = await app.page.evaluate((ids) => ids.filter((id) => !document.getElementById(id)), REQUIRED_IDS);
    t.check('all DOM hooks the harness drives exist', missing.length === 0, missing.length ? 'missing ids: ' + missing.join(',') : `${REQUIRED_IDS.length} ids present`);
    t.match('version label is rendered', await app.page.textContent('#ver'), /^\d+\.\d+\.\d+$/);
    t.match('the place work is saved is named (this browser)', await app.page.textContent('#store-label'), /this browser/i);
    t.eq('the knowledge base is the first page', await app.page.$$eval('.page.visible', (e) => e.map((x) => x.id)), ['page-bucket']);
    t.check('with nothing in it there is one clear thing to do', await app.page.isVisible('#dropzone') && !(await app.page.isVisible('#sources-panel')) && !(await app.page.isVisible('#to-workspace')));
    t.eq('no message greets a first visit', (await app.toasts()).map((x) => x.text), []);
    const hosts = [...new Set(app.requests.map((r) => new URL(r.url).host))].sort();
    t.info('hosts contacted during load', hosts.join(', '));
    const bad = hosts.filter((x) => !/^(127\.0\.0\.1:\d+|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|cdn\.sheetjs\.com)$/.test(x));
    t.check('load contacts only the origin and the library CDNs (no font or analytics host)', bad.length === 0, bad.length ? 'unexpected: ' + bad.join(',') : 'allowlist respected');
    await app.page.waitForFunction(() => document.fonts.size >= 2, null, { timeout: 8000 });
    t.eq('both typefaces are loaded from pinned files', await app.page.evaluate(() => [...document.fonts].map((f) => f.family.replace(/"/g, '') + ' ' + f.status)), ['Inter loaded', 'JetBrains Mono loaded']);
  });

  /* The first thing a self-hosted copy used to do was fail with "Failed to fetch": it started
     on the provider that only works inside Claude and showed it as ready. */
  test('load.first-run-without-a-key', async (t) => {
    const app = await t.app({ key: false });
    await app.goto();
    t.eq('outside Claude the keyless provider is not offered', await app.page.$$eval('input[name="provider"]', (o) => o.map((x) => x.value)), ['claude-key', 'gemini', 'openai', 'proxy', 'engine']);
    t.eq('the status says what is missing', [await app.page.textContent('#prov-label'), await app.page.textContent('#prov-sub')], ['Claude API', 'Needs an API key']);
    await app.goPage('workspace');
    t.match('Responses says so too', await app.page.textContent('#ai-banner'), /Add your Anthropic API key to draft answers/);
    await app.page.fill('#rfp-paste', PASTE);
    await app.page.click('#extract-btn');
    await app.page.waitForFunction(() => document.getElementById('settings-dialog').open);
    t.eq('asking for questions opens Settings with the cursor in the key field', await app.page.evaluate(() => document.activeElement.id), 'set-key');
    t.match('and says why', await app.page.textContent('#setup-note'), /Add your Anthropic API key/);
    t.eq('nothing was sent', app.calls.anthropic.length, 0);
    t.eq('the pasted text is still there', await app.page.inputValue('#rfp-paste'), PASTE);
    await app.page.fill('#set-key', 'sk-first-key');
    await app.closeSettings();
    t.eq('with a key the status is Ready and the notice is gone', [await app.page.textContent('#prov-sub'), await app.page.isVisible('#ai-banner')], ['Ready', false]);
    await app.extract();
    await app.waitLedger(3);
    t.pass('and the same click now extracts the questions');
    // drafting without a key: one clear sentence, no failed questions
    await app.page.evaluate(() => { S.settings.key = ''; syncProvider(); });
    const before = app.calls.anthropic.length;
    await app.page.click('#generate-all');
    await app.page.waitForFunction(() => document.getElementById('settings-dialog').open);
    await app.closeSettings();
    t.eq('"Draft remaining" without a key marks nothing as failed', (await app.ledger()).map((r) => r.status), ['draft', 'draft', 'draft']);
    t.eq('and sends nothing', app.calls.anthropic.length, before);
  });

  test('load.inside-claude', async (t) => {
    const app = await t.app({ inClaude: true });
    await app.goto();
    t.eq('inside Claude the keyless provider is offered and chosen', [await app.page.textContent('#prov-label'), await app.page.textContent('#prov-sub')], ['Claude', 'Ready']);
    await app.openSettings();
    t.eq('every provider is there', await app.page.$$eval('input[name="provider"]', (o) => o.map((x) => x.value)), ['claude', 'claude-key', 'gemini', 'openai', 'proxy', 'engine']);
    t.check('it asks for no key', !(await app.page.isVisible('#key-row')));
  });

  test('load.navigation-and-theme', async (t) => {
    const app = await t.app();
    await app.goto();
    const vis = () => app.page.$$eval('.page.visible', (e) => e.map((x) => x.id.replace('page-', '')));
    await app.goPage('workspace');
    t.eq('Responses shows only its page', await vis(), ['workspace']);
    await app.goPage('export');
    t.eq('Export shows only its page', await vis(), ['export']);
    await app.page.click('#page-export button[data-page="workspace"]');
    t.eq('the "Load an RFP" link on the export page returns to Responses', await vis(), ['workspace']);
    await app.goPage('bucket');
    t.eq('Knowledge base returns to the first page', await vis(), ['bucket']);
    const themeNow = () => app.page.evaluate(() => document.documentElement.dataset.theme);
    const before = await themeNow();
    await app.page.click('#theme-toggle');
    const after = await themeNow();
    t.check('theme toggle flips data-theme', before !== after && /^(dark|light)$/.test(after), `${before} -> ${after}`);
    await app.page.waitForTimeout(200);
    await app.page.reload({ waitUntil: 'commit' });
    t.eq('the chosen theme is set before the page is drawn', await app.page.waitForFunction(() => document.documentElement && document.documentElement.dataset.theme).then((h) => h.jsonValue()), after);
    await app.booted();
    t.eq('and is still set once the page is up', await themeNow(), after);
  });

  test('load.dark-colour-scheme-preference', async (t) => {
    const app = await t.app({ context: { colorScheme: 'dark' } });
    await app.goto();
    t.eq('prefers-color-scheme: dark starts in dark mode', await app.page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    t.match('the toggle offers light mode', await app.page.textContent('#theme-toggle'), /light/i);
    const bg = await app.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    t.check('body background is actually dark', (bg.match(/\d+/g) || [255]).slice(0, 3).every((n) => +n < 80), bg);
  });

  test('load.settings', async (t) => {
    const app = await t.app({ key: false });
    await app.goto();
    await app.openSettings();
    const shows = async () => ({ key: await app.page.isVisible('#key-row'), base: await app.page.isVisible('#base-row'), model: await app.page.isVisible('#model-row') });
    const want = { 'claude-key': [true, false, true], gemini: [true, false, true], openai: [true, true, true], proxy: [true, true, true], engine: [true, true, false] };
    for (const [p, [key, base, model]] of Object.entries(want)) {
      await app.page.check(`input[name="provider"][value="${p}"]`);
      t.eq(`fields for ${p}`, await shows(), { key, base, model });
    }
    // each provider keeps its own key in memory
    await app.page.check('input[name="provider"][value="gemini"]');
    await app.page.fill('#set-key', 'g-1');
    await app.page.check('input[name="provider"][value="openai"]');
    t.eq('switching provider does not carry the key over', await app.page.inputValue('#set-key'), '');
    await app.page.check('input[name="provider"][value="gemini"]');
    t.eq('switching back finds it again', await app.page.inputValue('#set-key'), 'g-1');
    // the connection test uses the provider's real request
    await app.page.click('#ai-test');
    await app.page.waitForSelector('#ai-status.ok');
    t.match('"Test connection" reports a working key', await app.page.textContent('#ai-status'), /Working\. It answered in \d+\.\d s/);
    app.mock.gemini = () => ({ status: 400, json: { error: { message: 'API key not valid. Please pass a valid API key.' } } });
    await app.page.click('#ai-test');
    await app.page.waitForSelector('#ai-status.bad');
    t.match('and shows the provider\'s own words when it does not', await app.page.textContent('#ai-status'), /API key not valid/);
    await app.page.keyboard.press('Escape');
    t.check('Escape closes the sheet', !(await app.settingsOpen()));
    await app.openSettings();
    await app.page.mouse.click(40, 400);
    t.check('so does a click beside it', !(await app.settingsOpen()));
  });
};
