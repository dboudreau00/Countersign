'use strict';
/* Knowledge base: reading files, the list, replacing, removing, the source viewer. */
const { SENT } = require('../lib/fixtures');
const { file, makePdf } = require('../lib/util');
const { DOCS, doc, q } = require('../lib/common');

module.exports = (test) => {
  test('kb.ingest-all-formats', async (t) => {
    const F = t.F;
    const app = await t.app();
    await app.goto();
    const all = [F.kbTxt, F.kbMd, F.kbPdf, F.kbDocx, F.kbXlsx, F.kbCsv];
    // real UI path: click the dropzone, answer the file chooser
    const [fc] = await Promise.all([app.page.waitForEvent('filechooser'), app.page.click('#dropzone')]);
    await fc.setFiles(all.map((f) => ({ name: f.name, mimeType: f.mimeType, buffer: f.buffer })));
    await app.waitDocs(6, 45000);
    const rows = await app.docRows();
    t.eq('six rows in the table', rows.map((r) => r.name).sort(), all.map((f) => f.name).sort());
    t.eq('file types', rows.map((r) => r.type).sort(), ['CSV', 'DOCX', 'MD', 'PDF', 'TXT', 'XLSX']);
    t.match('the counter shows 6 of 500', await app.page.textContent('#doc-count'), /6 of 500 sources/);
    t.check('each row shows its word count and the day it was added', rows.every((r) => /^[\d,]+$/.test(r.words) && parseInt(r.words, 10) > 0 && r.added.length > 0), JSON.stringify(rows.map((r) => [r.words, r.added])));
    t.check('the way on to Responses appears', await app.page.isVisible('#to-workspace') && await app.page.isEnabled('#to-workspace'));
    t.match('the total is in words', await app.page.textContent('#storage-label'), /^\d+ words$/);
    t.check('no failure message', !(await app.toastSeen(/couldn.t read/i)));
    t.eq('one message sums it up', (await app.waitToast(/added/i)).text, 'Added 6 sources');

    // stored text, read back through the real "export workspace" control
    const ws = await app.exportWorkspace();
    const byName = Object.fromEntries(ws.json.docs.map((d) => [d.name, d.text]));
    t.eq('workspace file lists all six docs', Object.keys(byName).sort(), all.map((f) => f.name).sort());
    t.has('txt sentinel in stored text', byName['kb-security.txt'] || '', SENT.txt);
    t.has('txt keeps non-ASCII (UTF-8 decoded)', byName['kb-security.txt'] || '', SENT.unicode);
    t.has('md sentinel in stored text', byName['kb-architecture.md'] || '', SENT.md);
    t.has('pdf sentinel in stored text (pdf.js parsed a real PDF)', byName['kb-retention.pdf'] || '', SENT.pdf);
    t.has('pdf second line also extracted', byName['kb-retention.pdf'] || '', 'Backup encryption uses AES-256');
    t.has('docx sentinel in stored text (mammoth)', byName['kb-onboarding.docx'] || '', SENT.docx);
    t.has('docx second paragraph extracted', byName['kb-onboarding.docx'] || '', 'Customer success managers run weekly check-ins');
    t.has('xlsx sentinel in stored text (SheetJS)', byName['kb-sla.xlsx'] || '', SENT.xlsx);
    t.has('xlsx text includes every sheet', byName['kb-sla.xlsx'] || '', '## Sheet: Support');
    t.has('csv full row content', byName['kb-escalation.csv'] || '', 'Brindle escalation path');

    const blob = Object.values(await app.storageDump()).join('\n');
    for (const [label, s] of Object.entries({ txt: SENT.txt, md: SENT.md, pdf: SENT.pdf, docx: SENT.docx, xlsx: SENT.xlsx, csv: SENT.csv }))
      t.check(`${label} text is saved in the browser`, blob.includes(s));
    const writes = app.requests.filter((r) => r.method !== 'GET' && !r.url.startsWith('data:'));
    t.check('adding files never uploads anything (no non-GET requests)', writes.length === 0, writes.length ? JSON.stringify(writes) : 'only GETs for scripts');
  });

  test('kb.keyboard-and-drag-drop', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.page.bringToFront();
    let fc = null;
    for (let attempt = 0; attempt < 3 && !fc; attempt++) {       // a chooser needs a real user gesture on a focused page
      await app.page.focus('#dropzone');
      fc = await Promise.all([app.page.waitForEvent('filechooser', { timeout: 4000 }), app.page.keyboard.press('Enter')]).then((r) => r[0], () => null);
    }
    t.check('Enter on the focused dropzone opens the file chooser', !!fc);
    await fc.setFiles([{ name: 'kb-keyboard.txt', mimeType: 'text/plain', buffer: Buffer.from('KEYBOARD-SENTINEL uploaded with the keyboard') }]);
    await app.waitDocs(1);
    const drop = (target, name) => app.page.evaluate(([target, name]) => {
      const dt = new DataTransfer(), el = document.querySelector(target);
      dt.items.add(new File([name + ' dragged in from the desktop'], name, { type: 'text/plain' }));
      el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      const over = document.getElementById('dropzone').classList.contains('over');
      const kept = !el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      return { over, kept };
    }, [target, name]);
    t.check('dragging over highlights the dropzone', (await drop('#dropzone', 'dropped.txt')).over);
    await app.waitDocs(2);
    t.check('the highlight is cleared after the drop', !(await app.page.evaluate(() => document.getElementById('dropzone').classList.contains('over'))));
    const beside = await drop('#kb-title', 'beside.txt');
    await app.waitDocs(3);
    t.check('a file dropped beside the dropzone is added too, and the browser does not open it instead of the page', beside.kept);
    t.eq('all three are in the list', (await app.docRows()).map((r) => r.name).sort(), ['beside.txt', 'dropped.txt', 'kb-keyboard.txt']);
  });

  test('kb.duplicates-newer-copies-and-undo', async (t) => {
    const F = t.F;
    const app = await t.app();
    await app.goto();
    await app.uploadKb([F.kbTxt]);
    await app.waitDocs(1);
    await app.clearToasts();
    await app.uploadKb([F.kbTxt]);
    await app.waitToast(/already in the knowledge base/i);
    t.eq('the same file again is not added twice', (await app.docRows()).length, 1);
    await app.uploadKb([F.kbMd, F.kbTxt]);
    await app.waitDocs(2);
    t.eq('a new file in a batch with a duplicate is still added', (await app.docRows()).map((r) => r.name).sort(), ['kb-architecture.md', 'kb-security.txt']);
    // the same name with other contents is a newer copy
    await app.clearToasts();
    await app.uploadKb([file('kb-security.txt', 'text/plain', Buffer.from('NEWER-SENTINEL Zyphron attestation is now monthly.'))]);
    await app.waitToast(/replaced kb-security\.txt with the newer copy/i);
    const text = () => app.page.evaluate(() => S.docs.filter((d) => d.name === 'kb-security.txt').map((d) => d.text.slice(0, 14)));
    t.eq('a newer copy replaces the old one instead of sitting beside it', await text(), ['NEWER-SENTINEL']);
    await app.undo();
    t.eq('Undo brings the old one back', await text(), ['KBTXT-SENTINEL']);
    // removing, undoing, removing for good
    await app.removeButton('kb-security.txt').click();
    await app.waitDocs(1);
    await app.waitToast(/removed kb-security\.txt/i);
    await app.undo();
    await app.waitDocs(2);
    t.eq('Undo puts a removed source back in its place', (await app.docRows()).map((r) => r.name).includes('kb-security.txt'), true);
    await app.removeButton('kb-security.txt').click();
    await app.waitDocs(1);
    await app.saved();
    await app.reload();
    t.eq('a removal survives a reload', (await app.docRows()).map((r) => r.name), ['kb-architecture.md']);
    const dump = await app.storageDump();
    t.eq('and leaves no record behind', Object.keys(dump).filter((k) => k.startsWith('cs-doc-')).length, 1);
    await app.removeButton('kb-architecture.md').click();
    await app.waitDocs(0);
    t.check('an empty knowledge base goes back to the first-visit screen', await app.page.isVisible('#dropzone.first') && !(await app.page.isVisible('#to-workspace')));
  });

  test('kb.legacy-xls-and-uppercase-extensions', async (t) => {
    const app = await t.app();
    await app.goto();
    const upper = file('SHOUTING-NOTES.TXT', 'text/plain', Buffer.from('UPPERCASE-EXT-SENTINEL handled regardless of case'));
    await app.uploadKb([t.F.kbXls, upper]);
    await app.waitDocs(2, 30000);
    t.eq('the type is shown in upper case', (await app.docRows()).map((r) => r.type).sort(), ['TXT', 'XLS']);
    const by = Object.fromEntries((await app.exportWorkspace()).json.docs.map((d) => [d.name, d.text]));
    t.has('binary .xls content is extracted (SheetJS BIFF8 reader)', by['kb-legacy.xls'] || '', 'KBXLS-SENTINEL Pemberton legacy ledger');
    t.has('an upper-case .TXT extension is still read as text', by['SHOUTING-NOTES.TXT'] || '', 'UPPERCASE-EXT-SENTINEL');
  });

  test('kb.bad-files-rejected-cleanly', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.uploadKb([
      file('corrupt.pdf', 'application/pdf', Buffer.from('%PDF-1.4\nthis is not really a pdf at all\n')),
      file('blank.pdf', 'application/pdf', makePdf([])),
      file('corrupt.docx', 'application/octet-stream', Buffer.from('definitely not a zip archive'.repeat(10))),
      file('empty.txt', 'text/plain', Buffer.alloc(0)),
      file('photo.png', 'image/png', Buffer.from('PNG')),
    ]);
    await app.page.waitForFunction(() => window.__toasts.filter((x) => /couldn.t read/i.test(x.text)).length >= 5, null, { timeout: 30000 });
    const fails = (await app.toasts()).filter((x) => /couldn.t read/i.test(x.text));
    t.eq('one message per bad file', fails.map((x) => x.text.match(/read ([^:]+):/)[1]).sort(), ['blank.pdf', 'corrupt.docx', 'corrupt.pdf', 'empty.txt', 'photo.png']);
    t.check('they are flagged as errors', fails.every((x) => x.err));
    t.match('a PDF with no text layer explains itself', fails.find((x) => /blank\.pdf/.test(x.text)).text, /probably a scan.*OCR/i);
    t.match('an empty text file is not blamed on scanning', fails.find((x) => /empty\.txt/.test(x.text)).text, /no text found/i);
    t.match('a file type it cannot read names the ones it can', fails.find((x) => /photo\.png/.test(x.text)).text, /\.png files are not supported.*PDF/i);
    t.eq('nothing bad was added', await app.page.evaluate(() => S.docs.length), 0);
    await app.uploadKb([t.F.kbTxt]);
    await app.waitDocs(1);
    t.pass('a good file still works after the failures');
  });

  /* Documents used to be cut at 220,000 characters, and localStorage held about 2.5 MB of
     them: a 6 MB knowledge base was gone after a reload. */
  test('kb.large-documents-and-knowledge-bases-are-kept', async (t) => {
    const app = await t.app();
    await app.goto();
    const line = 'Large document filler sentence about encryption key rotation and access reviews. ';
    await app.uploadKb([file('long-policy.txt', 'text/plain', Buffer.from(line.repeat(Math.ceil(600000 / line.length)) + 'The TAILWORD clause is on the last page.'))]);
    await app.waitDocs(1, 30000);
    t.check('a 600,000-character document is kept whole', await app.page.evaluate(() => S.docs[0].chars > 600000 && S.docs[0].text.endsWith('last page.')));
    t.check('and no warning says it was cut', !(await app.toastSeen(/only the first/i)));
    const found = await app.page.evaluate(async () => { await ensureIndexed(); return KB.retrieve('What does the TAILWORD clause say?').ranked[0].text; });
    t.has('its last page is searchable', found, 'TAILWORD');
    await app.uploadKb(Array.from({ length: 24 }, (_, i) => file(`policy-${i}.txt`, 'text/plain', Buffer.from(`Policy ${i}. ` + line.repeat(6200)))));
    await app.waitDocs(25, 60000);
    await app.saved();
    const total = await app.page.evaluate(() => S.docs.reduce((a, d) => a + d.chars, 0));
    await app.reload();
    t.eq(`a ${(total / 1e6).toFixed(0)} MB knowledge base is all there after a reload`, [await app.page.evaluate(() => S.docs.length), await app.page.evaluate(() => S.docs.reduce((a, d) => a + d.chars, 0))], [25, total]);
    t.check('nothing complained about storage', !(await app.toastSeen(/couldn.t save/i)));
    const huge = 'word '.repeat(420000);
    await app.uploadKb([file('huge.txt', 'text/plain', Buffer.from(huge))]);
    const hit = await app.waitToast(/huge\.txt has 2.099.999 characters/, 30000);
    t.check('past two million characters the cut is announced', hit.err && /only the first 2.000.000 are kept/i.test(hit.text), hit.text);
  });

  test('kb.source-viewer', async (t) => {
    const app = await t.app();
    await app.goto();
    const filler = 'Nothing of interest on this line.\n'.repeat(400);
    await app.seed({ docs: [doc('handbook.txt', filler + 'Zyphron attestation is performed\nevery quarter by an outside lab. It is reviewed monthly.\n' + filler), ...DOCS()],
      questions: [q('A1', 'How is Zyphron attestation performed every quarter by an outside lab?')] });
    await app.page.click('#doc-list button.dn:has-text("handbook.txt")');
    t.eq('a source opens from the list', [await app.page.textContent('#source-title'), await app.page.evaluate(() => document.getElementById('source-dialog').open)], ['handbook.txt', true]);
    t.check('with its whole text and nothing marked', await app.page.evaluate((n) => document.getElementById('source-text').textContent.length > n && !document.querySelector('#source-text mark'), filler.length * 2));
    await app.page.keyboard.press('Escape');
    await app.goPage('workspace');
    await app.page.click('#run-gaps');
    await app.waitToast(/sources/i);
    const cite = app.page.locator('#answer-panel .cites li', { hasText: 'handbook.txt' }).locator('button.cite-doc');
    await cite.click();
    t.eq('a citation opens the source with its passage marked', (await app.page.textContent('#source-text mark')).replace(/\s+/g, ' '), 'Zyphron attestation is performed every quarter by an outside lab.');
    t.check('and in view', await app.page.evaluate(() => { const m = document.querySelector('#source-text mark').getBoundingClientRect(); return m.top > 60 && m.bottom < innerHeight; }));
    await app.page.click('#source-close');
    t.check('the close button closes it', !(await app.page.evaluate(() => document.getElementById('source-dialog').open)));
  });
};
