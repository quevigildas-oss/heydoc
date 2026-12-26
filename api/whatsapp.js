// ============================================
// DOKITA WHATSAPP API — api/whatsapp.js
// VERSION : V2.0 (2026-12) : SÉCURITÉ — le JWT n'était jamais vérifié (n'importe quel
//           "Bearer x" passait) et destinataires/contenus/liens venaient du body : envoi de
//           messages DOKITA arbitraires (phishing). Désormais : JWT vérifié + rôle par action,
//           destinataires, noms et liens relus en base, propriété contrôlée.
//           notifier_patient n'est plus exposé en HTTP (appel interne via _lib/whatsapp.js).
// VERSION : V1.4 (2026-07-10) : action notifier_annulation_rdv (annulation par le médecin)
// VERSION : V1.3 (2026-07-10) : message notifier_rdv — émojis date retirés (préfixes Date:/Heure:)
// VERSION : V1.2
// DATE    : 2026-07-09
// AJOUT   : action=notifier_rdv — notification WhatsApp de téléconsultation
//           planifiée par le médecin (pattern envoyer_ao). Sandbox Twilio :
//           n'arrive qu'aux numéros enrôlés tant que Meta Cloud n'est pas actif.
// V1.1 — 2026-05-26 : Twilio WhatsApp Sandbox → prod Meta Cloud API
// ============================================

const supabase = require('./_lib/supabase');
const { verifierToken } = require('./_lib/jwt');
const { estMembreFamille } = require('./_lib/famille');
const { mesEtablissementIds, appartientAuMedecin } = require('./_lib/rdv');
const { sendWhatsApp } = require('./_lib/whatsapp');

// Origines autorisées (CORS) — surchargeable via ALLOWED_ORIGINS (liste séparée par des virgules)
const ORIGINES_AUTORISEES = (process.env.ALLOWED_ORIGINS ||
  'https://heydoc-mu.vercel.app,https://heydoc-medecin.vercel.app')
  .split(',').map(o => o.trim()).filter(Boolean);

// Rôle requis par action
const ROLES = {
  envoyer_ao: 'patient',
  notifier_pharmacie: 'patient',
  notifier_rdv: 'medecin',
  notifier_annulation_rdv: 'medecin'
};

module.exports = async function handler(req, res) {
  const origin = req.headers['origin'];
  if (origin && ORIGINES_AUTORISEES.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Méthode non autorisée' });

  const action = req.query.action;
  const roleRequis = ROLES[action];
  if (!roleRequis) return res.status(404).json({ error: 'Action inconnue' });

  // Auth JWT (vérifié)
  const auth = String(req.headers['authorization'] || '');
  let user;
  try {
    if (!auth.startsWith('Bearer ')) throw new Error('no token');
    user = verifierToken(auth.slice(7));
  } catch (e) {
    return res.status(401).json({ error: 'Non autorisé' });
  }
  if (!user || user.role !== roleRequis) return res.status(403).json({ error: 'Rôle non autorisé' });

  // Le patient connecté (ou un membre de sa famille) est-il propriétaire de ce patient_id ?
  async function estAMoi(patientId) {
    if (!patientId) return false;
    if (patientId === user.patient_id || patientId === user.id) return true;
    return estMembreFamille(patientId, user.id);
  }

  const BASE_URL = process.env.BASE_URL || 'https://heydoc-mu.vercel.app';

  // ── Helper : date ISO (YYYY-MM-DD) → libellé lisible FR ──
  function dateLisible(iso) {
    try {
      const JOURS = ['dimanche','lundi','mardi','mercredi','jeudi','vendredi','samedi'];
      const MOIS  = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
      const d = new Date(iso + 'T00:00:00');
      if (isNaN(d.getTime())) return iso;
      return JOURS[d.getDay()] + ' ' + d.getDate() + ' ' + MOIS[d.getMonth()];
    } catch (e) { return iso; }
  }

  // ── ACTION : envoyer AO aux pharmacies (patient) ──
  // Le body ne fournit QUE les ao_id : pharmacies, numéros, noms et lien sont relus en base.
  if (action === 'envoyer_ao') {
    const { pharmacies } = req.body || {};
    const aoIds = (Array.isArray(pharmacies) ? pharmacies : [])
      .map(p => p && p.ao_id).filter(Boolean).map(String).slice(0, 10);
    if (!aoIds.length) return res.status(400).json({ error: 'pharmacies[].ao_id requis' });

    const { data: rows, error } = await supabase.from('appels_offres')
      .select('id, ao_id, patient_id, pharmacie_id, pharmacie_nom, pharmacie_tel, medicaments, statut')
      .in('ao_id', aoIds);
    if (error) return res.status(500).json({ error: 'Erreur base de données' });

    const results = [];
    const errors  = [];

    for (const row of rows || []) {
      try {
        if (!(await estAMoi(row.patient_id))) throw new Error('AO non autorisé');
        if (row.statut !== 'en_attente') throw new Error('AO déjà traité');
        if (!row.pharmacie_tel) throw new Error('Numéro pharmacie manquant');

        let meds = row.medicaments;
        if (typeof meds === 'string') { try { meds = JSON.parse(meds); } catch (e) { meds = []; } }
        const medsList = (Array.isArray(meds) ? meds : [])
          .map((m, i) => `${i + 1}. ${m.nom}${m.dosage ? ' ' + m.dosage : ''} — ${m.qte || ''} ${m.unite || 'unité(s)'}`)
          .join('\n');

        const lien = `${BASE_URL}/pharmacie?id=${encodeURIComponent(row.ao_id)}`;
        const message = [
          `🏥 *DOKITA — Appel d'offres médicaments*`,
          ``,
          `Bonjour *${row.pharmacie_nom || 'Pharmacie partenaire'}*,`,
          ``,
          `Un patient a besoin des médicaments suivants :`,
          medsList,
          ``,
          `📦 *Êtes-vous en mesure de fournir ces médicaments ?*`,
          `Soumettez votre offre (prix + quantité disponible) en cliquant sur le lien ci-dessous :`,
          ``,
          lien,
          ``,
          `⏱️ Vous avez *15 minutes* pour répondre.`,
          `Si vous n'êtes pas disponible, ignorez ce message.`,
          ``,
          `_Dokitrust — Plateforme médicale digitale_`
        ].join('\n');

        const sid = await sendWhatsApp(row.pharmacie_tel, message);
        results.push({ pharmacie_id: row.pharmacie_id, nom: row.pharmacie_nom, sid });
      } catch (e) {
        errors.push({ pharmacie_id: row.pharmacie_id, nom: row.pharmacie_nom, error: e.message });
      }
    }

    return res.status(200).json({ envoyes: results.length, erreurs: errors.length, results, errors });
  }

  // ── Helpers RDV (médecin) : relit le RDV, contrôle la propriété, récupère le patient ──
  async function chargerRdvMedecin(rdvId) {
    if (!rdvId) return { status: 400, error: 'rdv_id requis' };
    const { data: rdv } = await supabase.from('rendez_vous')
      .select('id, medecin_id, etablissement_id, patient_id, patient_nom, date_confirmee, heure_confirmee')
      .eq('id', rdvId).limit(1).then(r => ({ data: r.data && r.data[0] }));
    const etabIds = await mesEtablissementIds(user.id);
    if (!rdv || !appartientAuMedecin(rdv, user.id, etabIds)) return { status: 404, error: 'RDV introuvable' };
    // patient_id d'un RDV : PID texte (PAT-...) ou UUID patients.id selon le flux de création
    let { data: pats } = await supabase.from('patients').select('telephone, prenom, nom')
      .eq('patient_id', rdv.patient_id).limit(1);
    if ((!pats || !pats.length) && /^[0-9a-f-]{36}$/i.test(String(rdv.patient_id))) {
      ({ data: pats } = await supabase.from('patients').select('telephone, prenom, nom')
        .eq('id', rdv.patient_id).limit(1));
    }
    const patient = pats && pats[0];
    if (!patient || !patient.telephone) return { status: 422, error: 'Pas de numéro patient' };
    return { rdv, patient };
  }

  // ── ACTION : notifier_rdv — téléconsultation planifiée par le médecin (V1.2) ──
  if (action === 'notifier_rdv') {
    const r = await chargerRdvMedecin((req.body || {}).rdv_id);
    if (r.error) return res.status(r.status).json({ error: r.error });
    const { rdv, patient } = r;
    if (!rdv.date_confirmee || !rdv.heure_confirmee) return res.status(400).json({ error: 'RDV sans date/heure' });
    const { data: med } = await supabase.from('medecins').select('nom, prenom').eq('id', user.id).limit(1);
    const medecin_nom = med && med[0] ? [med[0].prenom, med[0].nom].filter(Boolean).join(' ') : '';
    const patient_nom = rdv.patient_nom || [patient.prenom, patient.nom].filter(Boolean).join(' ');

    const message = [
      `*DOKITA — Téléconsultation confirmée*`,
      ``,
      `Bonjour${patient_nom ? ' ' + patient_nom : ''},`,
      ``,
      `Votre téléconsultation${medecin_nom ? ' avec le Dr ' + medecin_nom : ''} est confirmée :`,
      `Date : *${dateLisible(rdv.date_confirmee)}*`,
      `Heure : *${String(rdv.heure_confirmee).slice(0, 5)}*`,
      ``,
      `Ce rendez-vous est visible dans votre application Dokita (rubrique Rendez-vous).`,
      ``,
      `📱 Quelques minutes avant l'heure, tenez votre téléphone à portée : votre médecin vous enverra le lien de connexion par WhatsApp au moment du rendez-vous.`,
      ``,
      `_Dokitrust — Plateforme médicale digitale_`
    ].join('\n');

    try {
      const sid = await sendWhatsApp(patient.telephone, message);
      return res.status(200).json({ ok: true, sid });
    } catch (e) {
      return res.status(502).json({ error: 'Envoi WhatsApp échoué' });
    }
  }

  // ── ACTION : notifier_annulation_rdv — téléconsultation annulée par le médecin (V1.4) ──
  if (action === 'notifier_annulation_rdv') {
    const r = await chargerRdvMedecin((req.body || {}).rdv_id);
    if (r.error) return res.status(r.status).json({ error: r.error });
    const { rdv, patient } = r;
    if (!rdv.date_confirmee) return res.status(400).json({ error: 'RDV sans date' });
    const patient_nom = rdv.patient_nom || [patient.prenom, patient.nom].filter(Boolean).join(' ');
    const heure = rdv.heure_confirmee;
    const message = [
      `*DOKITA — Téléconsultation annulée*`,
      ``,
      `Bonjour${patient_nom ? ' ' + patient_nom : ''},`,
      ``,
      `Nous vous informons que votre téléconsultation prévue le *${dateLisible(rdv.date_confirmee)}*${heure ? ' à *' + String(heure).slice(0,5) + '*' : ''} a été annulée par votre médecin.`,
      ``,
      `Un nouveau rendez-vous vous sera proposé prochainement. Nous vous prions de nous excuser pour la gêne occasionnée.`,
      ``,
      `_Dokitrust — Plateforme médicale digitale_`
    ].join('\n');
    try {
      const sid = await sendWhatsApp(patient.telephone, message);
      return res.status(200).json({ ok: true, sid });
    } catch (e) {
      return res.status(502).json({ error: 'Envoi WhatsApp échoué' });
    }
  }

  // ── ACTION : notifier_pharmacie — informer pharmacie non retenue (patient) ──
  // Le body ne fournit que l'id de l'AO : numéro et nom relus en base.
  if (action === 'notifier_pharmacie') {
    const { ao_id: aoUuid, type } = req.body || {};
    if (!aoUuid || type !== 'offre_non_retenue') {
      return res.status(400).json({ error: 'ao_id et type=offre_non_retenue requis' });
    }
    const { data: rows } = await supabase.from('appels_offres')
      .select('id, patient_id, pharmacie_nom, pharmacie_tel, statut').eq('id', aoUuid).limit(1);
    const row = rows && rows[0];
    if (!row || !(await estAMoi(row.patient_id))) return res.status(404).json({ error: 'AO introuvable' });
    if (row.statut !== 'annule') return res.status(409).json({ error: 'AO non annulé' });
    if (!row.pharmacie_tel) return res.status(422).json({ error: 'Numéro pharmacie manquant' });

    const message = [
      `🏥 *DOKITA — Information sur votre offre*`,
      ``,
      `Bonjour *${row.pharmacie_nom || 'Pharmacie partenaire'}*,`,
      ``,
      `Nous vous remercions sincèrement d'avoir répondu à notre appel d'offres et de la confiance que vous accordez à la plateforme Dokita.`,
      ``,
      `Pour cette commande, le patient a choisi une autre pharmacie partenaire.`,
      ``,
      `Votre réactivité et votre professionnalisme sont très appréciés. Nous espérons avoir l'opportunité de collaborer avec vous très prochainement.`,
      ``,
      `_Cordialement,_`,
      `_L'équipe Dokitrust_`
    ].join('\n');

    try {
      const sid = await sendWhatsApp(row.pharmacie_tel, message);
      return res.status(200).json({ ok: true, sid });
    } catch (e) {
      return res.status(502).json({ error: 'Envoi WhatsApp échoué' });
    }
  }

  return res.status(404).json({ error: 'Action inconnue' });
};
