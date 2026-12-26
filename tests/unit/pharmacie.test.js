// Faille 3 — pharmacie.js notifie le patient via la lib WhatsApp (plus via un appel HTTP
// non authentifié à /api/whatsapp?action=notifier_patient)
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeSupabase, filtre, loadHandler, call, mockFetch } = require('./helpers');

const supa = fakeSupabase(q => {
  if (q.table === 'appels_offres' && q.op === 'select') {
    if (filtre(q, 'eq', 'id') !== 'ao-1') return { data: [] };
    return { data: [{ id: 'ao-1', patient_id: 'PAT-CC-1', pharmacie_nom: 'Pharmacie du Plateau' }] };
  }
  if (q.table === 'patients') return { data: [{ telephone: '+2250500000099', prenom: 'Awa' }] };
  return { data: [] };
});
const handler = loadHandler('pharmacie', supa);

test('pharmacie : offre reçue → WhatsApp envoyé directement via Twilio au patient', async () => {
  const f = mockFetch(() => ({ status: 201, json: { sid: 'SM1' } }));
  try {
    const res = await call(handler, { method: 'PATCH', query: { action: 'ao', id: 'ao-1' }, body: { statut: 'offres_recues' } });
    assert.equal(res.statusCode, 200);
    assert.ok(!f.calls.some(c => c.url.includes('/api/whatsapp')), 'plus d\'appel HTTP interne');
    const tw = f.calls.filter(c => c.url.includes('api.twilio.com'));
    assert.equal(tw.length, 1);
    const p = new URLSearchParams(tw[0].opts.body);
    assert.equal(p.get('To'), 'whatsapp:+2250500000099');
    assert.match(p.get('Body'), /Pharmacie du Plateau/);
  } finally { f.restore(); }
});
