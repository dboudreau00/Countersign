/**
 * Groundedness scorer for drafted RFP answers (zero dependencies, deterministic).
 *
 * The question it answers: does the drafted answer derive from the retrieved context, or
 * did the model invent it? The claim check itself is part of the answer core in engine.js
 * (checkClaims), because the web app and the engine run it on every draft. This file turns
 * it into a score and pins down, with self-tests, what it catches and what it ignores.
 *
 * It is deliberately lexical. It will not catch a paraphrased false claim that contains
 * no specifics ("we are fully compliant"), and it cannot judge nuance. What it can do is
 * run in CI in milliseconds with no API key and no randomness, which is what a drift
 * canary needs. Pair it with the must_mention / must_not_mention checks in cases.json.
 */
"use strict";

const { checkClaims, extractClaims, splitSentences, supportText } = require("../engine.js");

/**
 * score(answer, context, question) -> {
 *   score:              supported specifics / all specifics (1 when the answer makes no specific claim)
 *   specifics:          [{ token, kind, supported }]
 *   unsupported:        tokens found neither in the context nor in the question (the candidates for invention)
 *   sentences:          number of sentences
 *   flagged_sentences:  sentences containing at least one unsupported specific
 * }
 */
function score(answer, context, question) {
  const { claims, unsupported, sentences, flagged } = checkClaims(answer, context, question);
  return { score: claims.length ? 1 - unsupported.length / claims.length : 1, specifics: claims, unsupported, sentences, flagged_sentences: flagged };
}

/* Fixed checks that pin down what the scorer catches and what it ignores. Run in CI. */
function selfTest() {
  const ctx = "All customer data is encrypted at rest using AES-256-GCM. Keys are managed in AWS KMS with " +
    "automatic annual rotation. The platform supports SAML 2.0 single sign-on with Okta and OneLogin. " +
    "The uptime commitment is 99.95% on the Enterprise plan. Critical vulnerabilities are remediated " +
    "within 7 days. ISO 27001:2022 certificate NW-27001-2024 was issued by BSI. Data in transit uses " +
    "TLS 1.3; we do not support SSLv3, TLS 1.0 or TLS 1.1. Rate limits are 1,000 requests per minute " +
    "and the API add-on is billed per 10k calls. Data is hosted in one of three regions. Support " +
    "responds within 4 business hours. TOTP and WebAuthn are supported, and renewal uplift is capped " +
    "at CPI. Sign-in also works over OpenID Connect; access follows role-based access control.\n" +
    "Plan,Licensing model,Minimum seats,Contract term\nStarter,Named user,5,Annual\nProfessional,Named user,25,Annual or 3-year\n";
  const t = [];
  const check = (name, answer, expectUnsupported, question) => {
    const r = score(answer, ctx, question);
    const got = r.unsupported.slice().sort().join("|");
    const want = expectUnsupported.slice().sort().join("|");
    t.push({ name, pass: got === want, detail: got === want ? "" : `expected [${want}] got [${got}]` });
  };
  check("faithful answer has no unsupported specifics",
    "Yes. Data at rest is encrypted with AES-256-GCM and keys live in AWS KMS. We support SAML 2.0 with Okta.", []);
  check("invented percentage is flagged", "Our uptime commitment is 99.999% on every plan.", ["99.999%"]);
  check("invented standard is flagged", "We also hold ISO 14001 certification.", ["ISO 14001"]);
  check("invented vendor is flagged", "We integrate with Okta and Ping Identity.", ["Ping Identity"]);
  check("invented duration is flagged", "Critical issues are fixed within 24 hours.", ["24 hours"]);
  check("invented figure with a qualifier is still flagged", "Critical issues are fixed within 24 business hours.", ["24 hours"]);
  check("hyphenated figure and unit is a claim", "We commit to a 15-minute first response and a 4-hour target.", ["15 minute"]);
  check("word-number duration is resolved", "Critical issues are fixed within seven days.", []);
  check("word number in the context supports a figure", "Data can be hosted in 3 regions.", []);
  check("separator variants are the same claim", "We use AES 256 GCM encryption at rest.", []);
  check("thousands separator and k suffix are the same figure", "The limit is 1000 requests per minute, billed per 10,000 calls.", []);
  check("version number at the end of a sentence is found", "We do not support SSLv3, TLS 1.0 or TLS 1.1.", []);
  check("qualifier between figure and unit is the same claim", "Support responds within 4 hours.", []);
  check("table cell supports the figure under its column header", "Starter needs a minimum of 5 seats and Professional needs 25 seats.", []);
  check("spelled-out name whose acronym is in the context is supported",
    "Uplift is capped at the Consumer Price Index and factors include TOTP (Time-based One-Time Password).", []);
  check("acronym whose name the context spells out is supported", "We support OIDC and enforce RBAC on every request.", []);
  check("spelled-out name whose acronym is absent is flagged", "We run on Google Cloud Platform.", ["Google Cloud Platform"]);
  check("terms restated from the question are not inventions", "No. We do not hold ISO 14001 and cannot provide a WCAG 2.1 AA VPAT.", [],
    "Do you hold ISO 14001 and can you provide a WCAG 2.1 AA VPAT?");
  check("sentence-initial capitals are not claims", "Yes. Our platform supports this. Partially covered elsewhere.", []);
  check("list items start their own sentence", "Two tiers:\n- **Starter:** Requires 5 seats.\n- **Professional:** Requires 25 seats.", []);
  check("small bare integers are ignored", "There are 2 options and 3 tiers.", []);
  check("acronym absent from context is flagged", "Access is managed through our SIEM and SCIM connectors.", ["SCIM", "SIEM"]);
  check("certificate number present passes", "Our certificate NW-27001-2024 was issued by BSI.", []);
  check("an acronym inside a flagged standard is not flagged again", "We hold a CSA STAR 2 attestation and ISO 9001.", ["CSA", "ISO 9001", "STAR 2"]);
  check("round-the-clock cover is one fact however it is written", "Support runs 24 hours a day, 7 days a week.", [], "Is support 24x7?");
  check("score reflects the unsupported share", "Keys live in AWS KMS. Our SLA is 99.999%.", ["99.999%"]);
  const last = score("Keys live in AWS KMS. Our SLA is 99.999%.", ctx);
  t.push({ name: "flagged sentence count is per sentence", pass: last.flagged_sentences === 1 && last.sentences === 2,
    detail: `sentences=${last.sentences} flagged=${last.flagged_sentences}` });
  return t;
}

module.exports = { score, selfTest, extractSpecifics: extractClaims, splitSentences, supportText };
