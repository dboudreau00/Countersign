'use strict';
/* Graceful degradation when a library CDN is blocked. */
const { parseCsv } = require('../lib/util');

const BLOCKED = /ERR_BLOCKED_BY_CLIENT|Failed to load resource|jsdelivr|cdnjs|sheetjs|pdf\.js|pdfjs/i;

module.exports = (test) => {
  const names = async (app) => (await app.docRows()).map((d) => d.name).sort();

  test('degrade.jsdelivr-blocked', async (t) => {
    const F = t.F, app = await t.app({ block: [/cdn\.jsdelivr\.net/] });
    await app.goto();
    t.check('requests to cdn.jsdelivr.net really were blocked', app.blocked.some((u) => /jsdelivr/.test(u)), app.blocked.join(','));
    const other = app.consoleErrors({ ignore: [BLOCKED] });
    t.check('no console errors other than the blocked resources', other.length === 0, JSON.stringify(other.slice(0, 2)));
    const warn = await app.waitToast(/librar/i);
    t.check('the start warns which capability is lost', /DOCX export/.test(warn.text) && warn.err, warn.text);
    t.eq('the page still has its look, in system fonts', await app.page.evaluate(() => /Inter/.test(getComputedStyle(document.body).fontFamily) && document.fonts.size), 0);
    await app.uploadKb([F.kbTxt, F.kbMd, F.kbPdf, F.kbDocx, F.kbXlsx, F.kbCsv]);
    await app.waitToast(/couldn.t read kb-retention\.pdf.*PDF library/i);
    await app.waitDocs(5);
    t.pass('pdf.js comes from jsDelivr, so the PDF is refused with a reason; the five others are read');
    await app.goPage('workspace');
    await app.rfpFile(F.rfpXlsxTitle);
    await app.page.click('#map-import');
    await app.waitLedger(4);
    await app.generateAll();
    t.eq('answers still generate', (await app.ledger()).map((r) => r.status), ['generated', 'generated', 'generated', 'generated']);
    await app.goPage('export');
    await app.exportOptions({ fmt: 'docx' });
    await app.clearToasts();
    const dlWait = app.page.waitForEvent('download', { timeout: 1200 }).then(() => true, () => false);
    await app.page.click('#download-btn');
    const msg = await app.waitToast(/docx/i);
    t.check('DOCX export is refused with a message that offers XLSX or CSV, and no file', /library/.test(msg.text) && /XLSX or CSV/.test(msg.text) && msg.err && !(await dlWait), msg.text);
    await app.exportOptions({ fmt: 'xlsx' });
    t.eq('XLSX export still works', (await t.readXlsx((await app.downloadExport()).buffer)).sheetNames, ['Responses']);
    await app.exportOptions({ fmt: 'roundtrip' });
    t.match('so does filling in the issuer\'s file', (await app.downloadExport()).name, /_completed\.xlsx$/);
  });

  test('degrade.every-cdn-blocked', async (t) => {
    const F = t.F, app = await t.app({ block: [/cdn\.jsdelivr\.net/, /cdnjs\.cloudflare\.com/, /cdn\.sheetjs\.com/] });
    await app.goto();
    const warn = await app.waitToast(/librar/i);
    t.check('the start lists every capability that is missing', ['DOCX', 'spreadsheets', 'DOCX export'].every((k) => warn.text.includes(k)), warn.text);
    await app.uploadKb([F.kbTxt, F.kbMd, F.kbPdf, F.kbDocx, F.kbXlsx]);
    await app.waitDocs(2);
    t.eq('plain-text formats still work with no library at all', await names(app), ['kb-architecture.md', 'kb-security.txt']);
    for (const f of ['kb-retention\\.pdf', 'kb-onboarding\\.docx', 'kb-sla\\.xlsx']) await app.waitToast(new RegExp(`couldn.t read ${f}.*library`, 'i'));
    t.pass('each file that needs one gets its own explanation');
    await app.goPage('workspace');
    await app.page.setInputFiles('#rfp-file-input', { name: F.rfpPdf.name, mimeType: F.rfpPdf.mimeType, buffer: F.rfpPdf.buffer });
    await app.waitToast(/couldn.t read acme-rfp\.pdf/i);
    t.check('an RFP that cannot be read leaves the intake empty and usable', await app.page.isVisible('#rfp-prompt') && await app.page.isEnabled('#rfp-paste'));
    await app.page.fill('#rfp-paste', 'Pasted text still works when a library is missing. 1. Do you encrypt data?');
    await app.extract();
    t.eq('pasted text is still read by the AI', app.calls.anthropic.length, 1);
    await app.generateAll();
    await app.goPage('export');
    await app.exportOptions({ fmt: 'csv' });
    t.eq('CSV export needs no library', parseCsv((await app.downloadExport()).buffer.toString('utf8')).length, 4);
    await app.exportOptions({ fmt: 'xlsx' });
    t.eq('nor does the Excel export', (await t.readXlsx((await app.downloadExport()).buffer)).sheets.Responses.aoa.length, 4);
  });

  test('degrade.tampered-library', async (t) => {
    const app = await t.app();
    const real = app._cdn.bind(app);
    app._cdn = async (route, url) => (/mammoth/.test(url)
      ? route.fulfill({ status: 200, headers: { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' }, body: 'window.__tampered = 1; window.mammoth = {};' })
      : real(route, url));
    await app.goto();
    t.eq('a library that is not the pinned file does not run', await app.page.evaluate(() => [window.__tampered, typeof mammoth]), [null, 'undefined']);
    await app.waitToast(/reading DOCX/);
    t.pass('and is reported as missing');
  });
};
