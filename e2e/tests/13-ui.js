'use strict';
/* The screens themselves: filters and navigation, writing by hand, search, the intake, names,
   the export summary, the phone's list-then-answer flow, keyboard, names and contrast. */
const { DOCS, Q_COVERED, Q_ARCH, Q_GAP, q } = require('../lib/common');

const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true };

module.exports = (test) => {
  test('ui.filters-navigation-and-hand-written-answers', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: DOCS(), questions: [Q_COVERED(), Q_ARCH(), Q_GAP(), q('D1', 'Describe your onboarding plan for new customers.')] });
    await app.goPage('workspace');
    await app.generateRow(0);           // A1: well covered
    await app.generateRow(2);           // C1: nothing in the sources, so a gap
    await app.approve(0);
    const counts = await app.page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-filter]')].map((b) => [b.dataset.filter, +b.querySelector('.n').textContent])));
    t.eq('filter counts: all, to draft, review, gaps, approved', counts, { all: 4, todraft: 2, review: 0, gap: 1, approved: 1 });
    t.eq('the header sums it up', await app.page.textContent('#seg-legend'), '1 approved · 1 gap · 2 to draft');
    t.eq('"Draft remaining" counts the questions without an answer', await app.page.textContent('#todo-count'), '2');
    t.eq('the navigation shows approved over total', await app.page.textContent('#nav-meta-workspace'), '1/4');
    await app.filter('todraft');
    t.eq('"To draft" lists only the unanswered questions', await app.page.$$eval('#ledger [data-qid] .q-num', (e) => e.map((x) => x.textContent)), ['B1', 'D1']);
    t.check('and the panel follows the list', ['B1', 'D1'].includes(await app.page.textContent('#answer-panel .a-ref')));
    await app.filter('review');
    t.match('an empty filter says so', await app.page.textContent('#ledger'), /Nothing is waiting for review/);

    await app.openRow(1);
    await app.page.click('#answer-panel [data-step="1"]');
    t.eq('"Next question" moves to the following question', await app.page.textContent('#question-heading'), Q_GAP().text);
    await app.page.click('#answer-panel [data-step="-1"]');
    t.eq('"Previous question" moves back', await app.page.textContent('#question-heading'), Q_ARCH().text);
    await app.openRow(0);
    t.check('the first question has no previous one', await app.page.isDisabled('#answer-panel [data-step="-1"]'));

    const gap = await app.openRow(2);
    t.match('a gap explains itself in the answer panel and names what is missing', await gap.locator('.callout').first().textContent(), /don't fully answer this[\s\S]*helicopter/);

    const p = await app.openRow(3);
    t.eq('an unanswered question offers a draft or a hand-written answer', [await p.locator('[data-gen]').count(), await p.locator('[data-write]').count()], [1, 1]);
    await p.locator('[data-write]').click();
    t.check('"Write it yourself" opens an empty answer box with the cursor in it', await app.page.evaluate(() => document.activeElement.dataset.ans !== undefined && document.activeElement.value === ''));
    t.check('with nothing written there is nothing to approve', !(await p.locator('[data-approve]').isVisible()));
    await app.page.keyboard.type('Onboarding takes two weeks with a named manager.');
    t.match('the word count follows the typing', await app.page.textContent('#word-count'), /^8 of \d+ words$/);
    await p.locator('[data-approve]').click();
    const rows = await app.ledger();
    t.eq('the hand-written answer is kept and approved', [rows[3].answer, rows[3].status], ['Onboarding takes two weeks with a named manager.', 'approved']);
  });

  test('ui.search', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: DOCS(), questions: Array.from({ length: 12 }, (_, i) => q('N' + (i + 1), i === 7 ? 'Do you support Brindle single sign-on?' : `Plain question ${i + 1}?`)) });
    await app.page.fill('#doc-search', 'ARCH');
    t.eq('sources: by name, ignoring case', (await app.docRows()).map((r) => r.name), ['kb-architecture.md']);
    await app.page.fill('#doc-search', 'nothing-like-this');
    t.match('no match says so', await app.page.textContent('#doc-list'), /No sources match “nothing-like-this”/);
    await app.page.fill('#doc-search', '');
    t.eq('clearing it shows every source again', (await app.docRows()).length, 2);
    await app.goPage('workspace');
    await app.page.fill('#q-search', 'brindle');
    t.eq('questions: by text', await app.page.$$eval('#ledger .q-num', (e) => e.map((x) => x.textContent)), ['N8']);
    await app.page.fill('#q-search', 'n12');
    t.eq('or by number', await app.page.$$eval('#ledger .q-num', (e) => e.map((x) => x.textContent)), ['N12']);
  });

  test('ui.intake-flow-and-names', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.goPage('workspace');
    t.check('with no questions, Responses opens on the RFP intake', await app.page.isVisible('#extract-btn') && !(await app.page.isVisible('#resp-view')));
    t.check('with nothing to go back to, there is no way back', !(await app.page.isVisible('#close-intake')));
    await app.page.fill('#rfp-paste', 'Section 1. 1.1 Do you encrypt customer data at rest? 1.2 Describe your disaster recovery architecture. 2.1 Provide your pricing model.');
    await app.extract();
    await app.waitLedger(3);
    t.check('after extraction the questions are shown, not the intake', await app.page.isVisible('#resp-view') && !(await app.page.isVisible('#extract-btn')));
    t.eq('numbered refs are grouped by section', await app.page.$$eval('#ledger .q-sec', (e) => e.map((x) => x.textContent)), ['Section 1', 'Section 2']);
    t.eq('the first new question is selected', await app.page.textContent('#question-heading'), 'Do you encrypt customer data at rest?');
    await app.page.click('#open-intake');
    t.check('"Add questions" reopens the intake, with a way back', await app.page.isVisible('#extract-btn') && await app.page.isVisible('#close-intake'));
    await app.page.click('#close-intake');
    t.check('"Back to responses" returns to the list', await app.page.isVisible('#resp-view'));
    await app.goPage('export');
    await app.page.fill('#exp-title', 'Brindle Logistics Response');
    t.eq('the proposal title names the RFP everywhere, and the file', [await app.page.textContent('#ws-name'), await app.page.textContent('#rfp-title'), await app.page.textContent('#exp-file')], ['Brindle Logistics Response', 'Brindle Logistics Response', 'Brindle_Logistics_Response.docx']);
    t.match('the export summary says what is left', await app.page.textContent('#exp-note'), /3 without an answer and left out\. Review responses/);
    t.check('the issuer\'s own file is not offered without an imported spreadsheet', await app.page.isDisabled('#fmt-roundtrip input'));
    await app.page.click('.fmt-card[data-fmt="csv"]');
    t.eq('the button and the file name follow the format', [await app.page.textContent('#download-label'), await app.page.textContent('#exp-file')], ['Export CSV', 'Brindle_Logistics_Response.csv']);
    await app.page.waitForTimeout(350);
    await app.saved();
    await app.reload();
    t.eq('the title survives a reload', [await app.page.inputValue('#exp-title'), await app.page.textContent('#rfp-title')], ['Brindle Logistics Response', 'Brindle Logistics Response']);
  });

  test('ui.phone-list-then-answer', async (t) => {
    const app = await t.app({ context: PHONE });
    await app.goto();
    await app.seed({ docs: DOCS(), questions: [Q_COVERED(), Q_ARCH()] });
    await app.goPage('workspace');
    t.check('on a phone the list shows first, without the answer panel', await app.page.isVisible('#ledger [data-qid]') && !(await app.page.isVisible('#answer-panel .a-q')));
    await app.page.locator('#ledger [data-qid]').nth(1).click();
    t.check('tapping a question shows its answer instead of the list', await app.page.isVisible('#answer-panel .a-q') && !(await app.page.isVisible('#ledger')));
    t.eq('the right question is open', await app.page.textContent('#question-heading'), Q_ARCH().text);
    await app.page.click('#answer-panel [data-gen]');
    await app.settled();
    const box = await app.page.evaluate(() => { const b = document.getElementById('answer-box'); return [b.scrollHeight - b.clientHeight, document.querySelector('.a-foot').getBoundingClientRect().bottom - innerHeight]; });
    t.check('the whole answer is visible, not a clipped box, and Approve is on screen', box[0] <= 1 && box[1] <= 1, box.join(', '));
    await app.page.click('#answer-panel [data-back]');
    t.check('"Questions" goes back to the list', await app.page.isVisible('#ledger [data-qid]') && !(await app.page.isVisible('#answer-panel .a-q')));
  });

  test('a11y.keyboard-and-focus', async (t) => {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: DOCS(), questions: [Q_COVERED(), Q_ARCH(), Q_GAP()] });
    await app.goPage('workspace');
    const item = (i) => app.page.locator('#ledger [data-qid]').nth(i);
    await item(0).focus();
    await app.page.keyboard.press('ArrowDown');
    await app.page.keyboard.press('Enter');
    t.eq('arrows walk the list and Enter opens a question', [await item(1).getAttribute('aria-current'), await app.page.textContent('#question-heading')], ['true', Q_ARCH().text]);
    await app.page.focus('#open-settings');
    await app.page.keyboard.press('Enter');
    t.check('Settings takes the focus', await app.page.evaluate(() => document.getElementById('settings-dialog').contains(document.activeElement)));
    for (let i = 0; i < 40; i++) await app.page.keyboard.press('Tab');
    t.check('Tab stays out of the page behind it', await app.page.evaluate(() => document.activeElement === document.body || document.getElementById('settings-dialog').contains(document.activeElement)));
    await app.page.keyboard.press('Escape');
    t.eq('Escape closes it and the focus goes back to where it was', [await app.settingsOpen(), await app.page.evaluate(() => document.activeElement.id)], [false, 'open-settings']);
    await app.openIntake();
    await app.page.click('#add-q-btn');
    await app.page.keyboard.type('Typed with the keyboard only?');
    await app.page.keyboard.press('Control+Enter');
    await app.waitLedger(4);
    t.pass('Ctrl+Enter confirms a dialog with a text area');
  });

  /* Every control has a name, every text meets WCAG AA against what is behind it. */
  const audit = () => {
    const out = [], seen = new Set();
    const rgb = (s) => { const m = (s.match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number); return [m[0], m[1], m[2], m[3] === undefined ? 1 : m[3]]; };
    const over = (f, b, a = f[3]) => [0, 1, 2].map((i) => f[i] * a + b[i] * (1 - a)).concat(1);
    const lum = (c) => { const [r, g, b] = c.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const behind = (e) => { const list = []; for (let p = e; p; p = p.parentElement) { const c = rgb(getComputedStyle(p).backgroundColor); if (c[3]) { list.push(c); if (c[3] === 1) break; } } return list.reverse().reduce((b, c) => over(c, b), [255, 255, 255, 1]); };
    const shown = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility === 'visible' && s.display !== 'none'; };
    const root = document.querySelector('dialog[open]') || document.body;
    for (const e of root.querySelectorAll('*')) {
      if (!shown(e) || e.closest('.sr-only')) continue;
      if (e.matches('button,input:not([type=file]),select,textarea,[role=button]')) {
        const label = e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(' ').map((id) => (document.getElementById(id) || {}).textContent || '').join(' ') || (e.labels && [...e.labels].map((l) => l.textContent).join(' ')) || (e.matches('button,[role=button]') ? e.textContent : '') || e.title;
        if (!label.trim()) out.push('no name: ' + e.outerHTML.slice(0, 90));
      }
      const text = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || (e.matches('input:not([type=checkbox],[type=radio],[type=file]),textarea,select'));
      if (!text || e.disabled || e.closest('button:disabled,.disabled,.off,option,script,style,noscript')) continue;
      const s = getComputedStyle(e), bg = behind(e);
      let alpha = 1; for (let p = e; p && p !== root; p = p.parentElement) alpha *= +getComputedStyle(p).opacity;
      const big = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && +s.fontWeight >= 700), fg = rgb(s.color), v = ratio(over(fg, bg, fg[3] * alpha), bg);
      const key = `${s.color}|${bg}|${alpha.toFixed(2)}`;
      if (v < (big ? 3 : 4.5) && !seen.has(key)) { seen.add(key); out.push(`contrast ${v.toFixed(2)}: “${e.textContent.trim().slice(0, 30)}” ${e.className || e.id}`); }
      if (parseFloat(s.fontSize) < 12) out.push(`text under 12px: ${s.fontSize} “${e.textContent.trim().slice(0, 30)}”`);
    }
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id), twice = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (twice.length) out.push('ids used twice: ' + twice);
    return out;
  };
  for (const theme of ['light', 'dark']) {
    test(`a11y.names-and-contrast.${theme}`, async (t) => {
      const app = await t.app({ key: false, context: { colorScheme: theme, reducedMotion: 'reduce' } });
      await app.goto();
      const look = async (where) => t.eq(where, await app.page.evaluate(audit), []);
      await look('empty knowledge base');
      await app.seed({ docs: DOCS(), questions: [
        q('1.1', 'A drafted one', { answer: 'We are ISO 27001 certified. ' + 'word '.repeat(400), status: 'generated', sources: ['kb-security.txt'], quotes: [{ doc: 'kb-security.txt', text: 'Zyphron attestation is performed quarterly' }], coverage: 0.9, unsupported: ['ISO 27001'] }),
        q('1.2', 'A gap', { answer: 'Hedged.', status: 'generated', coverage: 0.1, missing: ['helicopter'] }), q('1.3', 'Partly covered', { answer: 'Some.', status: 'approved', coverage: 0.5 }),
        q('2.1', 'A failed one', { status: 'error', error: 'Claude API 500: upstream exploded' }), q('2.2', 'Not drafted yet'), ...Array.from({ length: 6 }, (_, i) => q('3.' + i, 'Filler ' + i)),
      ] });
      await look('knowledge base');
      await app.goPage('workspace');
      for (let i = 0; i < 5; i++) { await app.openRow(i); await look('question ' + (i + 1)); }
      await app.page.click('#answer-panel [data-edit]');
      await look('editing a question');
      await app.page.click('#answer-panel [data-edit-cancel]');
      await app.filter('gap');
      await look('gaps');
      await app.openRow(0);
      await app.page.click('[data-src="0"]');
      await look('source viewer');
      await app.page.click('#source-close');
      await app.page.click('#open-intake');
      await app.rfpFile(t.F.rfpXlsxTitle);
      await look('intake with a spreadsheet');
      await app.page.click('#add-q-btn');
      await look('a dialog');
      await app.dialog(false);
      await app.page.click('#rfp-menu-btn');
      await look('RFP menu');
      await app.page.keyboard.press('Escape');
      await app.goPage('export');
      await app.page.click('details.preview summary');
      await look('export');
      await app.page.click('#download-btn');
      await app.openSettings();
      for (const p of ['claude-key', 'openai', 'engine']) { await app.page.check(`input[name="provider"][value="${p}"]`); await look('settings, ' + p); }
      await app.page.evaluate(() => toast('An error message', true));
      await app.page.waitForFunction(() => getComputedStyle(document.getElementById('toast')).opacity === '1');
      t.eq('an error message', await app.page.evaluate((f) => new Function('return (' + f + ')()')(), audit.toString()), []);
    });
  }
};
