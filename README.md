<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/countersign-logo-dark.png">
    <img src="docs/brand/countersign-logo.png" alt="Countersign" width="320">
  </picture>
</p>

<p align="center">Answer RFPs, RFIs and security questionnaires from your own documents.</p>

<p align="center">
  <a href="https://github.com/dboudreau00/Countersign/actions/workflows/test.yml"><img src="https://github.com/dboudreau00/Countersign/actions/workflows/test.yml/badge.svg" alt="test"></a>
  <a href="https://github.com/dboudreau00/Countersign/actions/workflows/e2e.yml"><img src="https://github.com/dboudreau00/Countersign/actions/workflows/e2e.yml/badge.svg" alt="e2e"></a>
  <a href="https://github.com/dboudreau00/Countersign/actions/workflows/install.yml"><img src="https://github.com/dboudreau00/Countersign/actions/workflows/install.yml/badge.svg" alt="install"></a>
  <a href="https://github.com/dboudreau00/Countersign/actions/workflows/eval.yml"><img src="https://github.com/dboudreau00/Countersign/actions/workflows/eval.yml/badge.svg" alt="eval"></a>
</p>

![The Responses page: the question list with status and coverage on the left, the selected answer with a claim to check and its cited sources on the right](docs/screenshots/responses.png)

Add your policies, product documents and past answers. Load the questionnaire. Countersign
drafts an answer to each question from the passages it finds, shows those passages beside
the answer, names anything in the answer that your documents do not say, and lists the
questions they cannot answer at all. You edit, approve, and export to Word, Excel, CSV or
the issuer's own spreadsheet.

It is one HTML file. It runs on your computer, on your server or on plain web hosting, with
Claude, Gemini or any OpenAI-compatible model. There is no account to make.

- [What it does](#what-it-does)
- [Install](#install)
- [Your first questionnaire](#your-first-questionnaire)
- [Share it with a team](#share-it-with-a-team)
- [AI providers](#ai-providers)
- [What leaves your computer](#what-leaves-your-computer)
- [Known limits](#known-limits)
- [Troubleshooting](#troubleshooting)
- [How well it finds things](#how-well-it-finds-things)
- [Files and development](#files-and-development)

## What it does

**Reads the questionnaire as it came.** A spreadsheet is imported by its columns, from every
sheet that holds questions, with no AI call. PDF, Word and pasted text are read by the AI
from the first page to the last. Numbering is kept.

![Loading a spreadsheet: the sheet and the reference, question and answer columns are recognised, and the first questions shown](docs/screenshots/intake.png)

**Shows where each answer comes from.** A citation opens the document at the passage it
quotes. A figure, a standard or a name that no document contains is listed under the answer
before you approve it.

![A cited document opened at the quoted passage](docs/screenshots/source.png)

**Finds the gaps first.** Check coverage scores every question against your documents
without an AI call and says which topics to add a document on.

![The Gaps view: two questions the documents do not answer, with the missing topics](docs/screenshots/gaps.png)

**Hands back the issuer's own file.** Answers go into the answer column of the workbook you
were sent. Fonts, colours, dropdowns, conditional formatting, frozen panes, protection,
images and formulas stay as they were. This is the filled workbook in Excel:

![The issuer's workbook in Excel with the answers filled in](docs/screenshots/excel.png)

And the Word export in Word, beside the page it comes from:

<p>
  <img src="docs/screenshots/word.png" width="38%" alt="A page of the Word export: questions as headings, answers with real lists, a numbered footer">
  <img src="docs/screenshots/export.png" width="60%" alt="The Export page: progress, the four formats and the options">
</p>

It also keeps several RFPs side by side over one knowledge base, saves as you type, drafts
three answers at a time and stops when you say so, undoes a redraft or a deletion, turns
approved answers into a source for the next RFP, and works on a phone and in the dark.

![Three phone screens: the question list, an answer and the export](docs/screenshots/phone.png)

![The Responses page in dark mode](docs/screenshots/responses-dark.png)

The screenshots show a made-up vendor and customer.

## Install

| You want | Do this |
|---|---|
| To try it, or to work alone | [Open the file](#open-the-file). Nothing to install. |
| It running on your computer or a server | [One command](#one-command), with Node.js |
| A Windows service with a setup window | [Windows](#windows) |
| A Linux service | [Linux](#linux) |
| A container | [Docker](#docker) |
| It on your web hosting, cPanel for example | [Web hosting](#web-hosting) |
| It inside your Claude account, with no API key | [Claude artifact](#claude-artifact) |

### Open the file

Download [`index.html`](index.html) (the download button is at the top right of that page)
and double-click it. Open **Settings**, choose a provider and paste your API key. Your work
is saved in that browser.

### One command

With [Node.js](https://nodejs.org) 18 or later and git:

```bash
npx github:dboudreau00/Countersign
```

It opens at `http://127.0.0.1:8790`. Without npx, download or clone the repository and run
`node server.js` in it. There are no packages to install.

This way the page and the [answer engine](ENGINE.md) come from one address, and the page's
libraries are kept there too, so browsers need no access to a CDN. To give the server an API
key that everyone uses, put it in a file named `.env` (copy [`.env.example`](.env.example)):
next to `server.js`, or in `.countersign` in your home folder when you use npx.

### Windows

[Download the repository](https://github.com/dboudreau00/Countersign/archive/refs/heads/main.zip),
extract it and double-click `windows\setup.cmd`. Windows may warn about a file from the
internet: choose **Run**, or **More info** and then **Run anyway**.

<img src="docs/screenshots/setup.png" width="470" alt="The Windows setup window: AI provider, model, API key, who can reach it and the port">

Choose the provider, paste the key and press **Install**. If Node.js is missing, Install
adds it with winget. **Test AI** then asks one sample question. Open the window again to
change a setting or to update.

It runs as a service under the LocalService account and starts with Windows. Settings and the
key are in `%ProgramData%\Countersign`, which only administrators and the service can read.
From an elevated PowerShell, `.\windows\install.ps1` does the same, with its options
documented at the top of the script, and `.\windows\uninstall.ps1` removes it. Your settings
and documents stay unless you add `-RemoveData`.

### Linux

On a distribution with systemd, with Node.js 18 or later:

```bash
git clone https://github.com/dboudreau00/Countersign.git
cd Countersign
sudo ./linux/install.sh                    # this machine only
sudo ./linux/install.sh --listen 0.0.0.0   # for a team: makes a team token
```

It asks for the API key. `--provider gemini` uses Gemini. The service runs as its own user
with a read-only file system. Settings are in `/etc/countersign/countersign.env` and
documents in `/var/lib/countersign`. Run it again to update, and `sudo ./linux/uninstall.sh`
to remove it (`--remove-data` for the settings and documents too).

### Docker

```bash
git clone https://github.com/dboudreau00/Countersign.git
cd Countersign
cp .env.example .env       # then set ANTHROPIC_API_KEY and COUNTERSIGN_TOKEN in it
docker compose up -d
```

Open `http://localhost:8790`. Documents are kept in a volume.

### Web hosting

Any host that serves files will do. Upload `index.html`, and each person uses their own key.
For one shared key on PHP hosting, upload `proxy.php` beside it:

```
public_html/rfp/
    index.html               the app
    proxy.php                holds the API key on the server
    countersign-data.json    optional: a knowledge base for new visitors
```

1. In `proxy.php`, or in your hosting panel's environment variables, set the API key and a
   team token (`COUNTERSIGN_TOKEN`). Without a token it refuses every request, because anyone
   can find a file in `public_html`.
2. In the app, choose **Settings, Team proxy** and enter the token.
3. To start everyone from the same documents, set the app up as you want it, use
   **Settings, Workspace file, Export**, and upload the file. A first visit loads its
   documents and takes over its provider. Later visitors get it with **Load from site**.

`countersign-data.json` can be read by anyone who can reach the address. Protect the folder
with a password if the documents are not public. PHP 7.1 or later with curl is enough.

On a Node host, `proxy.js` does the same job as `proxy.php`; `server.js` does more.

### Claude artifact

Countersign also runs as a private artifact in your own Claude account. Answers are drafted
through that account, so there is no API key and no server.

1. Build it:

   ```bash
   git clone https://github.com/dboudreau00/Countersign.git
   cd Countersign
   node artifact/make-artifact.mjs
   ```

2. Start [Claude Code](https://claude.com/claude-code) in the same folder and ask:

   ```text
   Publish artifact/dist/index.html as an artifact. Publish the three files under
   artifact/dist/vendor with it, at the same paths next to the page
   (vendor/xlsx/xlsx.full.min.js, vendor/pdfjs/pdf.min.mjs, vendor/pdfjs/pdf.worker.min.mjs),
   and declare the capabilities sample, db, user and downloads.
   ```

3. Open the link it gives you. Claude asks for your permission before the first draft.

Share it from the artifact's **Share** menu. Each person drafts through their own Claude
account and has their own work, which nobody else can read. To update, run the build again
and ask Claude Code to publish it to the same link; saved work is kept. What the build
changes and why is in [`artifact/README.md`](artifact/README.md).

## Your first questionnaire

![The knowledge base: the documents with their type, words, size and the date each was added](docs/screenshots/knowledge-base.png)

1. **Knowledge base.** Drop in the documents you answer from: security policies, the SOC 2
   report, architecture and product documents, and above all old questionnaires you answered.
2. **Responses.** Drop in the RFP. For a spreadsheet, check the columns it found and press
   **Import**. For PDF, Word or pasted text, press **Extract questions**, then compare the
   list with the RFP.
3. **Check coverage.** Read the Gaps view before drafting. Adding one missing document here
   is worth more than editing ten answers later.
4. **Draft remaining.** Then go through the answers: edit in place, look at anything under
   **Not in your sources**, and press **Approve** (Ctrl+Enter), which moves on to the next.
5. **Export.** For an imported spreadsheet, the issuer's own file is chosen already.
   Afterwards, **Add to knowledge base** keeps the approved answers for the next RFP.

Start another RFP from the menu at the top left. They share the knowledge base.

## Share it with a team

Run `server.js`, or one of the installers built on it, on a machine everyone can reach. The
server holds the API key and one knowledge base: a document that one person adds is there for
everyone. Questions and answers stay in each person's browser, and move between people with
**Settings, Workspace file**.

- **Token.** The server listens to this computer only. On any other address it does not start
  without a token, and the installers make one for you. Each person enters it once per session
  in Settings. To be able to take one person's access away, give each their own:
  `COUNTERSIGN_TOKENS=ana:LONG-TOKEN,ben:ANOTHER-LONG-TOKEN:read`. With `:read` they can ask
  but not change the documents.
- **HTTPS.** The servers speak plain HTTP. Beyond a network you trust, put a reverse proxy in
  front, and set `TRUST_PROXY=1` so that the limit below counts people and not the proxy. With
  Caddy that is:

  ```
  rfp.example.com {
      reverse_proxy 127.0.0.1:8790
  }
  ```

- **Limit.** Each person can make 120 model calls a minute. `RATE_LIMIT` changes it.

Every setting, and the HTTP API for calling the engine from other programs, is in
[`ENGINE.md`](ENGINE.md).

## AI providers

| Provider | Needs |
|---|---|
| **Claude API** | A key from console.anthropic.com. Default model `claude-sonnet-5-5`. |
| **Gemini** | A key from aistudio.google.com. Default model `gemini-flash-latest`. |
| **OpenAI-compatible** | A key and, for anything but OpenAI, the address. Default model `gpt-4o-mini`. |
| **Team proxy** | The address of your `proxy.php` or `proxy.js`, and its token. |
| **Countersign Engine** | The address of your server, and its token. |
| **Claude** | Nothing. Only inside Claude. |

**Test connection** sends one short request and says what is wrong if it fails. Leave the
model blank for the default; newer names are suggested as you type. A page served by
`server.js` with a key starts on the engine by itself.

<img src="docs/screenshots/settings.png" width="360" alt="Settings: the provider, its key, a connection test, tone and answer lengths">

## What leaves your computer

- **Documents are read in the browser.** Drafting an answer sends the question and the
  passages found for it, up to about 11,000 characters, to the provider you chose. Reading an
  RFP with the AI sends its text. Importing a spreadsheet and checking coverage send nothing.
- **With the engine,** documents go to your server and stay there.
- **API keys and team tokens** are held until the page is closed or reloaded. They are not
  saved, not exported, and sent only to the provider they belong to.
- **Work is saved in the browser** on that device. **Settings, Workspace file, Export** is the
  backup, and the way to move it.
- **Exports do not name your source files** unless you ask, because a file name can give away
  another customer.
- **A workspace file from someone else** brings documents, questions and answer lengths. It
  cannot change where your key or your questions are sent.
- **Outside code** is limited to four libraries and two typefaces, each pinned by a SHA-384
  hash: a changed file is refused. `server.js` adds a content security policy.

Never put an API key into `index.html`: anyone who opens the page can read it.

## Known limits

- **A person has to read every answer.** The check under an answer is lexical. It catches an
  invented figure, standard or name, and it misses a false statement without one, such as "we
  are fully compliant".
- **It matches words, not meaning.** It knows about 70 groups of terms that mean the same in
  this field (SSO and single sign-on, uptime and availability, sub-processor and subcontractor)
  and the forms of a word. A question in words your documents never use can still show as a
  gap. It leans that way on purpose: a false gap costs a minute, a wrong answer the bid.
- **Scans need OCR first.** A PDF without a text layer is refused with that reason.
- **English works best.** Other languages are matched by whole words without their forms, and
  Chinese and Japanese by pairs of characters.
- **The AI can miss a question** in a PDF or Word RFP, or read a section heading as one.
  Compare the list with the RFP.
- **An old `.xls`** is handed back as `.xlsx` and loses some formatting on the way. The app
  says so. In `.xlsx` and `.xlsm` files only the answer column is written; a "Compliant?"
  column beside it is left to you.
- **No simultaneous editing.** Two tabs of one browser stay in step. Two people working on one
  RFP pass the workspace file.
- **Size.** 500 sources, 2 million characters each (about 300,000 words), 60 million in all.
  A full engine takes about 320 MB of memory, 12 seconds to start and a twentieth of a second
  to search.
- **Recent browsers only.** Chrome or Edge 125, a supported Firefox ESR, or Safari 18, or
  later: the versions its PDF reader supports.

## Troubleshooting

An error names the status and repeats the provider's own explanation. **Settings, Test
connection** is the quickest check.

| You see | Do this |
|---|---|
| `Claude API 401 (check your API key)` | The key is wrong or was revoked. Paste it again: it is not kept over a reload. |
| `Proxy 401` or `Engine 401 (check the team token)` | The token in Settings is not the server's `COUNTERSIGN_TOKEN`. |
| `Gemini API 404 (unknown model …)` | Clear the Model field to use the default. |
| `429` or `503` | The provider is busy, or it or your own server is limiting calls. The app waits and tries once more. Draft the rest later, or use another model. |
| "Couldn't reach …" | The address is wrong, the server is off, or something on the network blocks it. For a page on another host, set `ALLOW_ORIGIN` on the server to the page's origin. |
| "Claude declined this request" | The provider's safety filter refused that one question. Reword it, or choose another model. |
| "Some libraries didn't load" | A CDN is blocked. Use `server.js`, which serves them itself. |
| `Port 8790 is already in use` | Another program has it. Set `PORT`. |
| `Proxy 500: Server not configured` | The key or the token is missing in `proxy.php`. The message says which. |
| "Your saved work could not be read" | The browser's storage did not answer. Nothing is lost or written over. Reload the page. |
| "Couldn't save" | The disk is full or storage is blocked, as in some private windows. Export the workspace file before closing. |

On Windows the service's log is `%ProgramData%\Countersign\logs\service.log`. On Linux use
`journalctl -u countersign`.

## How well it finds things

Two made-up vendors, 100 questions, and a check that fails when a number drops:

| Questions | First passage is right | Right passage in the first three | Gaps told apart |
|---|---|---|---|
| 63 on one vendor's documents, 28 of them in everyday words | 95% | 100% | 100% |
| 37 on a second vendor whose documents avoid the usual terms | 88% | 92% | 86% |

The second row is the harder one, and still flattering. Before the vocabulary was extended
with what that set had shown to be missing, it scored 56% for the first passage and 60% for
gaps. Documents with unusual wording can land there, so read the Gaps view with that in mind,
and put your own past questionnaires into the knowledge base: they use the buyers' words.

`node eval/run.js` repeats both rows in seconds, without a key. How they are scored, and how
to add your own questions, is in [`eval/README.md`](eval/README.md).

## Files and development

| File | What it is |
|---|---|
| `index.html` | The app |
| `server.js` | The app and the engine on one address |
| `engine.js` | The answer engine alone: [`ENGINE.md`](ENGINE.md) |
| `proxy.php`, `proxy.js` | A shared key, nothing more |
| `windows/`, `linux/`, `Dockerfile`, `compose.yaml` | Installers and container |
| `artifact/` | The Claude artifact edition |
| `test/`, `e2e/`, `eval/` | Checks: servers, browser, search quality |

There is no framework, no build step and no dependency. The page and the engine carry the same
search code, character for character, and a check fails if they drift. To change something,
start with [`CONTRIBUTING.md`](CONTRIBUTING.md). What changed lately is in
[`CHANGELOG.md`](CHANGELOG.md).

## Licence

[GNU AGPL-3.0](LICENSE) © 2026 elemosecurity.

You may run, study, change and share it. If you offer a modified version to other people over
a network, the licence asks you to offer them its source. Running it for your own organisation
asks nothing of you.
