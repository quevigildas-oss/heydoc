// api/_lib/rdv.js
// Règle de propriété des rendez-vous / disponibilités côté médecin (2026-12, correctif IDOR).
// Un médecin ne voit/modifie que les lignes dont medecin_id = lui, ou rattachées à un
// établissement dont il est le médecin (etablissements.medecin_id).
// _lib/supabase.js utilise SERVICE_ROLE_KEY (RLS inopérant) : contrôle applicatif obligatoire.

const supabase = require('./supabase');

async function mesEtablissementIds(medecinId) {
  const { data } = await supabase.from('etablissements').select('id').eq('medecin_id', medecinId);
  return (data || []).map(e => e.id);
}

// Filtre PostgREST "medecin_id = me OU etablissement_id ∈ mes établissements"
function filtreProprietaire(medecinId, etabIds) {
  const parts = [`medecin_id.eq.${medecinId}`];
  if (etabIds.length) parts.push(`etablissement_id.in.(${etabIds.join(',')})`);
  return parts.join(',');
}

function appartientAuMedecin(row, medecinId, etabIds) {
  if (!row) return false;
  if (row.medecin_id && row.medecin_id === medecinId) return true;
  return !!(row.etablissement_id && etabIds.includes(row.etablissement_id));
}

module.exports = { mesEtablissementIds, filtreProprietaire, appartientAuMedecin };
