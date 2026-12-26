// api/_lib/patientId.js
// Génération SERVEUR du patient_id (2026-12, correctif sécurité).
// L'ancien identifiant PAT-<initiales>-<date naissance>-001 était calculé côté client
// et accepté tel quel à l'inscription : il était devinable et permettait de s'attribuer
// le patient_id (donc le dossier médical) d'un autre patient. Le format lisible est
// conservé, mais le suffixe est désormais aléatoire (crypto) et choisi par le serveur.

const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans 0/O/1/I

function suffixeAleatoire(n) {
  const bytes = crypto.randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return s;
}

function initiale(s) {
  const c = String(s || '').normalize('NFD').replace(/[^A-Za-z]/g, '').charAt(0);
  return (c || 'X').toUpperCase();
}

function genererPatientId(prenom, nom, dateNaissance) {
  const dob = String(dateNaissance || '').replace(/[^0-9]/g, '').slice(0, 8) || '00000000';
  return 'PAT-' + initiale(prenom) + initiale(nom) + '-' + dob + '-' + suffixeAleatoire(6);
}

module.exports = { genererPatientId };
