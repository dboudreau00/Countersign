'use strict';
/* Loading an RFP: PDF, DOCX, pasted text, spreadsheets by column, typed questions. */
const { anthropicMessage } = require('../lib/mocks');
const { checkAnthropicBody, q } = require('../lib/common');
const { file } = require('../lib/util');
const { XLSX_MIME } = require('../lib/fixtures');

const PDF_QS = [
  { ref: '3.1', q: 'Do you encrypt customer data at rest and in transit?', type: 'compliance' },
  { ref: '3.2', q: 'Describe your incident response process and notification times.', type: 'technical' },
  { ref: '3.3', q: 'Provide your pricing model and contract term options.', type: 'commercial' },
];
const promptOf = (call) => call.json.messages[0].content;
const partOf = (call) => promptOf(call).split('RFP TEXT:\n')[1];

module.exports = (test, cfg) => {
  async function extractFrom(t, f, questions, sentinel, sentences) {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    await app.rfpFile(f);
    t.eq('the loaded file is named, with its length in words', [await app.page.textContent('#rfp-file-label'), /^\d+ words$/.test(await app.page.textContent('#rfp-chars'))], [f.name, true]);
    t.check('no column menus for a file that is not a spreadsheet', !(await app.page.isVisible('#sheet-map')));
    app.extractReply = questions;
    await app.extract();
    t.eq('exactly one model call for a short RFP', app.calls.anthropic.length, 1);
    const prompt = promptOf(app.calls.anthropic[0]);
    t.has('prompt carries the parsed file text (sentinel)', prompt, sentinel);
    for (const s of sentences) t.has('prompt carries the RFP line: ' + s.slice(0, 40), prompt, s);
    checkAnthropicBody(t, cfg, app.calls.anthropic[0], 'extraction call', 'extract');
    await app.waitLedger(questions.length);
    const rows = await app.ledger();
    t.eq('refs', rows.map((r) => r.ref), questions.map((x) => x.ref));
    t.eq('question text', rows.map((r) => r.text), questions.map((x) => x.q));
    t.eq('types come from the model', rows.map((r) => r.type.split(',')[0]), questions.map((x) => x.type[0].toUpperCase() + x.type.slice(1)));
    t.check('rows start as drafts with no coverage yet', rows.every((r) => r.status === 'draft' && r.stamp === 'To draft' && r.covPct === null));
    t.match('question counter', await app.page.textContent('#q-count'), new RegExp(`^${questions.length} questions$`));
    await app.waitToast(new RegExp(`extracted ${questions.length}`, 'i'));
    await app.page.click('#open-intake');
    t.check('the intake is empty again for the next file', await app.page.isVisible('#rfp-prompt') && !(await app.page.isVisible('#rfp-file')));
    return app;
  }

  test('intake.pdf', async (t) => {
    await extractFrom(t, t.F.rfpPdf, PDF_QS, 'PDFRFP-SENTINEL', [
      '3.1 Do you encrypt customer data at rest and in transit?', '3.3 Provide your pricing model and contract term options.']);
  });

  test('intake.docx', async (t) => {
    const qs = [
      { ref: '4.1', q: 'Do you hold a current SOC 2 Type II report?', type: 'compliance' },
      { ref: '4.2', q: 'Describe how tenant data is isolated.', type: 'technical' },
    ];
    await extractFrom(t, t.F.rfpDocx, qs, 'DOCXRFP-SENTINEL', ['4.1 Do you hold a current SOC 2 Type II report?', '4.2 Describe how tenant data is isolated.']);
  });

  test('intake.pasted-text', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    t.check('with nothing to read, there is nothing to press', await app.page.isDisabled('#extract-btn'));
    await app.page.fill('#rfp-paste', 'Do you support single sign-on');
    await app.page.click('#extract-btn');
    await app.waitToast(/load an rfp file or paste/i);
    t.eq('a paste of a few words is refused without a model call', app.calls.anthropic.length, 0);
    await app.page.fill('#rfp-paste', 'PASTE-SENTINEL Section 9. 9.1 Do you support SAML single sign-on? 9.2 State your uptime commitment.');
    app.extractReply = [{ ref: '9.1', q: 'Do you support SAML single sign-on?', type: 'compliance' }, { ref: '9.2', q: 'State your uptime commitment.', type: 'technical' }];
    await app.extract();
    t.has('pasted text reaches the model', promptOf(app.calls.anthropic[0]), 'PASTE-SENTINEL');
    await app.waitLedger(2);
    t.eq('pasted text names the RFP', await app.page.textContent('#rfp-title'), 'Pasted text');
    // a file and pasted text are read together, and what is already in the list is not added again
    await app.openIntake();
    await app.rfpFile(t.F.rfpDocx);
    await app.page.fill('#rfp-paste', 'PASTE-TWO and one more question about the escrow of source code.');
    app.extractReply = [{ ref: '9.1', q: 'Do you support SAML single sign-on?', type: 'compliance' }, { ref: '', q: 'Is source code held in escrow?', type: 'commercial' }];
    await app.clearToasts();
    await app.extract();
    const p2 = promptOf(app.calls.anthropic[1]);
    t.check('file text and pasted text are combined in one prompt', p2.includes('DOCXRFP-SENTINEL') && p2.includes('PASTE-TWO'));
    t.eq('a question that is already there is skipped', (await app.ledger()).map((r) => r.ref), ['9.1', '9.2', 'Q3']);
    t.eq('and the message says so', (await app.waitToast(/extracted 1 question/i)).text, 'Extracted 1 question, skipped 1 already here');
  });

  test('intake.extraction-parsing', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    let have = 0;
    const run = async (label, reply) => {
      app.extractReply = reply;
      await app.clearToasts();
      await app.openIntake();
      await app.page.fill('#rfp-paste', `Source text for the extraction parser tests, ${label}. `.repeat(3));
      await app.extract();
      const rows = await app.ledger(), added = rows.slice(have);
      have = rows.length;
      return { added, toasts: await app.toasts() };
    };
    let r = await run('plain', JSON.stringify([
      { ref: 'A1', q: 'Question one is long enough', type: 'technical' }, { ref: 'A2', q: 'Second', type: 'bogus' },
      { ref: '', q: 'Do you support SSO?', type: 'nonsense' }, { q: '' }, null, { ref: 'A5' },
    ]));
    t.eq('A: only items with a question are kept', r.added.length, 3);
    t.eq('A: missing ref is numbered, given refs kept', r.added.map((x) => x.ref), ['A1', 'A2', 'Q3']);
    t.eq('A: unknown type falls back to local classification', r.added.map((x) => x.type.split(',')[0]), ['Technical', 'Narrative', 'Compliance']);
    r = await run('fenced', 'Here is the list you asked for:\n```json\n[{"ref":"B1","q":"Fenced question number one","type":"compliance"},{"ref":"B2","q":"Fenced question number two","type":"commercial"}]\n```\nLet me know if you need more.');
    t.eq('B: fenced array with surrounding prose is parsed', r.added.map((x) => x.ref), ['B1', 'B2']);
    t.check('B: a clean parse raises no warning', !r.toasts.some((x) => x.err));
    r = await run('truncated', '```json\n[{"ref":"C1","q":"First complete question here","type":"compliance"},{"ref":"C2","q":"Second complete question there","type":"technical"},{"ref":"C3","q":"Third question that gets cu');
    t.eq('C: salvage keeps every object that closed cleanly', r.added.map((x) => x.ref), ['C1', 'C2']);
    const warn = r.toasts.find((x) => /cut off/i.test(x.text));
    t.check('C: the user is told some may be missing', !!warn && warn.err, warn ? warn.text : JSON.stringify(r.toasts.map((x) => x.text)));
    r = await run('prose', 'I am sorry, I cannot help with that request.');
    t.eq('D: prose reply adds nothing', r.added.length, 0);
    t.check('D: failure is reported and the text is kept for another try', r.toasts.some((x) => x.err && /extraction failed.*did not return a list/i.test(x.text)));
    r = await run('object', '{"ref":"E1","q":"A single object reply instead of an array","type":"narrative"}');
    t.eq('E: a single object is accepted as one item', r.added.map((x) => x.ref), ['E1']);
    r = await run('tricky', '[{"ref":"F1","q":"What is your policy on {curly} and [square] text?","type":"narrative"},{"ref":"F2","q":"Second with a \\"quoted\\" word","type":"technical"},{"ref":"F3","q":"cut off');
    t.eq('F: delimiters inside strings do not break salvage', r.added.map((x) => x.ref), ['F1', 'F2']);
    t.has('F: string content preserved', r.added[0].text, '{curly} and [square]');
    r = await run('none', '[]');
    t.check('G: an empty list is reported as no questions, not as a failure to read', r.toasts.some((x) => /no questions were found/i.test(x.text)));
    app.mock.anthropic = () => ({ json: anthropicMessage('', { content: [], stop_reason: 'refusal' }) });
    r = await run('refusal', undefined);
    t.check('H: a refusal adds nothing and is reported', r.added.length === 0 && r.toasts.some((x) => x.err && /extraction failed.*declined/i.test(x.text)), JSON.stringify(r.toasts.map((x) => x.text)));
  });

  /* An RFP used to be read to 55,000 characters and 40 questions; the rest was never seen. */
  test('intake.long-rfp-is-read-to-the-end', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    const N = 150, line = (i) => `${Math.ceil(i / 10)}.${(i - 1) % 10 + 1} Requirement number ${i}: describe control ${i} in detail. ` + 'Background text for this requirement. '.repeat(12);
    await app.page.fill('#rfp-paste', Array.from({ length: N }, (_, i) => line(i + 1)).join('\n\n'));
    // the mock lists the numbered requirements it can see whole, as a model would
    app.extractReply = (prompt) => [...prompt.split('RFP TEXT:\n')[1].matchAll(/(\d+\.\d+) (Requirement number (\d+): describe control \d+ in detail\.)/g)].map((m) => ({ ref: m[1], q: m[2], type: 'technical' }));
    await app.extract();
    await app.waitLedger(N);
    const rows = await app.page.evaluate(() => S.questions.map((x) => x.text.match(/number (\d+)/)[1]));
    t.eq('every one of the 150 requirements is in the list, once, in order', rows, Array.from({ length: N }, (_, i) => String(i + 1)));
    const parts = app.calls.anthropic.map(partOf);
    t.check('it is read in parts', parts.length >= 3 && parts.every((p) => p.length <= 24000), parts.map((p) => p.length).join(','));
    t.match('each part says which one it is', promptOf(app.calls.anthropic[0]), new RegExp(`part \\d of ${parts.length} of the text`));
    // a reply cut off at the output limit is asked for again in halves
    await app.openIntake();
    await app.page.fill('#rfp-paste', Array.from({ length: 30 }, (_, i) => line(i + 201)).join('\n\n'));
    const list = (prompt) => app.extractReply(prompt);
    app.mock.anthropic = (req) => { const p = req.json.messages[0].content, all = JSON.stringify(list(p)); return { json: anthropicMessage(p.split('RFP TEXT:\n')[1].length > 9000 ? all.slice(0, 400) : all) }; };
    await app.clearToasts();
    await app.extract();
    await app.waitLedger(N + 30);
    t.pass('a reply cut off at the output limit is asked for again in halves, so nothing is lost');
    t.check('and nobody is warned about it', !(await app.toastSeen(/cut off|missing/i)));
  });

  test('intake.stop-and-partial-failure', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    const text = Array.from({ length: 900 }, (_, i) => `${i + 1}. Describe requirement number ${i + 1} of this long document in full.`).join('\n\n');
    await app.page.fill('#rfp-paste', text);
    const base = app.mock.anthropic;
    app.mock.anthropic = async (req, a) => ({ ...(await base(req, a)), delay: 1500 });
    await app.page.click('#extract-btn');
    await app.page.waitForSelector('#extract-stop:visible');
    t.match('progress names the part being read', await app.page.textContent('#extract-progress'), /Reading part 1 of \d/);
    await app.page.click('#extract-stop');
    await app.page.waitForFunction(() => !intake.stop);
    t.eq('Stop adds nothing and keeps the text', [await app.questionCount(), (await app.page.inputValue('#rfp-paste')).length], [0, text.length]);
    // one part fails: the others are kept and the gap is announced
    app.extractReply = (p) => [{ ref: '', q: 'Question from ' + p.split('RFP TEXT:\n')[1].slice(0, 30), type: 'narrative' }];
    let n = 0;
    app.mock.anthropic = (req, a) => (n++ === 1 ? { status: 400, json: { error: { message: 'odd request' } } } : base(req, a));
    await app.extract();
    const hit = await app.waitToast(/part of \d could not be read/i);
    t.check('a part that fails is announced and the rest is kept', hit.err && (await app.questionCount()) >= 1 && /odd request/.test(hit.text), hit.text);
  });

  test('intake.typed-questions', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    const cases = [['Do you support SSO?', 'Compliance'], ['What is your pricing for 500 seats?', 'Commercial'], ['Explain your API rate limit design', 'Technical'], ['Tell us about your founding team', 'Narrative']];
    await app.page.click('#add-q-btn');
    await app.dialog(true, { questions: cases.map((c) => c[0]).join('\n') + '\n\n' });
    await app.waitLedger(4);
    let rows = await app.ledger();
    t.eq('one question per line, numbered', rows.map((r) => [r.ref, r.text]), cases.map((c, i) => ['Q' + (i + 1), c[0]]));
    t.eq('each is classified', rows.map((r) => r.type.split(',')[0]), cases.map((c) => c[1]));
    t.match('the length target is shown per type', rows[0].type, /about 80 words/);
    await app.openIntake();
    await app.page.click('#add-q-btn');
    await app.dialog(true, { questions: '3.2 Describe your backups.\nQ7: Do you test restores?\n12) Who runs them?\n24x7 support is required.' });
    await app.waitLedger(8);
    t.eq('a line that carries its own number keeps it', (await app.ledger()).slice(4).map((r) => [r.ref, r.text]), [['3.2', 'Describe your backups.'], ['Q7', 'Do you test restores?'], ['12', 'Who runs them?'], ['Q8', '24x7 support is required.']]);
    await app.openIntake();
    for (const [ok, text] of [[false, 'Cancelled question'], [true, '   \n ']]) { await app.page.click('#add-q-btn'); await app.dialog(ok, { questions: text }); }
    t.eq('cancelled and blank entries add nothing', await app.questionCount(), 8);
    const row = await app.openRow(3);
    await row.locator('[data-type]').selectOption('technical');
    t.match('changing a type updates its label', (await app.ledger())[3].type, /^Technical, about 250 words$/);
    await (await app.openRow(3)).locator('[data-delq]').click();
    await app.waitLedger(7);
    await app.undo();
    await app.waitLedger(8);
    t.eq('a deleted question comes back where it was', (await app.ledger())[3].text, 'Tell us about your founding team');
    t.eq('the page asked nothing through browser dialogs', app.dialogs, []);
  });

  /* ---------------- spreadsheet RFPs ---------------- */
  const mapPanel = (app) => app.page.evaluate(() => ({
    visible: !document.getElementById('sheet-map').hidden,
    sheets: [...document.querySelectorAll('#map-sheet option')].map((o) => o.textContent), sheet: document.getElementById('map-sheet').selectedOptions[0].textContent,
    ref: document.getElementById('map-ref').value, q: document.getElementById('map-q').value, ans: document.getElementById('map-ans').value,
    qLabel: (document.getElementById('map-q').selectedOptions[0] || { textContent: '' }).textContent, preview: document.getElementById('map-preview').textContent,
    button: document.getElementById('map-import').textContent, sample: [...document.querySelectorAll('#map-sample li')].map((li) => li.textContent),
  }));
  const canFill = (app) => app.page.evaluate(() => { currentPage = 'export'; renderExport(); currentPage = 'workspace'; return !document.querySelector('#fmt-roundtrip input').disabled; });

  test('intake.xlsx-with-title-block', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    await app.rfpFile(t.F.rfpXlsxTitle);
    let m = await mapPanel(app);
    t.check('the column menus appear for a spreadsheet', m.visible);
    t.eq('both sheets are offered and the questionnaire is chosen', [m.sheets, m.sheet], [['Instructions', 'Questionnaire'], 'Questionnaire']);
    t.eq('ref, question and response columns are guessed as A, B, C despite the 3-row title block', [m.ref, m.q, m.ans], ['0', '1', '2']);
    t.match('the menus are labelled from the header row, not the title block', m.qLabel, /^B: Question/);
    t.eq('4 questions are found below the header (spacer row skipped)', [m.preview, m.button], ['4 questions found', 'Import 4 questions']);
    t.eq('the first ones are shown, so a wrong column is seen before importing', m.sample.slice(0, 2), ['1.1Do you encrypt customer data at rest?', '1.2Describe your disaster recovery architecture and failover testing.']);
    t.check('importing by column is the main action, AI the alternative', await app.page.evaluate(() => document.getElementById('map-import').classList.contains('primary') && document.getElementById('extract-btn').classList.contains('ghost')));
    await app.page.uncheck('#map-header');
    t.match('unticking "first row is a header" counts the header row as data', await app.page.textContent('#map-preview'), /^5\b/);
    await app.page.check('#map-header');
    t.check('nothing can be written back yet', !(await canFill(app)));
    await app.page.click('#map-import');
    await app.waitLedger(4);
    const rows = await app.ledger();
    t.eq('refs imported from column A', rows.map((r) => r.ref), ['1.1', '1.2', '2.1', '2.2']);
    t.eq('question text imported from column B', rows.map((r) => r.text), [
      'Do you encrypt customer data at rest?', 'Describe your disaster recovery architecture and failover testing.',
      'Provide your pricing model for enterprise licences.', 'Explain how Zyphron attestation is performed and by whom.']);
    await app.waitToast(/imported 4 questions/i);
    t.eq('no model call was needed', app.calls.anthropic.length, 0);
    t.eq('the RFP is named after the file, without its extension', await app.page.textContent('#ws-name'), 'acme-questionnaire');
    t.check('answers can now be written back into the file', await canFill(app));
    // the same file again adds nothing; another file does not take the write-back away
    await app.openIntake();
    await app.rfpFile(t.F.rfpXlsxTitle);
    await app.page.click('#map-import');
    await app.waitToast(/skipped 4 already here/i);
    t.eq('importing the same sheet twice adds no duplicates', await app.questionCount(), 4);
    await app.openIntake();
    await app.rfpFile(t.F.rfpPdf);
    m = await mapPanel(app);
    t.check('a PDF chosen next hides the menus and leaves the write-back alone', !m.visible && await canFill(app));
    await app.page.click('#rfp-file-clear');
    t.check('a chosen file can be taken out again', await app.page.isVisible('#rfp-prompt'));
  });

  test('intake.several-question-sheets', async (t) => {
    const sheet = (name, n, extra) => ({ name, aoa: [['Ref', 'Requirement', 'Your response', ...(extra || [])], ...Array.from({ length: n }, (_, i) => [String(i + 1), `Describe ${name.toLowerCase()} control number ${i + 1}.`, null])] });
    const buf = Buffer.from(await t.lib.evaluate((s) => window.E2E.makeXlsx(s), [{ name: 'Cover', aoa: [['Tender for a new platform'], ['Please complete every tab']] }, sheet('Security', 5), sheet('Privacy', 3), { name: 'Lists', aoa: [['Yes'], ['No'], ['Partial']] }]), 'base64');
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    await app.rfpFile(file('tabs.xlsx', XLSX_MIME, buf));
    const m = await mapPanel(app);
    t.eq('every tab that looks like a question list is taken together by default', [m.sheet, m.preview], ['Both question sheets', '8 questions on 2 sheets']);
    t.eq('with its own columns', m.sample, ['Security5 questionsanswers go in C: Your response', 'Privacy3 questionsanswers go in C: Your response']);
    await app.page.click('#map-import');
    await app.waitLedger(8);
    t.eq('the list groups them by tab', await app.page.$$eval('#ledger .q-sec', (e) => e.map((x) => x.textContent)), ['Security', 'Privacy']);
    t.eq('refs that repeat across tabs are fine', (await app.ledger()).map((r) => r.ref), ['1', '2', '3', '4', '5', '1', '2', '3']);
  });

  test('intake.revised-copy-keeps-answers', async (t) => {
    const make = async (rows) => file('Questionnaire.xlsx', XLSX_MIME, Buffer.from(await t.lib.evaluate((s) => window.E2E.makeXlsx(s), [{ name: 'Q', aoa: [['Ref', 'Question', 'Response'], ...rows] }]), 'base64'));
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    await app.rfpFile(await make([['1', 'Do you encrypt customer data at rest?'], ['2', 'Describe your backup schedule.']]));
    await app.page.click('#map-import');
    await app.waitLedger(2);
    await app.editAnswer(1, 'Backups run every hour.');
    await app.openIntake();
    await app.rfpFile(await make([['1', 'Do you encrypt customer data at rest?'], ['2', 'Who are your sub-processors?'], ['3', 'Describe your backup schedule.']]));
    await app.page.click('#map-import');
    const asked = await app.dialog(false);
    t.match('a file of the same name with other contents is asked about', asked, /newer copy of the same RFP\?.*2 questions in it are already here/i);
    t.eq('Cancel changes nothing', await app.questionCount(), 2);
    await app.page.click('#map-import');
    await app.dialog(true);
    await app.waitLedger(3);
    const qs = await app.page.evaluate(() => S.questions.map((x) => [x.text, x.answer, x.srcRow]));
    t.eq('the answered question keeps its answer and moves to its new row; the new one is added', qs, [['Do you encrypt customer data at rest?', '', 1], ['Describe your backup schedule.', 'Backups run every hour.', 3], ['Who are your sub-processors?', '', 2]]);
    t.eq('only the new copy is kept', await app.page.evaluate(() => S.books.length), 1);
  });

  for (const [name, fx, want] of [['xlsx-table-offset-to-column-C', 'rfpXlsxOffset', ['2', '3', '4']], ['xlsx-used-range-not-at-A1', 'rfpXlsxRefAtC4', ['2', '3', '4']], ['legacy-xls-with-title-block', 'rfpXls', ['0', '1', '2']]]) {
    test('intake.' + name, async (t) => {
      const app = await t.app();
      await app.goto();
      await app.goPage('workspace');
      await app.rfpFile(t.F[fx]);
      const m = await mapPanel(app);
      t.eq('ref, question and response columns are absolute, not re-based onto the used range', [m.ref, m.q, m.ans], want);
      t.match('the menus show absolute column letters', m.qLabel, new RegExp('^' + 'ABCDE'[+want[1]] + ': Question'));
      t.match('4 questions found', m.preview, /^4\b/);
      await app.page.click('#map-import');
      await app.waitLedger(4);
      t.eq('the four questions are imported', (await app.ledger()).map((r) => r.ref), ['1.1', '1.2', '2.1', '2.2']);
    });
  }

  test('intake.csv', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    await app.rfpFile(t.F.rfpCsv);
    const m = await mapPanel(app);
    t.eq('columns are guessed: ref A, question B, response C', [m.visible, m.ref, m.q, m.ans], [true, '0', '1', '2']);
    await app.page.click('#map-import');
    await app.waitLedger(3);
    const rows = await app.ledger();
    t.eq('a quoted field containing commas stays intact', rows[0].text, 'Do you support SSO, SAML and SCIM provisioning?');
    t.eq('classification applied to imported rows', rows.map((r) => r.type.split(',')[0]), ['Compliance', 'Technical', 'Commercial']);
    t.check('answers can be written back into a CSV', await canFill(app));
  });
};
