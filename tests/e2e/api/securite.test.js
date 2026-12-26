// Tests e2e API : les scénarios d'attaque de l'audit, rejoués en vraies requêtes HTTP
// contre les handlers réels (serveur local + base en mémoire).
const test = require('node:test');
const assert = require('node:assert/strict');
const { creerServeur } = require('../../support/server');
const { seed, IDS, COMPTES } = require('../../support/seed');

let srv, BASE;
const nativeFetch = global.fetch;

test.before(async () => {
  srv = creerServeur({ seed });
  BASE = `http://127.0.0.1:${await srv.listen(0)}`;
});
test.after(() => srv.close());
test.beforeEach(() => srv.db.reset(seed));

async function api(chemin, { method = 'GET', body, token, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.authorization = 'Bearer ' + token;
  const r = await nativeFetch(BASE + chemin, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const texte = await r.text();
  let json; try { json = JSON.parse(texte); } catch (e) { json = texte; }
  return { status: r.status, body: json };
}
const loginPatient = async (c = COMPTES.patient) =>
  (await api('/api/auth', { method: 'POST', body: { type: 'patient', email: c.email, code: c.code } })).body.token;
const loginMedecin = async (c = COMPTES.medecin) =>
  (await api('/api/auth', { method: 'POST', body: { type: 'medecin', ordre: c.ordre, code: c.code } })).body.token;
const CLE = { 'x-dokita-key': COMPTES.ancienneCle || 'dk-2026-prod-x9f7m' };

test('faille 1 : l\'ancienne clé publique ne donne plus accès aux données', async () => {
  for (const table of ['patients', 'consultations', 'dossier_medical', 'medecins']) {
    const r = await api(`/api/db?table=${table}&select=*&limit=1000`, { headers: CLE });
    assert.equal(r.status, 403, table);
  }
  assert.equal((await api('/api/db?table=consultations', { method: 'DELETE', headers: CLE })).status, 405);
  assert.equal((await api('/api/save', { method: 'POST', headers: CLE, body: { patient_id: COMPTES.autrePatient.patient_id } })).status, 401);
  assert.equal(srv.db.tables.consultations.length, 2, 'aucune consultation injectée');
});

test('faille 1 : save avec JWT patient, mais pas pour le dossier d\'un autre', async () => {
  const t = await loginPatient();
  const autre = await api('/api/save', { method: 'POST', token: t, body: { patient_id: COMPTES.autrePatient.patient_id, symptomes: 'x' } });
  assert.equal(autre.status, 403);
  const moi = await api('/api/save', { method: 'POST', token: t, body: { patient_id: COMPTES.patient.patient_id, medecin_id: IDS.medecin, symptomes: 'Toux' } });
  assert.equal(moi.status, 200);
  assert.ok(srv.db.tables.consultations.some(c => c.symptomes === 'Toux' && c.patient_id === COMPTES.patient.patient_id));
});

test('faille 2 : le proxy Notion n\'existe plus', async () => {
  assert.equal((await api('/api/notion?path=/search', { method: 'POST', body: {} })).status, 404);
});

test('faille 3 : WhatsApp refuse un faux jeton et n\'envoie qu\'aux destinataires en base', async () => {
  const faux = await api('/api/whatsapp?action=envoyer_ao', { method: 'POST', headers: { authorization: 'Bearer x' },
    body: { pharmacies: [{ telephone: '+2250799999999', ao_id: 'ph1-abcd1234' }], ao_url_base: 'https://evil.example' } });
  assert.equal(faux.status, 401);

  const t = await loginPatient();
  const r = await api('/api/whatsapp?action=envoyer_ao', { method: 'POST', token: t, body: {
    pharmacies: [{ ao_id: 'ph1-abcd1234', telephone: '+2250799999999' }, { ao_id: 'ph1-zzzz9999' }],
    ao_url_base: 'https://evil.example/login'
  } });
  assert.equal(r.status, 200);
  assert.equal(r.body.envoyes, 1, 'l\'AO de l\'autre patient est ignoré');
  const [msg] = srv.db.outbox.whatsapp;
  assert.equal(msg.to, 'whatsapp:+2250700000001');
  assert.match(msg.body, /https:\/\/heydoc-mu\.vercel\.app\/pharmacie\?id=ph1-abcd1234/);
  assert.doesNotMatch(msg.body, /evil/);
});

test('faille 4 : un appel d\'offres ne peut plus injecter de HTML ni se déclarer livré', async () => {
  const t = await loginPatient();
  const r = await api(`/api/patient?action=ao&for=${COMPTES.patient.patient_id}`, { method: 'POST', token: t, body: {
    ao_id: 'ph1-xss', patient_id: COMPTES.patient.patient_id, pharmacie_id: IDS.pharmacie,
    pharmacie_nom: '<img src=x onerror=alert(1)>', statut: 'livre', livraison_at: new Date().toISOString(), total_fcfa: 1
  } });
  assert.equal(r.status, 201);
  const ao = srv.db.tables.appels_offres.find(a => a.ao_id === 'ph1-xss');
  assert.equal(ao.statut, 'en_attente');
  assert.equal(ao.pharmacie_nom, 'Pharmacie du Plateau');
  assert.equal(ao.total_fcfa, undefined);
});

test('faille 4 : admin — mot de passe brut refusé comme jeton, login par JWT', async () => {
  assert.equal((await api('/api/admin?action=ping', { headers: { 'x-admin-token': COMPTES.admin.password } })).status, 401);
  const login = await api('/api/admin?action=login', { method: 'POST', body: { password: COMPTES.admin.password } });
  assert.equal(login.status, 200);
  const fact = await api('/api/admin?action=facturation&mois=' + new Date().toISOString().slice(0, 7),
    { headers: { 'x-admin-token': login.body.token } });
  assert.equal(fact.status, 200);
  assert.deepEqual(fact.body.pharmacies.map(p => p.pharmacie_nom), ['Pharmacie du Plateau']);
});

test('faille 5 : impossible de s\'attribuer le patient_id d\'un autre à l\'inscription', async () => {
  const ins = await api('/api/patient?action=inscription', { method: 'POST', body: {
    email: 'pirate@test.ci', code_acces: '9999', prenom: 'Bakary', nom: 'Bamba', date_naissance: '1985-03-12',
    patient_id: COMPTES.autrePatient.patient_id
  } });
  assert.equal(ins.status, 201);
  assert.notEqual(ins.body.patient_id, COMPTES.autrePatient.patient_id);
  const t = await loginPatient({ email: 'pirate@test.ci', code: '9999' });
  const consults = await api('/api/patient?action=consultations', { token: t });
  assert.equal(consults.status, 200);
  assert.ok(!JSON.stringify(consults.body).includes('Bronchite'), 'pas d\'accès au dossier de la victime');
});

test('faille 6 : un médecin ne peut plus se rattacher le dossier d\'un patient', async () => {
  const t = await loginMedecin();
  const patch = await api(`/api/medecin?action=consultation&id=${IDS.consultation}`, { method: 'PATCH', token: t,
    body: { patient_id: COMPTES.autrePatient.patient_id, statut: 'en_cours' } });
  assert.equal(patch.status, 200);
  assert.equal(srv.db.tables.consultations.find(c => c.id === IDS.consultation).patient_id, COMPTES.patient.patient_id);
  const dossier = await api(`/api/medecin?action=patient_by_pid&patient_id=${COMPTES.autrePatient.patient_id}`, { token: t });
  assert.equal(dossier.status, 403);
  const doc = await api('/api/medecin?action=document', { method: 'POST', token: t,
    body: { patient_id: COMPTES.autrePatient.patient_id, nom: 'Fausse ordonnance' } });
  assert.equal(doc.status, 403);
});

test('faille 7 : un médecin ne voit ni ne modifie les RDV des autres', async () => {
  const t = await loginMedecin();
  const tous = await api('/api/medecin?action=rdv', { token: t });
  assert.equal(tous.status, 200);
  assert.deepEqual(tous.body.map(r => r.id), [IDS.rdvMoi]);
  assert.equal((await api(`/api/medecin?action=rdv&medecin_id=${IDS.autreMedecin}`, { token: t })).status, 403);
  const patch = await api(`/api/medecin?action=rdv&id=${IDS.rdvAutre}`, { method: 'PATCH', token: t, body: { statut: 'annule_praticien' } });
  assert.equal(patch.status, 404);
  assert.equal(srv.db.tables.rendez_vous.find(r => r.id === IDS.rdvAutre).statut, 'confirme');
});

test('rôles : un jeton patient n\'ouvre pas l\'API médecin, et inversement', async () => {
  const tp = await loginPatient();
  const tm = await loginMedecin();
  assert.equal((await api('/api/medecin?action=consultations', { token: tp })).status, 403);
  assert.equal((await api('/api/patient?action=profil', { token: tm })).status, 403);
  assert.equal((await api('/api/patient?action=profil', { token: 'eyJhbGciOiJIUzI1NiJ9.e30.faux' })).status, 401);
});

test('documents : un patient ne télécharge pas le document d\'un autre', async () => {
  const t = await loginPatient();
  const r = await api(`/api/documents?action=get&id=${IDS.docAutre}`, { token: t });
  assert.equal(r.status, 403);
  assert.equal(r.body.contenu_base64, undefined);
});
