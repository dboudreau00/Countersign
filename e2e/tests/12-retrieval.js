'use strict';
/* The search in the page: versions, percentages, accented words, CJK text, other names for
   the same thing. The engine runs the same code; test/core.js and eval/ go deeper. */
const { doc, q } = require('../lib/common');

module.exports = (test) => {
  async function gapsOf(t, docs, questions) {
    const app = await t.app();
    await app.goto();
    await app.seed({ docs, questions });
    await app.goPage('workspace');
    await app.page.click('#run-gaps');
    await app.waitToast(/your sources/i);
    const gap = await app.gaps();
    return { ...gap, rows: await app.ledger() };
  }

  test('retrieval.versions-scripts-and-figures', async (t) => {
    const { refs, topics, rows } = await gapsOf(t, [
      doc('trust.txt', 'We hold a SOC 2 Type II report, support TLS 1.3 and OAuth 2.0, and commit to 99.95% uptime.'),
      doc('editor.txt', 'The editor supports rich text formatting.'),
      doc('jp.txt', 'お客様のデータは保存時に暗号化されています。'),
    ], [
      q('V1', 'Do you hold a SOC 2 Type II report and support TLS 1.3?'),
      q('V2', 'Do you hold a SOC 1 Type I report and support TLS 1.0?'),
      q('Z1', 'Is data hosted in Zürich?'),
      q('J1', 'データは暗号化されていますか'),
    ]);
    t.eq('documented versions and Japanese text are covered; other versions and an unknown place are gaps', refs.sort(), ['V2', 'Z1']);
    t.check('the missing versions are named as the question writes them', ['SOC 1 Type I', 'TLS 1.0'].every((k) => topics.includes(k)), JSON.stringify(topics));
    t.check('an accented word is a whole word (Zürich does not match "rich text")', topics.includes('Zürich'), JSON.stringify(topics));
    t.check('the Japanese question cites the Japanese document', /jp\.txt/.test(rows[3].src), rows[3].src);
  });

  test('retrieval.other-names-for-the-same-thing', async (t) => {
    const { refs, rows } = await gapsOf(t, [
      doc('bcdr.txt', 'Disaster recovery runs from a warm standby, tested twice a year.'),
      doc('identity.txt', 'Single sign-on uses SAML 2.0. Multi-factor authentication is enforced for every account.'),
      doc('network.txt', 'The edge firewall will drop packets from unknown networks.'),
    ], [q('A1', 'Describe your DR approach.'), q('A2', 'Is SSO enforced?'), q('A3', 'Is MFA enforced?'), q('A4', 'Describe your SBOM process.')]);
    t.eq('"SSO" and "MFA" are covered by documents that spell them out; an acronym nobody wrote down is a gap', refs, ['A4']);
    t.eq('a two-letter acronym ("DR") finds the disaster recovery document, and not one about dropping packets', rows[0].src, 'bcdr.txt');
    t.match('the SSO question cites the identity document', rows[1].src, /identity\.txt/);
  });
};
