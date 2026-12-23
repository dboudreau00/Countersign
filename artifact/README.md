# Countersign, Claude artifact edition

`make-artifact.mjs` turns the repository's `index.html` into a page that runs as a
claude.ai artifact: answers are drafted through the viewer's own Claude account, with no
API key and no server. To install it, follow
[Claude artifact](../README.md#claude-artifact) in the README.

```bash
node artifact/make-artifact.mjs            # reads index.html, writes artifact/dist/
```

Publish `artifact/dist/index.html` together with its three `vendor/` files, at the same
relative paths, and declare the capabilities `sample`, `db`, `user` and `downloads`.
Every patch must match its target exactly once, so a change to `index.html` that moves
the code stops the build instead of producing a half-patched page. `artifact/dist/` and
`artifact/vendor/` are build output and are not committed.

## What differs from index.html

An artifact runs in a frame that blocks every outbound request, download links, and scripts
from all but a few CDNs. So:

| Area | index.html | Artifact edition |
|---|---|---|
| AI | Claude API, Gemini, OpenAI-compatible, team proxy, Countersign Engine | Claude only, through the viewer's account (`sample`), one answer at a time. Claude asks the viewer before the first draft. A permission, account or usage-limit failure stops the run, and nothing is retried automatically. |
| Saving | This browser, then memory | The viewer's private store (`db`, under `data/users/<id>/`, which nobody else can read, the owner included), then this browser, then memory. A value over 240 KB is split into parts written under a fresh version and published by writing its head last. A refused write (view-only access) switches that browser to saving locally. |
| Exports | Download links | The viewer's save prompt (`downloads`): Word, Excel, CSV and the workspace file. |
| Libraries | SheetJS from cdn.sheetjs.com; pdf.js fetched with SRI into blob URLs | Published next to the page from `vendor/`, see below. mammoth (cdnjs) and docx (jsDelivr) load as before. |
| Typefaces | Fetched from jsDelivr and checked against their hash | Loaded from jsDelivr by address, because the frame blocks the fetch that a check needs. |
| Settings | Providers, "Load from site" | Neither. A first visit starts empty instead of looking for `countersign-data.json`. |
| Theme | OS setting, then the toggle in the app | The viewer's theme in Claude wins over the OS setting and is followed live. |

Work saved by an artifact built from 1.0 is moved when the new one opens.

## Libraries

The build reads each library's URL and SRI hash from `index.html`, downloads it once into
`artifact/vendor/`, and stops if the bytes do not match the hash. A copy already there is
used only when it matches. Offline, or behind a proxy Node cannot use, save the files at
those paths by hand and build again. With the current pins:

| File | Source | Size (bytes) | Pinned SRI |
|---|---|---|---|
| `vendor/xlsx/xlsx.full.min.js` | cdn.sheetjs.com, SheetJS 0.20.3 | 951,904 | `sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT` |
| `vendor/pdfjs/pdf.min.mjs` | jsDelivr, pdfjs-dist 6.3.289 legacy | 518,555 | `sha384-5NjcDwbJzXhI7QGdIeL4gC2aaEUnzbpPCN461DegG6G/1ym8f1MBJQpAjcXNOi5s` |
| `vendor/pdfjs/pdf.worker.min.mjs` | jsDelivr, pdfjs-dist 6.3.289 legacy | 1,317,034 | `sha384-2elss7Fc57S3C8hPKJxxGbtpWJRNsg0VWJqPR6PSSaIetveaFPnpIRIGVSml+d5+` |

SheetJS 0.20.3 is not on npm or cdnjs (both stop at 0.18.5, which has CVE-2023-30533 and
CVE-2024-22363), so it is published with the page rather than downgraded.

The artifact publisher refuses text files that hold control characters or U+FFFD, and
SheetJS and pdf.js keep both inside string literals (codepage and font tables). The build
rewrites every control and non-ASCII character inside a literal or comment as its
`\uXXXX` escape, which JavaScript reads as the same character. A small lexer places each
one; the build stops if one sits outside a literal or in a tagged template, and every
rewritten string, template chunk and regex must evaluate (or match) exactly as the
original. The page loads SheetJS with the escaped file's own SRI hash, which the build
prints with the size of each file it writes.

## Checked

`e2e/tests/15-artifact.js` builds this edition and runs it under the frame's rules with a
stand-in for Claude's runtime: the whole flow from documents to export, values over 240 KB,
work from 1.0, usage limits and Stop, an account that cannot save, the viewer's theme, and
the page served as it is or inside a page of the publisher's.

The stand-in is not Claude. In a real artifact, on 2026-12-23, 1.1 opened, saved to the
account and brought over the work 1.0 had saved there. Drafting, reading a PDF and exporting
were not tried in it that day.
