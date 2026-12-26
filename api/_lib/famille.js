// api/_lib/famille.js
// Vérifie que `forId` (patient_id PAT-XX-...) est un membre famille du compte authentifié
// (compte_parent_id === patientUuid OU email partagé).
// _lib/supabase.js utilise SERVICE_ROLE_KEY (RLS inopérant) : cette vérification applicative
// est l'UNIQUE protection contre l'accès cross-patient.

const supabase = require('./supabase');

async function estMembreFamille(forId, patientUuid) {
  if (!forId || !patientUuid) return false;
  const { data: famCheck } = await supabase
    .from('patients').select('id, patient_id, compte_parent_id, email')
    .eq('patient_id', forId).limit(1);
  const member = famCheck && famCheck[0];
  if (!member) return false;
  if (member.compte_parent_id === patientUuid) return true;
  if (member.email) {
    const { data: self } = await supabase.from('patients').select('email').eq('id', patientUuid).single();
    if (self && self.email && member.email === self.email) return true;
  }
  return false;
}

module.exports = { estMembreFamille };
