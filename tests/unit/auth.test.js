// api/auth.js — connexion patient / médecin, limitation des tentatives, rehash du code
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { fakeSupabase, filtre, loadHandler, call } = require('./helpers');

const PAT = { id: 'p-1', patient_id: 'PAT-AK-1', prenom: 'Awa', nom: 'K', email: 'awa@test.ci', code_acces: '2468' };
const MED = { id: 'm-1', prenom: 'Jean', nom: 'Kouassi', email: 'dr@test.ci', numero_ordre: 'CI-1', statut: 'Actif', partenaire_dokita: true, code_acces: '1357' };
let tentatives = 0;

const supa = fakeSupabase(q => {
  if (q.table === 'auth_attempts') return { count: tentatives, data: [] };
  if (q.table === 'patients' && filtre(q, 'eq', 'email') === PAT.email) return { data: [PAT] };
  if (q.table === 'patients') return { data: [] };
  if (q.table === 'medecins' && filtre(q, 'eq', 'numero_ordre') === 'CI-1') return { data: [MED] };
  if (q.table === 'medecins' && filtre(q, 'eq', 'numero_ordre') === 'CI-NP') return { data: [{ ...MED, partenaire_dokita: false }] };
  return { data: [] };
});
const handler = loadHandler('auth', supa);
const login = (body, headers) => call(handler, { method: 'POST', body, headers });

test('auth : méthode GET → 405', async () => {
  assert.equal((await call(handler, { method: 'GET' })).statusCode, 405);
});

test('auth patient : bon code → JWT role patient avec son patient_id', async () => {
  tentatives = 0;
  const res = await login({ type: 'patient', email: 'AWA@test.ci ', code: '2468' });
  assert.equal(res.statusCode, 200);
  const t = jwt.verify(res.body.token, process.env.JWT_SECRET);
  assert.equal(t.role, 'patient');
  assert.equal(t.patient_id, 'PAT-AK-1');
  assert.equal(t.id, 'p-1');
});

test('auth patient : code en clair re-haché (scrypt) après connexion', async () => {
  tentatives = 0;
  const n = supa.queries.length;
  await login({ type: 'patient', email: PAT.email, code: '2468' });
  const upd = supa.queries.slice(n).find(q => q.table === 'patients' && q.op === 'update');
  assert.match(upd.payload.code_acces, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
});

test('auth patient : mauvais code ou email inconnu → 401 identique, tentative enregistrée', async () => {
  tentatives = 0;
  const n = supa.queries.length;
  const r1 = await login({ type: 'patient', email: PAT.email, code: '0000' });
  const r2 = await login({ type: 'patient', email: 'inconnu@test.ci', code: '0000' });
  assert.equal(r1.statusCode, 401);
  assert.equal(r2.statusCode, 401);
  assert.equal(r1.body.error, r2.body.error, 'pas d\'énumération des comptes');
  assert.equal(supa.queries.slice(n).filter(q => q.table === 'auth_attempts' && q.op === 'insert').length, 2);
});

test('auth : trop de tentatives → 429', async () => {
  tentatives = 5;
  const res = await login({ type: 'patient', email: PAT.email, code: '2468' });
  assert.equal(res.statusCode, 429);
  tentatives = 0;
});

test('auth médecin : bon code → JWT role medecin', async () => {
  const res = await login({ type: 'medecin', ordre: 'CI-1', code: '1357' });
  assert.equal(res.statusCode, 200);
  assert.equal(jwt.verify(res.body.token, process.env.JWT_SECRET).role, 'medecin');
  assert.equal(res.body.medecin.supabaseId, 'm-1');
});

test('auth médecin : non partenaire → 401 ; mauvais code → 401', async () => {
  assert.equal((await login({ type: 'medecin', ordre: 'CI-NP', code: '1357' })).statusCode, 401);
  assert.equal((await login({ type: 'medecin', ordre: 'CI-1', code: '9999' })).statusCode, 401);
});

test('auth : type inconnu → 400 ; champs manquants → 400', async () => {
  assert.equal((await login({ type: 'admin' })).statusCode, 400);
  assert.equal((await login({ type: 'patient', email: PAT.email })).statusCode, 400);
});

test('auth : CORS seulement pour les origines connues', async () => {
  let res = await call(handler, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(res.headers['access-control-allow-origin'], undefined);
  res = await call(handler, { method: 'OPTIONS', headers: { origin: 'https://heydoc-mu.vercel.app' } });
  assert.equal(res.headers['access-control-allow-origin'], 'https://heydoc-mu.vercel.app');
});
