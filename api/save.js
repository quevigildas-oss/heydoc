// /api/save.js
// DOKITA — Sauvegarde consultation dans Supabase
// V4.12 — 2026-08 : BRIQUE 2 — ajout du champ red_flags (JSON) au payload consultation.
//         ⚠️ nécessite la colonne JSONB red_flags dans consultations (migration_red_flags.sql).
// V4.9 — Ajout notification email médecin via Resend
// V4.10 — Fix module.exports + mapping champs OMS
// V4.11 — Fix RLS : SUPABASE_KEY → SUPABASE_SERVICE_ROLE_KEY

// V5.0 — 2026-12 : SÉCURITÉ — la clé partagée x-dokita-key (codée en dur dans le front
//        public) est remplacée par le JWT patient. patient_id = celui du JWT ou d'un membre
//        famille vérifié (estMembreFamille) ; medecin_id doit désigner un médecin actif.

const { verifierToken } = require('./_lib/jwt');
const { estMembreFamille } = require('./_lib/famille');

const handler = async function(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Auth JWT patient
  const authHeader = String(req.headers['authorization'] || '');
  let user;
  try {
    if (!authHeader.startsWith('Bearer ')) throw new Error('no token');
    user = verifierToken(authHeader.slice(7));
  } catch (e) {
    return res.status(401).json({ error: 'Token invalide ou expiré' });
  }
  if (!user || user.role !== 'patient') {
    return res.status(403).json({ error: 'Accès réservé aux patients' });
  }

  const SUPABASE_URL      = process.env.SUPABASE_URL;
  const SUPABASE_KEY      = process.env.SUPABASE_SERVICE_ROLE_KEY; // ← Fix RLS V4.11
  const RESEND_KEY        = process.env.RESEND_KEY;
  const IS_TEST           = process.env.DOKITA_ENV !== 'prod';

  try {
    const body = req.body;

    if (!body || !body.patient_id) {
      return res.status(400).json({ error: 'patient_id requis' });
    }

    // Le patient_id doit être celui du compte connecté ou d'un membre de sa famille
    const patientIdJwt = user.patient_id || user.id;
    if (body.patient_id !== patientIdJwt && !(await estMembreFamille(body.patient_id, user.id))) {
      return res.status(403).json({ error: 'patient_id non autorisé' });
    }

    // medecin_id (médecin choisi par le patient) : doit être un médecin actif existant
    let medecinIdValide = null;
    if (body.medecin_id) {
      const medRes = await fetch(
        SUPABASE_URL + '/rest/v1/medecins?id=eq.' + encodeURIComponent(String(body.medecin_id)) + '&statut=ilike.actif&select=id&limit=1',
        { headers: { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY } }
      );
      const medRows = medRes.ok ? await medRes.json() : [];
      if (!Array.isArray(medRows) || !medRows.length) {
        return res.status(400).json({ error: 'medecin_id invalide' });
      }
      medecinIdValide = medRows[0].id;
    }

    const now     = new Date();
    const ts      = now.getTime();
    const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
    const hStr    = String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0');
    const consultationId = 'DOS-' + body.patient_id + '-' + dateStr + '-' + hStr + '-' + String(ts).slice(-4);

    const payload = {
      consultation_id:     consultationId,
      patient_id:          body.patient_id        || '',
      patient_nom:         body.patient_nom || body.nom || '',
      patient_age:         parseInt(body.patient_age || body.age) || null,
      patient_poids:       parseFloat(body.patient_poids || body.poids) || null,
      patient_ville:       body.patient_ville || body.ville || 'Non renseignee',
      patient_voyage:      body.patient_voyage || body.voyage || 'Aucun',
      symptomes:           body.symptomes          || '',
      diagnostic_ia:       body.diagnostic_ia || body.diagnostic || '',
      examens_recommandes: body.examens_recommandes || body.examens || '',
      recommandations_oms: body.recommandations_oms || body.recommandations || '',
      medicaments_oms:     body.medicaments_oms    || '',
      contre_indications:  body.contre_indications || '',
      note_historique:     body.note_historique    || '',
      sources_oms:         body.sources_oms || body.sources || '',
      medecin_id:          medecinIdValide,
      statut:              'en_attente',
      validation_ia:       'EN_ATTENTE',
      // BRIQUE 2 (V4.12) : contexte red flags calculé par rag.js et transmis par le front.
      // Chaîne JSON (ou null) → colonne JSONB red_flags de consultations (cf. migration).
      // Permet au médecin de voir gravité + checklist. Ignoré si la colonne n'existe pas encore.
      red_flags:           body.red_flags || null,
      is_test:             IS_TEST
    };

    const insertRes = await fetch(SUPABASE_URL + '/rest/v1/consultations', {
      method: 'POST',
      headers: {
        'apikey':        SUPABASE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_KEY,
        'Content-Type':  'application/json',
        'Prefer':        'return=representation'
      },
      body: JSON.stringify(payload)
    });

    if (!insertRes.ok) {
      const err = await insertRes.text();
      console.error('Supabase insert error:', err);
      return res.status(500).json({ error: 'Erreur Supabase', detail: err });
    }

    const inserted = await insertRes.json();
    const consultId = inserted && inserted[0] ? inserted[0].id : null;

    console.log('Consultation creee — ID: ' + consultationId + ' | is_test: ' + IS_TEST + ' | uuid: ' + consultId);

    // Notification email medecin via Resend
    if (RESEND_KEY) {
      try {
        const medecinRes = await fetch(
          SUPABASE_URL + '/rest/v1/medecins?statut=ilike.actif&select=nom,prenom,email&limit=10',
          { headers: { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY } }
        );
        const medecins = await medecinRes.json();
        const destinataires = Array.isArray(medecins)
          ? medecins.filter(function(m) { return m.email; }).map(function(m) { return m.email; })
          : [];

        if (destinataires.length > 0) {
          const medecinDest = medecins.find(function(m) { return m.email === destinataires[0]; });
          const nomMedecin  = medecinDest ? ('Dr. ' + (medecinDest.prenom || '') + ' ' + (medecinDest.nom || '')).trim() : 'Dr.';
          const dateConsult = now.toLocaleDateString('fr-FR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

          const emailBody = 'Bonjour ' + nomMedecin + ',\n\nNouveau patient via Dokita.\n\n'
            + 'Patient: ' + (payload.patient_nom || 'Patient') + '\n'
            + 'Date: ' + dateConsult + '\n'
            + 'ID: ' + consultationId + '\n\n'
            + 'Symptomes:\n' + (payload.symptomes || '-') + '\n\n'
            + 'Diagnostic IA:\n' + (payload.diagnostic_ia || '-') + '\n\n'
            + 'Connectez-vous a Dokita Pro pour voir le dossier complet.\n\nDokita';

          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + RESEND_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              from:    'Dokita <onboarding@resend.dev>',
              to:      destinataires,
              subject: '[Dokita] Dossier — ' + (payload.patient_nom || 'Patient') + ' — ' + dateStr,
              text:    emailBody
            })
          });
        }
      } catch (emailErr) {
        console.warn('Erreur notification email (non bloquante):', emailErr.message);
      }
    }

    return res.status(200).json({
      success:         true,
      consultation_id: consultationId,
      uuid:            consultId,
      is_test:         IS_TEST
    });

  } catch (e) {
    console.error('Save error:', e);
    return res.status(500).json({ error: e.message });
  }
};

module.exports = handler;
