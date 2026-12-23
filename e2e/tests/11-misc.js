'use strict';
/* Narrow screens, and what must survive a page that keeps redrawing itself. */
const path = require('path');
const { DOCS, Q_COVERED, Q_ARCH, Q_GAP, q, doc } = require('../lib/common');
const { anthropicMessage, defaultAnswerText } = require('../lib/mocks');

module.exports = (test) => {
  // what sticks out past the right edge, ignoring anything inside a box that scrolls sideways
  const overflow = () => {
    const w = document.documentElement.clientWidth;
    const scrolls = (e) => { for (let p = e.parentElement; p; p = p.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX) && p.getBoundingClientRect().right <= w + 1) return true; return false; };
    const bad = [...document.querySelectorAll('body *')].filter((e) => {
      const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
      return r.width > 0 && r.right > w + 1 && cs.visibility !== 'hidden' && !scrolls(e);
    }).slice(0, 5).map((e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/)[0] : ''} right=${Math.round(e.getBoundingClientRect().right)}`);
    return { page: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), w, bad };
  };
  const longName = 'Information-Security-Policy-and-Acceptable-Use-Standard-for-All-Contractors-2026-final-v3.txt';

  for (const [size, screen] of [['phone', { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }], ['tablet', { viewport: { width: 768, height: 1024 } }], ['small-laptop', { viewport: { width: 1024, height: 700 } }]]) {
    test(`layout.${size}-has-no-sideways-scroll`, async (t) => {
      // Firefox has no mobile mode in Playwright: there it is a narrow window
      const context = t.h.browser.browserType().name() === 'firefox' ? { ...screen, isMobile: undefined } : screen;
      const app = await t.app({ context: { ...context, reducedMotion: 'reduce' } });      // measured at rest, not mid-slide
      await app.goto();
      const check = async (where) => {
        if (process.env.LAYOUT_SHOTS) await app.page.screenshot({ path: path.join(process.env.LAYOUT_SHOTS, `${size}-${where.replace(/\W+/g, '-')}.png`) });
        const o = await app.page.evaluate(overflow);
        t.check(`${where}: nothing wider than the ${o.w}px screen`, o.page <= o.w && !o.bad.length, JSON.stringify(o));
      };
      await check('empty knowledge base');
      await app.seed({
        docs: [doc(longName, 'Customer data is encrypted at rest with AES-256 and in transit with TLS 1.3.'), ...DOCS()],
        questions: [
          q('SEC-ACCESS-CONTROL-2026-01', 'Describe how your platform enforces least-privilege access: https://example.test/requirements/access-control/least-privilege-and-break-glass-accounts',
            { answer: 'Access is granted per role. ISO 27001 certified.', status: 'generated', sources: [longName], quotes: [{ doc: longName, text: 'Customer data is encrypted at rest with AES-256.' }], coverage: 0.4, missing: ['least-privilege', 'break-glass'], unsupported: ['ISO 27001', '99.999%'] }),
          Q_COVERED(), Q_GAP(), ...Array.from({ length: 8 }, (_, i) => q('Z' + i, 'One more question to make the list scroll, number ' + i)),
        ],
      });
      await check('knowledge base');
      await app.goPage('workspace');
      await check('question list');
      await app.openRow(0);
      await check('an answer');
      await app.page.click('#answer-panel [data-edit]');
      await check('editing a question');
      await app.page.click('#answer-panel [data-edit-cancel]');
      await app.page.click('[data-src="0"]');
      await check('source viewer');
      await app.page.click('#source-close');
      if (size === 'phone') await app.page.click('[data-back]');
      await app.page.click('#run-gaps');
      await app.waitToast(/your sources/i);
      await check('gaps');
      await app.page.click('#open-intake');
      await app.rfpFile(t.F.rfpXlsxTitle);
      await check('intake with a spreadsheet');
      await app.page.click('#add-q-btn');
      await check('a dialog');
      await app.dialog(false);
      await app.page.click('#rfp-menu-btn');
      await check('RFP menu');
      await app.page.keyboard.press('Escape');
      await app.goPage('export');
      await app.page.click('details.preview summary');
      await check('export');
      await app.openSettings();
      await check('settings');
      await app.closeSettings();
      if (size !== 'phone') return;
      // a long name wraps instead of being cut off
      await app.goPage('bucket');
      const cell = await app.page.evaluate((n) => {
        const b = [...document.querySelectorAll('#doc-list .dn')].find((x) => x.textContent.trim() === n), r = b.getBoundingClientRect();
        return { right: Math.round(r.right), w: document.documentElement.clientWidth, h: Math.round(r.height) };
      }, longName);
      t.check('the long document name is on screen, wrapped onto several lines', cell.right <= cell.w && cell.h > 30, JSON.stringify(cell));
      const small = await app.page.evaluate(() => [...document.querySelectorAll('.nav-item,.rail-btn,.rfp-btn')].filter((e) => e.offsetWidth && e.offsetHeight < 36).map((e) => e.id + ' ' + e.offsetHeight));
      t.eq('the navigation is large enough to tap', small, []);
    });
  }

  const slow = (app, ms) => { app.mock.anthropic = async (req) => ({ delay: ms, json: anthropicMessage(defaultAnswerText(/RFP QUESTION \(([^)]*)\)/.exec(req.json.messages[0].content)[1])) }); };
  async function running(t, ms, questions) {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs: DOCS(), questions });
    await app.goPage('workspace');
    slow(app, ms);
    return app;
  }

  test('gen.double-click-does-not-duplicate-work', async (t) => {
    const app = await running(t, 400, [Q_COVERED(), Q_ARCH()]);
    // two presses in the same turn: the real button changes to Stop after the first
    await app.page.evaluate(() => { const b = document.getElementById('generate-all'); b.click(); b.click(); });
    await app.settled();
    t.eq('two quick presses start one run: one call per question', app.calls.anthropic.length, 2);
    t.eq('both are drafted', (await app.ledger()).map((r) => r.status), ['generated', 'generated']);
    await app.openRow(0);
    await app.page.evaluate(() => { const b = document.querySelector('#answer-panel [data-gen]'); b.click(); b.click(); });
    await app.settled();
    t.eq('the same for Redraft', app.calls.anthropic.length, 3);
  });

  test('gen.typing-survives-a-background-render', async (t) => {
    const app = await running(t, 700, [Q_COVERED(), Q_ARCH(), q('K3', 'Already answered question about onboarding.', { answer: 'Existing text', status: 'generated' })]);
    await app.page.click('#generate-all');
    await (await app.openRow(2)).locator('textarea[data-ans]').click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.type(' plus typed words');
    await app.settled();
    const info = await app.page.evaluate(() => { const a = document.activeElement; return [a.tagName, a.value, a.selectionStart]; });
    const want = 'Existing text plus typed words';
    t.eq('the text typed while answers arrived is kept, with the cursor where it was', info, ['TEXTAREA', want, want.length]);
    await app.page.waitForFunction(() => !document.querySelector('[data-ans]').dataset.dirty);   // typing is taken in after a short pause
    await app.saved();
    t.eq('and saved', (await app.storedQuestions())[2].answer, want);
  });

  test('gen.question-form-survives-a-background-render', async (t) => {
    const app = await running(t, 600, [Q_COVERED(), Q_ARCH(), q('K3', 'A question being corrected.')]);
    await app.page.click('#generate-all');
    await app.page.waitForFunction(() => S.questions[2].status === 'working');
    await app.page.click('#stop-run');
    await app.settled();
    await app.page.click('#generate-all');
    await app.openRow(0);
    await app.page.waitForFunction(() => S.questions[0].status === 'generated');
    // the form is open on a finished question while the others still arrive
    await app.page.click('#answer-panel [data-edit]');
    await app.page.fill('#q-edit-text', 'Half-written correction');
    await app.settled();
    t.eq('what was typed is still there', await app.page.inputValue('#q-edit-text'), 'Half-written correction');
  });
};
