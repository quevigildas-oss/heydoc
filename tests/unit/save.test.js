// Faille 1 — /api/save : JWT patient obligatoire, patient_id contrôlé
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeSupabase, filtre, loadHandler, call, mockFetch, bearer, token, PATIENT, AUTRE_PATIENT_ID, MEDECIN } = require('./helpers');

// Famille : seul 'PAT-FAM-001' est rattaché au compte PATIENT
const supa = fakeSupabase(q => {
  if (q.table === 'patients' && filtre(q, 'eq', 'patient_id') === 'PAT-FAM-001')
    return { data: [{ id: 'f1', patient_id: 'PAT-FAM-001', compte_parent_id: PATIENT.id, email: null }] };
  return { data: [] };
});
const handler = loadHandler('save', supa);

// Supabase REST : medecin actif 'med-ok' existe ; insert consultation OK
function fetchSupabase() {
  return mockFetch((url, opts) => {
    if (url.includes('/rest/v1/medecins?id=eq.med-ok')) return { json: [{ id: 'med-ok' }] };
    if (url.includes('/rest/v1/medecins?id=')) return { json: [] };
    if (url.endsWith('/rest/v1/consultations') && opts.method === 'POST') return { status: 201, json: [{ id: 'uuid-1' }] };
    return { json: [] };
  });
}

test('save : sans jeton → 401 (l\'ancienne clé partagée ne suffit plus)', async () => {
  const res = await call(handler, { method: 'POST', body: { patient_id: PATIENT.patient_id },
    headers: { 'x-dokita-key': 'dk-2026-prod-x9f7m' } });
  assert.equal(res.statusCode, 401);
});

test('save : jeton signé avec une autre clé → 401', async () => {
  const res = await call(handler, { method: 'POST', body: { patient_id: PATIENT.patient_id },
    headers: { authorization: 'Bearer ' + token(PATIENT, 'mauvaise-cle') } });
  assert.equal(res.statusCode, 401);
});

test('save : jeton médecin → 403', async () => {
  const res = await call(handler, { method: 'POST', body: { patient_id: PATIENT.patient_id }, headers: bearer(MEDECIN) });
  assert.equal(res.statusCode, 403);
});

test('save : patient_id d\'un autre patient → 403, aucune écriture', async () => {
  const f = fetchSupabase();
  try {
    const res = await call(handler, { method: 'POST', body: { patient_id: AUTRE_PATIENT_ID }, headers: bearer(PATIENT) });
    assert.equal(res.statusCode, 403);
    assert.ok(!f.calls.some(c => c.url.endsWith('/rest/v1/consultations')), 'pas d\'insert');
  } finally { f.restore(); }
});

test('save : son propre patient_id → 200, medecin_id validé', async () => {
  const f = fetchSupabase();
  try {
    const res = await call(handler, { method: 'POST', headers: bearer(PATIENT),
      body: { patient_id: PATIENT.patient_id, medecin_id: 'med-ok', symptomes: 'fièvre' } });
    assert.equal(res.statusCode, 200);
    const ins = f.calls.find(c => c.url.endsWith('/rest/v1/consultations'));
    const payload = JSON.parse(ins.opts.body);
    assert.equal(payload.patient_id, PATIENT.patient_id);
    assert.equal(payload.medecin_id, 'med-ok');
    assert.equal(payload.statut, 'en_attente');
  } finally { f.restore(); }
});

test('save : membre de la famille accepté', async () => {
  const f = fetchSupabase();
  try {
    const res = await call(handler, { method: 'POST', headers: bearer(PATIENT), body: { patient_id: 'PAT-FAM-001' } });
    assert.equal(res.statusCode, 200);
  } finally { f.restore(); }
});

test('save : medecin_id inexistant ou inactif → 400', async () => {
  const f = fetchSupabase();
  try {
    const res = await call(handler, { method: 'POST', headers: bearer(PATIENT),
      body: { patient_id: PATIENT.patient_id, medecin_id: 'med-inconnu' } });
    assert.equal(res.statusCode, 400);
  } finally { f.restore(); }
});
