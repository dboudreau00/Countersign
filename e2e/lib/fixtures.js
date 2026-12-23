'use strict';
/* Fixtures are generated at run time. PDF, CSV and text are written here; DOCX and XLSX are
   built inside the helper page with the real docx / SheetJS libraries. Nothing is
   committed as a binary. */
const { makePdf, zip, png, file } = require('./util');

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/* Sentinels: a unique token per format, found in the parsed text if, and only if, that
   format's parser really ran. */
const SENT = {
  txt: 'KBTXT-SENTINEL Zyphron attestation is performed quarterly by Orbital Assurance Labs',
  md: 'KBMD-SENTINEL Quillfeather replication keeps three regional mirrors synchronized',
  pdf: 'KBPDF-SENTINEL Marlowe retention schedule keeps audit evidence for seven years',
  docx: 'KBDOCX-SENTINEL Tessellate onboarding completes within ten business days',
  xlsx: 'KBXLSX-SENTINEL Halcyon uptime commitment',
  csv: 'KBCSV-SENTINEL',
  unicode: 'Zürich',
};

/* RFP questions used by the spreadsheet fixtures. */
const XLSX_RFP_ROWS = [
  ['1.1', 'Do you encrypt customer data at rest?'],
  ['1.2', 'Describe your disaster recovery architecture and failover testing.'],
  ['TBD', 'N/A'],                                     // spacer row: too short to import
  ['2.1', 'Provide your pricing model for enterprise licences.'],
  ['2.2', 'Explain how Zyphron attestation is performed and by whom.'],
];

/* A questionnaire as a procurement team makes one in Excel: styled header, borders, a logo, a
   dropdown and conditional formatting, frozen panes, a protected sheet whose answer cells are
   unlocked, fixed row heights, a merged answer cell, a counter formula and its calculation
   chain. Written as raw parts, because what matters is that the export leaves them alone.
   `prefix` writes the sheets with a namespace prefix ("x:row"), as some writers do.
   `questions` is { sheet: [text or [ref, text]] }, two sheets. */
const STYLED_QUESTIONS = {
  Security: ['Do you encrypt customer data at rest?', 'Describe your disaster recovery architecture and failover testing.', 'How often are backups restored as a test?', 'Explain how privileged access is reviewed.'],
  Privacy: ['Where is personal data stored?', 'How long is audit evidence retained?'],
};
function styledParts({ prefix = '', questions = STYLED_QUESTIONS } = {}) {
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', OX = 'http://schemas.openxmlformats.org/', MAIN = OX + 'spreadsheetml/2006/main', REL = OX + 'officeDocument/2006/relationships', p = prefix ? prefix + ':' : '';
  const ct = (kind) => `application/vnd.openxmlformats-officedocument.${kind}+xml`;
  const strings = [], si = (t) => { let i = strings.indexOf(t); if (i < 0) i = strings.push(t) - 1; return i; };
  const str = (ref, s, t) => `<${p}c r="${ref}" s="${s}" t="s"><${p}v>${si(t)}</${p}v></${p}c>`, blank = (ref, s) => `<${p}c r="${ref}" s="${s}"/>`;
  const sheet = (name, qs) => {
    const last = 4 + qs.length;
    const rows = qs.map((q, i) => { const r = 5 + i; return `<${p}row r="${r}" spans="1:5" ht="18" customHeight="1">${str('A' + r, 2, Array.isArray(q) ? q[0] : `${name[0]}${i + 1}`)}${str('B' + r, 3, Array.isArray(q) ? q[1] : q)}${blank('C' + r, 4)}${i === 1 ? '' : blank('D' + r, 5)}${blank('E' + r, 5)}</${p}row>`; });
    return X + `<${p}worksheet xmlns${prefix ? ':' + prefix : ''}="${MAIN}" xmlns:r="${REL}"><${p}sheetPr><${p}tabColor rgb="FF1F6A4D"/></${p}sheetPr><${p}dimension ref="A1:E${last}"/>` +
      `<${p}sheetViews><${p}sheetView showGridLines="0" workbookViewId="0"><${p}pane xSplit="2" ySplit="4" topLeftCell="C5" activePane="bottomRight" state="frozen"/></${p}sheetView></${p}sheetViews><${p}sheetFormatPr defaultRowHeight="15"/>` +
      `<${p}cols><${p}col min="1" max="1" width="8" customWidth="1"/><${p}col min="2" max="2" width="52" customWidth="1"/><${p}col min="3" max="3" width="13" customWidth="1"/><${p}col min="4" max="4" width="60" style="5" customWidth="1"/><${p}col min="5" max="5" width="24" customWidth="1"/></${p}cols><${p}sheetData>` +
      `<${p}row r="1" ht="30" customHeight="1">${str('B1', 6, 'Halvorsen Freight supplier questionnaire: ' + name)}${blank('D1', 0)}</${p}row>` +
      `<${p}row r="2"><${p}c r="D2" s="0" t="str"><${p}f>COUNTA(D5:D${last})&amp;" of ${qs.length} answered"</${p}f><${p}v>0 of ${qs.length} answered</${p}v></${p}c></${p}row><${p}row r="3">${blank('D3', 0)}</${p}row>` +
      `<${p}row r="4" ht="22" customHeight="1">${str('A4', 1, 'Ref')}${str('B4', 1, 'Requirement')}${str('C4', 1, 'Compliant?')}${str('D4', 1, 'Supplier response')}${str('E4', 1, 'Evidence')}</${p}row>` +
      rows.join('') + `</${p}sheetData><${p}sheetProtection sheet="1" objects="1" scenarios="1"/>` +
      (name === one && questions === STYLED_QUESTIONS ? `<${p}mergeCells count="1"><${p}mergeCell ref="D7:E7"/></${p}mergeCells>` : '') +
      `<${p}conditionalFormatting sqref="C5:C${last}"><${p}cfRule type="cellIs" dxfId="0" priority="1" operator="equal"><${p}formula>"No"</${p}formula></${p}cfRule></${p}conditionalFormatting>` +
      `<${p}dataValidations count="1"><${p}dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="C5:C${last}"><${p}formula1>"Yes,No,Partial"</${p}formula1></${p}dataValidation></${p}dataValidations>` +
      `<${p}pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` + (name === one ? `<${p}drawing r:id="rId1"/>` : '') + `</${p}worksheet>`;
  };
  const [one, two] = Object.keys(questions), an = (t) => t.replace(/&/g, '&amp;');
  const xf = (font, fill, border, more = '') => `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1"${more}`;
  const parts = {
    '[Content_Types].xml': '',
    '_rels/.rels': X + `<Relationships xmlns="${OX}package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': X + `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000" activeTab="1"/></bookViews><sheets><sheet name="Instructions" sheetId="1" r:id="rId1"/><sheet name="${an(one)}" sheetId="2" r:id="rId2"/><sheet name="${an(two)}" sheetId="3" r:id="rId3"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="1">'${an(one)}'!$4:$4</definedName></definedNames><calcPr calcId="191029"/></workbook>`,
    'xl/_rels/workbook.xml.rels': X + `<Relationships xmlns="${OX}package/2006/relationships">` + [1, 2, 3].map((i) => `<Relationship Id="rId${i}" Type="${REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('') +
      `<Relationship Id="rId4" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId5" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId6" Type="${REL}/calcChain" Target="calcChain.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': X + `<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1" t="s"><v>${si('Complete every tab. Leave the layout as it is.')}</v></c></row></sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': sheet(one, questions[one]),
    'xl/worksheets/sheet3.xml': sheet(two, questions[two]),
    'xl/worksheets/_rels/sheet2.xml.rels': X + `<Relationships xmlns="${OX}package/2006/relationships"><Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`,
    'xl/drawings/drawing1.xml': X + `<xdr:wsDr xmlns:xdr="${OX}drawingml/2006/spreadsheetDrawing" xmlns:a="${OX}drawingml/2006/main"><xdr:oneCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>38100</xdr:rowOff></xdr:from><xdr:ext cx="609600" cy="304800"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Logo"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="${REL}" r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="609600" cy="304800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`,
    'xl/drawings/_rels/drawing1.xml.rels': X + `<Relationships xmlns="${OX}package/2006/relationships"><Relationship Id="rId1" Type="${REL}/image" Target="../media/image1.png"/></Relationships>`,
    'xl/media/image1.png': png(64, 32, (x, y) => (y > 5 && y < 26 && (Math.abs(x - 24) < 3 || Math.abs(x - 40) < 3 || (Math.abs(y - 15.5) < 3 && x > 24 && x < 40)) ? [255, 255, 255] : [31, 106, 77])),
    'xl/styles.xml': X + `<styleSheet xmlns="${MAIN}"><fonts count="4"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><sz val="10"/><color rgb="FF333333"/><name val="Arial"/><family val="2"/></font><font><b/><sz val="16"/><color rgb="FF1F6A4D"/><name val="Calibri"/><family val="2"/></font></fonts>` +
      `<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F6A4D"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF8DC"/><bgColor indexed="64"/></patternFill></fill></fills>` +
      `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${['left', 'right', 'top', 'bottom'].map((b) => `<${b} style="thin"><color rgb="FFBBBBBB"/></${b}>`).join('')}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xf(1, 2, 1, ' applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>')}${xf(2, 0, 1, '/>')}${xf(2, 0, 1, ' applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>')}` +
      `${xf(2, 3, 1, ' applyAlignment="1" applyProtection="1"><alignment horizontal="center"/><protection locked="0"/></xf>')}${xf(2, 3, 1, ' applyProtection="1"><protection locked="0"/></xf>')}${xf(3, 0, 0, '/>')}</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="1"><dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf></dxfs></styleSheet>`,
    'xl/calcChain.xml': X + `<calcChain xmlns="${MAIN}"><c r="D2" i="2"/><c r="D2" i="3"/></calcChain>`,
  };
  parts['xl/sharedStrings.xml'] = X + `<sst xmlns="${MAIN}" count="${strings.length}" uniqueCount="${strings.length}">` + strings.map((t) => `<si><t>${t.replace(/&/g, '&amp;')}</t></si>`).join('') + '</sst>';
  parts['[Content_Types].xml'] = X + `<Types xmlns="${OX}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="${ct('spreadsheetml.sheet.main')}"/>` + [1, 2, 3].map((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="${ct('spreadsheetml.worksheet')}"/>`).join('') +
    ['styles', 'sharedStrings', 'calcChain'].map((n) => `<Override PartName="/xl/${n}.xml" ContentType="${ct('spreadsheetml.' + n)}"/>`).join('') + `<Override PartName="/xl/drawings/drawing1.xml" ContentType="${ct('drawing')}"/></Types>`;
  return parts;
}
const styledBook = (opts) => file('Halvorsen_Supplier_Questionnaire.xlsx', XLSX_MIME, zip(styledParts(opts)));

async function build(lib) {
  const F = {};
  F.kbTxt = file('kb-security.txt', 'text/plain',
    `${SENT.txt} using hardware-backed key ceremonies. Our ${SENT.unicode} data centre hosts the primary region. Access reviews for privileged accounts run monthly.\n`);
  F.kbMd = file('kb-architecture.md', 'text/markdown',
    `# Architecture\n\n${SENT.md} within ninety seconds. Disaster recovery uses warm standby with a four hour recovery time objective.\n`);
  F.kbPdf = file('kb-retention.pdf', 'application/pdf', makePdf([
    SENT.pdf + '.',
    'Backup encryption uses AES-256 with customer-managed keys.',
  ]));
  F.kbDocx = file('kb-onboarding.docx', DOCX_MIME, Buffer.from(await lib.evaluate(
    (p) => window.E2E.makeDocx(p),
    [SENT.docx + '.', 'Customer success managers run weekly check-ins during onboarding.']), 'base64'));
  F.kbXlsx = file('kb-sla.xlsx', XLSX_MIME, Buffer.from(await lib.evaluate(
    (s) => window.E2E.makeXlsx(s),
    [
      { name: 'Overview', aoa: [['Metric', 'Value'], [SENT.xlsx, '99.95 percent']] },
      { name: 'Support', aoa: [['Tier', 'Response'], ['Gold', 'one hour']] },
    ]), 'base64'));
  F.kbCsv = file('kb-escalation.csv', 'text/csv',
    `${SENT.csv},Brindle escalation path,Tier 3\nsecond,row,here\n`);

  /* RFP fixtures ------------------------------------------------------------------ */
  F.rfpPdf = file('acme-rfp.pdf', 'application/pdf', makePdf([
    'PDFRFP-SENTINEL Acme Corp Request for Proposal 2026-014',
    '3.1 Do you encrypt customer data at rest and in transit?',
    '3.2 Describe your incident response process and notification times.',
    '3.3 Provide your pricing model and contract term options.',
  ]));
  F.rfpDocx = file('acme-rfp.docx', DOCX_MIME, Buffer.from(await lib.evaluate(
    (p) => window.E2E.makeDocx(p),
    ['DOCXRFP-SENTINEL Northwind Tender Reference 77',
      '4.1 Do you hold a current SOC 2 Type II report?',
      '4.2 Describe how tenant data is isolated.']), 'base64'));
  F.rfpCsv = file('security-questionnaire.csv', 'text/csv',
    'Ref,Question,Response\n' +
    '1,"Do you support SSO, SAML and SCIM provisioning?",\n' +
    '2,"Describe your backup and recovery procedures for customer data.",\n' +
    '3,"Provide your standard licence and pricing structure.",\n');

  /* Title block of three single-cell rows above the header, then a blank-ish spacer row
     inside the table. The table does NOT start at A1. A second sheet exists so sheet
     auto-selection is exercised. */
  const titleBlock = [
    ['Acme Corp Security Questionnaire 2026'],
    ['Issued 1 September 2026'],
    ['Return completed responses by 30 September 2026'],
  ];
  const table = [['Ref', 'Question', 'Response'], ...XLSX_RFP_ROWS.map((r) => [r[0], r[1], null])];
  F.rfpXlsxTitle = file('acme-questionnaire.xlsx', XLSX_MIME, Buffer.from(await lib.evaluate(
    (s) => window.E2E.makeXlsx(s),
    [
      { name: 'Instructions', aoa: [['Read the instructions before answering.']] },
      { name: 'Questionnaire', aoa: [...titleBlock, ...table] },
    ]), 'base64'));
  /* Same questionnaire but the whole block (title, header, rows) sits at column C. */
  F.rfpXlsxOffset = file('offset-questionnaire.xlsx', XLSX_MIME, Buffer.from(await lib.evaluate(
    (s) => window.E2E.makeXlsx(s),
    [{ name: 'Questionnaire', origin: 'C1', aoa: [...titleBlock, ...table] }]), 'base64'));
  /* Legacy binary .xls (BIFF8): the file pickers accept it, so both paths are exercised. */
  F.kbXls = file('kb-legacy.xls', 'application/vnd.ms-excel', Buffer.from(await lib.evaluate(
    (s) => window.E2E.makeXlsx(s, 'xls'),
    [{ name: 'Ledger', aoa: [['Item', 'Note'], ['KBXLS-SENTINEL Pemberton legacy ledger', 'archived']] }]), 'base64'));
  F.rfpXls = file('legacy-questionnaire.xls', 'application/vnd.ms-excel', Buffer.from(await lib.evaluate(
    (s) => window.E2E.makeXlsx(s, 'xls'),
    [{ name: 'Questionnaire', aoa: [...titleBlock, ...table] }]), 'base64'));
  /* The sheet's used range itself starts at C4 (no cells above the header, e.g. the title block
     is an image or header/footer): !ref is "C4:E9", so any code that re-bases rows and columns
     onto the used range is off by 3 rows and 2 columns. This is the layout a past bug broke. */
  F.rfpXlsxRefAtC4 = file('ref-at-c4.xlsx', XLSX_MIME, Buffer.from(await lib.evaluate(
    (s) => window.E2E.makeXlsx(s),
    [{ name: 'Questionnaire', origin: 'C4', ref: 'C4:E9', aoa: table }]), 'base64'));
  /* An issuer's template that is already partly filled: the response column (C) holds last
     year's answer in row 4 and a formula in row 5, carries a note in C3, and sits beside an
     "Answered (Y/N)" flag column and a "Supplier comments" column of formulas, both of which
     a header-keyword guess would pick. A merged title, column widths and comments must
     survive the round trip. */
  F.rfpXlsxFilled = file('filled-template.xlsx', XLSX_MIME, Buffer.from(await lib.evaluate(
    (s) => window.E2E.makeXlsx(s),
    [{
      name: 'Questionnaire',
      aoa: [
        ['Globex vendor questionnaire'],
        ['Ref', 'Question', 'Response', 'Answered (Y/N)', 'Supplier comments'],
        ['1', 'Do you encrypt customer data at rest?', null, 'N'],
        ['2', 'Describe your incident response process.', 'Our 2025 answer: see the attached plan.', 'N'],
        ['3', 'Provide your pricing model and contract terms.', null, 'N'],
        ['4', 'Do you hold a current SOC 2 Type II report?', null, 'N'],
      ],
      formulas: { C5: 'IF(D5="Y","See price list","")', E3: 'IF(D3="Y","ok","")', E4: 'IF(D4="Y","ok","")', E5: 'IF(D5="Y","ok","")', E6: 'IF(D6="Y","ok","")' },
      comments: { C3: 'Max 200 words', B4: 'Include notification times' },
      merges: ['A1:E1'],
      cols: [6, 48, 60, 14, 24],
    }]), 'base64'));
  return F;
}

module.exports = { build, SENT, XLSX_RFP_ROWS, STYLED_QUESTIONS, styledBook, styledParts, DOCX_MIME, XLSX_MIME };
