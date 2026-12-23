'use strict';
/* Drafting per provider: request shape, credentials, retries, error messages, empty
   completions, citations and coverage, stopping, undo, and the review loop. */
const { anthropicMessage, defaultAnswerText } = require('../lib/mocks');
const { checkAnthropicBody, DOCS, Q_COVERED, Q_ARCH, Q_GAP, q, PROVIDERS, EMPTY_VARIANTS, randKey } = require('../lib/common');
const { sleep } = require('../lib/util');

const lastPrompt = (call) => {
  const j = call.json || {};
  if (j.messages) return typeof j.messages[0].content === 'string' ? j.messages[0].content : JSON.stringify(j.messages[0].content);
  if (j.contents) return j.contents[0].parts.map((p) => p.text).join('');
  return '';
};
const refOf = (call) => (/RFP QUESTION \(([^)]*)\)/.exec(lastPrompt(call)) || [])[1];
const many = (n, word = 'Zyphron') => Array.from({ length: n }, (_, i) => q('M' + (i + 1), `Explain ${word} attestation item number ${i + 1}.`));

module.exports = (test, cfg) => {
  async function ready(t, { app: appOpts, provider, key, base, model, docs = DOCS(), questions = [Q_COVERED()], lengths } = {}) {
    const app = await t.app(appOpts);
    await app.goto();
    await app.seed({ docs, questions });
    await app.goPage('workspace');
    if (provider || key || base || model || lengths) await app.configure({ provider, key, base, model, lengths });
    return app;
  }
  const texts = async (app) => (await app.toasts()).map((x) => x.text).join(' | ');

  /* ---------------- request shape per provider ---------------- */
  test('gen.claude-key.request-shape', async (t) => {
    const KEY = randKey('test-anthropic-');
    const app = await ready(t, { provider: 'claude-key', key: KEY });
    await app.generateAll();
    t.eq('one request per answer', app.calls.anthropic.length, 1);
    const c = app.calls.anthropic[0];
    t.eq('endpoint', c.url, 'https://api.anthropic.com/v1/messages');
    t.eq('method', c.method, 'POST');
    t.eq('x-api-key header carries the key', c.headers['x-api-key'], KEY);
    t.match('anthropic-version header is a dated version', c.headers['anthropic-version'] || '', /^\d{4}-\d{2}-\d{2}$/);
    t.eq('anthropic-dangerous-direct-browser-access header', c.headers['anthropic-dangerous-direct-browser-access'], 'true');
    t.match('json content type', c.headers['content-type'] || '', /application\/json/);
    t.eq('the key never appears in the URL or the body', [c.url.includes(KEY), c.text.includes(KEY)], [false, false]);
    checkAnthropicBody(t, cfg, c, 'answer call', 'answer');
    t.check('prompt is a string user message', typeof c.json.messages[0].content === 'string');
    const row = (await app.ledger())[0];
    t.eq('row is drafted and waiting for review', [row.status, row.stamp], ['generated', 'Needs review']);
    t.eq('answer text is the text block (thinking block skipped)', row.answer, defaultAnswerText('A1'));
    t.lacks('thinking signature is not leaked into the answer', row.answer, 'sig');
    // custom model is honoured on the next request
    await app.openSettings();
    t.check('model names are suggested, the default first', await app.page.evaluate((d) => { const o = [...document.getElementById('model-ideas').options].map((x) => x.value); return o[0] === d && o.length >= 3; }, cfg.EXPECTED_DEFAULT_MODEL));
    await app.configure({ model: 'claude-custom-e2e' });
    await app.generateRow(0);
    t.eq('a model typed in settings is sent', app.calls.anthropic[1].json.model, 'claude-custom-e2e');
  });

  test('gen.claude-builtin.keyless', async (t) => {
    const app = await ready(t, { app: { inClaude: true } });
    await app.generateAll();
    const c = app.calls.anthropic[0];
    t.eq('the provider inside Claude is Claude itself, with no setup', [await app.page.textContent('#prov-label'), await app.page.textContent('#prov-sub')], ['Claude', 'Ready']);
    t.eq('it posts to the Anthropic endpoint', c.url, 'https://api.anthropic.com/v1/messages');
    t.check('no x-api-key header is sent', !('x-api-key' in c.headers));
    t.check('no anthropic-dangerous-direct-browser-access header either', !('anthropic-dangerous-direct-browser-access' in c.headers));
    t.eq('row generated', (await app.ledger())[0].status, 'generated');
    // the model it was verified with will be retired one day
    app.mock.anthropic = (req) => (req.json.model === c.json.model ? { status: 404, json: { type: 'error', error: { type: 'not_found_error', message: 'model: ' + req.json.model } } } : { json: anthropicMessage('From the current model.') });
    await app.generateRow(0);
    const last = app.calls.anthropic[app.calls.anthropic.length - 1].json;
    t.eq('when its model is gone, the current one answers', [last.model, last.max_tokens > 4000, (await app.ledger())[0].answer], [cfg.EXPECTED_DEFAULT_MODEL, true, 'From the current model.']);
  });

  /* Missing setup is one sentence beside the field that settles it, not a failure per question. */
  test('gen.missing-key-asks-once', async (t) => {
    const app = await ready(t, { app: { key: false }, questions: [Q_COVERED(), Q_ARCH(), Q_GAP()] });
    t.check('outside Claude the keyless provider is not offered', !(await app.page.$('input[name="provider"][value="claude"]')));
    t.eq('the sidebar says what is missing', [await app.page.textContent('#prov-label'), await app.page.textContent('#prov-sub')], ['Claude API', 'Needs an API key']);
    t.match('so does the Responses page', await app.page.textContent('#ai-banner'), /Add your Anthropic API key to draft answers/);
    await app.page.click('#generate-all');
    await app.page.waitForFunction(() => document.getElementById('settings-dialog').open);
    t.eq('Settings opens at the key', await app.page.evaluate(() => document.activeElement.id), 'set-key');
    t.eq('nothing was sent and no question was marked as failed', [app.calls.anthropic.length, await app.page.evaluate(() => S.questions.map((x) => x.status))], [0, ['draft', 'draft', 'draft']]);
    await app.page.fill('#set-key', randKey('k-'));
    t.check('the note goes away as soon as a key is there', !(await app.page.isVisible('#setup-note')));
    await app.closeSettings();
    t.check('and so does the banner', !(await app.page.isVisible('#ai-banner')));
    await app.generateAll();
    t.eq('all three are drafted then', (await app.ledger()).map((r) => r.status), ['generated', 'generated', 'generated']);
  });

  test('gen.test-connection', async (t) => {
    const app = await ready(t, { app: { key: false } });
    await app.openSettings();
    const status = () => app.page.textContent('#ai-status');
    const press = async () => { await app.page.click('#ai-test'); await app.page.waitForFunction(() => !document.getElementById('ai-test').disabled); };
    await press();
    t.match('without a key it says so, and calls nothing', await status(), /Add your Anthropic API key/);
    t.eq('no call', app.calls.anthropic.length, 0);
    await app.page.fill('#set-key', randKey('k-'));
    await press();
    t.match('a working key is confirmed', await status(), /^Working\. It answered in [\d.]+ s\.$/);
    app.mock.anthropic = () => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } });
    await press();
    t.match('a wrong one is explained', await status(), /check your API key.*invalid x-api-key/);
    t.eq('one call per press', app.calls.anthropic.length, 2);
  });

  test('gen.gemini', async (t) => {
    const KEY = randKey('test-gemini-');
    const app = await ready(t, { provider: 'gemini', key: KEY });
    await app.generateAll();
    const c = app.calls.gemini[0];
    t.match('endpoint is the generateContent method of the default model', c.url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/[^/:?]+:generateContent$/);
    t.eq('key is sent in the X-goog-api-key header', c.headers['x-goog-api-key'], KEY);
    t.check('key is not in the URL (no ?key=, no key value)', !c.url.includes(KEY) && !/[?&]key=/.test(c.url), c.url);
    t.check('key is not in the request body', !c.text.includes(KEY));
    t.check('no Authorization header', !('authorization' in c.headers));
    t.info('gemini request', `url=${c.url} maxOutputTokens=${c.json.generationConfig && c.json.generationConfig.maxOutputTokens}`);
    t.check('prompt is sent as contents[0].parts[0].text', /senior proposal writer/.test(c.json.contents[0].parts[0].text));
    t.check('maxOutputTokens leaves headroom for thinking (>= 8192)', (c.json.generationConfig || {}).maxOutputTokens >= 8192, String((c.json.generationConfig || {}).maxOutputTokens));
    const row = (await app.ledger())[0];
    t.eq('generated from candidates[0].content.parts', [row.status, row.answer], ['generated', defaultAnswerText('A1')]);
    await app.configure({ model: 'gemini-2.5-pro' });
    await app.generateRow(0);
    t.match('typed model is URL-encoded into the path', app.calls.gemini[1].url, /models\/gemini-2\.5-pro:generateContent$/);
    app.mock.gemini = () => ({ status: 404, json: { error: { code: 404, message: 'models/nope is not found', status: 'NOT_FOUND' } } });
    await app.generateRow(0);
    await app.waitToast(/unknown model “gemini-2\.5-pro”/i);
    t.pass('404 explains the model name is wrong');
  });

  test('gen.gemini-thoughts-and-stops', async (t) => {
    const app = await ready(t, { provider: 'gemini', key: randKey('test-gemini-') });
    const answer = defaultAnswerText('A1');
    const reply = (parts, finishReason = 'STOP') => () => ({ json: { candidates: [{ finishReason, content: { role: 'model', parts } }] } });
    app.mock.gemini = reply([{ text: 'Weighing the policy sections first.', thought: true }, { text: answer }]);
    await app.generateRow(0);
    t.eq('a thought part is left out of the answer', (await app.ledger())[0].answer, answer);
    app.mock.gemini = () => ({ json: { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } } });
    await app.generateRow(0);
    await app.waitToast(/gemini declined this request \(prohibited_content\)/i);
    t.pass('a blocked prompt is reported, not saved as an empty answer');
    app.mock.gemini = reply([{ text: 'Still planning.', thought: true }], 'MAX_TOKENS');
    await app.generateRow(0);
    await app.waitToast(/whole output budget/i);
    t.pass('a reply that spent its budget thinking says so');
    t.eq('the earlier answer is kept', [(await app.ledger())[0].answer, (await app.ledger())[0].stamp], [answer, 'Needs review']);
  });

  test('gen.openai-reasoning-model-fallback', async (t) => {
    const app = await ready(t, { provider: 'openai', key: randKey('test-openai-'), model: 'o4-mini' });
    const reply = { choices: [{ index: 0, message: { role: 'assistant', content: defaultAnswerText('A1') }, finish_reason: 'stop' }] };
    app.mock.openai = (req) => ('max_tokens' in (req.json || {})
      ? { status: 400, json: { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: 'invalid_request_error', param: 'max_tokens' } } }
      : { json: reply });
    await app.generateAll();
    const [first, second] = app.calls.openai;
    t.eq('max_tokens is tried first, then max_completion_tokens', app.calls.openai.map((c) => Object.keys(c.json).filter((k) => /tokens/.test(k))), [['max_tokens'], ['max_completion_tokens']]);
    t.check('the retry leaves room for reasoning (more than the answer cap)', second.json.max_completion_tokens > first.json.max_tokens + 4000, `${first.json.max_tokens} -> ${second.json.max_completion_tokens}`);
    t.eq('the answer arrives', (await app.ledger())[0].status, 'generated');
    app.mock.openai = () => ({ status: 400, json: { error: { message: 'Invalid model name' } } });
    const before = app.calls.openai.length;
    await app.generateRow(0);
    t.eq('an unrelated 400 is not retried', app.calls.openai.length - before, 1);
    await app.waitToast(/Invalid model name/);
    t.pass('and its message is shown');
  });

  test('gen.openai-compatible', async (t) => {
    const KEY = randKey('test-openai-');
    const app = await ready(t, { provider: 'openai', key: KEY });
    await app.generateAll();
    let c = app.calls.openai[0];
    t.eq('default endpoint', c.url, 'https://api.openai.com/v1/chat/completions');
    t.eq('Authorization: Bearer <key>', c.headers['authorization'], 'Bearer ' + KEY);
    t.check('key not in URL or body', !c.url.includes(KEY) && !c.text.includes(KEY));
    t.info('openai request', `model=${c.json.model} max_tokens=${c.json.max_tokens}`);
    t.check('messages[0] is the user prompt', c.json.messages[0].role === 'user' && /senior proposal writer/.test(c.json.messages[0].content));
    t.eq('answer read from choices[0].message.content', [(await app.ledger())[0].status, (await app.ledger())[0].answer], ['generated', defaultAnswerText('A1')]);
    app.hosts.openai = ['https://llm.e2e.test'];
    await app.configure({ base: 'https://llm.e2e.test/v1/', model: 'my-model' });
    await app.generateRow(0);
    c = app.calls.openai[1];
    t.eq('custom base is used and the trailing slash trimmed', c.url, 'https://llm.e2e.test/v1/chat/completions');
    t.eq('custom model is sent', c.json.model, 'my-model');
    t.eq('bearer token follows the custom endpoint', c.headers['authorization'], 'Bearer ' + KEY);
  });

  test('gen.proxy.default-url-and-token', async (t) => {
    const app = await ready(t, { provider: 'proxy' });
    await app.generateAll();
    let c = app.calls.proxy[0];
    t.eq('default proxy URL is proxy.php relative to the page', c.url, app.h.origin + '/proxy.php');
    t.check('no Anthropic key header; nothing from the browser but the body', !('x-api-key' in c.headers) && !('authorization' in c.headers));
    t.check('no team token header when none is set', !('x-team-token' in c.headers));
    t.info('proxy request', `model=${c.json.model} max_tokens=${c.json.max_tokens}`);
    t.eq('answer read from the Anthropic-shaped reply', [(await app.ledger())[0].status, (await app.ledger())[0].answer], ['generated', defaultAnswerText('A1')]);
    t.eq('no direct call to api.anthropic.com in proxy mode', app.calls.anthropic.length, 0);
    const TOKEN = randKey('team-');
    await app.configure({ key: TOKEN });
    await app.generateRow(0);
    c = app.calls.proxy[1];
    t.eq('team token goes in X-Team-Token', c.headers['x-team-token'], TOKEN);
    app.hosts.proxy = ['https://team.e2e.test'];
    await app.configure({ base: 'https://team.e2e.test/ai/proxy' });
    await app.generateRow(0);
    t.eq('custom proxy URL is used as typed', app.calls.proxy[2].url, 'https://team.e2e.test/ai/proxy');
    app.mock.proxy = () => ({ status: 401, json: { error: { type: 'auth', message: 'bad team token' } } });
    await app.generateRow(0);
    const hit = await app.waitToast(/check the team token/i);
    t.match('401 from the proxy points at the team token and relays the proxy\'s own message', hit.text, /bad team token/);
  });

  /* ---------------- errors, retry ---------------- */
  test('gen.retry-on-429-then-success', async (t) => {
    const app = await ready(t);
    app.mock.anthropic = (req) => (req.index === 0
      ? { status: 429, headers: { 'retry-after': '1' }, json: { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited, slow down' } } }
      : { json: anthropicMessage(defaultAnswerText('A1')) });
    await app.generateAll();
    t.eq('the request is retried exactly once', app.calls.anthropic.length, 2);
    const wait = app.calls.anthropic[1].t - app.calls.anthropic[0].t;
    t.check('after the wait the provider asked for (1 s), not the default', wait >= 950 && wait < 2200, wait + ' ms');
    const row = (await app.ledger())[0];
    t.eq('the answer arrives', [row.status, row.answer.length > 0], ['generated', true]);
    t.check('no failure message for a recovered 429', !(await app.toasts()).some((x) => x.err), await texts(app));
  });

  /* A wrong key fails the same way for every question, so the run ends instead of failing them all. */
  test('gen.401-ends-the-run', async (t) => {
    const app = await ready(t, { questions: many(12) });
    app.mock.anthropic = () => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } });
    await app.generateAll();
    t.check('only the calls already under way were made, none retried', app.calls.anthropic.length <= 3, String(app.calls.anthropic.length));
    const hit = await app.waitToast(/drafting stopped/i);
    t.match('the message names the status, the cause and what is left', hit.text, /Claude API 401 \(check your API key\): invalid x-api-key.*\d+ questions not drafted/);
    const rows = await app.page.evaluate(() => S.questions.map((x) => x.status));
    t.check('at least nine questions are untouched', rows.filter((s) => s === 'draft').length >= 9, rows.join(' '));
    t.check('Draft remaining is ready for another go', await app.page.isEnabled('#generate-all'));
  });

  test('gen.server-errors', async (t) => {
    const app = await ready(t);
    app.mock.anthropic = () => ({ status: 500, json: { type: 'error', error: { type: 'api_error', message: 'upstream exploded' } } });
    await app.generateAll();
    t.eq('a persistent 500 is retried once, then given up', app.calls.anthropic.length, 2);
    t.eq('row Failed', (await app.ledger())[0].stamp, 'Failed');
    t.match('the panel says why, in the provider\'s words', await (await app.openRow(0)).textContent(), /The last draft failed.*500: upstream exploded/s);
    app.mock.anthropic = () => ({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'bad request shape' } } });
    const before = app.calls.anthropic.length;
    await app.generateRow(0);
    t.eq('a 400 is not retried', app.calls.anthropic.length - before, 1);
    app.mock.anthropic = () => ({ abort: 'failed' });
    const before2 = app.calls.anthropic.length;
    await app.generateRow(0);
    t.eq('a network failure ends Failed after one attempt', [(await app.ledger())[0].stamp, app.calls.anthropic.length - before2], ['Failed', 1]);
    await app.waitToast(/Couldn't reach api\.anthropic\.com/);
    t.pass('and says which host could not be reached');
    app.mock.anthropic = () => ({ status: 200, text: '<html>gateway</html>', contentType: 'text/html' });
    await app.generateRow(0);
    t.eq('a 200 with a non-JSON body ends Failed (no crash)', (await app.ledger())[0].stamp, 'Failed');
    await app.waitToast(/not in the expected format/);
    t.check('no uncaught page errors after all of that', (await app.pageIssues()).length === 0);
  });

  test('gen.unreachable-ends-the-run', async (t) => {
    const app = await ready(t, { questions: many(12) });
    app.mock.anthropic = () => ({ abort: 'failed' });
    await app.generateAll();
    t.check('a provider that cannot be reached is not tried twelve times', app.calls.anthropic.length <= 4, String(app.calls.anthropic.length));
    t.match('and the run says why it stopped', (await app.waitToast(/drafting stopped/i)).text, /Couldn't reach api\.anthropic\.com/);
  });

  /* ---------------- a long run ---------------- */
  test('gen.parallel-and-stop', async (t) => {
    const app = await ready(t, { questions: many(9) });
    let now = 0, peak = 0;
    app.mock.anthropic = async (req) => { now++; peak = Math.max(peak, now); await sleep(req.index < 3 ? 150 : 1500); now--; return { json: anthropicMessage(defaultAnswerText(refOf(req))) }; };
    await app.page.click('#generate-all');
    await app.page.waitForFunction(() => S.questions.filter((x) => x.answer).length === 3);
    t.eq('three at a time', peak, 3);
    t.match('progress counts the finished ones', await app.page.textContent('#gen-label'), /^3 of 9$/);
    t.check('the run can be stopped where it was started', await app.page.isVisible('#stop-run') && !(await app.page.isVisible('#generate-all')));
    await app.page.click('#stop-run');
    await app.settled();
    const rows = await app.ledger();
    t.eq('finished answers stay, the rest go back to To draft', rows.map((r) => r.stamp), ['Needs review', 'Needs review', 'Needs review', ...Array(6).fill('To draft')]);
    t.eq('the message says so', (await app.waitToast(/^stopped/i)).text, 'Stopped. 3 answers drafted, 6 left');
    await sleep(400);
    t.eq('nothing more is sent', app.calls.anthropic.length, 6);
    app.mock.anthropic = (req) => ({ json: anthropicMessage(defaultAnswerText(refOf(req))) });
    await app.generateAll();
    t.eq('Draft remaining picks up the six', app.calls.anthropic.length, 12);
    await app.waitToast(/^9 answers drafted$|^6 answers drafted$/);
  });

  test('gen.partial-failure-and-rerun', async (t) => {
    const qs = [q('P1', 'Explain Zyphron attestation scope.'), q('P2', 'Explain Quillfeather replication scope.'), q('P3', 'Explain onboarding scope for helicopters.')];
    const app = await ready(t, { questions: qs });
    app.mock.anthropic = (req) => (refOf(req) === 'P2'
      ? { status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'nope' } } }
      : { json: anthropicMessage(defaultAnswerText(refOf(req))) });
    await app.generateAll();
    let rows = await app.ledger();
    t.eq('statuses show which answers failed', rows.map((r) => r.status), ['generated', 'error', 'generated']);
    t.eq('the failed one is shown as Failed', rows[1].stamp, 'Failed');
    const sum = await app.waitToast(/2 answers drafted, 1 failed/i);
    t.check('one error message sums it up', sum.err && (await app.toasts()).filter((x) => x.err).length === 1, await texts(app));
    await app.approve(0);
    app.mock.anthropic = (req) => ({ json: anthropicMessage(defaultAnswerText(refOf(req))) });
    const before = app.calls.anthropic.length;
    await app.generateAll();
    t.eq('second run only calls the model for the row that failed', app.calls.anthropic.length - before, 1);
    rows = await app.ledger();
    t.eq('all rows now have answers; the approved one is still approved', rows.map((r) => r.status), ['approved', 'generated', 'generated']);
    t.check('with nothing left, Draft remaining cannot be pressed', await app.page.isDisabled('#generate-all'));
  });

  /* ---------------- empty / blocked completions, every provider ---------------- */
  for (const [pname, P] of Object.entries(PROVIDERS)) {
    const variants = EMPTY_VARIANTS[P.kind === 'proxy' ? 'anthropic' : P.kind];
    test(`gen.empty-response.${pname}`, async (t) => {
      const names = Object.keys(variants);
      const questions = names.map((_, i) => q('E' + (i + 1), `Empty variant question number ${i + 1} about ${['alpha', 'bravo', 'charlie', 'delta'][i]} controls.`));
      const app = await ready(t, { app: P.app, ...P.cfg(randKey('k-')), questions });
      const fallback = app.mock[P.kind];
      app.mock[P.kind] = (req, a) => {
        const hit = /Empty variant question number (\d+)/.exec(P.kind === 'engine' ? (req.json || {}).question || '' : lastPrompt(req));
        return hit ? { json: variants[names[+hit[1] - 1]] } : fallback(req, a);
      };
      if (P.kind === 'engine') { for (let i = 0; i < names.length; i++) await app.generateRow(i); }
      else await app.generateAll();
      const rows = await app.ledger();
      for (const [i, n] of names.entries()) {
        const r = rows[i], why = await app.page.evaluate((i) => S.questions[i].error || '', i);
        t.check(`${n}: ends as a failed answer, not as an empty one`, r.stamp === 'Failed' && r.answer === '', `stamp=${r.stamp} answer=${JSON.stringify(r.answer)}`);
        t.match(`${n}: the reason is kept with the question`, why, /declined|empty answer|output budget/i);
      }
      await app.goPage('export');
      t.eq('the export has no rows for failed answers', await app.page.textContent('#exp-count'), '0 answers');
    });
  }

  /* ---------------- retrieval, citations, coverage ---------------- */
  test('gen.retrieval-citations-and-coverage', async (t) => {
    const app = await ready(t, { questions: [Q_COVERED(), Q_ARCH(), Q_GAP()] });
    app.answerText = (a) => ({ A1: 'Attestation is performed quarterly by Orbital Assurance Labs using hardware-backed key ceremonies.', B1: 'Replication keeps three regional mirrors synchronized within ninety seconds.', C1: 'We can confirm our approach on request.' }[a.ref]);
    await app.generateAll();
    t.eq('three model calls', app.calls.anthropic.length, 3);
    const byRef = Object.fromEntries(app.calls.anthropic.map((c) => [refOf(c), lastPrompt(c)]));
    t.has('A1 prompt carries the matching security passage', byRef.A1, '[Source: kb-security.txt]');
    t.has('A1 prompt carries its sentinel text', byRef.A1, 'KBTXT-SENTINEL');
    t.lacks('A1 prompt does not drag in the unrelated architecture document', byRef.A1, 'KBMD-SENTINEL');
    t.has('B1 prompt carries the architecture document', byRef.B1, '[Source: kb-architecture.md]');
    t.match('C1 (no documentation) is told there is no matching documentation and must hedge', byRef.C1, /no matching documentation/i);
    const rows = await app.ledger();
    t.eq('the uncovered answer is shown as a gap, the others as waiting for review', rows.map((r) => r.stamp), ['Needs review', 'Needs review', 'Gap']);
    t.eq('each answer cites the document it draws on, and nothing else', rows.map((r) => r.src), ['kb-security.txt', 'kb-architecture.md', '']);
    t.check('the A1 citation quotes the sentence that grounded it', rows[0].quotes.some((x) => /Zyphron attestation is performed quarterly/.test(x)), JSON.stringify(rows[0].quotes));
    t.check('coverage is high where the documents answer, 0% where nothing does', rows[0].covPct >= 60 && rows[1].covPct >= 60 && rows[2].covPct === 0, rows.map((r) => r.cov).join(' '));
    t.check('meters are colour-coded (green/bad)', /bad/.test(rows[2].tone) && !/bad|warn/.test(rows[0].tone), JSON.stringify(rows.map((r) => r.tone)));
    // coverage check (local, no AI calls)
    const calls = app.calls.anthropic.length;
    await app.page.click('#run-gaps');
    t.eq('the message counts them', (await app.waitToast(/your sources don.t cover/i)).text, "1 question your sources don't cover");
    t.eq('the check makes no model calls', app.calls.anthropic.length, calls);
    t.eq('it opens the Gaps view, with one in it', [await app.page.getAttribute('[data-filter="gap"]', 'aria-pressed'), await app.page.textContent('#gap-count')], ['true', '1']);
    const gap = await app.gaps();
    t.eq('only the uncovered question is listed as a gap', gap.refs, ['C1']);
    t.eq('missing topics are named', gap.topics, ['helicopter', 'scheduling']);
    t.eq('answered rows keep the citations that grounded them', (await app.ledger())[0].src, 'kb-security.txt');
  });

  test('gen.coverage-check-before-drafting', async (t) => {
    const app = await ready(t, { questions: [Q_COVERED(), Q_GAP()] });
    await app.page.click('#run-gaps');
    await app.waitToast(/1 question your sources don.t cover/i);
    const rows = await app.ledger();
    t.eq('no answer is written, the gap shows and the other stays To draft', rows.map((r) => [r.stamp, r.answer]), [['To draft', ''], ['Gap', '']]);
    t.match('the matching passages are shown before anything is drafted', await (await app.openRow(0)).textContent(), /Matching sources.*kb-security\.txt/s);
    t.match('an uncovered question says what is missing', await (await app.openRow(1)).textContent(), /Nothing in them on.*helicopter/s);
    t.eq('a gap without an answer still counts as remaining', await app.page.textContent('#todo-count'), '2');
  });

  test('gen.coverage-check-drops-deleted-sources', async (t) => {
    const app = await ready(t);
    await app.generateAll();
    t.match('the answer cites kb-security.txt', (await app.ledger())[0].src, /kb-security\.txt/);
    await app.goPage('bucket');
    await app.removeButton('kb-security.txt').click();
    await app.waitDocs(1);
    await app.goPage('workspace');
    await app.page.click('#run-gaps');
    await app.waitToast(/your sources/i);
    const row = (await app.ledger())[0];
    t.check('after the document is deleted, a check no longer cites it', !/kb-security\.txt/.test(row.src), row.src);
    t.eq('the answer text itself is untouched', row.answer, defaultAnswerText('A1'));
    t.check('coverage was scored again against what is left (now lower)', row.covPct !== null && row.covPct < 60, row.cov);
  });

  /* What the answer claims and no source says is listed for the reviewer. */
  test('gen.claims-not-in-sources', async (t) => {
    const app = await ready(t);
    app.answerText = () => 'Attestation is performed quarterly by Orbital Assurance Labs. We are ISO 27001 certified and commit to 99.999% uptime.';
    await app.generateAll();
    const panel = await app.openRow(0), note = async () => ((await panel.locator('#claims').count()) ? panel.locator('#claims .kw').allTextContents() : []);
    t.eq('invented specifics are named', (await note()).sort(), ['99.999%', 'ISO 27001']);
    await app.editAnswer(0, 'Attestation is performed quarterly by Orbital Assurance Labs. We are ISO 27001 certified.');
    await app.page.waitForFunction(() => document.querySelectorAll('#claims .kw').length === 1);
    t.eq('an edited answer is checked again', await note(), ['ISO 27001']);
    await app.editAnswer(0, 'Attestation is performed quarterly by Orbital Assurance Labs.');
    await app.page.waitForFunction(() => !document.getElementById('claims'));
    t.pass('and the note goes when nothing is left to check');
  });

  test('gen.prompt-carries-tone-and-length', async (t) => {
    const app = await ready(t, { questions: [q('L1', 'Do you support SSO?')], lengths: { compliance: 140 } });
    await app.configure({ tone: 3 });
    await app.generateAll();
    let p = lastPrompt(app.calls.anthropic[0]);
    t.has('configured compliance length reaches the prompt', p, 'Target about 140 words');
    t.has('tone option reaches the prompt', p, 'formal, suitable for public-sector procurement');
    t.has('compliance questions get the verdict rule', p, 'COMPLIANCE question');
    t.match('row label shows the configured length', (await app.ledger())[0].type, /Compliance\b.{0,8}140 words/);
    const row = await app.openRow(0);
    await row.locator('[data-type]').selectOption('commercial');
    await app.generateRow(0);
    p = lastPrompt(app.calls.anthropic[1]);
    t.has('reassigned type changes the instructions', p, 'COMMERCIAL question');
    t.has('and the length target', p, 'Target about 150 words');
  });

  test('gen.empty-knowledge-base-warning', async (t) => {
    const app = await ready(t, { docs: [], questions: [Q_COVERED()] });
    t.match('the panel says a draft would be generic', await (await app.openRow(0)).textContent(), /knowledge base is empty, so a draft would be generic/i);
    await app.generateAll();
    await app.waitToast(/knowledge base is empty/i);
    t.match('prompt says no documentation matched', lastPrompt(app.calls.anthropic[0]), /no matching documentation/i);
    t.eq('the answer is still produced', (await app.ledger())[0].status, 'generated');
  });

  /* ---------------- review ---------------- */
  test('gen.redraft-can-be-undone', async (t) => {
    const app = await ready(t);
    await app.generateAll();
    await app.editAnswer(0, 'Carefully edited by hand.');
    await app.approve(0);
    app.answerText = () => 'A different draft altogether.';
    await app.generateRow(0);
    t.eq('a redraft replaces the answer and takes the approval off', [(await app.ledger())[0].answer, (await app.ledger())[0].status], ['A different draft altogether.', 'generated']);
    await app.undo();
    t.eq('Undo brings back the edited, approved answer', [(await app.ledger())[0].answer, (await app.ledger())[0].status], ['Carefully edited by hand.', 'approved']);
    app.mock.anthropic = () => ({ status: 500, json: { error: { message: 'down' } } });
    await app.generateRow(0);
    t.eq('a failed redraft leaves it as it was', [(await app.ledger())[0].answer, (await app.ledger())[0].status], ['Carefully edited by hand.', 'approved']);
    await app.saved();
    t.eq('also in storage', (await app.storedQuestions()).map((x) => [x.answer, x.status]), [['Carefully edited by hand.', 'approved']]);
  });

  test('gen.edit-approve-persist', async (t) => {
    const app = await ready(t, { questions: [Q_COVERED(), Q_ARCH()] });
    await app.generateAll();
    const typed = 'Hand-edited answer with "quotes" and <angle> brackets & ampersands.';
    await app.editAnswer(0, typed);
    t.eq('edit is kept in the textarea', (await app.ledger())[0].answer, typed);
    await app.approve(0);
    t.eq('approve stamps the row', (await app.ledger())[0].stamp, 'Approved');
    t.eq('and moves on to the next answer to review', await app.page.textContent('#answer-panel .a-ref'), 'B1');
    t.eq('the approve button shows it is pressed', await (await app.openRow(0)).locator('[data-approve]').getAttribute('aria-pressed'), 'true');
    await app.saved();
    const stored = await app.storedQuestions();
    t.eq('edit and approval are persisted', [stored[0].answer, stored[0].status], [typed, 'approved']);
    await app.approve(0);
    t.eq('a second press returns the row to review', [(await app.ledger())[0].status, (await app.ledger())[0].stamp], ['generated', 'Needs review']);
    const app2 = await ready(t, { questions: [q('M1', 'A question answered by hand entirely.')] });
    await app2.editAnswer(0, 'Written by a human.');
    await app2.saved();
    t.eq('a hand-written answer counts as an answer in the saved state', (await app2.storedQuestions())[0].status, 'generated');
    t.eq('and the list reflects it straight away', (await app2.ledger())[0].stamp, 'Needs review');
  });

  test('gen.keyboard-review', async (t) => {
    const app = await ready(t, { questions: [q('K1', 'First one?', { answer: 'One.', status: 'generated' }), q('K2', 'Second one?', { answer: 'Two.', status: 'generated' }), q('K3', 'Third one?', { answer: 'Three.', status: 'generated' })] });
    const at = () => app.page.textContent('#answer-panel .a-ref');
    await app.openRow(0);
    await app.page.focus('#answer-box');
    await app.page.keyboard.press('Control+End');
    await app.page.keyboard.type(' Edited.');
    await app.page.keyboard.press('Control+Enter');
    t.eq('Ctrl+Enter approves what is on screen, with the edit, and goes on', [await at(), await app.page.evaluate(() => [S.questions[0].answer, S.questions[0].status])], ['K2', ['One. Edited.', 'approved']]);
    await app.page.keyboard.press('Alt+ArrowDown');
    t.eq('Alt+Down goes to the next question', await at(), 'K3');
    await app.page.keyboard.press('Alt+ArrowUp');
    t.eq('Alt+Up goes back', await at(), 'K2');
    await (await app.openRow(1)).locator('[data-approve]').click();
    await app.page.click('#answer-panel [data-approve]');
    const done = await app.waitToast(/every answer is approved/i);
    t.eq('the last approval offers the export', done.action, 'Go to export');
    await app.page.click('#toast-action');
    t.check('which opens it', await app.page.isVisible('#page-export'));
  });

  test('gen.edit-question', async (t) => {
    const app = await ready(t);
    await app.generateAll();
    let panel = await app.openRow(0);
    await panel.locator('[data-edit]').click();
    t.eq('the form starts with the question as it is', [await app.page.inputValue('#q-edit-ref'), await app.page.inputValue('#q-edit-text')], ['A1', Q_COVERED().text]);
    await app.page.fill('#q-edit-text', 'Something else entirely');
    await panel.locator('[data-edit-cancel]').click();
    t.eq('Cancel changes nothing', (await app.ledger())[0].text, Q_COVERED().text);
    panel = await app.openRow(0);
    await panel.locator('[data-edit]').click();
    await app.page.fill('#q-edit-ref', '7.4');
    await app.page.fill('#q-edit-text', 'How often is Zyphron attestation performed?');
    await panel.locator('#q-edit button[type=submit]').click();
    const row = (await app.ledger())[0];
    t.eq('Save takes both, keeps the answer and drops the old coverage', [row.ref, row.text, row.answer, row.cov], ['7.4', 'How often is Zyphron attestation performed?', defaultAnswerText('A1'), null]);
    await app.generateRow(0);
    t.has('the next draft answers the edited question', lastPrompt(app.calls.anthropic[1]), 'RFP QUESTION (7.4): How often is Zyphron attestation performed?');
  });

  /* ---------------- secrets ---------------- */
  test('sec.api-key-is-session-only', async (t) => {
    const KEY = randKey('test-secret-');
    const app = await ready(t, { app: { key: false }, provider: 'claude-key', key: KEY });
    await app.generateAll();
    await app.saved();
    const dump = JSON.stringify(await app.storageDump());
    t.check('the questions are in storage, the key is not', dump.includes('cs-rfp-') && !dump.includes(KEY));
    const ws = await app.exportWorkspace();
    t.check('key is not in the exported workspace file', !ws.buffer.toString('utf8').includes(KEY));
    t.eq('exported settings.key is empty', ws.json.settings.key, '');
    t.check('key is not in any request URL', !app.requests.some((r) => r.url.includes(KEY)));
    const leaked = app.calls.anthropic.filter((c) => c.headers['x-api-key'] === KEY).length;
    t.eq('key only ever goes to the provider it belongs to', [leaked, app.unexpected.length], [app.calls.anthropic.length, 0]);
    t.check('key is not written to the console', !app.consoleMsgs.some((m) => m.text.includes(KEY)));
    t.check('key is not in sessionStorage or cookies', await app.page.evaluate((k) => !JSON.stringify(sessionStorage).includes(k) && !document.cookie.includes(k), KEY));
    await app.reload();
    await app.openSettings();
    t.eq('after a reload the key field is empty (session only)', await app.page.inputValue('#set-key'), '');
    t.eq('but the provider choice was remembered', await app.provider(), 'claude-key');
  });
};
