// Faille 1 — /api/db n'est plus un proxy générique
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeSupabase, loadHandler, call, mockFetch } = require('./helpers');

const handler = loadHandler('db', fakeSupabase(() => ({})));

test('db : POST/PATCH/DELETE refusés (405)', async () => {
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    const res = await call(handler, { method, query: { table: 'etablissements' } });
    assert.equal(res.statusCode, 405, method);
  }
});

test('db : tables sensibles refusées, même avec l\'ancienne clé (403)', async () => {
  const f = mockFetch();
  try {
    for (const table of ['patients', 'consultations', 'dossier_medical', 'medecins', 'ordonnances', 'examens']) {
      const res = await call(handler, { query: { table }, headers: { 'x-dokita-key': 'dk-2026-prod-x9f7m' } });
      assert.equal(res.statusCode, 403, table);
    }
    assert.equal(f.calls.length, 0, 'aucun appel Supabase');
  } finally { f.restore(); }
});

test('db : etablissements → filtres imposés, filtres client ignorés, colonnes publiques seulement', async () => {
  const f = mockFetch(() => ({ json: [{ id: 'e1', nom: 'Clinique', ville: 'Abidjan', medecin_id: 'secret', code_interne: 'x' }] }));
  try {
    const res = await call(handler, { query: {
      table: 'etablissements', type: 'clinique',
      filter: 'actif=eq.false', select: '*,medecins(*)', limit: '100000'
    } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, [{ id: 'e1', nom: 'Clinique', ville: 'Abidjan' }]);
    const url = new URL(f.calls[0].url);
    assert.equal(url.pathname, '/rest/v1/etablissements');
    assert.equal(url.searchParams.get('actif'), 'eq.true');
    assert.equal(url.searchParams.get('accepte_rdv'), 'eq.true');
    assert.equal(url.searchParams.get('type'), 'eq.clinique');
    assert.equal(url.searchParams.get('select'), '*');
    assert.equal(url.searchParams.get('limit'), '200');
    assert.ok(!f.calls[0].url.includes('medecins('), 'select client ignoré');
  } finally { f.restore(); }
});
