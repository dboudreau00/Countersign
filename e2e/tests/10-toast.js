'use strict';
/* Messages, with REAL timers (the other tests shorten their display time). Times are taken
   inside the page, so a busy machine cannot make a message look shorter or longer. */
const { DOCS } = require('../lib/common');

module.exports = (test) => {
  const visible = (app) => app.page.evaluate(() => { const el = document.getElementById('toast'); return el.classList.contains('show') ? document.getElementById('toast-text').textContent : ''; });
  const say = (app, ...list) => app.page.evaluate((l) => l.forEach(([msg, err, action]) => toast(msg, !!err, action ? { label: action, run: () => { window.__ran = msg; } } : null)), list);
  /* What was on screen and for how long: [{ text, ms }], the current one last and without a time. */
  const record = (app) => app.page.evaluate(() => {
    const el = document.getElementById('toast'), now = () => (el.classList.contains('show') ? document.getElementById('toast-text').textContent : '');
    const log = window.__shown = [{ text: now(), at: performance.now() }];
    new MutationObserver(() => { const text = now(), last = log[log.length - 1]; if (text !== last.text) { last.ms = Math.round(performance.now() - last.at); log.push({ text, at: performance.now() }); } })
      .observe(el, { attributes: true, childList: true, characterData: true, subtree: true });
  });
  const shownFor = async (app, text) => {
    await app.page.waitForFunction((x) => window.__shown.some((s) => s.text === x && s.ms !== undefined), text, { timeout: 20000 });
    return app.page.evaluate((x) => window.__shown.find((s) => s.text === x).ms, text);
  };

  test('toast.an-error-keeps-its-time', async (t) => {
    const app = await t.app({ realToasts: true });
    await app.goto();
    await record(app);
    await say(app, ['Something failed', true], ['Then something routine']);
    t.eq('an error is announced at once by a screen reader', await app.page.getAttribute('#toast', 'role'), 'alert');
    const failed = await shownFor(app, 'Something failed'), routine = await shownFor(app, 'Then something routine');
    t.check('it is up for 5 seconds, whatever comes after it', failed >= 5000, failed + ' ms');
    t.check('a routine message is up for 3', routine >= 3000, routine + ' ms');
    t.eq('in the order they came, then nothing', await app.page.evaluate(() => window.__shown.map((s) => s.text)), ['', 'Something failed', 'Then something routine', '']);
  });

  test('toast.undo-appears-at-once', async (t) => {
    const app = await t.app({ realToasts: true });
    await app.goto();
    await app.seed({ docs: DOCS(), questions: [] });
    await record(app);
    // a routine message on screen, another with a button waiting, then a removal: all in one
    // task, so nothing but the page decides the order and the times
    await app.page.evaluate(() => { toast('Workspace loaded'); toast('9 answers drafted', false, { label: 'Review', run() {} }); [...document.querySelectorAll('#doc-list [data-del]')].find((b) => /kb-security\.txt/.test(b.closest('tr').textContent)).click(); });
    await app.page.waitForFunction(() => window.__shown.length > 1);
    const shown = await app.page.evaluate(() => window.__shown.slice(-2));
    t.eq('Undo is next, ahead of what was waiting', shown[1].text, 'Removed kb-security.txt');
    t.check('and at once', shown[0].ms < 1000, shown[0].ms + ' ms');
    await app.page.hover('#toast');
    await app.page.waitForTimeout(8500);
    t.eq('the pointer over it holds it', await visible(app), 'Removed kb-security.txt');
    await say(app, ['A later message']);
    await app.page.waitForTimeout(400);
    t.eq('and nothing takes its place under the pointer', await visible(app), 'Removed kb-security.txt');
    await app.page.click('#toast-action');
    t.eq('Undo works', (await app.docRows()).length, 2);
    await say(app, ['Closed by hand']);
    await app.page.waitForFunction(() => document.getElementById('toast-text').textContent === 'Closed by hand');
    await app.page.click('#toast-close');
    t.eq('a message can be dismissed', await visible(app), '');
  });
};
