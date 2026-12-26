// tests/unit/helpers.js
// Outils communs aux tests unitaires (node:test) — aucune dépendance de test externe.
//  - fakeSupabase() : faux client supabase-js chaînable qui enregistre chaque requête
//    et répond via une fonction `responder(q)` fournie par le test.
//  - loadHandler()  : charge un handler api/*.js avec le faux client injecté.
//  - mockReq/mockRes, tokens JWT, mock de fetch.

const path = require('path');
const jwt = require('jsonwebtoken');

const ROOT = path.join(__dirname, '..', '..');
const API = path.join(ROOT, 'api');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'secret-de-test';
process.env.SUPABASE_URL = 'https://supabase.test';
process.env.SUPABASE_KEY = 'anon-test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';
process.env.DOKITA_SECRET = 'dk-2026-prod-x9f7m';
process.env.TWILIO_ACCOUNT_SID = 'AC_test';
process.env.TWILIO_AUTH_TOKEN = 'tw_test';
process.env.BASE_URL = 'https://heydoc-mu.vercel.app';
delete process.env.RESEND_KEY;

// ── Faux client Supabase ─────────────────────────────────────────────────────
// Chaque requête est un objet q = { table, op, payload, filters: [[methode, ...args]], single }
// responder(q) → { data, error, count } (ou undefined = { data: [] })
function fakeSupabase(responder) {
  const queries = [];
  function builder(table) {
    const q = { table, op: 'select', payload: null, filters: [], single: false, columns: null };
    queries.push(q);
    const b = {};
    const chain = ['eq', 'neq', 'in', 'or', 'gte', 'gt', 'lt', 'lte', 'ilike', 'like', 'is',
      'order', 'limit', 'range', 'match', 'not', 'contains'];
    chain.forEach(m => { b[m] = (...args) => { q.filters.push([m, ...args]); return b; }; });
    b.select = (cols, opts) => { if (q.op === 'select') q.columns = cols; q.selectOpts = opts; return b; };
    b.insert = (payload) => { q.op = 'insert'; q.payload = payload; return b; };
    b.update = (payload) => { q.op = 'update'; q.payload = payload; return b; };
    b.upsert = (payload) => { q.op = 'upsert'; q.payload = payload; return b; };
    b.delete = () => { q.op = 'delete'; return b; };
    b.single = () => { q.single = true; return b; };
    b.maybeSingle = () => { q.single = true; return b; };
    b.then = (resolve, reject) => {
      return Promise.resolve()
        .then(() => responder(q) || {})
        .then(r => {
          let data = r.data === undefined ? (q.single ? null : []) : r.data;
          if (q.single && Array.isArray(data)) data = data[0] || null;
          return { data, error: r.error || null, count: r.count };
        })
        .then(resolve, reject);
    };
    return b;
  }
  return { from: builder, queries, storage: { from: () => ({}) } };
}

// Filtre enregistré (ex: eq('patient_id', x)) → valeur, sinon undefined
function filtre(q, methode, colonne) {
  const f = q.filters.find(f => f[0] === methode && (colonne === undefined || f[1] === colonne));
  return f ? (colonne === undefined ? f.slice(1) : f[2]) : undefined;
}

// ── Chargement d'un handler avec le faux client ──────────────────────────────
function loadHandler(nom, supabase) {
  // Vider le cache de tout le code api/ pour repartir d'un état propre
  Object.keys(require.cache).forEach(k => { if (k.startsWith(API)) delete require.cache[k]; });
  const supaPath = require.resolve(path.join(API, '_lib', 'supabase.js'));
  require.cache[supaPath] = { id: supaPath, filename: supaPath, loaded: true, exports: supabase };
  return require(path.join(API, nom + '.js'));
}

// ── Requête / réponse ────────────────────────────────────────────────────────
function mockReq({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  return { method, query, body, headers };
}

function mockRes() {
  const res = {
    statusCode: 200, body: undefined, headers: {}, writableEnded: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.writableEnded = true; return this; },
    end() { this.writableEnded = true; return this; },
    send(b) { this.body = b; this.writableEnded = true; return this; }
  };
  return res;
}

// Le handler est considéré terminé quand il rend la main OU dès que la réponse est envoyée :
// authMiddleware / rbac* répondent 401/403 sans appeler next(), ce qui laisse la promesse du
// handler en attente (sans effet en production : la réponse est déjà partie).
async function call(handler, reqOpts) {
  const req = mockReq(reqOpts);
  const res = mockRes();
  let fini;
  const envoyee = new Promise(r => { fini = r; });
  ['json', 'end', 'send'].forEach(m => {
    const orig = res[m].bind(res);
    res[m] = (...a) => { const out = orig(...a); fini(); return out; };
  });
  await Promise.race([handler(req, res), envoyee]);
  return res;
}

// ── Jetons ───────────────────────────────────────────────────────────────────
const PATIENT = { id: '11111111-1111-1111-1111-111111111111', patient_id: 'PAT-AA-19900101-K7Q2ZX', email: 'a@test.ci', role: 'patient' };
const AUTRE_PATIENT_ID = 'PAT-BB-19850312-001';
const MEDECIN = { id: '22222222-2222-2222-2222-222222222222', email: 'dr@test.ci', role: 'medecin' };
const AUTRE_MEDECIN_ID = '33333333-3333-3333-3333-333333333333';

function token(payload, secret = process.env.JWT_SECRET) {
  return jwt.sign(payload, secret, { expiresIn: '1h' });
}
const bearer = (payload) => ({ authorization: 'Bearer ' + token(payload) });

// ── Mock de fetch global ─────────────────────────────────────────────────────
// handlerFetch(url, opts) → { status, json } ; les appels sont enregistrés
function mockFetch(handlerFetch) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const r = (handlerFetch && await handlerFetch(String(url), opts)) || { status: 200, json: {} };
    const status = r.status || 200;
    return {
      ok: status >= 200 && status < 300, status,
      json: async () => r.json, text: async () => JSON.stringify(r.json)
    };
  };
  return { calls, restore: () => { global.fetch = original; } };
}

module.exports = {
  ROOT, fakeSupabase, filtre, loadHandler, call, mockReq, mockRes,
  token, bearer, PATIENT, AUTRE_PATIENT_ID, MEDECIN, AUTRE_MEDECIN_ID, mockFetch
};
