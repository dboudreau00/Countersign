#!/usr/bin/env node
'use strict';
/*
  Harness self-check: proves the e2e checks are not vacuous. For each mutation it copies the
  app to a temp directory, breaks index.html in one specific way, runs the relevant subset of
  the harness and requires that subset to FAIL. The original --root is never touched.

    node tools/mutation-check.js [--root <dir>] [--mutation <words>] [--jobs N]
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const arg = (name, or) => { const i = process.argv.indexOf(name); return i > 1 && process.argv[i + 1] ? process.argv[i + 1] : or; };
const harness = path.resolve(__dirname, '..');
const root = path.resolve(arg('--root', path.join(harness, '..')));
const run = path.join(harness, 'run.js');

const MUTATIONS = [
  { name: 'page throws on load', only: 'load.boot',
    from: '$("ver").textContent = APP_VERSION;', to: '$("ver").textContent = APP_VERSION; nope.boom();' },
  { name: 'a changed library is run anyway', only: 'degrade.tampered-library',
    from: ' integrity="sha384-', to: ' data-integrity="sha384-' },
  { name: 'missing-library warning removed', only: 'degrade.jsdelivr-blocked',
    from: 'if (typeof docx === "undefined") MISSING_LIBS.push("DOCX export");', to: '' },
  { name: 'stored XSS: question id is no longer escaped', only: 'xss.imported-workspace',
    from: 'data-qid="${esc(q.id)}" data-status', to: 'data-qid="${q.id}" data-status' },
  { name: 'stored XSS: question text is no longer escaped', only: 'xss.imported-workspace',
    from: '<span class="q-text">${esc(q.text)}</span>', to: '<span class="q-text">${q.text}</span>' },
  { name: 'stored XSS: sheet names are no longer escaped', only: 'xss.model-output',
    from: '<h2 class="q-sec">${esc(s)}</h2>', to: '<h2 class="q-sec">${s}</h2>' },
  { name: 'a workspace file may choose where calls go', only: 'security.import-cannot-redirect',
    from: 'if(opts.trusted){\n      const from', to: 'if(true){\n      const from' },
  { name: 'workspace export leaks the API key', only: 'sec.api-key-is-session-only',
    from: 'settings: { ...S.settings, key: "" } };', to: 'settings: { ...S.settings } };' },
  { name: 'Gemini key goes back into the URL', only: 'gen.gemini',
    from: ':generateContent`, {', to: ':generateContent?key=${encodeURIComponent(p.key)}`, {' },
  { name: 'Anthropic body gains temperature', only: 'gen.claude-key.request-shape',
    from: '{ model, max_tokens, messages });', to: '{ model, max_tokens, messages, temperature: 0.2 });' },
  { name: 'empty completions count as answers', only: 'gen.empty-response.claude-key',
    from: 'if(!next.answer) throw new CallError("The provider returned an empty answer");', to: '' },
  { name: 'retry on 429 removed', only: 'gen.retry-on-429',
    from: 'if(!err || !err.retry || opts.once) throw err;', to: 'throw err;' },
  { name: 'a wrong key fails every question', only: 'gen.401',
    from: 'if(err.fatal || (err.unreachable && ++unreachable >= 2)) giveUp(err);', to: '' },
  { name: 'Undo of a redraft does nothing', only: 'gen.redraft-can-be-undone',
    from: '{ putBack(q, was); renderLedger(); persistQs(); } });', to: '{} });' },
  { name: 'invented claims are not listed', only: 'gen.claims-not-in-sources',
    from: 'unsupported: found.context ? checkClaims(answer, found.context, q.text, KB).unsupported : undefined };', to: 'unsupported: undefined };' },
  { name: 'every retrieved document counts as a citation', only: 'gen.retrieval-citations',
    from: 'const cited = KB.cite(answer, found.ranked);', to: 'const cited = { sources: S.docs.map(d => d.name) };' },
  { name: 'an engine document is shown under its file name', only: 'engine.view-and-remove',
    from: '.replace(/~[0-9a-f]{8}(?=\\.[a-z]+$)/i, "")', to: '' },
  { name: 'an incomplete copy of old work is deleted', only: 'persist.keeps-an-incomplete',
    from: 'if(!ok || !whole) return;', to: 'if(!ok) return;' },
  { name: 'deleted sources stay cited', only: 'gen.coverage-check-drops',
    from: 'q.sources = (q.sources || []).filter(s => names.has(s));', to: '' },
  { name: 'only the first part of a long RFP is read', only: 'intake.long-rfp',
    from: 'const parts = splitRfp(source),', to: 'const parts = [source.slice(0, PART_CHARS)],' },
  { name: 'the sheet is read from its used range instead of A1', only: 'used-range-not-at-A1',
    from: 'XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", range: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: b.e }) })', to: 'XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" })' },
  { name: 'filled cells lose the issuer\'s format', only: 'export.fill.keeps-everything-else',
    from: 'styles.wrapped(base)', to: 'styles.wrapped("0")' },
  { name: 'filled rows keep a height that hides the answer', only: 'export.fill.keeps-everything-else',
    from: 'if(tall === -1) attrs = setAttr(setAttr(attrs, "ht", null), "customHeight", null);', to: 'if(false);' },
  { name: 'the calculation chain names a formula that is gone', only: 'export.fill.replaced-formula',
    from: 'if(dropped && linkTo("calcChain")){', to: 'if(false){' },
  { name: 'filled cells are replaced without asking', only: 'export.fill.filled-template',
    from: 'if(filled.length){\n      const f', to: 'if(false){\n      const f' },
  { name: 'DOCX export keeps raw ** markers', only: 'export.docx',
    from: 'while((m = re.exec(cleaned)) !== null){', to: 'while(false){' },
  { name: 'source file names are exported by default', only: 'export.sources-are-off',
    from: 'approvedOnly:false, sources:false, gaps:false }', to: 'approvedOnly:false, sources:true, gaps:false }' },
  { name: 'gap sheet no longer written to the XLSX export', only: 'export.xlsx',
    from: 'if(S.exportOpts.gaps && gaps.length) sheets.push(', to: 'if(false) sheets.push(' },
  { name: 'CSV quotes are not doubled', only: 'export.csv',
    from: 'csvSafe(v).replace(/"/g,\'""\') + \'"\';', to: 'csvSafe(v) + \'"\';' },
  { name: 'CSV export drops the UTF-8 BOM', only: 'export.csv',
    from: 'new Blob(["\\uFEFF" + matrix(rows)', to: 'new Blob([matrix(rows)' },
  { name: 'a save overwrites what another tab saved', only: 'persist.two-tabs-merge',
    from: 'if(stored !== null && stored !== _qsSeen){\n    let remote', to: 'if(false){\n    let remote' },
  { name: 'work from 1.0 is left behind', only: 'persist.moves-work',
    from: '  await migrateOldWork();\n', to: '' },
  { name: 'text typed before closing is lost', only: 'persist.typing',
    from: ' takeLeftEdit(); }', to: ' }' },
];

const picked = MUTATIONS.filter((x) => x.name.includes(arg('--mutation', '')));
const src = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
let bad = 0, next = 0;
async function one(m, port) {
  // a pattern that is gone or no longer unique tests nothing: say so instead of passing
  const n = src.split(m.from).length - 1;
  if (!n || (n > 1 && !/integrity/.test(m.from))) { bad++; console.log(`STALE ${m.name}: found ${n} times in index.html (the code changed; update the mutation)`); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-mut-'));
  try {
    fs.writeFileSync(path.join(tmp, 'index.html'), src.replace(m.from, () => m.to));
    const out = await new Promise((done) => {
      const p = spawn(process.execPath, [run, '--root', tmp, '--only', m.only, '--jobs', '2', '--port', String(port)], { env: { ...process.env, E2E_OUT: path.join(tmp, 'out') } });
      let text = '';
      const timer = setTimeout(() => p.kill(), 240000);
      p.stdout.on('data', (d) => { text += d; }); p.stderr.on('data', (d) => { text += d; });
      p.on('close', () => { clearTimeout(timer); done(text); });
    });
    const caught = /^FAIL /m.test(out);
    console.log(`${caught ? 'CAUGHT' : 'MISSED'} ${m.name}  [--only ${m.only}]`);
    if (!caught) { bad++; console.log(out.split('\n').slice(0, 12).join('\n')); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
(async () => {
  await Promise.all(Array.from({ length: Math.min(+arg('--jobs', 4), 16) }, async (_, i) => { while (next < picked.length) await one(picked[next++], 18844 + i); }));
  console.log(bad ? `${bad} mutation(s) not caught or stale` : `all ${picked.length} mutations caught`);
  process.exit(bad ? 1 : 0);
})();
