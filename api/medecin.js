// api/medecin.js
// Endpoints médecin — protégés JWT
// VERSION : V2.7 (2026-12-26) : PATCH action=patient — contrôle de lien sur le PID texte
//           (relu depuis patients.id) au lieu de l'UUID ; traitements_reguliers autorisé.
// VERSION : V2.6 (2026-07-10) : POST rdv — anti-doublon : refus (409) si un RDV
//           'confirme' existe déjà pour la consultation (message : annuler avant de
//           reprogrammer). Complète le garde-fou côté front DokitaPro V4.34.
// VERSION : V2.5 (2026-07-09) : PATCH action=rdv_effectue&consultation_id= — marque
//           le RDV téléconsultation 'effectue' à l'envoi de l'ordonnance (fait métier).
//           + consultation_id ajouté à la whitelist POST rdv (lien RDV↔consultation).
// VERSION : V2.4 (2026-07-04) : filtre additif ?medecin_id= sur GET rdv (agenda
//           médecin basculé sur medecin_id — refonte §6E, front V4.32)
// VERSION : V2.3 (2026-07-03)
// RÉVISION 04/07 (avant 1er déploiement V2.3) : whitelists alignées au schéma réel
//           vérifié par information_schema — retrait des colonnes fantômes
//           notes/motif_refus (rdv) et heure_fin/notes (disponibilites) qui auraient
//           fait échouer tout UPDATE/INSERT les incluant (pattern `naiss`).
// AJOUT   : RDV téléconsultation planifié par le médecin (Lot 3) :
//           - GET  disponibilites : filtre additif ?medecin_id= (créneaux du médecin,
//             indépendants d'etablissements — refonte §6E amorcée)
//           - POST rdv : le médecin crée un RDV confirmé (whitelist, medecin_id forcé
//             depuis le JWT, RBAC checkPatientLink) — nécessite migration
//             migration_rdv_teleconsultation.sql (heure_confirmee, medecin_id)
//           - PATCH rdv : heure_confirmee ajoutée à la whitelist (était rejetée
//             silencieusement alors que le front patient la lit)
// VERSION : V2.2 (2026-07-03)
// FIX     : colonne inexistante `naiss` dans les SELECT de action=patient et
//           action=patient_by_pid (la colonne réelle est `date_naissance`) —
//           PostgREST renvoyait une erreur => 500 systématique et silencieux :
//           - bouton appel/visio : "Numéro patient non disponible" (fallback tel KO)
//           - chargerDossierPatient() : PATIENT_DOSSIER toujours null (allergies/
//             antécédents/traitements jamais chargés depuis la fiche patient)
//           + SELECT patient_by_pid complété (nom_complet, email, traitements_reguliers,
//             date_naissance) : champs déjà mappés par le front, absents du SELECT
//           + SÉCURITÉ : ajout checkPatientLink() sur patient_by_pid (était la seule
//             route patient sans contrôle d'association médecin-patient — IDOR)
// VERSION : V2.1 (2026-06-13) : action signed_url pour justificatifs labo
// FIX     : catalogue select — suppression colonnes inexistantes (description, obligatoire_defaut)
// DATE    : 2026-05-12
// CHANGELOG :
//   V1.0 (2026-04-20) : Routes initiales (consultations, dossier, profil, agenda,
//                        PATCH profil, PATCH consultation, POST ordonnance, POST document)
//   V2.0 (2026-05-12) : Phase 2 — Migration JWT frontend complète
//     + GET  examens           : examens d'une consultation (RBAC médecin)
//     + GET  examen            : examen unique avec fichier base64 (RBAC)
//     + GET  catalogue         : catalogue examens Supabase (202 examens)
//     + GET  ordonnance        : ordonnance unique par consultation_id (RBAC)
//     + GET  patient           : profil patient lié (RBAC)
//     + GET  disponibilites    : créneaux du médecin
//     + GET  rdv               : rendez-vous du médecin
//     + POST examen            : créer examen prescrit
//     + POST disponibilite     : créer créneau disponibilité
//     + POST rdv_creneaux      : envoyer créneaux proposés au patient
//     + PATCH examen           : modifier examen (statut, obligatoire, nom)
//     + PATCH dossier          : PATCH document médical (infirmer, source_confirmee)
//     + PATCH patient          : PATCH champs patient autorisés par médecin
//     + PATCH disponibilite    : modifier/supprimer créneau
//     + PATCH rdv              : accepter/refuser/annuler RDV
//     + DELETE examen          : supprimer examen prescrit (RBAC)
//     + GET  consultation_detail : consultation + examens + ordonnance en une requête
//     + PATCH profil           : ajout mobile_money_numero, mobile_money_operateur,
//                                rib_bancaire dans whitelist

const supabase = require('./_lib/supabase');
const authMiddleware = require('./_middleware/auth');
const { rbacMedecin } = require('./_middleware/rbac');
const { mesEtablissementIds, filtreProprietaire, appartientAuMedecin } = require('./_lib/rdv');

// Ne garde que les clés autorisées d'un body
function pick(body, allowed) {
  const safe = {};
  allowed.forEach(k => { if (body && body[k] !== undefined) safe[k] = body[k]; });
  return safe;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  await new Promise((resolve, reject) => {
    authMiddleware(req, res, (err) => err ? reject(err) : resolve());
  }).catch(() => null);
  if (res.writableEnded) return;

  await new Promise((resolve, reject) => {
    rbacMedecin(req, res, (err) => err ? reject(err) : resolve());
  }).catch(() => null);
  if (res.writableEnded) return;

  const medecinId = req.user.id;
  const { action } = req.query;

  // Helper RBAC : vérifier qu'une consultation appartient à ce médecin
  async function checkConsultationOwnership(consultId) {
    const { data } = await supabase.from('consultations').select('id,patient_id')
      .eq('id', consultId).eq('medecin_id', medecinId).limit(1);
    return data && data.length ? data[0] : null;
  }

  // Helper RBAC : vérifier qu'un patient a une consultation avec ce médecin
  async function checkPatientLink(patientId) {
    const { data } = await supabase.from('consultations').select('id')
      .eq('medecin_id', medecinId).eq('patient_id', patientId).limit(1);
    return data && data.length;
  }

  try {

    // ── GET ──────────────────────────────────────────────────────────────────

    // GET /api/medecin?action=consultations
    if (req.method === 'GET' && action === 'consultations') {
      const { data, error } = await supabase
        .from('consultations').select('*')
        .eq('medecin_id', medecinId)
        .order('created_at', { ascending: false }).limit(100);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=dossier&patient_id=xxx
    if (req.method === 'GET' && action === 'dossier') {
      const patientId = req.query.patient_id;
      if (!patientId) return res.status(400).json({ error: 'patient_id requis' });
      if (!await checkPatientLink(patientId))
        return res.status(403).json({ error: 'Patient non associé à ce médecin' });
      const { data, error } = await supabase
        .from('dossier_medical')
        .select('id,patient_id,nom,type_document,mime_type,taille_octets,source,statut,valeur,note,created_at,visible_medecin,resultat_ia,extraction_json')
        .eq('patient_id', patientId).eq('statut', 'actif').eq('visible_medecin', true)
        .order('created_at', { ascending: false }).limit(100);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=profil
    if (req.method === 'GET' && action === 'profil') {
      const { data, error } = await supabase
        .from('medecins').select('*').eq('id', medecinId).single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=agenda
    if (req.method === 'GET' && action === 'agenda') {
      const { data, error } = await supabase
        .from('agenda').select('*').eq('medecin_id', medecinId)
        .order('date_heure', { ascending: true });
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=catalogue
    if (req.method === 'GET' && action === 'catalogue') {
      const q = req.query.q || '';
      let query = supabase.from('catalogue_examens').select('nom,categorie');
      if (q.length >= 2) query = query.ilike('nom', `%${q}%`);
      const { data, error } = await query.order('nom', { ascending: true }).limit(202);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=examens&consultation_id=xxx
    if (req.method === 'GET' && action === 'examens') {
      const consultId = req.query.consultation_id;
      if (!consultId) return res.status(400).json({ error: 'consultation_id requis' });
      if (!await checkConsultationOwnership(consultId))
        return res.status(403).json({ error: 'Consultation non autorisée' });
      const { data, error } = await supabase
        .from('examens').select('*').eq('consultation_id', consultId)
        .order('created_at', { ascending: true });
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=examen&id=xxx  (avec base64 pour affichage)
    if (req.method === 'GET' && action === 'examen') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data: ex } = await supabase.from('examens').select('*').eq('id', id).single();
      if (!ex) return res.status(404).json({ error: 'Examen introuvable' });
      if (!await checkPatientLink(ex.patient_id))
        return res.status(403).json({ error: 'Non autorisé' });
      // Charger le fichier base64 depuis dossier_medical si note = id examen
      const { data: doc } = await supabase.from('dossier_medical')
        .select('contenu_base64,mime_type').eq('note', id).limit(1);
      const result = { ...ex, fichier: doc && doc.length ? doc[0] : null };
      return res.status(200).json(result);
    }

    // GET /api/medecin?action=ordonnance&consultation_id=xxx
    if (req.method === 'GET' && action === 'ordonnance') {
      const consultId = req.query.consultation_id;
      if (!consultId) return res.status(400).json({ error: 'consultation_id requis' });
      if (!await checkConsultationOwnership(consultId))
        return res.status(403).json({ error: 'Consultation non autorisée' });
      const { data, error } = await supabase
        .from('ordonnances').select('*')
        .eq('consultation_id', consultId).limit(1);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=patient&patient_id=xxx (profil patient lié)
    if (req.method === 'GET' && action === 'patient') {
      const patientId = req.query.patient_id;
      if (!patientId) return res.status(400).json({ error: 'patient_id requis' });
      if (!await checkPatientLink(patientId))
        return res.status(403).json({ error: 'Patient non associé à ce médecin' });
      const { data, error } = await supabase.from('patients')
        .select('id,prenom,nom,date_naissance,sexe,poids,taille,groupe_sanguin,allergies,antecedents,ville,telephone,langue_preferee,patient_id')
        .eq('id', patientId).single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=patient_by_pid&patient_id=PAT-xxx  (par patient_id custom)
    if (req.method === 'GET' && action === 'patient_by_pid') {
      const pid = req.query.patient_id;
      if (!pid) return res.status(400).json({ error: 'patient_id requis' });
      // RBAC (V2.2) : même contrôle que les routes soeurs (dossier, patient, examens) —
      // consultations.patient_id est le PID texte (cf. save.js), sémantique identique
      // à action=dossier dont le 403 est déjà géré proprement côté front.
      if (!await checkPatientLink(pid))
        return res.status(403).json({ error: 'Patient non associé à ce médecin' });
      const { data, error } = await supabase.from('patients')
        .select('id,prenom,nom,nom_complet,date_naissance,sexe,poids,taille,groupe_sanguin,allergies,antecedents,traitements_reguliers,ville,telephone,email,langue_preferee,patient_id')
        .eq('patient_id', pid).limit(1);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=disponibilites
    if (req.method === 'GET' && action === 'disponibilites') {
      const etabId = req.query.etablissement_id;
      const medId = req.query.medecin_id; // V2.3 — créneaux téléconsultation par médecin
      // 2026-12 — IDOR : toujours restreint aux créneaux du médecin / de ses établissements
      const etabIds = await mesEtablissementIds(medecinId);
      if (medId && medId !== medecinId) return res.status(403).json({ error: 'medecin_id non autorisé' });
      if (etabId && !etabIds.includes(etabId)) return res.status(403).json({ error: 'Établissement non autorisé' });
      let query = supabase.from('disponibilites').select('*');
      if (etabId) query = query.eq('etablissement_id', etabId);
      else if (medId) query = query.eq('medecin_id', medecinId);
      else query = query.or(filtreProprietaire(medecinId, etabIds));
      const aujourd = new Date().toISOString().slice(0, 10);
      const { data, error } = await query
        .gte('date_specifique', aujourd)
        .order('date_specifique', { ascending: true })
        .order('heure_debut', { ascending: true })
        .limit(100);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=rdv
    if (req.method === 'GET' && action === 'rdv') {
      const etabId = req.query.etablissement_id;
      const medIdRdv = req.query.medecin_id; // V2.4 — agenda par médecin (refonte §6E)
      const statut = req.query.statut;
      // 2026-12 — IDOR : toujours restreint aux RDV du médecin / de ses établissements
      const etabIds = await mesEtablissementIds(medecinId);
      if (medIdRdv && medIdRdv !== medecinId) return res.status(403).json({ error: 'medecin_id non autorisé' });
      if (etabId && !etabIds.includes(etabId)) return res.status(403).json({ error: 'Établissement non autorisé' });
      let query = supabase.from('rendez_vous').select('*');
      if (etabId) query = query.eq('etablissement_id', etabId);
      else if (medIdRdv) query = query.eq('medecin_id', medecinId);
      else query = query.or(filtreProprietaire(medecinId, etabIds));
      if (statut) query = query.eq('statut', statut);
      const { data, error } = await query
        .order('created_at', { ascending: false }).limit(100);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/medecin?action=etablissement  (étab du médecin)
    if (req.method === 'GET' && action === 'etablissement') {
      const { data, error } = await supabase
        .from('etablissements').select('*')
        .eq('medecin_id', medecinId).limit(1);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // ── PATCH ────────────────────────────────────────────────────────────────

    // PATCH /api/medecin?action=profil
    if (req.method === 'PATCH' && action === 'profil') {
      const updates = req.body;
      const allowed = [
        'prenom','nom','sexe','specialite','sous_specialite',
        'annees_experience','email','telephone','whatsapp',
        'ville','pays','quartier','latitude','longitude',
        'consultation_distance','visite_domicile','urgences',
        'langues_parlees','jours_consultation','tarif_consultation',
        'devise','paiement_mobile','accepte_assurance',
        'signature_base64','updated_at',
        // Ajouts V2.0 — reversement
        'mobile_money_numero','mobile_money_operateur','rib_bancaire'
      ];
      const safe = {};
      allowed.forEach(k => { if (updates[k] !== undefined) safe[k] = updates[k]; });
      const { error } = await supabase.from('medecins').update(safe).eq('id', medecinId);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/medecin?action=consultation&id=xxx
    if (req.method === 'PATCH' && action === 'consultation') {
      const consultId = req.query.id;
      if (!consultId) return res.status(400).json({ error: 'id requis' });
      if (!await checkConsultationOwnership(consultId))
        return res.status(403).json({ error: 'Consultation non autorisée' });
      // 2026-12 — whitelist (l'update(req.body) brut permettait de réécrire patient_id /
      // medecin_id et de se rattacher le dossier de n'importe quel patient).
      // Champs alignés sur updateDossier() de Dokita Pro.
      const safe = pick(req.body, ['statut','diagnostic_medecin','examens_prescrit','notes',
        'validation_ia','validation_ia_texte','decision_medecin','score_conformite',
        'brouillon_json','notif_patient_envoyee','traitement_prescrit']);
      safe.updated_at = new Date().toISOString();
      const { error } = await supabase
        .from('consultations').update(safe).eq('id', consultId).eq('medecin_id', medecinId);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/medecin?action=examen&id=xxx
    if (req.method === 'PATCH' && action === 'examen') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data: ex } = await supabase.from('examens').select('consultation_id')
        .eq('id', id).single();
      if (!ex) return res.status(404).json({ error: 'Examen introuvable' });
      if (!await checkConsultationOwnership(ex.consultation_id))
        return res.status(403).json({ error: 'Non autorisé' });
      const allowed = ['nom','obligatoire','statut','note','resultat'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      const { error } = await supabase.from('examens').update(safe).eq('id', id);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/medecin?action=dossier&id=xxx  (infirmer / confirmer document)
    if (req.method === 'PATCH' && action === 'dossier') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data: doc } = await supabase.from('dossier_medical').select('patient_id')
        .eq('id', id).single();
      if (!doc) return res.status(404).json({ error: 'Document introuvable' });
      if (!await checkPatientLink(doc.patient_id))
        return res.status(403).json({ error: 'Non autorisé' });
      const allowed = ['statut','source','valeur','note','visible_medecin'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      const { error } = await supabase.from('dossier_medical').update(safe).eq('id', id);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/medecin?action=patient&id=xxx  (enrichissement dossier patient)
    if (req.method === 'PATCH' && action === 'patient') {
      // id = UUID patients.id. Le lien médecin↔patient se vérifie sur consultations.patient_id,
      // qui contient le PID texte (PAT-xxx, cf. save.js) : on relit donc le PID du patient
      // (2026-12 — comparer l'UUID au PID faisait échouer le contrôle à chaque appel).
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data: pat } = await supabase.from('patients').select('id,patient_id')
        .eq('id', id).limit(1);
      const pid = pat && pat.length ? pat[0].patient_id : null;
      if (!pid || !await checkPatientLink(pid))
        return res.status(403).json({ error: 'Non autorisé' });
      // Médecin ne peut enrichir que certains champs cliniques
      // (traitements_reguliers : envoyé par Dokita Pro à la validation d'une ALD)
      const safe = pick(req.body, ['antecedents','allergies','groupe_sanguin','traitements_reguliers']);
      if (!Object.keys(safe).length) return res.status(400).json({ error: 'Aucun champ modifiable' });
      const { error } = await supabase.from('patients').update(safe).eq('id', id);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/medecin?action=disponibilite&id=xxx
    if (req.method === 'PATCH' && action === 'disponibilite') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      // Schéma vérifié 04/07 : pas de heure_fin ni notes dans disponibilites
      const allowed = ['statut','heure_debut','duree_minutes'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      // 2026-12 — IDOR : uniquement les créneaux du médecin / de ses établissements
      const etabIds = await mesEtablissementIds(medecinId);
      const { data: upd, error } = await supabase.from('disponibilites').update(safe)
        .eq('id', id).or(filtreProprietaire(medecinId, etabIds)).select('id');
      if (error) return res.status(500).json({ error: error.message });
      if (!upd || !upd.length) return res.status(404).json({ error: 'Créneau introuvable' });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/medecin?action=rdv_effectue&consultation_id=xxx  (V2.5)
    // Marque le RDV téléconsultation comme 'effectue' quand l'ordonnance est envoyée.
    // Fait métier fiable (pas d'ordonnance sans échange patient). consultation_id est
    // TEXTE dans rendez_vous ; on caste l'UUID de consultation reçu. RBAC : la consult
    // doit appartenir au médecin.
    if (req.method === 'PATCH' && action === 'rdv_effectue') {
      const cid = req.query.consultation_id;
      if (!cid) return res.status(400).json({ error: 'consultation_id requis' });
      if (!await checkConsultationOwnership(cid))
        return res.status(403).json({ error: 'Consultation non autorisée' });
      const { error } = await supabase.from('rendez_vous')
        .update({ statut: 'effectue' })
        .eq('consultation_id', String(cid))
        .eq('medecin_id', medecinId)
        .eq('statut', 'confirme'); // ne touche que les RDV encore confirmés
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/medecin?action=rdv&id=xxx
    if (req.method === 'PATCH' && action === 'rdv') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      // Whitelist alignée au schéma vérifié le 04/07 (information_schema) :
      // 'notes' et 'motif_refus' n'existent pas — vraies colonnes : note_praticien/note_patient
      const allowed = ['statut','creneaux_proposes','date_confirmee','heure_confirmee','note_praticien'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      // 2026-12 — IDOR : uniquement les RDV du médecin / de ses établissements
      const etabIds = await mesEtablissementIds(medecinId);
      const { data: upd, error } = await supabase.from('rendez_vous').update(safe)
        .eq('id', id).or(filtreProprietaire(medecinId, etabIds)).select('id');
      if (error) return res.status(500).json({ error: error.message });
      if (!upd || !upd.length) return res.status(404).json({ error: 'RDV introuvable' });
      return res.status(200).json({ ok: true });
    }

    // ── POST ─────────────────────────────────────────────────────────────────

    // POST /api/medecin?action=rdv  (V2.3 — téléconsultation planifiée par le médecin)
    // Réservation d'office (décision GQ session 16) : statut 'confirme' direct,
    // le patient peut annuler via le flux existant côté app patient.
    if (req.method === 'POST' && action === 'rdv') {
      const allowed = ['patient_id','patient_nom','disponibilite_id','date_confirmee',
                       'heure_confirmee','type_rdv','motif','etablissement_nom','note_praticien',
                       'consultation_id']; // V2.5 — lien RDV↔consultation (marquage 'effectue')
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      if (!safe.patient_id) return res.status(400).json({ error: 'patient_id requis' });
      if (!safe.date_confirmee || !safe.heure_confirmee)
        return res.status(400).json({ error: 'date_confirmee et heure_confirmee requis' });
      if (!await checkPatientLink(safe.patient_id))
        return res.status(403).json({ error: 'Patient non associé à ce médecin' });
      // V2.6 — anti-doublon : un seul RDV téléconsultation actif par consultation.
      // Un RDV 'confirme' non encore honoré ('effectue') bloque la création d'un second.
      // (Garde serveur — le message est aussi affiché côté front avant l'appel.)
      if (safe.consultation_id) {
        const { data: dejaRdv } = await supabase.from('rendez_vous')
          .select('id')
          .eq('consultation_id', String(safe.consultation_id))
          .eq('medecin_id', medecinId)
          .eq('statut', 'confirme')
          .limit(1);
        if (dejaRdv && dejaRdv.length)
          return res.status(409).json({ error: 'Un rendez-vous est déjà programmé pour cette consultation. Veuillez l\'annuler avant d\'en programmer un nouveau.' });
      }
      safe.statut = 'confirme';
      safe.medecin_id = medecinId; // depuis le JWT — jamais depuis le body
      const { data, error } = await supabase
        .from('rendez_vous').insert(safe).select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // POST /api/medecin?action=ordonnance
    if (req.method === 'POST' && action === 'ordonnance') {
      // 2026-12 — la consultation doit appartenir au médecin ; patient_id / medecin_id
      // sont dérivés côté serveur (jamais du body).
      const consultId = req.body && req.body.consultation_id;
      if (!consultId) return res.status(400).json({ error: 'consultation_id requis' });
      const consult = await checkConsultationOwnership(consultId);
      if (!consult) return res.status(403).json({ error: 'Consultation non autorisée' });
      const { id: _i, is_test: _t, created_at: _c, ...rest } = req.body;
      const { data, error } = await supabase
        .from('ordonnances')
        .insert({ ...rest, consultation_id: consultId, patient_id: consult.patient_id, medecin_id: medecinId })
        .select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // POST /api/medecin?action=document
    if (req.method === 'POST' && action === 'document') {
      // 2026-12 — whitelist + le patient doit être lié au médecin
      const safe = pick(req.body, ['patient_id','nom','type_document','type','valeur','dose',
        'posologie','note','contenu_base64','mime_type','taille_octets','resultat_ia','extraction_json']);
      if (!safe.patient_id) return res.status(400).json({ error: 'patient_id requis' });
      if (!await checkPatientLink(safe.patient_id))
        return res.status(403).json({ error: 'Patient non associé à ce médecin' });
      const { data, error } = await supabase
        .from('dossier_medical')
        .insert({ ...safe, confirme_par: medecinId, confirme_at: new Date().toISOString(),
                  source: 'medecin', visible_medecin: true, statut: 'actif' })
        .select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // POST /api/medecin?action=examen
    if (req.method === 'POST' && action === 'examen') {
      const consultId = req.body.consultation_id;
      if (!consultId) return res.status(400).json({ error: 'consultation_id requis' });
      const consult = await checkConsultationOwnership(consultId);
      if (!consult) return res.status(403).json({ error: 'Consultation non autorisée' });
      // 2026-12 — whitelist ; patient_id toujours celui de la consultation possédée
      const body = {
        ...pick(req.body, ['type_examen','nom','obligatoire','statut','note',
          'prescrit_par_medecin','date_prescription']),
        consultation_id: consultId,
        medecin_id: medecinId,
        patient_id: consult.patient_id
      };
      const { data, error } = await supabase
        .from('examens').insert(body).select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // POST /api/medecin?action=disponibilite
    if (req.method === 'POST' && action === 'disponibilite') {
      // 2026-12 — whitelist ; medecin_id forcé depuis le JWT, établissement vérifié
      const body = pick(req.body, ['etablissement_id','date_specifique','jour_semaine',
        'heure_debut','duree_minutes','statut','type_rdv']);
      body.medecin_id = medecinId;
      if (body.etablissement_id && !(await mesEtablissementIds(medecinId)).includes(body.etablissement_id))
        return res.status(403).json({ error: 'Établissement non autorisé' });
      const { data, error } = await supabase
        .from('disponibilites').insert(body).select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // ── DELETE ───────────────────────────────────────────────────────────────

    // DELETE /api/medecin?action=examen&id=xxx
    if (req.method === 'DELETE' && action === 'examen') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data: ex } = await supabase.from('examens').select('consultation_id')
        .eq('id', id).single();
      if (!ex) return res.status(404).json({ error: 'Examen introuvable' });
      if (!await checkConsultationOwnership(ex.consultation_id))
        return res.status(403).json({ error: 'Non autorisé' });
      const { error } = await supabase.from('examens').delete().eq('id', id);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }


    // GET /api/medecin?action=signed_url&path=xxx
    if (req.method === 'GET' && action === 'signed_url') {
      const filePath = req.query.path;
      if (!filePath) return res.status(400).json({ error: 'path requis' });
      const SUPA_SRK = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const SUPA_URL = process.env.SUPABASE_URL;
      try {
        const signRes = await fetch(
          `${SUPA_URL}/storage/v1/object/sign/resultats-labo/${filePath}`,
          {
            method: 'POST',
            headers: {
              'apikey': SUPA_SRK,
              'Authorization': `Bearer ${SUPA_SRK}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ expiresIn: 3600 })
          }
        );
        const signData = await signRes.json();
        if (!signRes.ok) return res.status(500).json({ error: signData.message || 'Erreur signature' });
        return res.status(200).json({ url: `${SUPA_URL}/storage/v1${signData.signedURL}` });
      } catch (e) {
        return res.status(500).json({ error: e.message });
      }
    }

    return res.status(404).json({ error: 'Action non reconnue: ' + action });

  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
