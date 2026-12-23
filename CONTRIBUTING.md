# Contributing to Countersign

Issues and pull requests are welcome. This page is the short version of how the project is built and what a change needs.

## Ground rules

- **The app stays one file.** `index.html` has no framework and no build step. The engine, the proxies and `server.js` have no dependencies. The libraries the page loads are pinned by an integrity hash.
- **Two blocks are shared.** The answer core is the same text in `engine.js` and `index.html`, and the gate (tokens and limits) in `engine.js` and `proxy.js`, so each file still works alone. Edit them in `engine.js`, then run `node test/core.js --write`.
- **No real customer data.** Do not put RFPs, proposals, customer documents, keys or tokens in the repository, in fixtures, in screenshots or in commit messages. Fixtures and screenshots use invented names.
- **Your change comes under the project's licence.** By sending a change you confirm you wrote it or may share it, and that it is distributed under the GNU AGPL-3.0 in `LICENSE`; the copyright holder may also license the code under other terms.

## Run the checks

Node 18 or later. These need no API key and no install, and take under a minute together.

```bash
node test/core.js      # the shared blocks match, and what the answer core does
node test/service.js   # server.js: the page, its libraries, settings, starting and stopping
node test/servers.js   # engine, proxy.js and proxy.php against local fakes of the Anthropic and Gemini APIs
node eval/run.js       # retrieval and groundedness against eval/baseline.json
```

The `proxy.php` checks are skipped when PHP is not installed. The browser suite installs Playwright into its own folder and drives the real page with every LLM endpoint mocked; see [`e2e/README.md`](e2e/README.md).

```bash
npm install --prefix e2e --no-save playwright@1.66.1
cd e2e
npx playwright install chromium
node run.js
node tools/mutation-check.js   # proves the checks fail when the behavior they guard is broken
```

The installers are run for real by `.github/workflows/install.yml`, on Windows and Linux machines that are thrown away afterwards.

## What a change needs

- **A check that fails without it.** An engine or proxy change gets a check in `test/servers.js`, a change to the answer core one in `test/core.js` or a case in `eval/`, and a change to `server.js` one in `test/service.js`. A page change gets a check in `e2e/`.
- **Documentation that stays true.** Update the README, `ENGINE.md` or `eval/README.md` when behavior a user can see changes, and add a line under Unreleased in [CHANGELOG.md](CHANGELOG.md).
- **Screenshots from the real page.** `node e2e/scripts/screenshots.js` rebuilds them with an invented vendor and RFP.

## Commits and pull requests

- Conventional commit subjects (`fix(engine): ...`, `feat(app): ...`, `docs: ...`), imperative mood, one logical change per commit. The body says why.
- Open a pull request against `main`, say what changed and what you ran, and wait for CI.
