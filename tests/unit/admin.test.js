// Faille 4 — admin : login par JWT, mot de passe jamais réutilisé comme jeton,
// facturation avec noms de pharmacie issus de la base, échappement HTML du tableau de bord.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { fakeSupabase, loadHandler, call, token, ROOT, PATIENT } = require('./helpers');

process.env.ADMIN_PWD = 'mot-de-passe-admin';

const XSS = '<img src=x onerror=alert(1)>';
const supa = fakeSupabase(q => {
  if (q.table === 'appels_offres') return { data: [
    { id: 'ao1', pharmacie_id: 'ph1', pharmacie_nom: XSS, total_fcfa: 10000, livraison_at: '2026-12-02' },
    { id: 'ao2', pharmacie_id: null, pharmacie_nom: XSS, total_fcfa: 1, livraison_at: '2026-12-03' }
  ] };
  if (q.table === 'etablissements') return { data: [{ id: 'ph1', nom: 'Pharmacie du Plateau' }] };
  return { data: [] };
});
const handler = loadHandler('admin', supa);

async function login(password) {
  return call(handler, { method: 'POST', query: { action: 'login' }, body: { password } });
}

test('admin login : mauvais mot de passe → 401', async () => {
  assert.equal((await login('faux')).statusCode, 401);
  assert.equal((await login('')).statusCode, 401);
});

test('admin login : bon mot de passe → JWT admin', async () => {
  const res = await login('mot-de-passe-admin');
  assert.equal(res.statusCode, 200);
  const ping = await call(handler, { query: { action: 'ping' }, headers: { 'x-admin-token': res.body.token } });
  assert.equal(ping.statusCode, 200);
});

test('admin : le mot de passe brut n\'est plus accepté comme jeton', async () => {
  const res = await call(handler, { query: { action: 'ping' }, headers: { 'x-admin-token': 'mot-de-passe-admin' } });
  assert.equal(res.statusCode, 401);
});

test('admin : jeton patient (non admin) → 401', async () => {
  const res = await call(handler, { query: { action: 'ping' }, headers: { 'x-admin-token': token(PATIENT) } });
  assert.equal(res.statusCode, 401);
});

test('admin facturation : nom issu de la base, AO sans pharmacie_id ignoré', async () => {
  const t = (await login('mot-de-passe-admin')).body.token;
  const res = await call(handler, { query: { action: 'facturation', mois: '2026-12' }, headers: { 'x-admin-token': t } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.pharmacies.length, 1);
  assert.equal(res.body.pharmacies[0].pharmacie_nom, 'Pharmacie du Plateau');
  assert.equal(res.body.pharmacies[0].total_vendu_fcfa, 10000);
  assert.ok(!JSON.stringify(res.body).includes('onerror'));
});

// ── admin.html ──
const html = fs.readFileSync(path.join(ROOT, 'admin.html'), 'utf8');

test('admin.html : escHtml échappe < > & " \'', () => {
  const src = html.match(/function escHtml\(s\)\{.*?\}\n/)[0];
  const ctx = {}; vm.createContext(ctx); vm.runInContext(src, ctx);
  assert.equal(ctx.escHtml(XSS), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(ctx.escHtml('a"b\'c&'), 'a&quot;b&#39;c&amp;');
  assert.equal(ctx.escHtml(null), '');
  assert.equal(ctx.escHtml(42), '42');
});

test('admin.html : valeurs de la facturation échappées', () => {
  assert.ok(html.includes("'<tr><td>'+escHtml(p.pharmacie_nom)+'</td>"));
  assert.ok(html.includes("'<tr><td>'+escHtml(m.nom)+'</td>"));
  assert.ok(!/'\+\(x\.nom\|\|x\.pharmacie_nom\)\+'/.test(html), 'imprimerFacture échappé');
  assert.ok(!/'\+x\.email\b/.test(html), 'email échappé');
});

test('admin.html : plus de mot de passe en dur ni stocké en sessionStorage', () => {
  assert.ok(!html.includes('dokita-admin-2026'));
  assert.ok(!/setItem\('dk_admin_pwd'/.test(html));
});
