// Failles 6 et 7 — api/medecin.js : mass assignment consultation, IDOR RDV / disponibilités
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeSupabase, filtre, loadHandler, call, bearer, PATIENT, AUTRE_PATIENT_ID, MEDECIN, AUTRE_MEDECIN_ID } = require('./helpers');

const MA_CONSULT = { id: 'c-moi', patient_id: 'PAT-LIE-001' };
const MON_ETAB = 'etab-moi';

const supa = fakeSupabase(q => {
  if (q.op === 'insert') return { data: [{ id: 'nouvel-id' }] };
  // Ma consultation (ownership) et lien patient
  if (q.table === 'consultations' && q.op === 'select') {
    if (filtre(q, 'eq', 'medecin_id') !== MEDECIN.id) return { data: [] };
    const id = filtre(q, 'eq', 'id');
    const pid = filtre(q, 'eq', 'patient_id');
    if (id) return { data: id === MA_CONSULT.id ? [MA_CONSULT] : [] };
    if (pid) return { data: pid === MA_CONSULT.patient_id ? [{ id: MA_CONSULT.id }] : [] };
  }
  // Fiches patients par UUID (PATCH action=patient relit le PID)
  if (q.table === 'patients' && q.op === 'select' && filtre(q, 'eq', 'id')) {
    const fiches = { 'uuid-lie': MA_CONSULT.patient_id, 'uuid-autre': AUTRE_PATIENT_ID };
    const uid = filtre(q, 'eq', 'id');
    return { data: fiches[uid] ? [{ id: uid, patient_id: fiches[uid] }] : [] };
  }
  if (q.table === 'etablissements') return { data: filtre(q, 'eq', 'medecin_id') === MEDECIN.id ? [{ id: MON_ETAB }] : [] };
  // update avec filtre de propriété : ne touche que 'rdv-moi' / 'dispo-moi'
  if (q.op === 'update' && ['rendez_vous', 'disponibilites'].includes(q.table)) {
    const id = filtre(q, 'eq', 'id');
    const or = filtre(q, 'or');
    const possede = or && or[0].includes(`medecin_id.eq.${MEDECIN.id}`) && ['rdv-moi', 'dispo-moi'].includes(id);
    return { data: possede ? [{ id }] : [] };
  }
  return { data: [] };
});
const handler = loadHandler('medecin', supa);
const nouvelles = (n) => supa.queries.slice(n);

test('medecin : jeton patient → 403', async () => {
  const res = await call(handler, { query: { action: 'rdv' }, headers: bearer(PATIENT) });
  assert.equal(res.statusCode, 403);
});

test('PATCH consultation : patient_id / medecin_id rejetés, update borné au médecin', async () => {
  const n = supa.queries.length;
  const res = await call(handler, { method: 'PATCH', query: { action: 'consultation', id: 'c-moi' }, headers: bearer(MEDECIN),
    body: { patient_id: AUTRE_PATIENT_ID, medecin_id: AUTRE_MEDECIN_ID, id: 'autre', is_test: true,
      statut: 'valide', diagnostic_medecin: 'Paludisme' } });
  assert.equal(res.statusCode, 200);
  const upd = nouvelles(n).find(q => q.table === 'consultations' && q.op === 'update');
  for (const k of ['patient_id', 'medecin_id', 'id', 'is_test']) assert.ok(!(k in upd.payload), k + ' rejeté');
  assert.equal(upd.payload.statut, 'valide');
  assert.equal(upd.payload.diagnostic_medecin, 'Paludisme');
  assert.equal(filtre(upd, 'eq', 'medecin_id'), MEDECIN.id);
});

test('PATCH consultation : consultation d\'un autre médecin → 403', async () => {
  const res = await call(handler, { method: 'PATCH', query: { action: 'consultation', id: 'c-autre' }, headers: bearer(MEDECIN),
    body: { statut: 'valide' } });
  assert.equal(res.statusCode, 403);
});

test('POST document : patient non lié → 403 ; patient lié → whitelist + confirme_par forcé', async () => {
  let res = await call(handler, { method: 'POST', query: { action: 'document' }, headers: bearer(MEDECIN),
    body: { patient_id: AUTRE_PATIENT_ID, nom: 'Fausse ordonnance' } });
  assert.equal(res.statusCode, 403);
  const n = supa.queries.length;
  res = await call(handler, { method: 'POST', query: { action: 'document' }, headers: bearer(MEDECIN),
    body: { patient_id: 'PAT-LIE-001', nom: 'Amoxicilline', confirme_par: AUTRE_MEDECIN_ID, is_test: true, compte_parent_id: 'x' } });
  assert.equal(res.statusCode, 201);
  const p = nouvelles(n).find(q => q.table === 'dossier_medical' && q.op === 'insert').payload;
  assert.equal(p.confirme_par, MEDECIN.id);
  assert.ok(!('is_test' in p) && !('compte_parent_id' in p));
});

test('POST ordonnance : consultation obligatoire et possédée ; patient_id dérivé', async () => {
  let res = await call(handler, { method: 'POST', query: { action: 'ordonnance' }, headers: bearer(MEDECIN),
    body: { patient_id: AUTRE_PATIENT_ID } });
  assert.equal(res.statusCode, 400);
  res = await call(handler, { method: 'POST', query: { action: 'ordonnance' }, headers: bearer(MEDECIN),
    body: { consultation_id: 'c-autre', patient_id: AUTRE_PATIENT_ID } });
  assert.equal(res.statusCode, 403);
  const n = supa.queries.length;
  res = await call(handler, { method: 'POST', query: { action: 'ordonnance' }, headers: bearer(MEDECIN),
    body: { consultation_id: 'c-moi', patient_id: AUTRE_PATIENT_ID, medecin_id: AUTRE_MEDECIN_ID, id: 'x' } });
  assert.equal(res.statusCode, 201);
  const p = nouvelles(n).find(q => q.table === 'ordonnances' && q.op === 'insert').payload;
  assert.equal(p.patient_id, MA_CONSULT.patient_id);
  assert.equal(p.medecin_id, MEDECIN.id);
  assert.ok(!('id' in p));
});

test('POST examen : patient_id toujours celui de la consultation', async () => {
  const n = supa.queries.length;
  const res = await call(handler, { method: 'POST', query: { action: 'examen' }, headers: bearer(MEDECIN),
    body: { consultation_id: 'c-moi', patient_id: AUTRE_PATIENT_ID, type_examen: 'NFS' } });
  assert.equal(res.statusCode, 201);
  const p = nouvelles(n).find(q => q.table === 'examens' && q.op === 'insert').payload;
  assert.equal(p.patient_id, MA_CONSULT.patient_id);
  assert.equal(p.type_examen, 'NFS');
});

test('GET rdv : medecin_id / etablissement_id d\'autrui → 403', async () => {
  let res = await call(handler, { query: { action: 'rdv', medecin_id: AUTRE_MEDECIN_ID }, headers: bearer(MEDECIN) });
  assert.equal(res.statusCode, 403);
  res = await call(handler, { query: { action: 'rdv', etablissement_id: 'etab-autre' }, headers: bearer(MEDECIN) });
  assert.equal(res.statusCode, 403);
});

test('GET rdv sans filtre : restreint au médecin et à ses établissements', async () => {
  const n = supa.queries.length;
  const res = await call(handler, { query: { action: 'rdv' }, headers: bearer(MEDECIN) });
  assert.equal(res.statusCode, 200);
  const q = nouvelles(n).find(q => q.table === 'rendez_vous');
  assert.equal(filtre(q, 'or')[0], `medecin_id.eq.${MEDECIN.id},etablissement_id.in.(${MON_ETAB})`);
});

test('GET rdv avec son medecin_id (usage Dokita Pro) : toujours accepté', async () => {
  const n = supa.queries.length;
  const res = await call(handler, { query: { action: 'rdv', medecin_id: MEDECIN.id, statut: 'demande' }, headers: bearer(MEDECIN) });
  assert.equal(res.statusCode, 200);
  const q = nouvelles(n).find(q => q.table === 'rendez_vous');
  assert.equal(filtre(q, 'eq', 'medecin_id'), MEDECIN.id);
});

test('GET disponibilites sans filtre : restreint au médecin', async () => {
  const n = supa.queries.length;
  const res = await call(handler, { query: { action: 'disponibilites' }, headers: bearer(MEDECIN) });
  assert.equal(res.statusCode, 200);
  assert.ok(filtre(nouvelles(n).find(q => q.table === 'disponibilites'), 'or')[0].includes(`medecin_id.eq.${MEDECIN.id}`));
});

test('PATCH rdv / disponibilite : ligne d\'autrui → 404 ; la sienne → 200', async () => {
  let res = await call(handler, { method: 'PATCH', query: { action: 'rdv', id: 'rdv-autre' }, headers: bearer(MEDECIN), body: { statut: 'annule' } });
  assert.equal(res.statusCode, 404);
  res = await call(handler, { method: 'PATCH', query: { action: 'rdv', id: 'rdv-moi' }, headers: bearer(MEDECIN), body: { statut: 'annule' } });
  assert.equal(res.statusCode, 200);
  res = await call(handler, { method: 'PATCH', query: { action: 'disponibilite', id: 'dispo-autre' }, headers: bearer(MEDECIN), body: { statut: 'supprime' } });
  assert.equal(res.statusCode, 404);
  res = await call(handler, { method: 'PATCH', query: { action: 'disponibilite', id: 'dispo-moi' }, headers: bearer(MEDECIN), body: { statut: 'supprime' } });
  assert.equal(res.statusCode, 200);
});

test('POST disponibilite : medecin_id forcé, établissement d\'autrui → 403', async () => {
  let res = await call(handler, { method: 'POST', query: { action: 'disponibilite' }, headers: bearer(MEDECIN),
    body: { etablissement_id: 'etab-autre', date_specifique: '2026-12-10', heure_debut: '10:00' } });
  assert.equal(res.statusCode, 403);
  const n = supa.queries.length;
  res = await call(handler, { method: 'POST', query: { action: 'disponibilite' }, headers: bearer(MEDECIN),
    body: { medecin_id: AUTRE_MEDECIN_ID, date_specifique: '2026-12-10', heure_debut: '10:00', duree_minutes: 30, statut: 'disponible' } });
  assert.equal(res.statusCode, 201);
  const p = nouvelles(n).find(q => q.table === 'disponibilites' && q.op === 'insert').payload;
  assert.equal(p.medecin_id, MEDECIN.id);
});

// ── PATCH action=patient : lien vérifié sur le PID (relu depuis l'UUID) ──────────
test('PATCH patient : UUID d\'un patient lié → 200, lien vérifié sur son PID, champs whitelistés', async () => {
  const n = supa.queries.length;
  const res = await call(handler, { method: 'PATCH', query: { action: 'patient', id: 'uuid-lie' }, headers: bearer(MEDECIN),
    body: { antecedents: 'HTA', traitements_reguliers: 'Amlodipine 5mg', allergies: 'Pénicilline',
      patient_id: AUTRE_PATIENT_ID, nom: 'Pirate', telephone: '+2250000', email: 'x@y.z' } });
  assert.equal(res.statusCode, 200);
  const q = nouvelles(n);
  const lien = q.find(x => x.table === 'consultations' && x.op === 'select');
  assert.equal(filtre(lien, 'eq', 'patient_id'), MA_CONSULT.patient_id, 'lien vérifié sur le PID, pas l\'UUID');
  assert.equal(filtre(lien, 'eq', 'medecin_id'), MEDECIN.id);
  const upd = q.find(x => x.table === 'patients' && x.op === 'update');
  assert.deepEqual(upd.payload, { antecedents: 'HTA', traitements_reguliers: 'Amlodipine 5mg', allergies: 'Pénicilline' });
  assert.equal(filtre(upd, 'eq', 'id'), 'uuid-lie');
});

test('PATCH patient : patient existant mais non lié au médecin → 403, aucun update', async () => {
  const n = supa.queries.length;
  const res = await call(handler, { method: 'PATCH', query: { action: 'patient', id: 'uuid-autre' }, headers: bearer(MEDECIN),
    body: { allergies: 'Aucune' } });
  assert.equal(res.statusCode, 403);
  assert.ok(!nouvelles(n).some(x => x.op === 'update'));
});

test('PATCH patient : UUID inconnu → 403 ; PID passé comme id → 403 (pas de contournement)', async () => {
  for (const id of ['uuid-inconnu', MA_CONSULT.patient_id]) {
    const n = supa.queries.length;
    const res = await call(handler, { method: 'PATCH', query: { action: 'patient', id }, headers: bearer(MEDECIN),
      body: { allergies: 'Aucune' } });
    assert.equal(res.statusCode, 403, id);
    assert.ok(!nouvelles(n).some(x => x.op === 'update'), id);
  }
});

test('PATCH patient : aucun champ autorisé → 400 ; id manquant → 400', async () => {
  let res = await call(handler, { method: 'PATCH', query: { action: 'patient', id: 'uuid-lie' }, headers: bearer(MEDECIN),
    body: { nom: 'Pirate' } });
  assert.equal(res.statusCode, 400);
  res = await call(handler, { method: 'PATCH', query: { action: 'patient' }, headers: bearer(MEDECIN), body: { allergies: 'x' } });
  assert.equal(res.statusCode, 400);
});
