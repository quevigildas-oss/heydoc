// api/_lib/* et api/_middleware/* — briques partagées
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const jwt = require('jsonwebtoken');
const { fakeSupabase, filtre, loadHandler, mockReq, mockRes, mockFetch, token, PATIENT, MEDECIN } = require('./helpers');

// Charge une lib avec le faux client Supabase injecté
function lib(nom, supa) {
  loadHandler('db', supa || fakeSupabase(() => ({}))); // initialise le cache avec le faux client
  return require(path.join(__dirname, '..', '..', 'api', '_lib', nom + '.js'));
}

test('jwt : signature / vérification, durée personnalisable, mauvaise clé refusée', () => {
  const { signerToken, verifierToken } = lib('jwt');
  const t = signerToken({ role: 'admin' }, '1h');
  const d = verifierToken(t);
  assert.equal(d.role, 'admin');
  assert.ok(d.exp - d.iat === 3600);
  assert.equal(verifierToken(signerToken({ a: 1 })).exp - verifierToken(signerToken({ a: 1 })).iat, 24 * 3600);
  assert.throws(() => verifierToken(jwt.sign({ role: 'admin' }, 'autre-cle')));
  assert.throws(() => verifierToken(jwt.sign({ role: 'admin' }, process.env.JWT_SECRET, { expiresIn: -10 })));
});

test('famille : parent, email partagé, étranger', async () => {
  const supa = fakeSupabase(q => {
    const pid = filtre(q, 'eq', 'patient_id');
    if (pid === 'PAT-ENFANT') return { data: [{ id: 'e', patient_id: pid, compte_parent_id: PATIENT.id, email: null }] };
    if (pid === 'PAT-CONJOINT') return { data: [{ id: 'c', patient_id: pid, compte_parent_id: null, email: PATIENT.email }] };
    if (pid === 'PAT-ETRANGER') return { data: [{ id: 'x', patient_id: pid, compte_parent_id: 'autre', email: 'x@test.ci' }] };
    if (filtre(q, 'eq', 'id') === PATIENT.id) return { data: [{ email: PATIENT.email }] };
    return { data: [] };
  });
  const { estMembreFamille } = lib('famille', supa);
  assert.equal(await estMembreFamille('PAT-ENFANT', PATIENT.id), true);
  assert.equal(await estMembreFamille('PAT-CONJOINT', PATIENT.id), true);
  assert.equal(await estMembreFamille('PAT-ETRANGER', PATIENT.id), false);
  assert.equal(await estMembreFamille('PAT-INCONNU', PATIENT.id), false);
  assert.equal(await estMembreFamille('', PATIENT.id), false);
  assert.equal(await estMembreFamille('PAT-ENFANT', ''), false);
});

test('rdv : filtre de propriété et appartenance', async () => {
  const supa = fakeSupabase(q => ({ data: filtre(q, 'eq', 'medecin_id') === MEDECIN.id ? [{ id: 'e1' }, { id: 'e2' }] : [] }));
  const { mesEtablissementIds, filtreProprietaire, appartientAuMedecin } = lib('rdv', supa);
  const ids = await mesEtablissementIds(MEDECIN.id);
  assert.deepEqual(ids, ['e1', 'e2']);
  assert.equal(filtreProprietaire('m', ids), 'medecin_id.eq.m,etablissement_id.in.(e1,e2)');
  assert.equal(filtreProprietaire('m', []), 'medecin_id.eq.m');
  assert.equal(appartientAuMedecin({ medecin_id: 'm' }, 'm', []), true);
  assert.equal(appartientAuMedecin({ medecin_id: null, etablissement_id: 'e2' }, 'm', ids), true);
  assert.equal(appartientAuMedecin({ medecin_id: 'autre', etablissement_id: 'e9' }, 'm', ids), false);
  assert.equal(appartientAuMedecin(null, 'm', ids), false);
});

test('whatsapp lib : numéro normalisé, identifiants manquants, gabarits', async () => {
  const { sendWhatsApp, messagePatient } = lib('whatsapp');
  const f = mockFetch(() => ({ status: 201, json: { sid: 'SM9' } }));
  try {
    assert.equal(await sendWhatsApp('225 07 00 00 00 01', 'Bonjour'), 'SM9');
    assert.equal(new URLSearchParams(f.calls[0].opts.body).get('To'), 'whatsapp:+2250700000001');
    await assert.rejects(sendWhatsApp('', 'x'), /Numéro/);
  } finally { f.restore(); }
  const sid = process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_ACCOUNT_SID;
  await assert.rejects(sendWhatsApp('+225', 'x'), /Credentials/);
  process.env.TWILIO_ACCOUNT_SID = sid;
  assert.match(messagePatient('offre_recue', { prenom: 'Awa', pharmacie: 'P1' }), /Bonjour Awa[\s\S]*\*P1\*/);
  assert.match(messagePatient('medicaments_prets', { code_retrait: '123456' }), /123456/);
  assert.equal(messagePatient('inconnu', {}), null);
});

test('middlewares : authMiddleware et rbac', async () => {
  loadHandler('db', fakeSupabase(() => ({})));
  const auth = require('../../api/_middleware/auth');
  const { rbacPatient, rbacMedecin, rbacAny } = require('../../api/_middleware/rbac');
  const run = (mw, req) => { const res = mockRes(); let next = false; mw(req, res, () => { next = true; }); return { res, next }; };

  let r = run(auth, mockReq({ headers: {} }));
  assert.equal(r.res.statusCode, 401); assert.equal(r.next, false);
  r = run(auth, mockReq({ headers: { authorization: 'Bearer invalide' } }));
  assert.equal(r.res.statusCode, 401);
  const req = mockReq({ headers: { authorization: 'Bearer ' + token(PATIENT) } });
  r = run(auth, req);
  assert.equal(r.next, true); assert.equal(req.user.role, 'patient');

  assert.equal(run(rbacPatient, { user: PATIENT }).next, true);
  assert.equal(run(rbacPatient, { user: MEDECIN }).res.statusCode, 403);
  assert.equal(run(rbacMedecin, { user: MEDECIN }).next, true);
  assert.equal(run(rbacMedecin, { user: PATIENT }).res.statusCode, 403);
  assert.equal(run(rbacAny, {}).res.statusCode, 403);
});
