# Browser end-to-end suite

Drives the real `index.html` in a headless browser with Playwright: 148 tests and about
1,000 checks. They cover loading documents and RFPs in every format, each AI provider, retries and
errors, stopping and undoing, all exports read back with real libraries, writing into the
issuer's workbook, saving and two tabs on one browser, workspace files, stored XSS, blocked
CDNs, search in several scripts, keyboard and screen reader names, contrast in both themes,
phone and tablet layouts, `server.js` in front of the page, and the built artifact edition.

The page and its libraries are real, loaded from their CDNs. Every AI endpoint, the team
proxy and the engine are answered by mocks, so no API key is needed. Fixtures are made at run
time; nothing binary is committed.

## Run it

The app has no dependencies, so Playwright goes into this folder only:

```bash
npm install --prefix e2e --no-save playwright@1.66.1
cd e2e
npx playwright install chromium
node run.js
```

`node run.js` tests the repository it sits in. Options:

- `--only <name>[,<name>]` runs the tests whose names contain any of the words, and `--list`
  prints every name.
- `--browser chromium|firefox|webkit` picks the browser (install it first). WebKit is the
  nearest thing to Safari off a Mac.
- `--jobs N` sets how many tests run at once (default 3).
- `--root <dir>` tests another copy of the app.
- `PLAYWRIGHT_DIR=<path to node_modules/playwright>` uses an install elsewhere.
- `LAYOUT_SHOTS=<dir>` saves a picture of every screen at every size `layout.` tests.

It prints one PASS, FAIL or INFO line per check and a SUMMARY line, and exits non-zero if any
check fails. A failing test leaves a screenshot and a log in `out/`.

## Proving the checks bite

`node tools/mutation-check.js` copies the app to a temporary folder, breaks `index.html` in
one specific way at a time, 33 in all, and requires the matching tests to fail. The
repository is never touched. `--jobs N` runs several at once, `--mutation <words>` picks some.

## Scripts

- `scripts/screenshots.js [--out <dir>]` takes the README screenshots from the real page: a
  made-up vendor's documents, a real spreadsheet as the questionnaire, answers from a mocked
  model. It leaves the exported Word and Excel files in `out/`; `excel.png` and `word.png` are
  those two printed from Excel and Word.
- `scripts/checkjs.js <file.html>` compiles each inline script, which `node --check` cannot do
  for HTML, and reports raw control characters.
- `scripts/timeout-check.js <dir>` checks that a provider that never answers fails with one
  retry.
- `scripts/live-app-gemini.js <dir>` runs the page's own reading, search and drafting against
  the live Gemini API. It needs `GEMINI_API_KEY`; `GEMINI_MODEL` is optional.
- `scripts/dashes.js <file>` lists em and en dashes outside code comments.
