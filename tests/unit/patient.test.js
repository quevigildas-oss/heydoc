// Failles 4 et 5 — api/patient.js : patient_id serveur, whitelist des inserts (AO, remboursement, RDV)
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeSupabase, filtre, loadHandler, call, bearer, PATIENT, AUTRE_PATIENT_ID } = require('./helpers');

const supa = fakeSupabase(q => {
  if (q.op === 'insert') return { data: [{ id: 'nouvel-id', ...(Array.isArray(q.payload) ? q.payload[0] : q.payload) }] };
  if (q.table === 'auth_attempts') return { count: 0, data: [] };
  if (q.table === 'patients' && filtre(q, 'eq', 'id') === PATIENT.id) return { data: [{ email: PATIENT.email }] };
  if (q.table === 'etablissements' && filtre(q, 'eq', 'id') === 'ph1')
    return { data: [{ id: 'ph1', nom: 'Pharmacie du Plateau', whatsapp: '+2250700000001', telephone: null }] };
  return { data: [] };
});
const handler = loadHandler('patient', supa);
const derniereInsertion = (table) => [...supa.queries].reverse().find(q => q.table === table && q.op === 'insert');

test('inscription publique : patient_id du client ignoré, généré par le serveur', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'inscription' }, body: {
    email: 'nouveau@test.ci', code_acces: '1234', prenom: 'Aya', nom: 'Bamba', date_naissance: '1990-05-12',
    patient_id: AUTRE_PATIENT_ID
  } });
  assert.equal(res.statusCode, 201);
  const ins = derniereInsertion('patients');
  assert.notEqual(ins.payload.patient_id, AUTRE_PATIENT_ID);
  assert.match(ins.payload.patient_id, /^PAT-AB-19900512-[A-Z2-9]{6}$/);
  assert.equal(res.body.patient_id, ins.payload.patient_id, 'id renvoyé au front');
});

test('inscription publique : patient_id n\'est plus requis', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'inscription' },
    body: { email: 'x@test.ci', code_acces: '1234', prenom: 'X', nom: 'Y' } });
  assert.equal(res.statusCode, 201);
});

test('inscription membre famille : patient_id du client ignoré', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'inscription' }, headers: bearer(PATIENT),
    body: { prenom: 'Koffi', nom: 'Bamba', date_naissance: '2015-01-01', patient_id: AUTRE_PATIENT_ID } });
  assert.equal(res.statusCode, 201);
  const ins = derniereInsertion('patients');
  assert.match(ins.payload.patient_id, /^PAT-KB-20150101-[A-Z2-9]{6}$/);
  assert.equal(ins.payload.compte_parent_id, PATIENT.id);
});

test('POST ao : statut forcé, nom/numéro de pharmacie relus en base, champs sensibles rejetés', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'ao' }, headers: bearer(PATIENT), body: {
    ao_id: 'ph1-abcd', patient_id: PATIENT.patient_id, pharmacie_id: 'ph1',
    pharmacie_nom: '<img src=x onerror=alert(1)>', pharmacie_tel: '+2250799999999',
    statut: 'livre', livraison_at: '2026-12-01', total_fcfa: 999999, payout_statut: 'paye',
    medicaments: [{ nom: 'Paracétamol' }]
  } });
  assert.equal(res.statusCode, 201);
  const p = derniereInsertion('appels_offres').payload;
  assert.equal(p.statut, 'en_attente');
  assert.equal(p.pharmacie_nom, 'Pharmacie du Plateau');
  assert.equal(p.pharmacie_tel, '+2250700000001');
  for (const k of ['livraison_at', 'total_fcfa', 'payout_statut']) assert.ok(!(k in p), k + ' rejeté');
});

test('POST ao : patient_id d\'un autre patient → 403', async () => {
  const avant = supa.queries.length;
  const res = await call(handler, { method: 'POST', query: { action: 'ao' }, headers: bearer(PATIENT),
    body: { patient_id: AUTRE_PATIENT_ID, pharmacie_id: 'ph1' } });
  assert.equal(res.statusCode, 403);
  assert.ok(!supa.queries.slice(avant).some(q => q.table === 'appels_offres' && q.op === 'insert'));
});

test('POST ao : pharmacie inconnue → 400', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'ao' }, headers: bearer(PATIENT),
    body: { patient_id: PATIENT.patient_id, pharmacie_id: 'inconnue' } });
  assert.equal(res.statusCode, 400);
});

test('POST remboursement : statut forcé, champs inconnus rejetés', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'remboursement' }, headers: bearer(PATIENT),
    body: { consultation_ref: 'DOS-1', type_signalement: 'remboursement', raison: 'x', statut: 'rembourse', montant: 50000, patient_id: AUTRE_PATIENT_ID } });
  assert.equal(res.statusCode, 201);
  const p = derniereInsertion('remboursements').payload;
  assert.equal(p.statut, 'en_attente');
  assert.equal(p.patient_id, PATIENT.patient_id);
  assert.ok(!('montant' in p));
});

test('POST rdv : statut forcé, medecin_id / date_confirmee rejetés', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'rdv' }, headers: bearer(PATIENT), body: {
    etablissement_id: 'e1', motif: 'Consultation', statut: 'confirme', medecin_id: 'x',
    date_confirmee: '2026-12-10', note_praticien: 'faux'
  } });
  assert.equal(res.statusCode, 201);
  const p = derniereInsertion('rendez_vous').payload;
  assert.equal(p.statut, 'demande');
  assert.equal(p.patient_id, PATIENT.patient_id);
  for (const k of ['medecin_id', 'date_confirmee', 'note_praticien']) assert.ok(!(k in p), k + ' rejeté');
});
