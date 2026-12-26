// Faille 1 — /api/extract-examen : JWT obligatoire
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeSupabase, loadHandler, call, bearer, PATIENT } = require('./helpers');

const handler = loadHandler('extract-examen', fakeSupabase(() => ({})));

test('extract-examen : ancienne clé seule → 401', async () => {
  const res = await call(handler, { method: 'POST', headers: { 'x-dokita-key': 'dk-2026-prod-x9f7m' },
    body: { base64: 'AAAA', mime_type: 'image/png' } });
  assert.equal(res.statusCode, 401);
});

test('extract-examen : "Bearer x" → 401', async () => {
  const res = await call(handler, { method: 'POST', headers: { authorization: 'Bearer x' },
    body: { base64: 'AAAA', mime_type: 'image/png' } });
  assert.equal(res.statusCode, 401);
});

test('extract-examen : jeton patient valide → passe l\'authentification', async () => {
  delete process.env.ANTHROPIC_KEY;
  const res = await call(handler, { method: 'POST', headers: bearer(PATIENT),
    body: { base64: 'AAAA', mime_type: 'image/png' } });
  // Sans ANTHROPIC_KEY le handler s'arrête juste après l'auth (500 clé manquante)
  assert.equal(res.statusCode, 500);
  assert.match(res.body.error, /ANTHROPIC_KEY/);
});
