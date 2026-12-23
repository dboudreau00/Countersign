'use strict';
/* What is saved: reloads, work from version 1.0, several RFPs, other tabs, the workspace file
   and the file next to the page. */
const { DOCS, Q_COVERED, Q_ARCH, Q_GAP, q, doc, randKey } = require('../lib/common');
const { defaultAnswerText } = require('../lib/mocks');
const { file } = require('../lib/util');

module.exports = (test) => {
  const names = async (app) => (await app.docRows()).map((d) => d.name);
  const menuItem = async (app, sel) => { await app.page.click('#rfp-menu-btn'); await app.page.click('#rfp-menu ' + sel); };
  const rfpList = async (app) => { await app.page.click('#rfp-menu-btn'); const r = await app.page.$$eval('#rfp-menu [data-rfp]', (e) => e.map((x) => [x.querySelector('.grow').textContent, x.querySelector('.meta').textContent, x.getAttribute('aria-checked')])); await app.page.keyboard.press('Escape'); return r; };

  test('persist.reload-restores-everything', async (t) => {
    const KEY = randKey('k-'), app = await t.app({ key: false });
    await app.goto();
    await app.seed({ docs: DOCS(), questions: [Q_COVERED(), Q_ARCH(), Q_GAP()] });
    await app.goPage('workspace');
    await app.configure({ key: KEY, model: 'claude-persist-e2e', lengths: { technical: 350 } });
    app.answerText = (a) => defaultAnswerText(a.ref) + ' We are ISO 27001 certified.';
    await app.generateAll();
    await app.approve(0);
    await app.editAnswer(1, 'Edited by a person before the reload.');
    await app.page.click('#theme-toggle');
    await app.saved();
    const before = await app.ledger(), docsBefore = await app.docRows();
    const extra = () => app.page.evaluate(() => [document.documentElement.dataset.theme, S.questions.map((x) => [x.unsupported, x.quotes, x.missing])]);
    const extraBefore = await extra();
    await app.reload();
    const after = await app.ledger();
    t.eq('sources are restored, with their word counts and dates', await app.docRows(), docsBefore);
    t.eq('questions, answers, statuses, coverage and citations are restored', after, before);
    t.eq('so are the theme, the quotes and the claims to check', await extra(), extraBefore);
    t.check('nothing is announced: the work is simply there', !(await app.toasts()).length, JSON.stringify(await app.toasts()));
    await app.openSettings();
    t.eq('settings: provider, model, length', [await app.provider(), await app.page.inputValue('#set-model'), await app.page.inputValue('#len-technical')], ['claude-key', 'claude-persist-e2e', '350']);
    t.eq('settings: the key is NOT restored', await app.page.inputValue('#set-key'), '');
    await app.closeSettings();
    await app.goPage('workspace');
    await (await app.openRow(2)).locator('[data-gen]').click();
    t.eq('drafting after a reload asks for the key again', await app.page.evaluate(() => [document.getElementById('settings-dialog').open, document.activeElement.id]), [true, 'set-key']);
    await app.page.fill('#set-key', KEY);
    await app.closeSettings();
    await app.generateRow(2);
    t.eq('and then uses the saved model', app.calls.anthropic[app.calls.anthropic.length - 1].json.model, 'claude-persist-e2e');
  });

  /* 1.0 kept everything in localStorage, which holds about 5 MB: a larger knowledge base was
     silently gone after a reload. */
  test('persist.large-knowledge-base-survives', async (t) => {
    const app = await t.app();
    await app.goto();
    const body = (i) => (`Policy ${i}. ` + 'Customer data is encrypted, reviewed and backed up under this policy. '.repeat(1500)).slice(0, 100000);
    await app.seed({ docs: Array.from({ length: 80 }, (_, i) => doc(`policy-${i}.txt`, body(i))), questions: [q('Q1', 'Do you encrypt customer data?')] });
    t.check('no storage warning for 8 MB of text', !(await app.toastSeen(/couldn.t save/i)));
    await app.reload();
    t.eq('all 80 sources are there after a reload', [(await names(app)).length, await app.page.evaluate(() => S.docs.reduce((a, d) => a + d.text.length, 0))], [80, 8000000]);
    await app.page.evaluate(() => ensureIndexed());
    t.eq('and searchable', await app.page.evaluate(() => KB.size), 80);
  });

  test('persist.keeps-an-incomplete-old-copy', async (t) => {
    const app = await t.app({ initScript: { fn: (d) => {
      if (sessionStorage.getItem('seeded') || location.pathname !== '/index.html') return;
      sessionStorage.setItem('seeded', '1');
      for (const [k, v] of Object.entries(d)) localStorage.setItem(k, JSON.stringify(v));
    }, arg: { 'cs-docs-meta': { gen: 4, shards: 2, count: 2, at: 1 }, 'cs-docs-g4-0': [DOCS()[0]], 'cs-questions': [Q_COVERED()] } } });
    await app.goto();
    await app.saved();
    t.eq('what can be read of the work from 1.0 is moved', [await names(app), (await app.ledger()).length], [[DOCS()[0].name], 1]);
    t.eq('a part is missing, so the old copy stays', Object.keys(await app.storageDump()).filter((k) => k.startsWith('local:cs-')).sort(), ['local:cs-docs-g4-0', 'local:cs-docs-meta', 'local:cs-questions']);
  });

  test('persist.moves-work-from-1.0', async (t) => {
    const app = await t.app({ initScript: { fn: (d) => {
      if (sessionStorage.getItem('seeded') || location.pathname !== '/index.html') return;
      sessionStorage.setItem('seeded', '1');
      for (const [k, v] of Object.entries(d)) localStorage.setItem(k, JSON.stringify(v));
    }, arg: {
      'cs-docs-meta': { gen: 4, shards: 2, count: 2, at: 1 }, 'cs-docs-g4-0': [DOCS()[0]], 'cs-docs-g4-1': [DOCS()[1]],
      'cs-questions': [{ ...Q_COVERED(), answer: 'Kept from 1.0.', status: 'approved', sources: ['kb-security.txt'], coverage: 0.8 }, { ...Q_ARCH(), status: 'working' }],
      'cs-meta': { rfpName: 'Halvorsen_RFP.pdf', rfpAt: '2026-11-01T10:00:00.000Z', title: 'Response to Halvorsen Freight', company: 'Ferrowyn' },
      'cs-settings': { provider: 'gemini', key: '', base: '', model: 'gemini-kept', tone: 'warm, consultative and client-focused', lengths: { compliance: 140, technical: 250, narrative: 220, commercial: 150 } },
      'cs-theme': 'dark',
    } } });
    await app.goto();
    t.eq('sources', (await names(app)).sort(), ['kb-architecture.md', 'kb-security.txt']);
    const rows = await app.ledger();
    t.eq('questions, answers and approvals; a draft cut off by the update is not stuck', rows.map((r) => [r.ref, r.answer, r.stamp]), [['A1', 'Kept from 1.0.', 'Approved'], ['B1', '', 'To draft']]);
    t.eq('the RFP carries its title', await app.page.textContent('#ws-name'), 'Response to Halvorsen Freight');
    await app.openSettings();
    t.eq('settings', [await app.provider(), await app.page.inputValue('#set-model'), await app.page.inputValue('#len-compliance'), await app.page.inputValue('#tone-select')], ['gemini', 'gemini-kept', '140', 'warm, consultative and client-focused']);
    t.eq('theme', await app.page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    await app.closeSettings();
    await app.saved();
    const dump = await app.storageDump();
    t.eq('the old copy is gone once the new one is complete', Object.keys(dump).filter((k) => k.startsWith('local:')), ['local:cs-theme']);
    await app.reload();
    t.eq('and a reload reads the new one', [(await names(app)).length, (await app.ledger())[0].answer], [2, 'Kept from 1.0.']);
  });

  test('persist.typing-is-saved-without-leaving-the-box', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: [], questions: [q('T1', 'Type here', { answer: 'Start.', status: 'generated' })] });
    await app.goPage('workspace');
    await app.openRow(0);
    await app.page.focus('#answer-box');
    await app.page.keyboard.press('Control+End');
    await app.page.keyboard.type(' First sentence.');
    await app.page.waitForFunction(() => S.questions[0].answer === 'Start. First sentence.');
    await app.saved();
    t.eq('a pause in typing is enough', [(await app.storedQuestions())[0].answer, await app.page.evaluate(() => document.activeElement.id)], ['Start. First sentence.', 'answer-box']);
    await app.page.keyboard.type(' Second.');
    await app.reload();
    t.eq('closing the page straight after typing keeps it too', (await app.ledger())[0].answer, 'Start. First sentence. Second.');
  });

  /* ---------------- several RFPs ---------------- */
  test('persist.several-rfps', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    await app.rfpFile(t.F.rfpXlsxTitle);
    await app.page.click('#map-import');
    await app.waitLedger(4);
    await app.uploadKb([t.F.kbTxt]);
    await app.waitDocs(1);
    await app.goPage('export');
    await app.page.fill('#exp-company', 'Ferrowyn');
    await app.goPage('workspace');
    await app.editAnswer(0, 'First RFP answer.');
    await app.approve(0);
    await menuItem(app, '[data-act="new"]');
    await app.page.waitForFunction(() => !S.questions.length);
    t.check('a new RFP starts at its intake, and the knowledge base stays', await app.page.isVisible('#intake') && (await names(app)).length === 1);
    await app.addQuestion('Second RFP question?');
    await menuItem(app, '[data-act="rename"]');
    t.match('it is given a name', await app.dialog(true, { name: 'Response to Brindle Rail' }), /Rename this RFP/);
    t.eq('the name shows in the sidebar, on the page and in the export', [await app.page.textContent('#ws-name'), await app.page.textContent('#rfp-title'), await app.page.inputValue('#exp-title')], ['Response to Brindle Rail', 'Response to Brindle Rail', 'Response to Brindle Rail']);
    t.eq('the company name carries over', await app.page.inputValue('#exp-company'), 'Ferrowyn');
    await app.saved();
    t.eq('the menu lists both with their progress', await rfpList(app), [['Response to Brindle Rail', '0/1', 'true'], ['acme-questionnaire', '1/4', 'false']]);
    await menuItem(app, '[aria-checked="false"]');
    await app.waitLedger(4);
    t.eq('switching brings back the other one, answers and approval included', [(await app.ledger())[0].answer, (await app.ledger())[0].status], ['First RFP answer.', 'approved']);
    await app.reload();
    t.eq('a reload opens the one that was open', await app.page.textContent('#ws-name'), 'acme-questionnaire');
    await app.goPage('export');
    await app.exportOptions({ fmt: 'roundtrip' });
    t.match('whose file can still be filled in', (await app.downloadExport()).name, /acme-questionnaire_completed\.xlsx/);
    // delete, with a question
    await menuItem(app, '[data-act="delete"]');
    t.match('deleting asks, and says what goes and what stays', await app.dialog(false), /Delete acme-questionnaire\?.*4 questions and 1 answer.*knowledge base stays/);
    t.eq('Cancel keeps it', await app.questionCount(), 4);
    await menuItem(app, '[data-act="delete"]');
    await app.dialog(true);
    await app.waitToast(/rfp deleted/i);
    t.eq('the other RFP opens', [await app.page.textContent('#ws-name'), await app.questionCount()], ['Response to Brindle Rail', 1]);
    await app.saved();
    const keys = Object.keys(await app.storageDump()).filter((k) => /^cs-rfp-/.test(k)), id = await app.page.evaluate(() => rfpId);
    t.eq('nothing of the deleted one is left in storage, its workbook included', keys.filter((k) => !k.includes(id)), []);
    await menuItem(app, '[data-act="delete"]');
    await app.dialog(true);
    await app.page.waitForFunction(() => !S.questions.length);
    t.eq('deleting the last one leaves an empty one', await app.page.textContent('#ws-name'), 'Untitled RFP');
  });

  test('persist.rfp-menu-keyboard', async (t) => {
    const app = await t.app();
    await app.goto();
    const focused = () => app.page.evaluate(() => document.activeElement.textContent.trim());
    await app.page.focus('#rfp-menu-btn');
    await app.page.keyboard.press('Enter');
    t.match('Enter opens the menu at the current RFP', await focused(), /^Untitled RFP/);
    await app.page.keyboard.press('ArrowDown');
    t.eq('arrows move', await focused(), 'New RFP');
    await app.page.keyboard.press('End');
    t.eq('End goes to the last item', await focused(), 'Delete this RFP');
    await app.page.keyboard.press('ArrowDown');
    t.match('and it wraps', await focused(), /^Untitled RFP/);
    await app.page.keyboard.press('Escape');
    t.eq('Escape closes it and gives the focus back', [await app.page.isVisible('#rfp-menu'), await app.page.evaluate(() => document.activeElement.id)], [false, 'rfp-menu-btn']);
  });

  /* ---------------- other tabs ---------------- */
  const second = async (app, n) => {
    const b = await app.ctx.newPage();
    await b.goto(app.h.origin + '/index.html', { waitUntil: 'load' });
    await b.waitForFunction((n) => document.documentElement.dataset.ready === '1' && S.questions.length === n, n);
    await b.evaluate(() => { S.settings.key = 'sk-e2e-default'; syncProvider(); });
    await b.click('#nav-workspace');
    return b;
  };
  test('persist.two-tabs-merge', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: [doc('alpha.txt', 'Alpha policy text about encryption at rest.')], questions: [q('Q1', 'Do you encrypt customer data at rest?')] });
    const b = await second(app, 1);
    const refs = (p) => p.evaluate(() => S.questions.map((x) => x.ref)), docNames = (p) => p.evaluate(() => S.docs.map((d) => d.name).sort());
    const counted = (p, nq, nd) => p.waitForFunction(([a, c]) => S.questions.length === a && document.querySelectorAll('#doc-list tbody tr').length === c, [nq, nd], { timeout: 8000 }).then(() => true, () => false);

    // tab A adds a question and a document; tab B shows both without a reload
    await app.goPage('workspace');
    await app.addQuestion('Do you support SAML single sign-on?');
    await app.uploadKb([file('beta.txt', 'text/plain', 'Beta policy text about single sign-on.')]);
    await app.waitDocs(2);
    t.check('the other tab shows the new question and document without a reload', await counted(b, 2, 2), JSON.stringify([await refs(b), await docNames(b)]));
    t.check('and says why its view changed', await b.waitForFunction(() => window.__toasts.some((x) => /another tab/i.test(x.text)), null, { timeout: 5000 }).then(() => true, () => false));

    // tab B writes an answer; tab A shows it, and A's own next save keeps it
    await app.editAnswer(0, 'Answer written in the second tab.', b);
    const shown = await app.page.waitForFunction(() => S.questions[0].status === 'generated', null, { timeout: 8000 }).then(() => true, () => false);
    t.check('the first tab shows the answer written in the second', shown && (await app.ledger())[0].answer === 'Answer written in the second tab.');
    await app.editAnswer(1, 'Answer written in the first tab.');
    await app.saved();
    t.eq('storage keeps both tabs\' answers', (await app.storedQuestions()).map((x) => x.answer), ['Answer written in the second tab.', 'Answer written in the first tab.']);

    // changes the first tab was never told about: its next save merges them instead of overwriting them
    await b.evaluate(async () => {
      const key = rfpKey(), list = JSON.parse(await backend.get(key));
      list.push({ id: 'q-sideways', ref: 'Q9', text: 'Describe your backup schedule.', type: 'technical', answer: '', status: 'draft', sources: [], coverage: null });
      await backend.set(key, JSON.stringify(list));
      const head = JSON.parse(await backend.get('cs-kb'));
      await backend.set('cs-doc-dsideways', JSON.stringify({ id: 'dsideways', name: 'gamma.txt', type: 'txt', size: 32, chars: 32, text: 'Gamma policy text about backups.' }));
      await backend.set('cs-kb', JSON.stringify({ rev: 'other', ids: [...head.ids, 'dsideways'] }));
    });
    t.eq('the first tab has not seen them yet', [(await refs(app.page)).length, (await docNames(app.page)).length], [2, 2]);
    await (await app.openRow(1)).locator('[data-delq]').click();
    await app.goPage('bucket');
    await app.removeButton('alpha.txt').click();
    await app.page.waitForTimeout(400);
    await app.saved();
    t.eq('the stored list has the unseen question and not the deleted one', (await app.storedQuestions()).map((x) => x.ref), ['Q1', 'Q9']);
    t.eq('the first tab now shows the merge', [await refs(app.page), await docNames(app.page)], [['Q1', 'Q9'], ['beta.txt', 'gamma.txt']]);
    t.check('the second tab follows', await counted(b, 2, 2) && (await refs(b)).join() === 'Q1,Q9', JSON.stringify([await refs(b), await docNames(b)]));
    await b.reload({ waitUntil: 'load' });
    await counted(b, 2, 2);
    t.eq('after a reload of the second tab', [await refs(b), await docNames(b), await b.evaluate(() => S.questions[0].answer)], [['Q1', 'Q9'], ['beta.txt', 'gamma.txt'], 'Answer written in the second tab.']);
  });

  test('persist.two-tabs-during-a-run', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: DOCS(), questions: [1, 2, 3, 4, 5].map((i) => q('G' + i, `Describe your onboarding process, part ${i}.`)) });
    await app.goPage('workspace');
    const b = await second(app, 5), base = app.mock.anthropic;
    app.mock.anthropic = async (req, a) => ({ ...(await base(req, a)), delay: 1000 });
    // three are under way at a time; meanwhile the second tab changes the type of the fifth
    await app.page.click('#generate-all');
    await app.page.waitForTimeout(250);
    await (await app.openRow(4, b)).locator('select[data-type]').selectOption('commercial');
    await app.settled(20000);
    const stored = await app.storedQuestions();
    t.eq('every answer the first tab drafted is stored', stored.map((x) => x.answer), [1, 2, 3, 4, 5].map((i) => defaultAnswerText('G' + i)));
    t.eq('the second tab\'s change is kept', stored[4].type, 'commercial');
    t.check('and was used: G5 was asked as a commercial question', app.calls.anthropic.some((c) => /COMMERCIAL question/.test(c.text) && /RFP QUESTION \(G5\)/.test(c.text)));
    const followed = await b.waitForFunction(() => S.questions.every((x) => x.status === 'generated' && x.answer), null, { timeout: 8000 }).then(() => true, () => false);
    t.check('the second tab shows all five answers', followed);
  });

  test('persist.rfp-deleted-in-another-tab', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: [], questions: [q('Q1', 'The first RFP')] });
    await menuItem(app, '[data-act="new"]');
    await app.page.waitForFunction(() => !S.questions.length);
    await app.addQuestion('The second RFP');
    await app.saved();
    const b = await second(app, 1);
    await menuItem(app, '[data-act="delete"]');
    await app.dialog(true);
    const moved = await b.waitForFunction(() => S.questions[0] && S.questions[0].text === 'The first RFP', null, { timeout: 8000 }).then(() => true, () => false);
    t.check('the other tab moves to an RFP that still exists, and says why', moved && await b.evaluate(() => window.__toasts.some((x) => /deleted in another tab/i.test(x.text))));
    await app.page.waitForTimeout(300);
    t.eq('and does not bring the deleted one back', (await rfpList(app)).length, 1);
  });

  /* ---------------- the workspace file ---------------- */
  test('persist.workspace-export-import', async (t) => {
    const KEY = randKey('k-'), A = await t.app({ name: 'A', key: false });
    await A.goto();
    await A.seed({ docs: DOCS(), questions: [Q_COVERED(), Q_ARCH(), Q_GAP()] });
    await A.goPage('workspace');
    await A.configure({ key: KEY, lengths: { commercial: 250 } });
    await A.generateAll();
    await A.approve(1);
    const ex = await A.exportWorkspace(), w = ex.json;
    t.eq('downloaded as countersign-data.json', ex.name, 'countersign-data.json');
    t.check('app marker and version fields', w.app === 'countersign' && Number.isFinite(w.version) && typeof w.appVersion === 'string', `version=${w.version} appVersion=${w.appVersion}`);
    t.eq('sources with their text', w.docs.map((d) => [d.name, d.text.length > 20]), [['kb-security.txt', true], ['kb-architecture.md', true]]);
    t.eq('questions with answers and statuses', w.questions.map((x) => [x.ref, x.status, x.answer.length > 0]), [['A1', 'generated', true], ['B1', 'approved', true], ['C1', 'generated', true]]);
    t.eq('length targets, and no key', [w.settings.lengths.commercial, w.settings.key, ex.buffer.toString('utf8').includes(KEY)], [250, '', false]);

    const B = await t.app({ name: 'B' });
    await B.goto();
    await B.importWorkspace(w);
    await B.waitLedger(3);
    await B.waitDocs(2);
    t.eq('a fresh browser takes it as it is', (await B.ledger()).map((r) => [r.ref, r.answer, r.stamp, r.covPct, r.src]), (await A.ledger()).map((r) => [r.ref, r.answer, r.stamp, r.covPct, r.src]));
    t.eq('the message counts what came in', (await B.waitToast(/^loaded/i)).text, 'Loaded 2 sources and 3 questions from countersign-data.json');
    await B.openSettings();
    t.eq('length targets are applied, the provider is not touched', [await B.page.inputValue('#len-commercial'), await B.provider()], ['250', 'claude-key']);
    await B.closeSettings();
    await B.saved();
    await B.reload();
    t.eq('all of it survives a reload', [(await names(B)).length, (await B.ledger()).length, (await rfpList(B)).length], [2, 3, 1]);

    // another file: its RFP opens beside this one, its sources join the others
    await B.importWorkspace(B.workspaceJson({ rfp: 'rother1', docs: [doc('only.txt', 'just one document'), doc('kb-security.txt', 'A newer copy of the policy.')], questions: [q('Z1', 'The single question of another RFP.')], meta: { title: 'Brindle Rail' } }));
    await B.waitLedger(1);
    await B.waitDocs(3);
    t.eq('nobody is asked, and nothing is lost', (await rfpList(B)).map((r) => r[0]).sort(), ['Brindle Rail', 'Untitled RFP']);
    t.eq('a source of the same name is replaced by the newer copy', await B.page.evaluate(() => S.docs.filter((d) => d.name === 'kb-security.txt').map((d) => d.text)), ['A newer copy of the policy.']);
    // the same RFP again: this one is asked about
    await B.goPage('workspace');
    await B.editAnswer(0, 'Written here.');
    await B.approve(0);
    await B.saved();
    const again = B.workspaceJson({ rfp: 'rother1', docs: [], questions: [q('Z1', 'The single question of another RFP.', { answer: 'Written there.', status: 'generated' })], meta: { title: 'Brindle Rail' } });
    await B.importWorkspace(again);
    t.match('a file with an RFP that is already here asks first, comparing the two', await B.dialog(false), /Replace Brindle Rail\?.*1 question, 1 approved.*file has 1 question, 0 approved/s);
    t.eq('Keep mine keeps it', (await B.ledger())[0].answer, 'Written here.');
    await B.importWorkspace(again);
    await B.dialog(true);
    await B.page.waitForFunction(() => S.questions[0].answer === 'Written there.');
    t.eq('Replace replaces that RFP only', (await rfpList(B)).length, 2);
  });

  test('persist.import-rejects-bad-files', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: DOCS(), questions: [Q_COVERED()] });
    const still = async () => [(await app.docRows()).length, (await app.ledger()).length];
    for (const [what, raw] of [['malformed JSON', '{this is not json'], ['a JSON file from another program', JSON.stringify({ app: 'somebody-else', docs: [] })], ['a file whose sources are not a list', JSON.stringify({ app: 'countersign', docs: 'nope' })]]) {
      await app.clearToasts();
      await app.importWorkspace(null, { raw });
      const hit = await app.waitToast(/could not be loaded: it is not a/i);
      t.check(`${what} is refused with an explanation and changes nothing`, hit.err && JSON.stringify(await still()) === '[2,1]', hit.text);
    }
  });

  test('persist.import-normalises-sloppy-records', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.importWorkspace({
      app: 'countersign', version: 2,
      docs: [{ name: 'noid.txt', text: 'document with no id and no type' }, { name: 'skipme', text: 12345 }, { name: 'empty.txt', text: '   ' }, null],
      questions: [
        { text: 'A question with nothing else at all' },
        { id: 'w1', ref: 'W1', text: 'Was being drafted when exported', status: 'working', answer: '' },
        { id: 'n1', ref: 'N1', text: 'Numeric junk everywhere', coverage: 'lots', sources: 'not-an-array', type: 'nonsense', answer: 42, quotes: 'x', unsupported: {}, missing: 7, group: 9, srcRow: 'x', srcSheet: 'y' },
      ],
      books: [{ fp: 5 }, null, 'x'], meta: 'nope',
    });
    await app.waitLedger(3);
    const rows = await app.ledger();
    t.check('records without id or ref are shown with defaults', rows[0].ref.length > 0 && rows[0].text === 'A question with nothing else at all', JSON.stringify(rows[0]));
    t.eq('a row exported while being drafted is not stuck', rows[1].stamp, 'To draft');
    t.check('junk is coerced safely', rows[2].covPct === null && rows[2].answer === '' && /^(Compliance|Technical|Commercial|Narrative)/.test(rows[2].type), JSON.stringify(rows[2]));
    t.eq('non-object, text-less and empty documents are dropped', await names(app), ['noid.txt']);
    await app.goPage('workspace');
    await app.page.click('#run-gaps');
    await app.goPage('export');
    t.check('the coverage check and the export still work', (await app.pageIssues()).length === 0, (await app.pageIssues())[0]);
  });

  test('persist.file-next-to-the-page', async (t) => {
    const ws = (name, more) => ({ app: 'countersign', version: 3, rfp: 'rsite1', docs: [doc(name, 'Site document about encryption and backups.')], questions: [q('D1', 'Do you encrypt backups?')], settings: { provider: 'proxy', base: '/team/proxy', model: 'site-model', lengths: { compliance: 50, technical: 250, narrative: 220, commercial: 150 } }, ...more });
    const app = await t.app({ key: false });
    app.directoryFile = () => ({ body: ws('from-site.txt'), contentType: 'text/plain' });   // wrong content type on purpose
    await app.goto();
    await app.waitLedger(1);
    t.eq('a first visit loads countersign-data.json from beside the page (even served as text/plain)', [await names(app), (await app.ledger())[0].ref], [['from-site.txt'], 'D1']);
    t.eq('and is set up the way the site is, so nobody has to choose', await app.page.evaluate(() => [S.settings.provider, S.settings.base, S.settings.model, S.settings.lengths.compliance]), ['proxy', '/team/proxy', 'site-model', 50]);
    await app.saved();
    app.directoryFile = () => ({ body: ws('newer.txt') });
    const before = app.directoryFetches;
    await app.reload();
    t.eq('later visits keep the local work and do not fetch the file', [await names(app), app.directoryFetches], [['from-site.txt'], before]);
    await app.openSettings();
    await app.page.click('#ws-fetch');
    t.match('Load from site asks before replacing an RFP that is here', await app.dialog(true), /Replace /);
    await app.waitDocs(2);
    t.eq('its sources join the others', (await names(app)).sort(), ['from-site.txt', 'newer.txt']);

    const app2 = await t.app();
    await app2.goto();
    t.check('without a file a first visit is just empty, with no error', !(await app2.toasts()).length);
    await app2.openSettings();
    await app2.page.click('#ws-fetch');
    const hit = await app2.waitToast(/no workspace file next to this page/i);
    t.check('and Load from site says there is none', hit.err, hit.text);
    t.check('the message can be read while Settings is open', await app2.page.evaluate(() => document.getElementById('settings-dialog').contains(document.getElementById('toast'))));
  });

  /* ---------------- where it is saved ---------------- */
  test('persist.claude-storage', async (t) => {
    // inside Claude the page has window.storage; this stand-in keeps its data in sessionStorage
    const app = await t.app({ inClaude: true, initScript: { fn: () => {
      const P = '__cloud:';
      window.storage = {
        get: async (k) => { const v = sessionStorage.getItem(P + k); return v === null ? null : { key: k, value: v }; },
        set: async (k, v) => { sessionStorage.setItem(P + k, v); return { key: k, value: v }; },
        delete: async (k) => { sessionStorage.removeItem(P + k); return { key: k, deleted: true }; },
      };
    } } });
    await app.goto();
    t.eq('Settings names it', await app.page.textContent('#store-label'), 'Saved in your Claude storage');
    await app.seed({ docs: DOCS(), questions: [Q_COVERED()] });
    const cloud = await app.page.evaluate(() => Object.entries(sessionStorage).filter(([k]) => k.startsWith('__cloud:')).map(([k, v]) => [k.slice(8), v]));
    const all = cloud.map((x) => x[1]).join('\n');
    t.check('sources and questions are written there', all.includes('KBTXT-SENTINEL') && all.includes('"ref":"A1"'), cloud.map((x) => x[0]).join(','));
    t.eq('and nowhere else', Object.keys(await app.storageDump()), []);
    await app.reload();
    t.eq('a reload restores them', [(await app.docRows()).length, (await app.ledger()).length], [2, 1]);
  });

  for (const [what, fn, label] of [
    ['no-indexeddb', () => { Object.defineProperty(window, 'indexedDB', { value: { open() { throw new Error('blocked'); } } }); }, 'Saved in this browser'],
    ['no-storage-at-all', () => { Object.defineProperty(window, 'indexedDB', { value: { open() { throw new Error('blocked'); } } }); Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }); }, 'Saved in this tab only'],
  ]) {
    test('persist.' + what, async (t) => {
      const app = await t.app({ initScript: { fn } });
      await app.goto();
      await app.importWorkspace(app.workspaceJson({ docs: DOCS(), questions: [Q_COVERED()] }));
      await app.waitDocs(2);
      await app.waitLedger(1);
      await app.saved();
      t.eq('Settings says where work goes', await app.page.textContent('#store-label'), label);
      if (what === 'no-storage-at-all') {
        t.eq('the sidebar warns that nothing is saved', await app.page.textContent('#prov-sub'), 'Not saving: storage is blocked');
        await app.goPage('workspace');
        await app.generateAll();
        t.eq('the page still works', (await app.ledger())[0].status, 'generated');
      } else {
        await app.reload();
        t.eq('localStorage takes over and survives a reload', [(await app.docRows()).length, (await app.ledger()).length], [2, 1]);
      }
    });
  }

  /* A read that fails is not an empty store: starting afresh would write over real work. */
  test('persist.unreadable-storage-is-not-overwritten', async (t) => {
    const app = await t.app({ initScript: { fn: () => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (k) { if (sessionStorage.getItem('broken')) throw new Error('no answer'); return get.call(this, k); };
    } } });
    await app.goto();
    await app.seed({ docs: DOCS(), questions: [Q_COVERED()] });
    await app.goPage('workspace');
    await app.editAnswer(0, 'Precious.');
    await app.saved();
    await app.page.evaluate(() => sessionStorage.setItem('broken', '1'));
    await app.reload();
    const hit = await app.waitToast(/could not be read/i);
    t.check('the page says that the work could not be read, and that it is still there', hit.err && /still there: reload/.test(hit.text), hit.text);
    t.eq('it shows that nothing is saved now', [await app.page.textContent('#prov-sub'), await app.page.textContent('#store-label')], ['Not saving: storage is blocked', 'Saved in this tab only']);
    await app.goPage('workspace');
    await app.addQuestion('Typed meanwhile?');
    await app.uploadKb([t.F.kbPdf]);
    await app.waitDocs(1);
    await app.page.waitForTimeout(500);
    await app.page.evaluate(() => sessionStorage.removeItem('broken'));
    await app.reload();
    t.eq('the next visit has everything as it was', [(await names(app)).sort(), (await app.ledger()).map((r) => r.answer), (await rfpList(app)).length], [['kb-architecture.md', 'kb-security.txt'], ['Precious.'], 1]);
  });

  test('persist.storage-full-is-said', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.page.evaluate(() => { const set = backend.set; backend.set = (k, v) => (/^cs-doc-/.test(k) ? Promise.reject(new DOMException('full', 'QuotaExceededError')) : set(k, v)); });
    await app.uploadKb([t.F.kbTxt]);
    await app.waitDocs(1);
    const hit = await app.waitToast(/couldn.t save: the storage is full or blocked/i);
    t.check('the failure is said once, as an error', hit.err && (await app.toasts()).filter((x) => /couldn.t save/i.test(x.text)).length === 1);
    await app.page.waitForSelector('#doc-list .tag.warn');
    t.eq('and the source that is not saved is marked', (await app.docRows())[0].tag, 'Not saved');
  });
};
