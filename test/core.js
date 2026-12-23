/**
 * Checks for the parts that more than one file carries, and for the answer core itself.
 * Zero dependencies.
 *
 *   node test/core.js           the shared blocks are identical, and the core behaves
 *   node test/core.js --write   copy the blocks from engine.js into index.html and proxy.js
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : ": " + detail}`);
};

/* ---------------- shared blocks ---------------- */
const BLOCKS = [
  { name: "answer core", start: "/* ==== answer core ====", end: "/* ==== end of answer core ====", in: ["index.html"] },
  { name: "gate", start: "/* ==== gate ====", end: "/* ==== end of gate ====", in: ["proxy.js"] },
];
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
function cut(text, { start, end }, file) {
  const a = text.indexOf(start), b = text.indexOf(end, a);
  if (a < 0 || b < 0 || text.indexOf(start, a + 1) >= 0) throw new Error(`${file}: expected one block from "${start}" to "${end}"`);
  const stop = text.indexOf("*/", b) + 2;
  return { a, stop, block: text.slice(a, stop) };
}
const source = read("engine.js").replace(/\r\n/g, "\n");
for (const b of BLOCKS) {
  const from = cut(source, b, "engine.js").block;
  for (const file of b.in) {
    const text = read(file).replace(/\r\n/g, "\n");
    const at = cut(text, b, file);
    if (process.argv.includes("--write") && at.block !== from) {
      fs.writeFileSync(path.join(ROOT, file), text.slice(0, at.a) + from + text.slice(at.stop));
      console.log(`wrote the ${b.name} into ${file}`);
      continue;
    }
    check(`${file} carries the same ${b.name} as engine.js`, at.block === from, "run `node test/core.js --write`");
  }
}

/* ---------------- the core, loaded on its own ---------------- */
const code = cut(source, BLOCKS[0], "engine.js").block;
const core = new Function(code + "\nreturn { createIndex, stem, readQuestion, checkClaims, buildPrompt, termFreqs, GAP_BELOW };")();
const index = (docs) => { const ix = core.createIndex(); for (const [name, text] of Object.entries(docs)) ix.add(name, name, text); return ix; };
const isGap = (ix, q) => ix.retrieve(q).coverage < core.GAP_BELOW;

/* Forms of one word that must meet, and look-alikes that must not. */
const SAME = `notify notified notification notifications | encrypt encrypted encryption encrypts | certify certified certification certificate |
  authenticate authenticated authentication | authorize authorised authorization | retain retained retention | delete deleted deletion | dispose disposal |
  provision provisioned provisioning | integrate integrated integration integrations | implement implemented implementation | configure configured configuration configurable |
  customize customised customisation customizable | recover recovered recovery recoverable | remediate remediated remediation | maintain maintained maintenance |
  assess assessment assessor | audit audited auditor audits | comply complies compliance compliant | resident residency | expire expires expiry expiration |
  store stored storage | isolate isolated isolation | available availability | scale scaling scalable scalability | secure secured security |
  vulnerable vulnerability vulnerabilities | access accesses accessible | pay payment payments | price prices pricing | commit committed commitment |
  manage managed management manager | deploy deployed deployment | escalate escalation | respond response responding | detect detected detection |
  approve approved approval | review reviews reviewed | operate operation operational | contract contracts contractual | renew renewed renewal |
  service services | type types | license licenses licensing licence | agree agrees agreed agreement | process processes | policy policies | centre center |
  organise organization organisations | programme program | cancel cancelled cancellation | install installed installation | rotate rotated rotation |
  tenant tenants tenancy | deliver delivered delivery | subscribe subscription | store storing | guarantee guarantees guaranteed | database databases`;
const APART = `renewable renewal | integrity integration | customer custom | server service | portal port | apply app | processor process | container contain |
  currency current | personnel personal | policy police | organization organ | community communicate | important import | production product |
  environment environmental | internal international | contractor contract | responsible response | mission miss | content contain`;
const groups = (s) => s.replace(/\n/g, " ").split("|").map((g) => g.trim().split(/\s+/));
const split = groups(SAME).filter((g) => new Set(g.map(core.stem)).size !== 1).map((g) => g.map((w) => `${w}>${core.stem(w)}`).join(" "));
check(`${groups(SAME).length} word families meet at one stem`, !split.length, split.join(" ; "));
const joined = groups(APART).filter(([a, b]) => core.stem(a) === core.stem(b)).map((g) => g.join("/"));
check(`${groups(APART).length} look-alikes stay apart`, !joined.length, joined.join(", "));

/* Concepts */
{
  const ix = index({
    "bcdr.txt": "Failover to a warm standby is rehearsed twice a year.",
    "identity.txt": "Staff sign in through SAML 2.0. A second factor is enforced for every account.",
    "exit.txt": "When the contract ends, customers can export their data for 30 days; our copies are then purged.",
    "network.txt": "The edge firewall will drop packets from unknown networks.",
  });
  check("\"disaster recovery\" finds a document that says \"failover\"", ix.retrieve("Describe your disaster recovery arrangements.").sources[0] === "bcdr.txt");
  check("a two-letter acronym (\"DR\") does too, and does not match \"drop\"", ix.retrieve("Describe your DR approach.").sources.join() === "bcdr.txt", ix.retrieve("Describe your DR approach.").sources.join());
  check("a document that names SAML answers a question about single sign-on", !isGap(ix, "Do you support single sign-on?"));
  check("a possessive does not break a phrase (\"export their data\" is data export)", !isGap(ix, "Do you support data export?"));
  const sso = index({ "a.txt": "Single sign-on is included in every plan." });
  check("the reverse does not hold: \"single sign-on\" does not answer \"Do you support SAML?\"", isGap(sso, "Do you support SAML?"));
}
/* Coverage */
{
  const ix = index({ "trust.txt": "We hold a SOC 2 Type II report and an ISO 27001 certificate, and commit to 99.95% uptime.",
    "a.txt": "Dependency scanning runs on every change.", "b.txt": "The order form carries the character of the agreement and is supported by email." });
  check("the wrong version of a standard is a gap", isGap(ix, "Do you hold a SOC 1 Type I report?") && !isGap(ix, "Do you hold a SOC 2 Type II report?"));
  check("the wrong number of a standard is a gap", isGap(ix, "Do you hold ISO 14001 certification?") && !isGap(ix, "Do you hold ISO 27001 certification?"));
  check("words scattered over unrelated documents do not add up to coverage", isGap(ix, "Do you support optical character recognition of scanned forms?"));
  const r = ix.retrieve("State the frequency and typical duration of helicopter maintenance.");
  check("missing topics leave out words that only name the kind of detail wanted", r.missingTopics.includes("helicopter") && !r.missingTopics.some((w) => /frequency|typical|duration/.test(w)), r.missingTopics.join(","));
  check("an empty index is all gap", core.createIndex().retrieve("Anything at all?").coverage === 0);
}
/* Citations: what the answer draws on, not everything the model was sent */
{
  const ix = index({
    "security.txt": "Customer data at rest is encrypted with AES-256. Keys are rotated every year in a managed key service.",
    "sla.txt": "Customer data is served with a 99.95% uptime commitment and a 10% service credit.",
    "vendors.txt": "Mailvane sends transactional email for customer data notices.",
  });
  const r = ix.retrieve("How is customer data encrypted at rest, and which vendors see it?");
  check("retrieval may send several documents", r.sources.length >= 2, r.sources.join());
  const c = ix.cite("We encrypt data at rest with AES-256 and rotate the keys every year.", r.ranked);
  check("only the document the answer draws on is cited", c.sources.join() === "security.txt", c.sources.join());
  check("the excerpt is the sentence that grounds the answer", c.quotes.length === 1 && /AES-256/.test(c.quotes[0].text), JSON.stringify(c.quotes));
  const headed = index({ "policy.txt": "9.4 Penetration testing\nExternal penetration testing is conducted annually by an accredited third party. Summaries are shared under NDA." });
  const quote = headed.retrieve("How often is penetration testing performed, and by whom?").quotes[0].text;
  check("the excerpt starts at the sentence, not at the heading above it", quote === "External penetration testing is conducted annually by an accredited third party.", quote);
  check("an answer that shares nothing with the documents keeps the retrieval order", ix.cite("Zzz qqq.", r.ranked).sources.join() === r.sources.join());
}
/* Claims */
{
  const ix = index({ "pentest.txt": "An accredited third party tests the platform every year.", "awards.txt": "Our testers are CREST members." });
  const ctx = "[Source: pentest.txt]\nAn accredited third party tests the platform every year.";
  const answer = "Yes. A CREST-accredited firm tests us every year, and we fix findings within 24 hours.";
  check("a specific that the context lacks is reported", core.checkClaims(answer, ctx, "Do you run penetration tests?").unsupported.join() === "24 hours,CREST", core.checkClaims(answer, ctx, "x").unsupported.join());
  check("but not when another document backs it", core.checkClaims(answer, ctx, "Do you run penetration tests?", ix).unsupported.join() === "24 hours");
  const spelled = "Recovery Time Objective: 4 hours. Sign-in works over OpenID Connect. Roles follow role-based access control.";
  check("an acronym is backed by the name it stands for", core.checkClaims("Our RTO is 4 hours, with OIDC and RBAC.", spelled, "").unsupported.join() === "");
  check("and by nothing else", core.checkClaims("Our RPO is 4 hours, with SAML and SCIM.", spelled, "").unsupported.join() === "RPO,SAML,SCIM");
}
/* The index is updated in place: adding, replacing and removing must equal a fresh build. */
{
  const text = (n, seed) => Array.from({ length: n }, (_, i) => `${seed} control ${i % 97} covers backup retention, encryption keys and access review number ${i}.`).join(" ");
  const live = core.createIndex();
  for (let i = 0; i < 40; i++) live.add("d" + i, "d" + i, text(400, "alpha" + i));
  for (let i = 0; i < 40; i += 2) live.remove("d" + i);
  for (let i = 1; i < 40; i += 4) live.add("d" + i, "d" + i, text(300, "beta" + i));
  const fresh = core.createIndex();
  for (const [k, d] of live.docs) fresh.add(k, k, d.text);
  const shape = (ix, q) => { const r = ix.retrieve(q); return JSON.stringify([r.coverage.toFixed(6), r.missing, r.ranked.map((c) => c.doc + c.text.slice(0, 40) + c.score.toFixed(6)).sort()]); };
  const qs = ["Describe backup retention.", "alpha3 access review", "beta5 encryption keys", "alpha2 is gone", "helicopter"];
  const diff = qs.filter((q) => shape(live, q) !== shape(fresh, q));
  check("an index changed in place answers like one built from scratch", live.chunks === fresh.chunks && !diff.length, `${live.chunks} vs ${fresh.chunks}; ${diff.join(" | ")}`);
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
