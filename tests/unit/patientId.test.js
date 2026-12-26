// Faille 5 — patient_id généré par le serveur, non devinable
const test = require('node:test');
const assert = require('node:assert/strict');
const { genererPatientId } = require('../../api/_lib/patientId');

test('patientId : format PAT-XX-YYYYMMDD-<6 car.>', () => {
  const id = genererPatientId('Aïcha', 'Konan', '1990-05-12');
  assert.match(id, /^PAT-AK-19900512-[A-HJ-NP-Z2-9]{6}$/);
});

test('patientId : suffixe aléatoire (jamais -001, pas de collision sur 1000 tirages)', () => {
  const ids = new Set();
  for (let i = 0; i < 1000; i++) ids.add(genererPatientId('Jean', 'Dupont', '1985-03-12'));
  assert.equal(ids.size, 1000);
  assert.ok(![...ids].some(id => id.endsWith('-001')));
});

test('patientId : entrées vides ou exotiques', () => {
  assert.match(genererPatientId('', '', ''), /^PAT-XX-00000000-[A-Z2-9]{6}$/);
  assert.match(genererPatientId('<script>', '"', '19/12/2001'), /^PAT-SX-19122001-[A-Z2-9]{6}$/);
});
