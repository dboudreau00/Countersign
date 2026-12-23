'use strict';
/* Countersign Engine provider (mocked server): the shared knowledge base, answers, batches. */
const { DOCS, Q_COVERED, Q_ARCH, Q_GAP, q, ENGINE_BASE, randKey } = require('../lib/common');
const { makeDefaults } = require('../lib/mocks');

const engineCalls = (app, p) => app.calls.engine.filter((c) => c.path === p);
const except = (app, over) => { app.mock.engine = (req, a) => { const p = new URL(req.url).pathname; return over[p] ? over[p](req) : makeDefaults(a).engine(req); }; };

module.exports = (test) => {
  async function ready(t, { questions = [Q_COVERED(), Q_ARCH(), Q_GAP()], docs = [], key, setup } = {}) {
    const app = await t.app();
    if (setup) setup(app);
    await app.goto();
    await app.seed({ docs, questions });
    await app.configure({ provider: 'engine', base: ENGINE_BASE + '/', key });
    await app.page.waitForFunction(() => engine.state !== 'idle');
    return app;
  }
  const rows = async (app) => (await app.docRows()).map((d) => [d.name, d.tag]);

  test('engine.shared-knowledge-base', async (t) => {
    const TOKEN = randKey('tok-'), app = await ready(t, { docs: DOCS(), questions: [], key: TOKEN });
    t.eq('health is asked at <base>/health (trailing slash trimmed)', engineCalls(app, '/health')[0].url, ENGINE_BASE + '/health');
    await app.page.waitForFunction(() => document.querySelectorAll('#doc-list tbody tr').length === 3);
    t.eq('the list shows what the engine holds beside what is only here', await rows(app), [['kb-security.txt', 'Not on the engine'], ['kb-architecture.md', 'Not on the engine'], ['engine-kb.txt', 'On the engine']]);
    t.eq('one button sends the rest', await app.page.textContent('#engine-push-label'), 'Send 2 sources to the engine');
    await app.page.click('#engine-push');
    t.eq('and says how it went', (await app.waitToast(/^sent/i)).text, 'Sent 2 sources to the engine');
    const sent = engineCalls(app, '/ingest');
    t.eq('one /ingest per source, with its full text', sent.map((c) => [c.json.name, c.json.text.length > 40]).sort(), [['kb-architecture.md', true], ['kb-security.txt', true]]);
    t.check('the team token travels as X-Team-Token on every call but /health, never in a URL or body', app.calls.engine.filter((c) => c.path !== '/health').every((c) => c.headers['x-team-token'] === TOKEN) && !app.requests.some((r) => r.url.includes(TOKEN)) && !app.calls.engine.some((c) => c.text.includes(TOKEN)));
    await app.page.waitForFunction(() => !document.querySelector('#doc-list .tag.warn'));
    t.check('nothing is left to send', !(await app.page.isVisible('#engine-push')));
    // a file added now goes to the team at once
    await app.uploadKb([t.F.kbPdf]);
    await app.waitToast(/sent 1 source/i);
    t.check('a new file is read here and sent by itself', app.engineDocs.has('kb-retention.pdf.txt') && /KBPDF-SENTINEL/.test(app.engineDocs.get('kb-retention.pdf.txt')));
    await app.saved();
    await app.reload();
    await app.page.waitForFunction(() => engine.state === 'online');
    t.eq('after a reload each source is still matched to its copy on the engine, under its own name', (await rows(app)).sort(), [['engine-kb.txt', 'On the engine'], ['kb-architecture.md', ''], ['kb-retention.pdf', ''], ['kb-security.txt', '']]);
  });

  test('engine.view-and-remove', async (t) => {
    const app = await ready(t, { questions: [] });
    await app.page.waitForSelector('#doc-list [data-remote]');
    await app.page.click('#doc-list [data-open]');
    await app.page.waitForSelector('#source-dialog[open]');
    t.match('a document that only the engine holds can be read', await app.page.textContent('#source-text'), /Held on the server only/);
    await app.page.click('#source-close');
    await app.removeButton('engine-kb.txt').click();
    t.match('removing it asks, because others use it', await app.dialog(false), /Remove engine-kb\.txt\?.*shared/);
    t.eq('Cancel keeps it', engineCalls(app, '/forget').length, 0);
    await app.removeButton('engine-kb.txt').click();
    await app.dialog(true);
    await app.waitToast(/removed engine-kb\.txt/i);
    await app.page.waitForFunction(() => !document.querySelectorAll('#doc-list tbody tr').length);
    t.eq('it is taken off the engine', [engineCalls(app, '/forget').map((c) => c.json.name), app.engineDocs.size], [['engine-kb.txt'], 0]);
    // a source that is in both places
    await app.uploadKb([t.F.kbTxt]);
    await app.waitToast(/sent 1 source/i);
    await app.removeButton('kb-security.txt').click();
    await app.dialog(true);
    await app.waitDocs(0);
    t.eq('a source that was sent goes from both', app.engineDocs.size, 0);
    // the name the engine gives a file when it has to clean the name up
    app.engineDocs.set('SLA Policy _v2_.pdf~e58ca679.txt', 'Uptime is 99.95% a month.');
    await app.page.evaluate(() => refreshEngine());
    await app.waitDocs(1);
    t.eq('a document is listed under its own name and type', await app.page.$eval('#doc-list tbody tr', (r) => [r.querySelector('[data-open]').textContent.trim(), /\bPDF\b/.test(r.textContent)]), ['SLA Policy _v2_.pdf', true]);
  });

  test('engine.problems-are-said', async (t) => {
    const app = await ready(t, { docs: DOCS(), questions: [Q_COVERED()], setup: (a) => except(a, { '/ingest': (r) => (r.json.name === 'kb-architecture.md' ? { status: 400, json: { error: { message: 'Document text is empty' } } } : makeDefaults(a).engine(r)) }) });
    await app.page.click('#engine-push');
    const hit = await app.waitToast(/sent 1 of 2 sources/i);
    t.check('a source the engine refuses is named with the reason', hit.err && /Document text is empty/.test(hit.text), hit.text);
    const state = async (over) => { except(app, over); await app.page.evaluate(() => refreshEngine()); return [await app.page.textContent('#prov-sub'), await app.page.evaluate(() => (aiMissing() || { text: '' }).text)]; };
    t.eq('an engine that is down', await state({ '/health': () => ({ abort: 'failed' }) }), ['Not reachable', `Couldn't reach ${ENGINE_BASE}. Is the engine running?`]);
    t.eq('one without an API key', await state({ '/health': () => ({ json: { ok: true, ready: false, docs: 0 } }) }), ['Needs an API key on the server', 'The engine is running but has no API key. Add one to its settings on the server and restart it.']);
    t.eq('one that wants a token', await state({ '/health': () => ({ json: { ok: true, ready: true, docs: 0, token_required: true } }) }), ['Needs the team token', 'Enter the team token to use this engine.']);
    await app.openSettings();
    await app.page.fill('#set-key', 'wrong-token');
    except(app, { '/health': () => ({ json: { ok: true, ready: true, docs: 0, token_required: true } }), '/docs': () => ({ status: 401, json: { error: { message: 'bad team token' } } }) });
    await app.page.click('#ai-test');
    await app.page.waitForFunction(() => /token/.test(document.getElementById('ai-status').textContent));
    t.eq('a wrong token, on Test connection', await app.page.textContent('#ai-status'), 'The team token is not right');
    except(app, {});
    await app.page.click('#ai-test');
    await app.page.waitForFunction(() => /Working/.test(document.getElementById('ai-status').textContent));
    t.match('a working one says how many documents it has', await app.page.textContent('#ai-status'), /^Working\. It answered in [\d.]+ s, 2 documents\.$/);
  });

  test('engine.single-answer', async (t) => {
    const TOKEN = randKey('tok-'), app = await ready(t, { questions: [q('E1', 'Do you support SSO?')], key: TOKEN });
    await app.goPage('workspace');
    await app.configure({ tone: 2 });
    await app.generateRow(0);
    const c = engineCalls(app, '/answer')[0];
    t.eq('POST <base>/answer', [c.method, c.url], ['POST', ENGINE_BASE + '/answer']);
    t.eq('body: question, type, tone, max_words', [c.json.question, c.json.type, c.json.tone, c.json.max_words], ['Do you support SSO?', 'compliance', 'concise and technical, for engineering evaluators', 80]);
    const row = (await app.ledger())[0];
    t.eq('the answer, its source, quote and coverage come from the engine', [row.status, row.answer, row.src, row.quotes, row.covPct], ['generated', 'ENGINE-ANSWER for: Do you support SSO?', 'engine-kb.txt', ['“Encryption at rest uses AES-256.”'], 85]);
    t.eq('so do the claims to check', await (await app.openRow(0)).locator('#claims .kw').allTextContents(), ['ISO 99999']);
    await app.page.click('[data-src="0"]');
    await app.page.waitForSelector('#source-dialog[open] mark');
    t.eq('its citation opens at the passage', await app.page.textContent('#source-text mark'), 'Encryption at rest uses AES-256.');
    await app.page.click('#source-close');
    t.eq('no direct call to a model provider (the key stays on the server)', [app.calls.anthropic.length, app.calls.openai.length, app.calls.gemini.length], [0, 0, 0]);
    await app.editAnswer(0, 'Edited by hand, ISO 12345.');
    t.eq('after an edit the old claims are not shown: only the engine could check the new text', await (await app.openRow(0)).locator('#claims').count(), 0);
  });

  test('engine.batch-stream', async (t) => {
    const app = await ready(t);
    await app.goPage('workspace');
    await app.generateAll();
    const b = engineCalls(app, '/batch');
    t.eq('one /batch call for the whole list, streamed', [b.length, b[0].json.stream, typeof b[0].json.tone], [1, true, 'string']);
    t.eq('every question is sent with id, ref, question, type and max_words', b[0].json.questions.map((x) => [x.ref, typeof x.id, typeof x.question, typeof x.type, typeof x.max_words]), [['A1', 'string', 'string', 'string', 'number'], ['B1', 'string', 'string', 'string', 'number'], ['C1', 'string', 'string', 'string', 'number']]);
    t.eq('answers from the stream land on the right rows', (await app.ledger()).map((r) => [r.status, r.answer]), [['generated', 'ENGINE-BATCH A1'], ['generated', 'ENGINE-BATCH B1'], ['generated', 'ENGINE-BATCH C1']]);
    t.eq('the message counts them', (await app.waitToast(/drafted/)).text, '3 answers drafted');
  });

  test('engine.batch-partial-and-truncated', async (t) => {
    const app = await ready(t), line = (o) => JSON.stringify(o) + '\n', ids = await app.page.evaluate(() => S.questions.map((x) => x.id));
    await app.goPage('workspace');
    // one answer, one error, one answer with no text
    except(app, { '/batch': () => ({ contentType: 'application/x-ndjson', text: line({ kind: 'start', total: 3 }) + line({ kind: 'answer', index: 0, id: ids[0], answer: 'fine answer', sources: ['x.txt'], coverage: 0.7, missing_terms: [] }) + line({ kind: 'error', index: 1, id: ids[1], message: 'Upstream 500' }) + line({ kind: 'answer', index: 2, id: ids[2], answer: '   ', sources: [], coverage: 0.1 }) + JSON.stringify({ kind: 'done' }) }) });
    await app.generateAll();
    let r = await app.ledger();
    t.eq('the good answer is kept; the error and the empty answer are Failed', r.map((x) => [x.status, x.answer]), [['generated', 'fine answer'], ['error', ''], ['error', '']]);
    t.match('each says why', await (await app.openRow(1)).textContent(), /Upstream 500/);
    await app.waitToast(/1 answer drafted, 2 failed/);
    // the stream ends after one of the two that are left
    except(app, { '/batch': () => ({ contentType: 'application/x-ndjson', text: line({ kind: 'answer', index: 0, id: ids[1], answer: 'second go', sources: [], coverage: 0.7 }) }) });
    await app.generateAll();
    r = await app.ledger();
    t.eq('what a cut-off stream delivered is kept, the rest goes back to how it was', r.map((x) => [x.stamp, x.answer]), [['Needs review', 'fine answer'], ['Needs review', 'second go'], ['Failed', '']]);
    t.check('and the run says that it was cut off', !!(await app.waitToast(/engine stopped before it finished/i)).err);
  });

  test('engine.batch-limits', async (t) => {
    // the engine refuses a whole /batch if one question is under 3 or over 4000 characters
    const long = 'Describe how data is encrypted in transit. ' + 'x'.repeat(4000);
    const app = await ready(t, { questions: [q('A1', 'Do you encrypt data at rest with AES-256?'), q('L1', long), q('S1', 'ab'), ...Array.from({ length: 101 }, (_, i) => q('R' + (i + 1), `Bulk question number ${i + 1} about encryption policies.`))] });
    await app.goPage('workspace');
    await app.generateAll();
    const b = engineCalls(app, '/batch');
    t.eq('102 questions go in two calls of 100 and 2, without the two that would be refused', [b.map((c) => c.json.questions.length), b.some((c) => c.json.questions.some((x) => x.ref === 'L1' || x.ref === 'S1'))], [[100, 2], false]);
    const st = await app.page.evaluate(() => S.questions.map((x) => x.status));
    t.eq('those two fail alone, the others are answered', [st[1], st[2], st.filter((s) => s === 'generated').length], ['error', 'error', 102]);
    t.match('the reason names the limits and the length', await (await app.openRow(1)).textContent(), /takes questions of 3 to 4000 characters; this one has 4,043\. Edit it to be shorter/);
    t.match('also for one that is too short', await (await app.openRow(2)).textContent(), /this one has 2\. Edit it to be longer/);
  });

  test('engine.stop-a-batch', async (t) => {
    const app = await ready(t);
    await app.goPage('workspace');
    except(app, { '/batch': () => ({ delay: 4000, contentType: 'application/x-ndjson', text: '{"kind":"done"}\n' }) });
    await app.page.click('#generate-all');
    await app.page.waitForFunction(() => S.questions.every((x) => x.status === 'working'));
    await app.page.click('#stop-run');
    await app.settled();
    t.eq('Stop ends it at once and the questions go back', (await app.ledger()).map((r) => r.stamp), ['To draft', 'To draft', 'To draft']);
    t.eq('the message says so', (await app.waitToast(/^stopped/i)).text, 'Stopped. 0 answers drafted, 3 left');
  });

  test('engine.coverage-uses-search', async (t) => {
    const app = await ready(t, { questions: [Q_COVERED(), Q_GAP()] });
    await app.goPage('workspace');
    await app.page.click('#run-gaps');
    await app.waitToast(/2 questions your sources don.t cover/i);
    const s = engineCalls(app, '/search');
    t.eq('one /search per question, no model call', [s.map((c) => [c.json.query, c.json.k]).sort(), app.calls.anthropic.length], [[[Q_COVERED().text, 6], [Q_GAP().text, 6]].sort(), 0]);
    t.eq('the engine\'s coverage counts', await app.page.textContent('#gap-count'), '2');
    t.has('its missing terms are listed as topics to add', await app.page.textContent('#gap-list'), 'helicopter');
  });

  test('engine.extraction-and-missing-url', async (t) => {
    const app = await ready(t, { questions: [] });
    await app.goPage('workspace');
    await app.page.fill('#rfp-paste', 'RFP text to extract through the engine pass-through route. 1. Do you back up customer data?');
    await app.extract();
    const c = engineCalls(app, '/proxy')[0];
    t.check('extraction goes through <engine>/proxy as an Anthropic messages payload', c.url === ENGINE_BASE + '/proxy' && c.json.messages[0].role === 'user' && c.json.max_tokens >= 8000, `max_tokens=${c.json.max_tokens}`);
    t.eq('no direct api.anthropic.com call from the browser', app.calls.anthropic.length, 0);
    await app.waitLedger(3);
    const app2 = await t.app();
    await app2.goto();
    await app2.seed({ docs: DOCS(), questions: [Q_COVERED()] });
    await app2.configure({ provider: 'engine' });
    await app2.goPage('workspace');
    await app2.page.click('#generate-all');
    await app2.page.waitForFunction(() => document.getElementById('settings-dialog').open);
    t.eq('an engine without its URL opens Settings at that field, and sends nothing', [await app2.page.evaluate(() => document.activeElement.id), await app2.page.textContent('#setup-note-text'), app2.calls.engine.length], ['set-base', 'Enter the engine URL to draft answers.', 0]);
  });
};
