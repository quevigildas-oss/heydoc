// api/documents.js — accès aux fichiers médicaux
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeSupabase, filtre, loadHandler, call, bearer, PATIENT, MEDECIN } = require('./helpers');

const DOC_AUTRE = { id: 'doc-autre', patient_id: 'autre-uuid', contenu_base64: 'AAAA', mime_type: 'application/pdf', nom: 'NFS' };
const supa = fakeSupabase(q => {
  if (q.table === 'dossier_medical' && q.op === 'select') return { data: filtre(q, 'eq', 'id') === 'doc-autre' ? [DOC_AUTRE] : [] };
  if (q.table === 'consultations') return { data: [] }; // aucun lien médecin ↔ patient
  if (q.op === 'insert') return { data: [{ id: 'nouveau' }] };
  return { data: [] };
});
const handler = loadHandler('documents', supa);

test('documents : sans jeton → 401', async () => {
  assert.equal((await call(handler, { query: { action: 'get', id: 'doc-autre' } })).statusCode, 401);
});

test('documents : un patient ne lit pas le document d\'un autre → 403', async () => {
  const res = await call(handler, { query: { action: 'get', id: 'doc-autre' }, headers: bearer(PATIENT) });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.contenu_base64, undefined);
});

test('documents : médecin sans consultation avec le patient → 403', async () => {
  const res = await call(handler, { query: { action: 'get', id: 'doc-autre' }, headers: bearer(MEDECIN) });
  assert.equal(res.statusCode, 403);
});

test('documents : document inexistant → 404', async () => {
  const res = await call(handler, { query: { action: 'get', id: 'nope' }, headers: bearer(PATIENT) });
  assert.equal(res.statusCode, 404);
});

test('documents : un patient n\'uploade pas pour un autre → 403', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'upload' }, headers: bearer(PATIENT),
    body: { patient_id: 'autre-uuid', nom: 'x', contenu_base64: 'AAAA' } });
  assert.equal(res.statusCode, 403);
});
