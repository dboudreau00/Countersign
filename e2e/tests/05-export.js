'use strict';
/* Exports: DOCX, XLSX, CSV and answers written back into the issuer's file, each read back
   with real libraries and, for what those do not show, from the file's own parts. */
const { defaultAnswerText, plainAnswerText } = require('../lib/mocks');
const { styledBook, styledParts, STYLED_QUESTIONS, XLSX_MIME } = require('../lib/fixtures');
const { DOCS, Q_COVERED, Q_ARCH, Q_GAP, q } = require('../lib/common');
const { unzip, zip, parseCsv, file } = require('../lib/util');

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = (test) => {
  async function generated(t, { questions = [Q_COVERED(), Q_ARCH(), Q_GAP()], docs = DOCS(), answerText } = {}) {
    const app = await t.app();
    if (answerText) app.answerText = answerText;
    await app.goto();
    await app.seed({ docs, questions });
    await app.goPage('workspace');
    await app.generateAll();
    await app.goPage('export');
    return app;
  }

  /* ---------------- DOCX ---------------- */
  test('export.docx', async (t) => {
    const answerText = (a) => (a.ref === 'B1'
      ? 'Control\u000bchars\u000cin one answer with entity &amp; <tag> kept literal.\nA wrapped line belongs to it.'
      : defaultAnswerText(a.ref) + '\n\n1. first step\n2. second step');
    const app = await generated(t, { answerText });
    await app.exportOptions({ title: 'E2E Proposal 2026', company: 'Ferrowyn E2E Ltd', gaps: true, sources: true, fmt: 'docx' });
    t.eq('preview lists all three answers', await app.page.textContent('#exp-count'), '3 answers');
    t.check('docx is the selected format', await app.page.evaluate(() => document.querySelector('.fmt-card[data-fmt="docx"]').classList.contains('sel')));
    t.eq('the file name is shown before the export', await app.page.textContent('#exp-file'), 'E2E_Proposal_2026.docx');
    const dl = await app.downloadExport();
    t.eq('and is the one used', dl.name, 'E2E_Proposal_2026.docx');
    const { text, messages } = await t.mammoth(dl.buffer);
    t.info('mammoth warnings', JSON.stringify(messages));
    t.has('title is in the document', text, 'E2E Proposal 2026');
    t.has('company name is in the document', text, 'Ferrowyn E2E Ltd');
    for (const [ref, qtext] of [['A1', Q_COVERED().text], ['B1', Q_ARCH().text], ['C1', Q_GAP().text]]) {
      t.check(`question ${ref} appears as a heading line "ref text"`, new RegExp(`${ref}.{1,6}${reEsc(qtext)}`).test(text));
    }
    t.has('answer text present (marker for A1)', text, 'ANSMARK-A1');
    t.lacks('markdown ** markers are not left in the document', text, '**');
    t.lacks('markdown *italic* markers are not left in the document', text, '*italic note*');
    t.has('underscore identifiers survive (max_tokens_limit is not turned into italics)', text, 'max_tokens_limit');
    t.has('ampersand and angle brackets kept literally', text, 'entity &amp; <tag> kept literal');
    t.has('a line wrapped by the model is one paragraph', text, 'kept literal. A wrapped line belongs to it.');
    t.check('control characters were replaced by spaces', /Control chars in one answer/.test(text), JSON.stringify((text.match(/Control.{0,20}/) || [''])[0]));
    t.has('source references are included when asked for', text, 'Sources: kb-security.txt');
    const gap = text.slice(text.search(/coverage gap report/i));
    t.has('the gap report lists the uncovered question', gap, 'helicopter maintenance scheduling');
    t.match('and names the missing topics', gap, /No source material on: .*helicopter/);
    t.match('and says it is internal', gap, /Remove this section before submitting/);
    // structure, read straight from the zip (independent of mammoth)
    const parts = unzip(dl.buffer), xml = parts.get('word/document.xml').toString('utf8');
    t.check('document.xml contains no forbidden C0 control characters', !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(xml));
    t.eq('three questions are real Heading 2 paragraphs', (xml.match(/w:pStyle w:val="Heading2"/g) || []).length, 3);
    t.match('the title uses the Title style, on a page of its own', xml, /w:pStyle w:val="Title"[\s\S]*w:pageBreakBefore/);
    t.match('a bold run exists for the **bold** markdown', xml, /<w:b\/>|<w:b w:val/);
    t.check('lists are Word lists, not typed bullets', (xml.match(/<w:numPr>/g) || []).length === 8 && !/•/.test(text), String((xml.match(/<w:numPr>/g) || []).length));
    const nums = [...xml.matchAll(/<w:numPr>.*?<w:numId w:val="(\d+)"/g)].map((m) => m[1]);
    t.eq('each numbered list starts again at 1', new Set([nums[2], nums[6]]).size, 2);
    const foot = [...parts.keys()].filter((n) => /^word\/footer/.test(n)).map((n) => parts.get(n).toString('utf8')).join('');
    t.check('pages are numbered in a footer with the title', /instrText[^>]*>PAGE</.test(foot) && /instrText[^>]*>NUMPAGES</.test(foot) && /E2E Proposal 2026/.test(foot) && !/CURRENT|TOTAL_PAGES/.test(foot), foot.replace(/<[^>]+>/g, ' ').trim());
    const core = parts.get('docProps/core.xml').toString('utf8');
    t.check('the author is the company, not the library or this program', /<dc:creator>Ferrowyn E2E Ltd</.test(core) && !/un-?named|countersign/i.test(core), core.slice(0, 400));
    t.lacks('the document does not advertise the program', text, 'Countersign');
    // option toggles: approved only, no sources, no gaps
    await app.goPage('workspace');
    await app.approve(0);
    await app.goPage('export');
    await app.exportOptions({ approvedOnly: true, sources: false, gaps: false });
    t.eq('approved-only preview shows 1 row', await app.page.textContent('#exp-count'), '1 answer');
    const t2 = (await t.mammoth((await app.downloadExport()).buffer)).text;
    t.check('approved-only: A1 present, B1 and C1 absent', t2.includes('ANSMARK-A1') && !t2.includes('Control chars') && !t2.includes('ANSMARK-C1'));
    t.lacks('sources unticked: no Sources line', t2, 'Sources:');
    t.check('gaps unticked: no report', !/coverage gap report/i.test(t2));
  });

  /* Source files can carry a client's name, so they are named only when asked for. */
  test('export.sources-are-off-by-default', async (t) => {
    const app = await generated(t, { questions: [Q_COVERED()] });
    t.check('the option starts off', !(await app.page.isChecked('#exp-sources')) && !(await app.page.isChecked('#exp-gaps')));
    for (const fmt of ['docx', 'xlsx', 'csv']) {
      await app.exportOptions({ fmt });
      const { buffer } = await app.downloadExport();
      const text = fmt === 'docx' ? (await t.mammoth(buffer)).text : fmt === 'csv' ? buffer.toString('utf8') : JSON.stringify(await t.readXlsx(buffer));
      t.check(`${fmt}: the answer is there, the file name is not`, text.includes('ANSMARK-A1') && !text.includes('kb-security'));
    }
    await app.exportOptions({ sources: true, fmt: 'csv' });
    await app.reload();
    await app.goPage('export');
    t.eq('the choice of format and options is remembered', [await app.page.isChecked('#exp-sources'), await app.page.isChecked('.fmt-card[data-fmt="csv"] input')], [true, true]);
  });

  /* ---------------- XLSX ---------------- */
  test('export.xlsx', async (t) => {
    const app = await generated(t);
    await app.exportOptions({ title: 'Matrix Out', gaps: true, sources: true, fmt: 'xlsx' });
    const dl = await app.downloadExport();
    t.eq('file name', dl.name, 'Matrix_Out.xlsx');
    const wb = await t.readXlsx(dl.buffer);
    t.eq('sheets: Responses then Coverage gaps', wb.sheetNames, ['Responses', 'Coverage gaps']);
    const r = wb.sheets.Responses.aoa;
    t.eq('Responses header row', r[0], ['Ref', 'Type', 'Question', 'Response', 'Status', 'Sources']);
    t.eq('one row per answered question', r.length - 1, 3);
    t.eq('A1 row: ref, type, question', r[1].slice(0, 3), ['A1', 'Narrative', Q_COVERED().text]);
    t.eq('A1 row: response is the full answer, without Markdown marks', r[1][3], plainAnswerText('A1'));
    t.eq('A1 row: status in the words the page uses, and sources', [r[1][4], r[1][5]], ['Needs review', 'kb-security.txt']);
    t.eq('C1 row (no sources) has an empty Sources cell', r[3][5], '');
    const g = wb.sheets['Coverage gaps'].aoa;
    t.eq('Coverage gaps header', g[0], ['Ref', 'Question', 'Coverage %', 'Missing topics']);
    t.eq('only the uncovered question is a gap, with a numeric coverage', g.slice(1).map((x) => [x[0], x[2]]), [['C1', 0]]);
    t.match('gap row names the missing topics', String(g[1][3]), /helicopter/);
    const parts = unzip(dl.buffer), sheet = parts.get('xl/worksheets/sheet1.xml').toString('utf8');
    t.check('the header stays in view, rows can be filtered and long text wraps', /state="frozen"/.test(sheet) && /<autoFilter/.test(sheet) && /wrapText="1"/.test(parts.get('xl/styles.xml').toString('utf8')));
    await app.exportOptions({ gaps: false, sources: false });
    const wb2 = await t.readXlsx((await app.downloadExport()).buffer);
    t.eq('gaps unticked: only the Responses sheet', wb2.sheetNames, ['Responses']);
    t.eq('sources unticked: no Sources column', wb2.sheets.Responses.aoa[0], ['Ref', 'Type', 'Question', 'Response', 'Status']);
  });

  /* ---------------- CSV ---------------- */
  test('export.csv', async (t) => {
    const app = await generated(t, { questions: [Q_COVERED(), Q_ARCH()] });
    const tricky = 'He said "hello", then\nleft; 100% done, ok?';
    await app.goPage('workspace');
    await app.editAnswer(1, tricky);
    await app.goPage('export');
    await app.exportOptions({ title: '../../Evil name?*:|<>"\\', sources: true, fmt: 'csv' });
    const dl = await app.downloadExport();
    t.match('file name is sanitised (no path separators or reserved characters)', dl.name, /^[A-Za-z0-9_-]+\.csv$/);
    t.eq('UTF-8 byte order mark first', [...dl.buffer.slice(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = dl.buffer.toString('utf8');
    t.check('records are CRLF separated', text.split('\r\n').length >= 3 && text.split('\r\n')[0].startsWith('\uFEFF"Ref"'), JSON.stringify(text.slice(0, 60)));
    const rows = parseCsv(text);
    t.eq('header row', rows[0], ['Ref', 'Type', 'Question', 'Response', 'Status', 'Sources']);
    t.eq('data rows', rows.length - 1, 2);
    t.eq('first row fields', [rows[1][0], ...rows[1].slice(2)], ['A1', Q_COVERED().text, plainAnswerText('A1'), 'Needs review', 'kb-security.txt']);
    t.eq('quotes, commas and newlines in an answer survive the round trip exactly', rows[2][3], tricky);
  });

  test('export.csv-formula-injection', async (t) => {
    const payloads = ['=HYPERLINK("http://e2e.test/steal","click")', '+1+1', '-2+3', '@SUM(1+1)'];
    const app = await generated(t, { questions: payloads.map((p, i) => q('F' + (i + 1), p + ' question number ' + (i + 1))), answerText: (a) => payloads[+a.ref.slice(1) - 1] + ' is my answer' });
    await app.exportOptions({ fmt: 'csv' });
    const rows = parseCsv((await app.downloadExport()).buffer.toString('utf8')), live = [];
    rows.slice(1).forEach((r) => r.forEach((c, i) => { if (/^[=+\-@\t\r]/.test(c)) live.push(`${rows[0][i]}:${c.slice(0, 24)}`); }));
    t.eq('cells starting with = + - @ are neutralised so a spreadsheet will not evaluate them', live, []);
    await app.exportOptions({ fmt: 'xlsx' });
    const x = await t.readXlsx((await app.downloadExport()).buffer);
    t.eq('in the workbook they are text, not formulas, and need no quote mark', [Object.keys(x.sheets.Responses.formulas), x.sheets.Responses.aoa[1][3]], [[], payloads[0] + ' is my answer']);
  });

  test('export.unicode-and-line-breaks-survive-every-format', async (t) => {
    const qText = 'Wie sichert Zürich den Zugriff? 日本語 😀';
    const ans = 'Antwort mit Umlauten äöü, 日本語, emoji 😀 und “curly quotes”.\n\nZweiter Absatz\nmit Zeilenumbruch.';
    const app = await generated(t, { questions: [q('U1', qText)], answerText: () => ans });
    await app.exportOptions({ title: 'Ausschreibung Zürich 日本', fmt: 'xlsx' });
    const x = await app.downloadExport();
    t.eq('letters of any script stay in the file name', x.name, 'Ausschreibung_Zürich_日本.xlsx');
    t.eq('XLSX keeps question and answer exactly', (await t.readXlsx(x.buffer)).sheets.Responses.aoa[1].slice(2, 4), [qText, ans]);
    await app.exportOptions({ fmt: 'csv' });
    t.eq('CSV keeps question and answer exactly', parseCsv((await app.downloadExport()).buffer.toString('utf8'))[1].slice(2, 4), [qText, ans]);
    await app.exportOptions({ fmt: 'docx' });
    const d = (await t.mammoth((await app.downloadExport()).buffer)).text;
    t.has('DOCX keeps the question text', d, qText);
    t.has('DOCX keeps non-Latin text, emoji and curly quotes', d, 'Umlauten äöü, 日本語, emoji 😀 und “curly quotes”.');
    t.has('DOCX keeps the second paragraph', d, 'Zweiter Absatz');
  });

  /* ---------------- answers back into the issuer's file ---------------- */
  test('export.the-issuers-file-is-the-default', async (t) => {
    const app = await imported(t, t.F.rfpXlsxTitle, 4, { choose: false }), chosen = () => app.page.$eval('.fmt-card.sel', (e) => e.dataset.fmt);
    t.eq('for an imported spreadsheet it is chosen already', [await chosen(), await app.page.textContent('#exp-file')], ['roundtrip', 'acme-questionnaire_completed.xlsx']);
    await app.exportOptions({ fmt: 'docx' });
    await app.saved();
    await app.reload();
    await app.goPage('export');
    t.eq('until another format is picked', await chosen(), 'docx');
  });
  async function imported(t, f, count, { draft = true, choose = true, app: opts } = {}) {
    const app = await t.app(opts);
    await app.goto();
    await app.goPage('workspace');
    await app.rfpFile(f);
    await app.page.click('#map-import');
    await app.waitLedger(count);
    if (draft) await app.generateAll();
    await app.goPage('export');
    if (draft) t.eq('the issuer\'s own file is offered first and can be chosen', await app.page.evaluate(() => [document.querySelector('#fmt-roundtrip input').disabled, document.getElementById('roundtrip-badge').hidden]), [false, false]);
    if (choose) await app.exportOptions({ fmt: 'roundtrip' });
    return app;
  }
  async function filled(t, f, { sheet, count, name }) {
    const app = await imported(t, f, count), dl = await app.downloadExport();
    t.eq('it keeps the issuer\'s file name', dl.name, name);
    const wb = await t.readXlsx(dl.buffer);
    return { app, wb, ws: wb.sheets[sheet], dl };
  }

  test('export.fill.xlsx-with-title-block', async (t) => {
    const { app, wb, ws } = await filled(t, t.F.rfpXlsxTitle, { sheet: 'Questionnaire', count: 4, name: 'acme-questionnaire_completed.xlsx' });
    t.eq('both original sheets are preserved', wb.sheetNames, ['Instructions', 'Questionnaire']);
    const c = ws.cells;
    // header is row 4; data rows are 5, 6, [7 = spacer], 8, 9
    for (const [addr, ref] of Object.entries({ C5: '1.1', C6: '1.2', C8: '2.1', C9: '2.2' })) t.eq(`answer for ${ref} is at the absolute cell ${addr}`, c[addr], plainAnswerText(ref));
    t.check('spacer row 7 received no answer', c.C7 === undefined || c.C7 === '', String(c.C7));
    t.eq('nothing else changed', [c.A1, c.A2, c.A3, c.C1, c.C2, c.C3, c.A4, c.B4, c.C4, c.A5, c.B5, c.A7, c.B7, c.A9, c.B9],
      ['Acme Corp Security Questionnaire 2026', 'Issued 1 September 2026', 'Return completed responses by 30 September 2026', undefined, undefined, undefined, 'Ref', 'Question', 'Response', '1.1', 'Do you encrypt customer data at rest?', 'TBD', 'N/A', '2.2', 'Explain how Zyphron attestation is performed and by whom.']);
    t.eq('used range covers the answers', ws.ref, 'A1:C9');
    t.eq('the other sheet is untouched', wb.sheets.Instructions.cells.A1, 'Read the instructions before answering.');
    t.eq('the message counts what was written', (await app.waitToast(/^wrote/i)).text, 'Wrote 4 answers into acme-questionnaire_completed.xlsx');
  });

  for (const [name, fx, header, out] of [['table-offset-to-column-C', 'rfpXlsxOffset', [['C1', 'Acme Corp Security Questionnaire 2026'], ['E4', 'Response']], 'offset-questionnaire_completed.xlsx'], ['used-range-not-at-A1', 'rfpXlsxRefAtC4', [['C4', 'Ref'], ['E4', 'Response']], 'ref-at-c4_completed.xlsx']]) {
    test('export.fill.' + name, async (t) => {
      const { ws } = await filled(t, t.F[fx], { sheet: 'Questionnaire', count: 4, name: out }), c = ws.cells;
      for (const [addr, ref] of Object.entries({ E5: '1.1', E6: '1.2', E8: '2.1', E9: '2.2' })) t.eq(`answer for ${ref} at the absolute cell ${addr}`, c[addr], plainAnswerText(ref));
      t.eq('titles and headers unchanged', header.map(([a]) => c[a]), header.map(([, v]) => v));
      t.eq('columns A and B stay empty', Object.keys(c).filter((k) => /^[AB]\d+$/.test(k)), []);
    });
  }

  /* The issuer's formatting is the point of filling in their own file. */
  for (const prefix of ['', 'x']) {
    test('export.fill.keeps-everything-else' + (prefix ? '.prefixed-xml' : ''), async (t) => {
      const book = styledBook({ prefix }), app = await imported(t, book, 6, { draft: false });
      const n = STYLED_QUESTIONS.Security.length + STYLED_QUESTIONS.Privacy.length;
      t.eq('both question tabs were imported', await app.questionCount(), n);
      await app.goPage('workspace');
      app.answerText = (a) => `Answer for ${a.ref}: ` + 'long enough to need several lines in its cell. '.repeat(4);
      await app.generateAll();
      await app.reload();                                  // the file must still be there tomorrow
      await app.goPage('export');
      await app.exportOptions({ fmt: 'roundtrip' });
      const dl = await app.downloadExport();
      t.eq('file name', dl.name, 'Halvorsen_Supplier_Questionnaire_completed.xlsx');
      const wb = await t.readXlsx(dl.buffer), sec = wb.sheets.Security.cells, prv = wb.sheets.Privacy.cells;
      t.eq('six answers, each beside its question, on both tabs', [5, 6, 7, 8].map((r) => String(sec['D' + r]).slice(0, 13)).concat([5, 6].map((r) => String(prv['D' + r]).slice(0, 13))), ['Answer for S1', 'Answer for S2', 'Answer for S3', 'Answer for S4', 'Answer for P1', 'Answer for P2']);
      const before = unzip(book.buffer), after = unzip(dl.buffer), same = [], differ = [];
      for (const k of before.keys()) (after.has(k) && before.get(k).equals(after.get(k)) ? same : differ).push(k);
      t.eq('no part is lost or added', [...after.keys()], [...before.keys()]);
      t.eq('only the two sheets, the styles and the workbook\'s recalculation flag differ', differ.sort(), ['xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml']);
      const was = before.get('xl/worksheets/sheet2.xml').toString('utf8'), now = after.get('xl/worksheets/sheet2.xml').toString('utf8'), p = prefix ? prefix + ':' : '';
      const outside = (x) => x.slice(0, x.indexOf(`<${p}sheetData`)) + x.slice(x.indexOf(`</${p}sheetData>`));
      t.eq('dropdowns, conditional formatting, frozen panes, column widths, protection, merges and the logo are as they were', outside(now), outside(was));
      const row = (x, r) => new RegExp(`<${p}row r="${r}"[\\s\\S]*?</${p}row>`).exec(x)[0];
      t.eq('rows without an answer are as they were', [1, 2, 4].map((r) => row(now, r)), [1, 2, 4].map((r) => row(was, r)));
      t.check('the fixed row height is gone where Excel can fit the row to the answer', !/ ht=/.test(row(now, 5)) && !/customHeight/.test(row(now, 5)), row(now, 5).slice(0, 80));
      t.check('a merged answer cell, which Excel does not fit, gets a height that shows it all', +(/ ht="(\d+)"/.exec(row(now, 7)) || [])[1] >= 45, row(now, 7).slice(0, 80));
      const styles = after.get('xl/styles.xml').toString('utf8'), xfs = [...(/<cellXfs[\s\S]*<\/cellXfs>/.exec(styles)[0]).matchAll(/<xf\b[^>]*?\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g)].map((m) => m[0]);
      const styleOf = (x, ref) => +(new RegExp(`r="${ref}" s="(\\d+)"`).exec(x) || [])[1];
      const xf = xfs[styleOf(now, 'D5')];
      t.check('an answer keeps its cell\'s fill, border and font and may wrap', /fillId="3"/.test(xf) && /borderId="1"/.test(xf) && /fontId="2"/.test(xf) && /<alignment[^>]*wrapText="1"/.test(xf), xf);
      t.check('and stays unlocked on the protected sheet', /<alignment[^>]*\/><protection locked="0"\/>/.test(xf), xf);
      t.eq('a cell the file did not have takes the column\'s format', styleOf(now, 'D6'), styleOf(now, 'D5'));
      t.eq('the formats that were there keep their numbers', xfs.slice(0, 7), [...(/<cellXfs[\s\S]*<\/cellXfs>/.exec(before.get('xl/styles.xml').toString('utf8'))[0]).matchAll(/<xf\b[^>]*?\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g)].map((m) => m[0]));
      t.check('counters are worked out again when the file is opened', /fullCalcOnLoad="1"/.test(after.get('xl/workbook.xml').toString('utf8')) && wb.sheets.Security.formulas.D2 !== undefined);
    });
  }

  test('export.fill.csv-stays-csv', async (t) => {
    // no byte order mark, a title line, a version number and a date that must stay as typed
    const semi = 'Fragebogen für Zürich\r\nRef;Question;Response;Version;Due\r\n1.10;Do you support SSO, SAML and SCIM provisioning?;;1.10;01.09.2026\r\n2;"Describe your backup; and recovery procedures.";;007;\r\n';
    for (const [label, f, name, want, sep] of [['comma', t.F.rfpCsv, 'security-questionnaire_completed.csv', 3, ','], ['semicolon', file('fragen.csv', 'text/csv', semi), 'fragen_completed.csv', 2, ';']]) {
      const app = await imported(t, f, want), dl = await app.downloadExport(), text = dl.buffer.toString('utf8');
      t.eq(`${label}: a CSV comes back as a CSV`, dl.name, name);
      const rows = parseCsv(text, sep), was = parseCsv(f.buffer.toString('utf8'), sep), at = rows.findIndex((r) => r[0] === 'Ref') + 1;
      t.eq(`${label}: answers land beside their questions, line breaks and all`, rows.slice(at).map((r) => r[2]), rows.slice(at).map((r) => plainAnswerText(r[0])));
      t.eq(`${label}: ${want} of them`, rows.length - at, want);
      const others = (all) => all.map((r) => r.filter((_, i) => i !== 2 || r[0] === 'Ref').join('|').replace(/\|+$/, ''));
      t.eq(`${label}: every other cell is as the issuer wrote it, with the same separator`, others(rows), others(was));
    }
  });

  test('export.fill.legacy-xls-becomes-xlsx', async (t) => {
    const app = await imported(t, t.F.rfpXls, 4), dl = await app.downloadExport();
    t.eq('the old format is saved as .xlsx', dl.name, 'legacy-questionnaire_completed.xlsx');
    const c = (await t.readXlsx(dl.buffer)).sheets.Questionnaire.cells;
    t.eq('answers are in place', [c.C5, c.C6, c.C8, c.C9], ['1.1', '1.2', '2.1', '2.2'].map(plainAnswerText));
    await app.waitToast(/had to be rewritten, so some of its formatting is lost/);
    t.pass('and the loss of formatting is said, not hidden');
  });

  test('export.fill.only-answered-rows', async (t) => {
    const app = await imported(t, t.F.rfpXlsxTitle, 4, { draft: false });
    await app.page.click('#download-btn');
    await app.waitToast(/nothing to export/i);
    t.pass('with no answers the export says so');
    await app.goPage('workspace');
    await app.editAnswer(2, 'Hand answer for the pricing row.');
    await app.page.evaluate(() => { S.questions.push(newQuestion({ ref: 'X1', text: 'Typed later, not from the file', answer: 'Elsewhere.', status: 'generated' })); renderLedger(); });
    await app.goPage('export');
    const c = (await t.readXlsx((await app.downloadExport()).buffer)).sheets.Questionnaire.cells;
    t.eq('only the answered row (2.1, row 8) is written', [c.C5, c.C6, c.C8, c.C9], [undefined, undefined, 'Hand answer for the pricing row.', undefined]);
    t.eq('an answer that has no row in the file is mentioned', (await app.waitToast(/^wrote/i)).text, 'Wrote 1 answer into acme-questionnaire_completed.xlsx. 1 answer did not come from it');
  });

  test('export.fill.edited-question-still-finds-its-row', async (t) => {
    const app = await imported(t, t.F.rfpXlsxTitle, 4);
    await app.goPage('workspace');
    const panel = await app.openRow(0);
    await panel.locator('[data-edit]').click();
    await app.page.fill('#q-edit-text', 'Is customer data encrypted at rest?');
    await panel.locator('#q-edit button[type=submit]').click();
    await app.goPage('export');
    const c = (await t.readXlsx((await app.downloadExport()).buffer)).sheets.Questionnaire.cells;
    t.eq('the answer goes in the row it came from; the issuer\'s wording is left alone', [c.C5, c.B5], [plainAnswerText('1.1'), 'Do you encrypt customer data at rest?']);
  });

  test('export.fill.filled-template', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    await app.rfpFile(t.F.rfpXlsxFilled);
    t.eq('the guessed response column is C, not the "Answered (Y/N)" flag or the formula column', await app.page.inputValue('#map-ans'), '2');
    const scores = await app.page.evaluate(() => Object.fromEntries(['Vendor Response', 'Vendor comments', 'Response', 'Your answer',
      'Response (required)', 'Supplier', 'Response date', 'Compliance (Y/N)', 'Supplier name', 'Answered', 'Status', 'Preferred approach']
      .map((h) => [h, answerHeaderScore(h)])));
    t.check('a response header outranks a comments header', scores['Vendor Response'] > scores['Vendor comments'] && scores['Vendor comments'] > 0, JSON.stringify(scores));
    t.check('plain response headers are candidates', ['Response', 'Your answer', 'Response (required)', 'Supplier'].every((h) => scores[h] > 0), JSON.stringify(scores));
    t.check('flag and name headers are never candidates', ['Response date', 'Compliance (Y/N)', 'Supplier name', 'Answered', 'Status', 'Preferred approach'].every((h) => scores[h] === 0), JSON.stringify(scores));
    await app.page.click('#map-import');
    await app.waitLedger(4);
    await app.generateAll();
    await app.goPage('export');
    await app.exportOptions({ fmt: 'roundtrip' });
    const save = async (accept) => {
      const [dl, asked] = await Promise.all([app.download(() => app.page.click('#download-btn')), app.dialog(accept)]);
      return { s: (await t.readXlsx(dl.buffer)).sheets.Questionnaire, asked };
    };

    // decline: the filled cells stay as the issuer left them
    let { s, asked } = await save(false);
    t.match('filled cells are asked about, with an example', asked, /Replace 2 filled cells\?.*for example Questionnaire!C4: “Our 2025 answer/);
    t.eq('declining keeps last year\'s text and the formula', [s.cells.C4, s.formulas.C5], ['Our 2025 answer: see the attached plan.', 'IF(D5="Y","See price list","")']);
    t.eq('the empty answer cells are still filled', [s.cells.C3, s.cells.C6], [plainAnswerText('1'), plainAnswerText('4')]);
    await app.waitToast(/wrote 2 answers.*kept 2 filled cells/i);
    t.pass('the message counts the kept cells');

    // edit one answer, export again and accept: the stored workbook was not changed by the
    // first export, so the edited row is not reported as a filled cell
    await app.goPage('workspace');
    await app.editAnswer(0, 'Edited answer for row one.');
    await app.goPage('export');
    ({ s, asked } = await save(true));
    t.match('the second export asks about the same two cells only', asked, /Replace 2 filled cells/);
    t.eq('accepting replaces both', [s.cells.C3, s.cells.C4, s.cells.C5, s.cells.C6], ['Edited answer for row one.', plainAnswerText('2'), plainAnswerText('3'), plainAnswerText('4')]);
    t.check('the replaced formula is gone', !s.formulas.C5, JSON.stringify(s.formulas));
    t.eq('the flag column is untouched', [s.cells.D2, s.cells.D3, s.cells.D6], ['Answered (Y/N)', 'N', 'N']);
    t.eq('the formula column is untouched', Object.keys(s.formulas).filter((k) => k[0] === 'E').sort(), ['E3', 'E4', 'E5', 'E6']);
    t.eq('comments survive', [s.comments.C3, s.comments.B4], ['Max 200 words', 'Include notification times']);
    t.eq('the merged title survives', s.merges, ['A1:E1']);
    t.check('column widths survive', s.cols.length >= 5 && Math.abs(s.cols[1] - 48) <= 1 && Math.abs(s.cols[2] - 60) <= 1, JSON.stringify(s.cols));
    await app.waitToast(/wrote 4 answers/i);
  });

  /* A calculation chain that names a formula which is gone makes Excel report damage. */
  test('export.fill.replaced-formula-leaves-no-chain', async (t) => {
    const parts = styledParts();
    parts['xl/worksheets/sheet3.xml'] = parts['xl/worksheets/sheet3.xml'].replace('<c r="D5" s="5"/>', '<c r="D5" s="5" t="str"><f>IF(C5="Yes","See policy","")</f><v></v></c>');
    parts['xl/calcChain.xml'] = parts['xl/calcChain.xml'].replace('</calcChain>', '<c r="D5" i="3"/></calcChain>');
    const app = await imported(t, file('chain.xlsx', XLSX_MIME, zip(parts)), 6);
    const [dl] = await Promise.all([app.download(() => app.page.click('#download-btn')), app.dialog(true)]);
    const after = unzip(dl.buffer);
    t.check('the chain is dropped everywhere it was named', !after.has('xl/calcChain.xml') && !/calcChain/.test(after.get('[Content_Types].xml')) && !/calcChain/.test(after.get('xl/_rels/workbook.xml.rels')));
    t.eq('the answer replaced the formula', (await t.readXlsx(dl.buffer)).sheets.Privacy.cells.D5, plainAnswerText('P1'));
  });

  test('export.fill.workbook-travels-with-the-workspace-file', async (t) => {
    const app = await imported(t, styledBook(), 6), ws = await app.exportWorkspace();
    const other = await t.app();
    await other.goto();
    await other.importWorkspace(ws.json);
    await other.waitLedger(6);
    await other.goPage('export');
    await other.exportOptions({ fmt: 'roundtrip' });
    const dl = await other.downloadExport();
    t.eq('a colleague can fill in the issuer\'s file from the workspace file alone', (await t.readXlsx(dl.buffer)).sheets.Security.cells.D5, plainAnswerText('S1'));
  });

  /* ---------------- misc export behaviour ---------------- */
  test('export.nothing-to-export', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('export');
    t.match('preview shows the empty state', await app.page.textContent('#exp-preview'), /nothing to export/i);
    t.match('and the page says what to do', await app.page.textContent('#exp-note'), /No questions yet.*Load an RFP/);
    await app.page.click('#download-btn');
    const hit = await app.waitToast(/nothing to export/i);
    const dl = await app.page.waitForEvent('download', { timeout: 600 }).then(() => true, () => false);
    t.check('no file is downloaded, and the message is an error', !dl && hit.err);
    await app.page.click('#exp-note [data-page]');
    t.check('the link leads there', await app.page.isVisible('#intake'));
  });

  test('export.preview-follows-options', async (t) => {
    const app = await generated(t, { questions: [Q_COVERED(), Q_ARCH(), q('Z9', 'Left without an answer', { status: 'error' })] });
    await app.page.evaluate(() => { S.questions[2].answer = ''; S.questions[2].status = 'draft'; renderLedger(); });
    t.eq('two rows', await app.page.textContent('#exp-count'), '2 answers');
    t.match('what is missing is counted', await app.page.textContent('#exp-note'), /2 not approved, 1 without an answer and left out/);
    t.lacks('no sources column until asked for', await app.page.textContent('#exp-preview thead'), 'Sources');
    await app.page.check('#exp-sources');
    t.has('sources column shown when ticked', await app.page.textContent('#exp-preview thead'), 'Sources');
    await app.goPage('workspace');
    await app.approve(1);
    await app.goPage('export');
    await app.page.check('#exp-approved-only');
    t.eq('approved-only narrows the preview to 1 row', await app.page.textContent('#exp-count'), '1 answer');
    await app.goPage('workspace');
    await app.approve(1);        // take it back: nothing approved any more
    await app.goPage('export');
    t.match('approved-only with nothing approved explains itself', await app.page.textContent('#exp-preview'), /No answer is approved/i);
  });

  test('export.approved-answers-become-a-source', async (t) => {
    const app = await generated(t, { questions: [Q_COVERED(), Q_ARCH()] });
    t.check('nothing is offered before an approval', !(await app.page.isVisible('#reuse')));
    await app.goPage('workspace');
    await app.editAnswer(0, 'Orbital Assurance Labs attests every quarter, on site.');
    await app.approve(0);
    await app.goPage('export');
    t.match('one approved answer is offered for reuse', await app.page.textContent('#reuse-text'), /this approved answer/);
    await app.page.click('#reuse-btn');
    await app.waitToast(/added 1 source/i);
    const doc = await app.page.evaluate(() => { const d = S.docs[S.docs.length - 1]; return [d.name, d.text]; });
    t.match('it is named after the RFP', doc[0], /^Approved answers - .+\.txt$/);
    t.check('it holds the approved answer with its question, and not the other one', doc[1].includes('Orbital Assurance Labs attests every quarter') && doc[1].includes(Q_COVERED().text) && !doc[1].includes('Quillfeather'), JSON.stringify(doc[1].slice(0, 200)));
  });
};
