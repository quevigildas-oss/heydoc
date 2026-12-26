// Faille 3 — /api/whatsapp : JWT vérifié, rôle par action, destinataires relus en base
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeSupabase, filtre, loadHandler, call, mockFetch, bearer, token, PATIENT, AUTRE_PATIENT_ID, MEDECIN, AUTRE_MEDECIN_ID } = require('./helpers');

const AO_MOI = { id: 'ao-uuid-1', ao_id: 'ph1-abcd1234', patient_id: PATIENT.patient_id, pharmacie_id: 'ph1',
  pharmacie_nom: 'Pharmacie du Plateau', pharmacie_tel: '+2250700000001',
  medicaments: [{ nom: 'Paracétamol', qte: 2, unite: 'boîtes' }], statut: 'en_attente' };
const AO_AUTRE = { ...AO_MOI, id: 'ao-uuid-2', ao_id: 'ph2-zzzz', patient_id: AUTRE_PATIENT_ID, pharmacie_tel: '+2250700000002' };
const AO_ANNULE = { ...AO_MOI, id: 'ao-uuid-3', statut: 'annule' };
const RDV_MOI = { id: 'rdv-1', medecin_id: MEDECIN.id, etablissement_id: null, patient_id: 'PAT-CC-1',
  patient_nom: 'Awa', date_confirmee: '2026-12-10', heure_confirmee: '10:30:00' };
const RDV_AUTRE = { ...RDV_MOI, id: 'rdv-2', medecin_id: AUTRE_MEDECIN_ID };

const supa = fakeSupabase(q => {
  if (q.table === 'appels_offres') {
    const ids = filtre(q, 'in', 'ao_id');
    if (ids) return { data: [AO_MOI, AO_AUTRE].filter(a => ids.includes(a.ao_id)) };
    const id = filtre(q, 'eq', 'id');
    return { data: [AO_MOI, AO_AUTRE, AO_ANNULE].filter(a => a.id === id) };
  }
  if (q.table === 'rendez_vous') return { data: [RDV_MOI, RDV_AUTRE].filter(r => r.id === filtre(q, 'eq', 'id')) };
  if (q.table === 'etablissements') return { data: [] };
  if (q.table === 'patients' && filtre(q, 'eq', 'patient_id') === 'PAT-CC-1')
    return { data: [{ telephone: '+2250500000099', prenom: 'Awa', nom: 'K' }] };
  if (q.table === 'medecins') return { data: [{ nom: 'Kouassi', prenom: 'Jean' }] };
  return { data: [] };
});
const handler = loadHandler('whatsapp', supa);

function twilio() { return mockFetch(() => ({ status: 201, json: { sid: 'SM123' } })); }
const envoyes = (f) => f.calls.filter(c => c.url.includes('api.twilio.com'))
  .map(c => Object.fromEntries(new URLSearchParams(c.opts.body)));

test('whatsapp : "Bearer x" (jeton non vérifié auparavant) → 401, aucun envoi', async () => {
  const f = twilio();
  try {
    const res = await call(handler, { method: 'POST', query: { action: 'envoyer_ao' }, headers: { authorization: 'Bearer x' },
      body: { pharmacies: [{ telephone: '+2250700009999', ao_id: AO_MOI.ao_id }] } });
    assert.equal(res.statusCode, 401);
    assert.equal(envoyes(f).length, 0);
  } finally { f.restore(); }
});

test('whatsapp : jeton signé avec une autre clé → 401', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'envoyer_ao' },
    headers: { authorization: 'Bearer ' + token(PATIENT, 'autre-cle') }, body: {} });
  assert.equal(res.statusCode, 401);
});

test('whatsapp : mauvais rôle → 403', async () => {
  let res = await call(handler, { method: 'POST', query: { action: 'notifier_annulation_rdv' }, headers: bearer(PATIENT), body: { rdv_id: 'rdv-1' } });
  assert.equal(res.statusCode, 403);
  res = await call(handler, { method: 'POST', query: { action: 'envoyer_ao' }, headers: bearer(MEDECIN), body: {} });
  assert.equal(res.statusCode, 403);
});

test('whatsapp : notifier_patient n\'est plus exposé en HTTP → 404', async () => {
  const res = await call(handler, { method: 'POST', query: { action: 'notifier_patient' }, headers: bearer(PATIENT),
    body: { telephone: '+2250100000000', type: 'medicaments_prets', data: { code_retrait: '123456' } } });
  assert.equal(res.statusCode, 404);
});

test('whatsapp envoyer_ao : numéro, nom et lien relus en base (body ignoré)', async () => {
  const f = twilio();
  try {
    const res = await call(handler, { method: 'POST', query: { action: 'envoyer_ao' }, headers: bearer(PATIENT), body: {
      pharmacies: [{ ao_id: AO_MOI.ao_id, telephone: '+2250799999999', nom: 'Votre compte est suspendu' }],
      ordonnance: { medicaments: [{ nom: 'Cliquez ici' }] },
      ao_url_base: 'https://evil.example/login'
    } });
    assert.equal(res.statusCode, 200);
    const msgs = envoyes(f);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].To, 'whatsapp:+2250700000001');
    assert.match(msgs[0].Body, /Pharmacie du Plateau/);
    assert.match(msgs[0].Body, /Paracétamol/);
    assert.match(msgs[0].Body, /https:\/\/heydoc-mu\.vercel\.app\/pharmacie\?id=ph1-abcd1234/);
    assert.doesNotMatch(msgs[0].Body, /evil\.example|suspendu|Cliquez ici/);
  } finally { f.restore(); }
});

test('whatsapp envoyer_ao : AO d\'un autre patient → pas d\'envoi', async () => {
  const f = twilio();
  try {
    const res = await call(handler, { method: 'POST', query: { action: 'envoyer_ao' }, headers: bearer(PATIENT),
      body: { pharmacies: [{ ao_id: AO_AUTRE.ao_id }] } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.envoyes, 0);
    assert.equal(envoyes(f).length, 0);
  } finally { f.restore(); }
});

test('whatsapp notifier_pharmacie : exige un AO à soi et annulé', async () => {
  const f = twilio();
  try {
    let res = await call(handler, { method: 'POST', query: { action: 'notifier_pharmacie' }, headers: bearer(PATIENT),
      body: { ao_id: AO_AUTRE.id, type: 'offre_non_retenue' } });
    assert.equal(res.statusCode, 404);
    res = await call(handler, { method: 'POST', query: { action: 'notifier_pharmacie' }, headers: bearer(PATIENT),
      body: { ao_id: AO_MOI.id, type: 'offre_non_retenue' } });
    assert.equal(res.statusCode, 409);
    res = await call(handler, { method: 'POST', query: { action: 'notifier_pharmacie' }, headers: bearer(PATIENT),
      body: { ao_id: AO_ANNULE.id, type: 'offre_non_retenue', telephone: '+2250799999999' } });
    assert.equal(res.statusCode, 200);
    const msgs = envoyes(f);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].To, 'whatsapp:+2250700000001');
  } finally { f.restore(); }
});

test('whatsapp notifier_annulation_rdv : RDV d\'un autre médecin → 404, pas d\'envoi', async () => {
  const f = twilio();
  try {
    const res = await call(handler, { method: 'POST', query: { action: 'notifier_annulation_rdv' }, headers: bearer(MEDECIN),
      body: { rdv_id: 'rdv-2' } });
    assert.equal(res.statusCode, 404);
    assert.equal(envoyes(f).length, 0);
  } finally { f.restore(); }
});

test('whatsapp notifier_rdv : son RDV → envoi au numéro du patient en base', async () => {
  const f = twilio();
  try {
    const res = await call(handler, { method: 'POST', query: { action: 'notifier_rdv' }, headers: bearer(MEDECIN),
      body: { rdv_id: 'rdv-1', telephone: '+2250799999999', medecin_nom: 'Faux' } });
    assert.equal(res.statusCode, 200);
    const msgs = envoyes(f);
    assert.equal(msgs[0].To, 'whatsapp:+2250500000099');
    assert.match(msgs[0].Body, /Dr Jean Kouassi/);
    assert.match(msgs[0].Body, /10:30/);
    assert.doesNotMatch(msgs[0].Body, /Faux/);
  } finally { f.restore(); }
});

test('whatsapp : CORS limité aux origines connues', async () => {
  let res = await call(handler, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(res.headers['access-control-allow-origin'], undefined);
  res = await call(handler, { method: 'OPTIONS', headers: { origin: 'https://heydoc-medecin.vercel.app' } });
  assert.equal(res.headers['access-control-allow-origin'], 'https://heydoc-medecin.vercel.app');
});
