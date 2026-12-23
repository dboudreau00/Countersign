'use strict';
/* Preloaded into server.js by the tests: calls to the AI provider go to a fake on this machine. */
const real = globalThis.fetch;
globalThis.fetch = (url, init) => real(String(url).replace('https://api.anthropic.com', process.env.E2E_PROVIDER), init);
