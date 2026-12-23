# Changelog

Notable changes to Countersign, newest first. Dates are commit dates. Earlier detail is in the commit log.

## [1.1.0] - 2026-12-23

Work saved by 1.0 is picked up the first time the new page opens. Documents an older engine
stored are found as they are.

### Install

- `npx github:dboudreau00/Countersign`, or `node server.js`, serves the app and the engine on
  one address. The page's libraries are kept on the server, so browsers need no CDN.
- A Windows service with a setup window, a systemd service, and a container.
- CI installs, updates and removes each of them on a clean machine.
- The artifact edition is a complete page. The 1.0 build counted on the publisher to add its
  document type, encoding and viewport, and without them phones got the desktop layout.

### The app

- Several RFPs over one knowledge base, with a menu to switch between them.
- Work is kept in IndexedDB. A knowledge base of several megabytes is saved, where 1.0 lost it
  on reload. The last words typed survive closing the tab, and storage that cannot be read is
  never written over.
- A citation opens the document at the passage it quotes.
- Figures, standards and names in an answer that no document contains are listed under it.
- Check coverage scores every question without an AI call, and the Gaps view names the topics
  to document.
- Questions are read from an RFP of any length, part by part. 1.0 asked for 40 at most.
- Three answers are drafted at a time, Stop stops, and a redraft or a deletion can be undone.
- A wrong or missing key stops the run and opens Settings; the questions stay as they were.
- Test connection in Settings.
- Importing a workspace file adds its RFP beside the others. It used to replace everything.
- New layout for phones and tablets. Every control has a name, and every text meets WCAG AA
  contrast in the light and the dark theme.
- Outside Claude the provider starts as Claude API; the keyless one is offered only where it
  works.

### Finding and checking

- The page and the engine share one implementation, with BM25 ranking and about 70 groups of
  terms that name the same thing. On the 35 questions 1.0 was measured with, the first passage
  is right for all (was 96%) and every gap is told apart (was 89%).
- Only the documents an answer draws on are cited. All that were sent to the model used to be.
- A document is indexed up to 2,000,000 characters (was 220,000).

### Export

- Writing answers into the issuer's workbook keeps its fonts, fills, borders, dropdowns,
  conditional formatting, frozen panes, images and charts. Only the answer cells change.
- CSV files keep their separator, encoding and line breaks when they are filled in.
- The Word export has real lists, headings and page numbers.
- Names of source files are left out of exports unless they are asked for.

### Servers

- A token for each person (`COUNTERSIGN_TOKENS`), and tokens that can ask but not change the
  documents.
- A limit on model calls for each person (`RATE_LIMIT`, 120 a minute), and `TRUST_PROXY` for
  use behind a reverse proxy.
- `/answer` and `/batch` return `quotes` and `unsupported`. `/docs` lists the documents and
  returns the text of one. `/health` has `ready`.
- A full knowledge base takes 320 MB of memory (was 580 MB) and 50 ms to search.
- The proxies also pass on `claude-sonnet-5-6` and `claude-haiku-5-5`.

## [1.0.0] - 2026-11-19

First tagged release. It covers everything below.

### What it does

- Builds a knowledge base from up to 500 sources (PDF, DOCX, XLSX, CSV and text) and extracts the questions from an RFP, RFI or RFQ in the same formats or from pasted text.
- Drafts a grounded answer for each question with citations and a coverage score, and flags the questions the documentation cannot answer.
- Exports to DOCX, XLSX and CSV, or writes the answers back into the issuer's original workbook.
- Runs on the Claude API, Gemini, any OpenAI-compatible endpoint, a team proxy (`proxy.php` or `proxy.js`), the standalone answer engine (`engine.js`), or inside Claude as an artifact.
- Ships its own checks: an evaluation harness with a CI canary (`eval/`), a browser end-to-end suite (`e2e/`) and behavior checks for the engine and the proxies (`test/`).
- Licensed under the GNU AGPL-3.0.

## Before 1.0.0

- **2026-11-14.** The engine answers with Gemini as well as Claude, writes knowledge base files atomically, and leaves Gemini's thought parts out of answers. The artifact edition is built from `index.html` by `artifact/make-artifact.mjs`, with an install guide.
- **2026-11-13.** Countersign logo in the sidebar and README. OpenAI reasoning models are retried with `max_completion_tokens`. RFP acronyms are expanded in local retrieval. `/ingest` caps the document count and the indexed text. A same-host HTTPS origin is accepted without a token.
- **2026-11-02.** The interface is rebuilt around a question list and an answer panel, with end-to-end coverage of filters, question navigation, RFP intake and the phone layout.
- **2026-10-21.** Proxy hardening: `proxy.php` refuses to forward without a team token, and a negative `max_tokens` falls back to the cap.
- **2026-10-11.** The licence is the GNU AGPL-3.0 (an MIT licence added earlier that day was replaced). The browser end-to-end suite is added. The round trip no longer overwrites the issuer's cells unasked, two tabs merge instead of overwriting each other, cross-origin and DNS-rebound requests are refused when no token is set, different document names no longer overwrite each other in the engine, and retrieval matches short versions, percentages, accented words and CJK text.
- **2026-09-30.** pdf.js, SheetJS, mammoth and docx are updated. The engine and proxies bind to loopback and require JSON bodies. CSV export neutralizes formula prefixes. The default Claude model moves to `claude-sonnet-5-5`. The engine updates its index per document.
- **2026-09-16 and 2026-09-17.** The evaluation harness is added, with retrieval metrics, recorded answers and groundedness scoring in CI. Repairs after the first full test: the Gemini provider, the round-trip export, a stored XSS and the engine's `/forget`.
- **2026-07-22.** First upload.
