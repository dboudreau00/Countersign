#!/usr/bin/env node
'use strict';
/*
  README screenshots. Drives the real index.html in headless Chromium through the steps a
  person takes: a made-up vendor's documents are added, the issuer's workbook is imported from
  two sheets, twelve answers are drafted and four approved. The model is mocked; the search,
  coverage, citations and the list of unsupported claims are the app's own.

    node scripts/screenshots.js [--out <dir>] [--root <dir>]

  --out defaults to docs/screenshots in the repository. It also writes the filled workbook and
  the Word export to e2e/out. Three pictures come from elsewhere and are not made here:
  excel.png and word.png are those two files printed from Excel and Word, setup.png is the
  Windows setup window. Every name below is invented.
*/
const fs = require('fs');
const path = require('path');
const { startServer } = require('../lib/server');
const { styledBook } = require('../lib/fixtures');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 1 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(arg('--root', path.join(__dirname, '..', '..')));
const OUT = path.resolve(arg('--out', path.join(ROOT, 'docs', 'screenshots')));
const FILES = path.join(__dirname, '..', 'out');
const { chromium } = require(process.env.PLAYWRIGHT_DIR || 'playwright');

const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString();
const DOCS = [
  ['Information Security Policy v4.2.pdf', 831488, 5, `Ferrowyn Information Security Policy, version 4.2.

6.2 Encryption
Customer data at rest is encrypted with AES-256. Key material is held in a managed key service and rotated annually. Data in transit is protected with TLS 1.2 or higher on every public and internal endpoint; legacy protocols and weak cipher suites are disabled at the load balancer. Backups inherit the same encryption.

7.1 Access control
Production access requires multi-factor authentication and is reviewed every quarter. Privileged sessions are recorded.

9.4 Penetration testing
External penetration testing is conducted annually by an accredited third party, and after any major architectural change. Executive summaries are shared with customers under NDA through the trust portal.

9.6 Vulnerability management
Findings are triaged within one business day. Patching targets: critical within 7 days, high within 30 days, medium within 90 days.

11.2 Incident response
A named incident commander runs every severity 1 event through detection, triage, containment, eradication and recovery. Affected customers are notified within 48 hours of confirming an incident that involves their data, followed by a written root-cause report.`],
  ['SOC 2 Type II Report 2026.pdf', 2411724, 5, `Independent service auditor's report on controls relevant to security, availability and confidentiality.
Ferrowyn's SOC 2 Type II examination covers the period 1 January 2025 to 31 December 2025. The report was issued with no exceptions noted.
The full report is available to customers and prospects under NDA. A bridge letter covering the period since the report end date is available on request.
Controls tested include logical access, change management, encryption of data at rest and in transit, vulnerability management, incident response and vendor management.`],
  ['Platform Architecture Overview.docx', 499712, 5, `Platform Architecture Overview.
Hosting and regions. The platform runs in two regions: United States (Virginia) and European Union (Frankfurt). Customers choose their data residency region at onboarding, on every plan. Customer data, backups and logs stay in the chosen region.
Identity. SAML 2.0 single sign-on works with any standards-compliant identity provider. SCIM 2.0 provisioning and de-provisioning is available for Enterprise tenants, including group-to-role mapping.
Network. All service-to-service traffic uses TLS 1.2 or higher. Tenants are isolated at the application and database layers.`],
  ['Data Processing Addendum.docx', 200704, 6, `Data Processing Addendum.
Ferrowyn processes customer personal data only on documented instructions from the customer, in line with GDPR Article 28.
Retention and deletion. At contract termination customers can export their data for 30 days. Customer data is then deleted from production systems within 30 days, and from backups within 90 days. A deletion certificate is available on request.
Sub-processors. Ferrowyn maintains a public list of sub-processors and gives customers 30 days' notice before adding one.`],
  ['Business Continuity and DR Plan.pdf', 655360, 6, `Business Continuity and Disaster Recovery Plan.
Recovery objectives: recovery point objective (RPO) of 1 hour and recovery time objective (RTO) of 4 hours.
The platform runs a warm standby in a second availability zone of each region. Disaster recovery tests run twice a year and results are reviewed by the security committee.`],
  ['Prior RFP - Larkspur Health 2025.xlsx', 350208, 9, `## Sheet: Responses
Ref,Question,Response
41,Can penetration test results be shared?,Pen test executive summary shared under mutual NDA on request.
52,Do you sign a Business Associate Agreement?,Yes. We sign Business Associate Agreements for HIPAA workloads on the Enterprise plan.
58,Where is customer data hosted?,United States (Virginia) or European Union (Frankfurt) at the customer's choice.`],
  ['Service Level Agreement.md', 38912, 9, `# Service Level Agreement
## Availability
Ferrowyn commits to 99.95% monthly uptime for the production service.
## Service credits
Below 99.95% the customer receives a 10% service credit; below 99.0% a 25% service credit.
## Support
Severity 1 issues receive a response within 1 hour, around the clock.`],
  ['Sub-processor List.csv', 9216, 11, `Sub-processor,Purpose,Location
Stratacore Cloud,Infrastructure hosting,United States and European Union
Mailvane,Transactional email delivery,United States
Helpwick,Customer support desk,European Union`],
].map(([name, size, age, text]) => ({ id: 'demo-' + name.replace(/\W+/g, '-'), name, type: name.split('.').pop(), size, chars: text.length, text, added: daysAgo(age) }));

const RFP = {
  Security: [
    ['1.1', 'Describe how customer data is encrypted at rest and in transit.'],
    ['1.2', 'Do you support SAML 2.0 single sign-on and SCIM user provisioning?'],
    ['1.3', 'How frequently are third-party penetration tests performed, and can results be shared under NDA?'],
    ['1.4', 'Describe your vulnerability management and patching SLAs by severity.'],
    ['1.5', 'Provide your current SOC 2 Type II report or bridge letter.'],
    ['1.6', 'Are you FedRAMP authorized? If not, describe your roadmap.'],
    ['1.7', 'Describe your incident response process and customer notification timelines.'],
  ],
  'Data and service': [
    ['2.1', 'In which regions is customer data stored, and can customers choose data residency?'],
    ['2.2', 'Describe your data retention and deletion process at contract termination.'],
    ['2.3', 'Do you sign Business Associate Agreements (BAAs) for HIPAA-covered data?'],
    ['2.4', 'Describe your controls for processing payment card data under PCI DSS.'],
    ['2.5', 'What uptime do you commit to, and what service credits apply?'],
  ],
};
const ANSWERS = {
  '1.1': 'All customer data is encrypted at rest with AES-256, using keys held in a managed key service and rotated every year. Data in transit is protected with TLS 1.2 or higher on every public and internal endpoint, and legacy protocols and weak cipher suites are disabled.\n\nBackups inherit the same encryption.',
  '1.2': 'Yes. Ferrowyn supports SAML 2.0 single sign-on with any standards-compliant identity provider. SCIM 2.0 provisioning and de-provisioning is available on the Enterprise plan, including group-to-role mapping.',
  '1.3': 'An independent CREST-accredited firm performs a full application and infrastructure penetration test at least once a year and after any major architectural change. An executive summary of the most recent test is available to customers and prospects under NDA through our trust portal.',
  '1.4': 'Findings are triaged within one business day. Our patching targets by severity are:\n\n- **Critical:** within 7 days\n- **High:** within 30 days\n- **Medium:** within 90 days',
  '1.5': 'Yes. Our SOC 2 Type II report covers 1 January to 31 December 2025 and was issued with no exceptions. We share the full report under NDA, and a bridge letter covering the period since is available on request.',
  '1.6': 'Ferrowyn is not FedRAMP authorized today. We can confirm our plans for US public-sector hosting on request.',
  '1.7': 'A named incident commander runs every severity 1 event through detection, triage, containment, eradication and recovery. We notify affected customers within 48 hours of confirming an incident that involves their data, followed by a written root-cause report.',
  '2.1': 'Customer data is stored in the region the customer selects at onboarding: United States (Virginia) or European Union (Frankfurt). Data, backups and logs stay in that region, and customers on every plan can choose their residency.',
  '2.2': 'At contract termination customers can export their data for 30 days. We then delete it from production systems within 30 days and from backups within 90 days. A deletion certificate is available on request.',
  '2.3': 'Yes. We sign Business Associate Agreements for HIPAA workloads on the Enterprise plan.',
  '2.4': 'Ferrowyn does not store, process or transmit payment card data, so PCI DSS does not apply to the platform. Subscription payments are handled by our billing provider.',
  '2.5': 'We commit to 99.95% monthly uptime for the production service. Below 99.95% the customer receives a 10% service credit, and below 99.0% a 25% service credit.',
};
const APPROVE = ['1.1', '1.5', '1.7', '2.2'];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(FILES, { recursive: true });
  const srv = await startServer({ root: ROOT, harnessDir: path.join(__dirname, '..'), port: 18849 });
  const browser = await chromium.launch();
  const provider = async (ctx) => ctx.route('https://api.anthropic.com/**', async (route) => {
    const prompt = (JSON.parse(route.request().postData() || '{}').messages || [{}])[0].content || '', ref = (/RFP QUESTION \(([^)]*)\)/.exec(prompt) || [])[1];
    await new Promise((r) => setTimeout(r, ref ? 60 : 1400));
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: ANSWERS[ref] || 'ready' }], stop_reason: 'end_turn' }) }).catch(() => {});
  });
  async function open(opts) {
    const ctx = await browser.newContext({ deviceScaleFactor: 2, colorScheme: 'light', acceptDownloads: true, reducedMotion: 'reduce', ...opts });
    await provider(ctx);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => { console.error('page error:', e.message); process.exitCode = 1; });
    await page.goto(srv.origin + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    await page.evaluate(() => { S.settings.key = 'sk-demo'; syncProvider(); });
    return page;
  }
  const quiet = async (page) => { await page.mouse.move(0, 0); await page.evaluate(() => { _toastQ.length = 0; nextToast(); document.activeElement.blur(); }); };
  const shot = async (page, name, target = page) => { await quiet(page); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(250); await target.screenshot({ path: path.join(OUT, name + '.png') }); };
  const item = (page, ref) => page.locator('#ledger .q-item', { has: page.locator('.q-num', { hasText: new RegExp('^' + ref.replace('.', '\\.') + '$') }) });
  const save = async (page, name) => { const [d] = await Promise.all([page.waitForEvent('download'), page.click('#download-btn')]); await d.saveAs(path.join(FILES, name)); };

  const page = await open({ viewport: { width: 1280, height: 832 } });
  const ws = { app: 'countersign', version: 3, docs: DOCS, questions: [] };
  await page.setInputFiles('#ws-import-input', { name: 'countersign-data.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(ws)) });
  await page.waitForFunction((n) => document.querySelectorAll('#doc-list tbody tr').length === n, DOCS.length);
  await shot(page, 'knowledge-base');

  await page.click('#nav-workspace');
  const book = styledBook({ questions: RFP });
  await page.setInputFiles('#rfp-file-input', { name: book.name, mimeType: book.mimeType, buffer: book.buffer });
  await page.waitForFunction(() => !!intake.wb);
  await page.selectOption('#map-sheet', 'Security');
  await shot(page, 'intake');
  await page.selectOption('#map-sheet', { index: 0 });
  await page.click('#map-import');
  const total = Object.values(RFP).flat().length;
  await page.waitForFunction((n) => S.questions.length === n, total);
  await page.click('#nav-export');
  await page.fill('#exp-title', 'Response to Halvorsen Freight');
  await page.fill('#exp-company', 'Ferrowyn Software Ltd.');
  await page.click('#nav-workspace');
  await page.click('#generate-all');
  await page.waitForFunction(() => !run.active && S.questions.every((q) => q.answer));
  for (const ref of APPROVE) { await item(page, ref).click(); await page.click('#answer-panel [data-approve]'); }
  await item(page, '1.3').click();
  await page.evaluate(() => { document.getElementById('q-scroll').scrollTop = 0; });
  await shot(page, 'responses');
  await page.click('[data-src="0"]');
  await shot(page, 'source');
  await page.click('#source-close');
  await page.click('#run-gaps');
  await page.waitForFunction(() => !checking);
  await item(page, '2.4').click();
  await shot(page, 'gaps');

  await page.click('#nav-export');
  await shot(page, 'export');
  await save(page, 'filled.xlsx');
  await page.click('.fmt-card[data-fmt="docx"]');
  await save(page, 'response.docx');

  // the settings sheet, as tall as its first two sections
  await page.click('#open-settings');
  await page.click('#ai-test');
  await page.waitForFunction(() => /Working/.test(document.getElementById('ai-status').textContent));
  const height = await page.evaluate(() => Math.ceil(document.querySelector('.sheet-head').offsetHeight + [...document.querySelector('#settings-dialog .sheet-body').children].slice(0, 2).reduce((a, c) => a + c.offsetHeight, 0)));
  await page.setViewportSize({ width: 1280, height });
  await shot(page, 'settings', page.locator('#settings-dialog'));
  await page.click('#settings-close');
  await page.setViewportSize({ width: 1280, height: 832 });

  await page.click('#theme-toggle');
  await page.click('#nav-workspace');
  await page.click('[data-filter="all"]');
  await item(page, '1.1').click();
  await page.evaluate(() => { document.getElementById('q-scroll').scrollTop = 0; });
  await shot(page, 'responses-dark');

  // three phone screens side by side
  const state = await page.evaluate(async () => { const s = await workspaceSnapshot(); return JSON.stringify(s); });
  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await phone.setInputFiles('#ws-import-input', { name: 'countersign-data.json', mimeType: 'application/json', buffer: Buffer.from(state) });
  await phone.waitForFunction((n) => S.questions.length === n, total);
  const frames = [];
  const grab = async () => { await quiet(phone); await phone.waitForTimeout(250); frames.push((await phone.screenshot()).toString('base64')); };
  await phone.click('#nav-workspace'); await grab();
  await item(phone, '1.3').click(); await grab();
  await phone.click('#nav-export'); await phone.evaluate(() => scrollTo(0, 0)); await grab();
  const sheet = await browser.newPage({ viewport: { width: 1290, height: 892 }, deviceScaleFactor: 2 });
  await sheet.setContent(`<body style="margin:0;display:flex;gap:36px;padding:24px;background:#E9E7E0">${frames.map((f) => `<img style="width:390px;height:844px;border-radius:26px;box-shadow:0 0 0 1px #cfccc3" src="data:image/png;base64,${f}">`).join('')}</body>`);
  await sheet.waitForTimeout(200);
  await sheet.screenshot({ path: path.join(OUT, 'phone.png') });

  await browser.close();
  srv.server.close();
  for (const f of fs.readdirSync(OUT).filter((x) => x.endsWith('.png'))) console.log(f, Math.round(fs.statSync(path.join(OUT, f)).size / 1024) + ' KB');
})().catch((e) => { console.error(e); process.exit(1); });
