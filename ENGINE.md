# Countersign Engine

`engine.js` holds your API key and your documents and turns a question into an answer drawn
from them, over HTTP. The Countersign app uses it; so can a CRM, a chat bot, a portal script
or `curl`. It is one file for Node 18 or later, with no dependencies.

`server.js` is this engine with the app in front of it, on one address. Everything below
holds for both.

- [Run it](#run-it)
- [Settings](#settings)
- [Documents](#documents)
- [API](#api)
- [Client examples](#client-examples)
- [HTTPS and other people](#https-and-other-people)
- [How it finds things](#how-it-finds-things)
- [Size and speed](#size-and-speed)

## Run it

```bash
ANTHROPIC_API_KEY=sk-ant-... COUNTERSIGN_TOKEN=a-long-token node engine.js
# Countersign Engine on http://127.0.0.1:8790  ·  42 docs / 1187 chunks  ·  token required
```

or, with the app, from a `.env` file ([`.env.example`](.env.example) lists the settings):

```bash
node server.js
```

The Windows, Linux and Docker installers in the [README](README.md#install) run `server.js`.

## Settings

All of them are environment variables. `server.js` also reads them from `.env` next to it.

| Variable | Default | Purpose |
|---|---|---|
| `PROVIDER` | `claude` | `claude` or `gemini`. Every endpoint keeps the same shape either way. Another value stops the engine at start. |
| `ANTHROPIC_API_KEY` | none | The key for `PROVIDER=claude`. Without it `/answer`, `/batch` and `/proxy` are refused; the rest works. |
| `GEMINI_API_KEY` | none | The key for `PROVIDER=gemini`. |
| `MODEL` | `claude-sonnet-5-5`, or `gemini-flash-latest` | The model that drafts. |
| `HOST` | `127.0.0.1` | Listen address. On any address but this computer's own the engine does not start without a token. |
| `PORT` | `8790` | Listen port. |
| `COUNTERSIGN_TOKEN` | none | One token for everyone. Every `POST` must then send it as `X-Team-Token`. |
| `COUNTERSIGN_TOKENS` | none | A token for each person: `ana:TOKEN,ben:TOKEN:read`. A name can be taken out without changing the others, and `:read` can ask but not change the documents. Each token has at least 12 characters. A malformed entry stops the engine at start. |
| `ALLOW_NO_TOKEN` | off | `1` lets it listen on other addresses without a token. Only on a network where everyone may spend your API key. |
| `RATE_LIMIT` | `120` | Model calls a minute for each person, or for each address on the shared token. `0` is no limit. Past it a call gets a `429` with `Retry-After`; a batch waits instead. |
| `TRUST_PROXY` | off | `1` behind a reverse proxy: tells callers apart by the address the proxy adds to `X-Forwarded-For`. |
| `ALLOW_ORIGIN` | `*` | The web origin that may call it from a browser. With neither this nor a token set, browser calls from other origins, and calls to any host name but this computer's own, are refused with a `403`. |
| `KB_DIR` | `kb` next to the script | The folder of documents. |
| `DATA_FILE` | `countersign-data.json` next to the script | A workspace file exported from the app. |
| `LIB_DIR` | `lib` next to the script | `server.js` only: where it keeps the page's libraries. |
| `CONCURRENCY` | `2` | Questions of a `/batch` answered at once, up to 4. |
| `MAX_DOCS` | `500` | Documents it holds. |
| `MAX_DOC_CHARS` | `2000000` | Characters indexed of one document. |
| `MAX_TOTAL_CHARS` | `60000000` | Characters indexed in all. |

Run with `npx`, `server.js` keeps `.env`, `kb` and `lib` in `~/.countersign` instead.

## Documents

Three sources, combined at start:

1. **The app.** With the Countersign Engine provider chosen, files dropped on the Knowledge
   base page are read in the browser and sent here. This is the way to add PDF, Word and
   Excel files.
2. **The `kb/` folder.** `.txt`, `.md`, `.csv` and `.json` files.
3. **A workspace file.** Export it from the app under **Settings, Workspace file** and save
   it as `countersign-data.json`.

A document sent while the engine runs is written into `kb/`, under a temporary name first, so
a process stopped half-way leaves the old file or the new one. It replaces any copy that came
from the workspace file.

## API

Bodies are JSON and must be sent as `Content-Type: application/json`; anything else is a
`415`. With a token set, every `POST` sends it as `X-Team-Token`. An error is
`{ "error": { "type": "engine_error", "message": "…" } }` with a fitting status.

| Call | What it does |
|---|---|
| [`GET /health`](#get-health) | Is it up, and how much does it hold |
| [`POST /answer`](#post-answer) | Draft one answer |
| [`POST /batch`](#post-batch) | Draft up to 100, streamed as they finish |
| [`POST /search`](#post-search) | The passages for a question, without the AI |
| [`POST /docs`](#post-docs) | List the documents, or read one |
| [`POST /ingest`, `POST /forget`](#post-ingest-and-post-forget) | Add, replace or remove a document |
| [`POST /proxy`](#post-proxy) | Pass a Claude request through |

### GET /health

```json
{ "ok": true, "ready": true, "docs": 42, "chunks": 1187,
  "provider": "claude", "model": "claude-sonnet-5-5", "token_required": true }
```

`ready` is `false` while no API key is set. This is the only call that needs no token.

### POST /answer

```json
{
  "question": "Do you support SAML SSO with Okta?",
  "type": "compliance",
  "tone": "formal, suitable for public-sector procurement",
  "max_words": 120
}
```

Only `question` is required, 3 to 4000 characters. `type` is `compliance` (opens with Yes, No
or Partially), `technical`, `commercial` or `narrative`. `tone` is one line of up to 80
characters. `max_words` is 20 to 500 and defaults to 220.

```json
{
  "answer": "Yes. The platform supports SAML 2.0 single sign-on with Okta, and is certified to ISO 42001.",
  "sources": ["security-policy.md"],
  "quotes": [{ "doc": "security-policy.md",
               "text": "The platform supports SAML 2.0 single sign-on with Okta, Microsoft Entra ID (Azure AD), Google Workspace and OneLogin." }],
  "coverage": 1,
  "missing_terms": [],
  "unsupported": ["ISO 42001"],
  "chunks_used": 2,
  "model": "claude-sonnet-5-5"
}
```

- **`sources`** are the documents the answer draws on, the strongest first. They are not
  everything the model was sent.
- **`quotes`** has the sentence of each source that best supports the answer.
- **`unsupported`** lists the figures, standards, acronyms and names in the answer that
  neither the question nor any document contains. Check each of them. An empty list is not
  proof: the check is lexical, and "we are fully compliant" passes it.
- **`coverage`** (0 to 1) is how much of what the question asks about the documents mention.
  Rare words count for more, a term counts when a document has it under another name, and
  words found together in one passage count for more than the same words scattered. Below 0.4
  the app calls the question a gap.
- **`missing_terms`** are the topics of the question that no document mentions.

A call never returns an empty answer. When the model declines or writes nothing, it is a
`502` with the reason.

### POST /batch

```json
{
  "questions": [
    { "ref": "3.1", "question": "Do you support SAML SSO?", "type": "compliance" },
    { "ref": "3.2", "question": "Describe encryption at rest.", "type": "technical" }
  ],
  "tone": "formal",
  "max_words": 180
}
```

`type`, `tone` and `max_words` can be set for the whole batch or for one question. `ref` and
`id` come back unchanged. The reply is `application/x-ndjson`, one object a line, each sent
the moment it is ready:

```
{"kind":"start","total":2,"model":"claude-sonnet-5-5","concurrency":2}
{"kind":"answer","index":1,"ref":"3.2","question":"…","answer":"…","sources":["security-policy.md"],"quotes":[…],"coverage":0.94,"missing_terms":[],"unsupported":[],"chunks_used":3,"ms":2140}
{"kind":"error","index":0,"ref":"3.1","question":"…","status":429,"message":"Upstream 429: rate limited"}
{"kind":"done","total":2,"succeeded":1,"failed":1,"elapsed_ms":5320}
```

- Answers come in the order they finish. Place them by `index`.
- One failed question does not stop the others. A `429` or a `5xx` from the provider is tried
  once more after two seconds.
- A stream without a `done` line was cut off. Questions with no line were not answered.
- A question that is not 3 to 4000 characters of text rejects the whole call with a `400`
  that names its position.
- Closing the connection stops the batch.
- With `"stream": false` the reply is one object, `{ …done, "results": […] }`, in order.

### POST /search

```json
{ "query": "encryption key rotation", "k": 5 }
```

Returns `coverage`, `missing_terms`, `sources`, `quotes` and `chunks`, the best `k` passages
(1 to 20, default 5), each starting with `[Source: name]`. It makes no AI call and is not
counted by `RATE_LIMIT`.

### POST /docs

`{}` lists the documents, `{ "docs": [{ "name": "security-policy.md", "chars": 2083 }] }`.
`{ "name": "security-policy.md" }` returns that one as `{ "name": "…", "text": "…" }`.

### POST /ingest and POST /forget

```json
{ "name": "SLA Policy (v2).pdf", "text": "We guarantee 99.95% uptime in every calendar month." }
```

```json
{ "ok": true, "name": "SLA Policy _v2_.pdf~e58ca679.txt", "chars": 51, "truncated": false,
  "max_doc_chars": 2000000, "persisted": true, "docs": 43, "chunks": 1188 }
```

Send text, not the file itself. Sending the same name again replaces the document.

- `name` in the reply is the file it is kept in. Characters that are not safe in a file name
  become `_`, and a name that had to change gets a short hash, so two names never share a file.
  `/docs` and `/forget` accept either name.
- `truncated` is `true` when the text was longer than `MAX_DOC_CHARS`.
- `persisted` is `false` when the document is indexed but could not be written to `kb/`, and
  so is gone after a restart.
- Past `MAX_DOCS` or `MAX_TOTAL_CHARS` a new document is refused with a `413`.

`/forget` takes `{ "name": "…" }`. It deletes the file in `kb/` too, if the document has one:

```json
{ "ok": true, "name": "SLA Policy _v2_.pdf~e58ca679.txt", "docs": 42, "file_removed": true }
```

Each addition and removal is written to the log with the name of the token, or the address,
that made it.

### POST /proxy

Takes a Claude `/v1/messages` body and returns the reply. Only `messages` and `system` are
passed on, `max_tokens` up to 16384, and the model is always the engine's own. It does what
`proxy.js` does, so one server is enough: the app's **Team proxy** provider also works with
`http://host:8790/proxy`.

## Client examples

**curl**

```bash
curl -s http://localhost:8790/answer \
  -H 'Content-Type: application/json' -H 'X-Team-Token: YOUR-TOKEN' \
  -d '{"question":"What are your recovery time and recovery point objectives?","type":"technical"}'
```

`curl -N` prints the lines of a `/batch` as they arrive.

**JavaScript**

```js
const res = await fetch("http://localhost:8790/batch", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Team-Token": TOKEN },
  body: JSON.stringify({ questions }),
});
let buffer = "";
for await (const part of res.body.pipeThrough(new TextDecoderStream())) {
  const lines = (buffer + part).split("\n");
  buffer = lines.pop();
  for (const line of lines) if (line) handle(JSON.parse(line));   // start, answer, error, done
}
```

**PHP**

```php
$ch = curl_init('http://localhost:8790/answer');
curl_setopt_array($ch, [
  CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'X-Team-Token: YOUR-TOKEN'],
  CURLOPT_POSTFIELDS => json_encode(['question' => 'Do you offer volume discounts?', 'type' => 'commercial']),
]);
$result = json_decode(curl_exec($ch), true);
```

## HTTPS and other people

The engine speaks plain HTTP. For anyone beyond this computer and a network you trust, leave
`HOST` at `127.0.0.1`, set a token, and put a reverse proxy with a certificate in front. Set
`TRUST_PROXY=1` so that each person has their own limit.

**Caddy** gets the certificate itself:

```
rfp.example.com {
    reverse_proxy 127.0.0.1:8790
}
```

**nginx** needs two defaults raised, for large documents and for long answers:

```nginx
location / {
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 10m;
    proxy_read_timeout 180s;
}
```

What protects it:

- The token is the only access control. Everyone who holds one can read every document, and
  everyone whose token is not `:read` can change them. There are no permissions for single
  documents.
- A wrong token is answered after half a second, which slows guessing.
- Without a token it serves this computer only, and refuses calls that a web page on another
  site makes through your browser.
- Bodies are limited to 1.5 MB, and to 8 MB for a document.

## How it finds things

```
question ──> words, their stems, and known terms ("SSO" is "single sign-on")
         ──> the best passages by BM25, up to 11,000 characters
         ──> a prompt that forbids inventing certifications, customers and figures
         ──> the model drafts
         <── the answer, its sources with quotes, coverage, and what no document backs
```

It matches words and not meaning. It knows about 70 groups of terms that name the same thing
in this field. A short version belongs to its word, so "SOC 1" and "SOC 2", "Type I" and
"Type II", "TLS 1.2" and "TLS 1.3" are different things, and asking for the one your
documents do not mention shows as a gap. Words in any script are matched whole, Chinese and
Japanese by pairs of characters. How well that works is measured in
[`eval/`](eval/README.md).

The app carries the same code, so an answer drafted in the browser and one drafted here
start from the same passages.

## Size and speed

Measured with 400 documents of 150,000 characters each, 60 million in all, on a desktop PC:

| Measure | Result |
|---|---|
| Start, until it answers | 12 seconds |
| Memory | 320 MB |
| One search | 50 ms, 80 ms at most |

The index is held in memory and built from the documents at each start.
