// api/patient.js
// Endpoints patient — protégés JWT
// VERSION : V2.17
// V2.17 — 2026-08 : CONSENTEMENT (Sprint 1). Ajout de 'ia_consent_version' à la whitelist du
//   PATCH profil (traçabilité : quelle version du texte de consentement le patient a acceptée ;
//   le front index_patient.html V4.90 envoie CONSENT_VERSION avec ia_consent + ia_consent_date).
//   NB : l'en-tête indiquait "V2.13" alors que le CORPS contenait déjà les correctifs V2.16
//   (whitelist durcie, date_naissance, ciblage for=) — en-tête corrigé pour lever ce décalage.
// VERSION précédente (corps) : V2.16
// FIX     : PATCH action=ordonnance — accepte désormais &consultation_id= en plus de &id=.
//   Le front envoyait AO_SESSION_ID (un consultation_id) sous le paramètre id, qui ne
//   correspond à aucune PK ordonnances → 403/400 systématique, silencieux (ao_soumis
//   jamais marqué). Confirmé par audit + test réel le 2026-06-17.
// DATE    : 2026-06-17
// FIX SECURITE : action=signed_url et action=analyser_resultats — &for=PAT-XX vérifié via
//   estMembreFamille(), même correctif que V2.11 (dossier/appels_offres/examens/ordonnances).
// FIX SECURITE : action=dossier/appels_offres/examens/ordonnances — &for=PAT-XX vérifié via
//   estMembreFamille() (compte_parent_id ou email partagé), même pattern que action=consultations.
//   _lib/supabase.js = service_role (RLS inopérant) → for= était une faille IDOR (CWE-639 / OWASP API1)
//   permettant à tout patient connecté de lire les données de n'importe quel patient_id via &for=.
// FIX     : GET action=profil — honore &for=PAT-XX (membre famille, vérif compte_parent_id) — corrige
//           rafraichirProfilSupabase() qui écrasait le profil du membre famille avec celui du compte principal
// FIX     : GET action=ao&id= — autorise membres famille (compte_parent_id), comme PATCH action=ao — corrige
//           choisirOffre() qui ne pouvait pas récupérer consultation_id pour annuler les autres AO (profil famille)
// DATE    : 2026-06-15
//   V2.10 (2026-06-15) : cf. FIX ci-dessus (bugs profils famille — sélection pharmacie + contexte clinique IA)
// FIX     : PATCH ao/ordonnance/consultation — autoriser membres famille (compte_parent_id)
// FIX     : POST ao — conserver patient_id du profil sélectionné (famille)
// ADD     : GET pharmacies → table 'pharmacies' (is_test) — avant go-live basculer vers etablissements
// NOTE    : appels_offres — colonnes stock_theorique, rayon_km, patient_lat/lng ajoutées en base
// VERSION : V2.16 (2026-07-10)
// FIX     : PATCH action=profil écrivait TOUJOURS sur le compte principal (eq id JWT),
//           ignorant le profil famille édité → modifier un membre (ex. Akouvi) écrasait
//           l'identité du compte principal (Gildas). Ajout du ciblage ?for= sécurisé
//           (estMembreFamille) — même correctif que les routes de lecture. Whitelist
//           durcie (retrait email/parrain_id/credit_reduction/statut_compte/etc.) et
//           colonne fantôme 'naiss' retirée. Nécessite front V4.87 (envoi du for=).
// VERSION : V2.15 (2026-07-09)
// FIX     : GET action=rdv ne supportait pas ?for= (profils famille) — SEULE route
//           lecture RDV oubliée du correctif estMembreFamille V2.11/V2.12. Un RDV
//           créé pour un membre famille (ex. Akouvi) était invisible côté patient
//           et bloquait aussi le rappel T-10. Aligné sur les routes soeurs.
// VERSION : V2.14 (2026-07-06)
// FIX     : inscription du COMPTE PRINCIPAL impossible — action=inscription était
//           protégée par JWT et conçue pour les membres famille uniquement (elle lit
//           patientUuid du token) ; un nouvel utilisateur sans session recevait
//           401 "Token manquant" → éjecté vers le login par le front.
//           → Nouvelle branche PUBLIQUE (sans Bearer) dans la section routes
//             publiques existante : whitelist stricte, anti-doublon serveur (409),
//             parrain vérifié serveur (credit_reduction DÉRIVÉ, jamais du client),
//             compte_parent_id interdit, rate limiting IP (table auth_attempts).
//           → La branche authentifiée (membre famille) est conservée + whitelistée
//             (l'insert(body) brut permettait d'injecter code_acces, credit_reduction,
//             statut_compte, ou de rattacher un profil à la famille d'autrui via
//             compte_parent_id arbitraire — désormais forcé au compte connecté).
// FIX     : consultations/examens/ordonnances/dossier — support ?for=PAT-XX pour membres famille
// FIX     : profils_famille — inclut membres liés par compte_parent_id (email null)
// DATE    : 2026-06-12
//   V2.9 (2026-06-12) : profils_famille exclut le principal + analyser_resultats
// CHANGELOG :
//   V1.0 (2026-04-20) : Routes initiales (profil, profils_famille, consultations,
//                        examens, ordonnances, dossier, appels_offres, PATCH profil,
//                        POST document)
//   V2.0 (2026-05-12) : Routes initiales V2
//   V2.1 (2026-05-17) : Fix patient_id vs UUID — JWT contient maintenant patient_id (PAT-...)
//                          patientUuid = req.user.id (UUID Supabase, pour table patients)
//                          patientId   = req.user.patient_id (PAT-..., pour consultations/examens/ordonnances) : Phase 2 — Migration JWT frontend complète
//     + GET  medecins          : liste médecins actifs (public, pas de RBAC)
//     + GET  etablissements    : liste établissements par type
//     + GET  stock             : stock pharmacies pour sélection AO
//     + GET  ordonnance        : ordonnance unique par consultation_id
//     + GET  examen            : examen unique par id
//     + GET  ao                : AO complets patient (tous filtres)
//     + GET  rdv               : rendez-vous patient
//     + GET  parrainage        : données parrainage patient
//     + GET  consultation_ao   : AO d'une consultation (alias étendu)
//     + PATCH ao               : PATCH appel_offre (choisir pharmacie, code retrait)
//     + PATCH ordonnance       : PATCH ordonnance (ao_soumis)
//     + PATCH examen           : PATCH examen (statut, resultat)
//     + PATCH parrainage       : PATCH parrainage (credit, code)
//     + PATCH consultation     : PATCH consultation patient (avis, note)
//     + POST  remboursement    : créer demande remboursement
//     + POST  ao               : créer appel d'offre
//     + POST  rdv              : créer demande RDV
//     + POST  inscription      : créer nouveau compte patient
//     + PATCH rdv              : PATCH rendez-vous (confirmer, annuler)
//     + GET  disponibilites    : créneaux disponibles d'un établissement
//     + PATCH profil           : ajout nb_remboursements, alerte_abus, credit_reduction,
//                                ao_soumis, code_parrainage, parrain_id, statut_compte

const supabase = require('./_lib/supabase');
const authMiddleware = require('./_middleware/auth');
const { rbacPatient } = require('./_middleware/rbac');

// estMembreFamille : voir api/_lib/famille.js (partagé avec api/save.js)
const { estMembreFamille } = require('./_lib/famille');
const { genererPatientId } = require('./_lib/patientId');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action } = req.query;

  // ── Routes publiques (sans JWT) ─────────────────────────────────────────────
  // GET medecins : liste médecins actifs pour le patient qui choisit
  if (req.method === 'GET' && action === 'medecins') {
    const { data, error } = await supabase
      .from('medecins')
      .select('id,prenom,nom,specialite,sous_specialite,ville,quartier,latitude,longitude,tarif_consultation,devise,langues_parlees,jours_consultation,consultation_distance,urgences,annees_experience,nom_complet,signature_base64')
      .eq('statut', 'Actif')
      .limit(50);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }


    // GET pharmacies : table 'pharmacies' (is_test) — go-live: basculer vers etablissements
    if (req.method === 'GET' && action === 'pharmacies') {
      const { data, error } = await supabase
        .from('pharmacies')
        .select('id,nom,telephone,latitude,longitude,ville,quartier,paiement_mobile,is_test')
        .order('nom', { ascending: true })
        .limit(50);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

  // GET etablissements : liste établissements (cliniques, labos, pharmacies)
  if (req.method === 'GET' && action === 'etablissements') {
    const type = req.query.type;
    let query = supabase.from('etablissements').select('*').eq('actif', true).limit(500);
    if (type) query = query.eq('type', type);
    const { data, error } = await query;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  // GET stock : stock pharmacies pour sélection AO
  if (req.method === 'GET' && action === 'stock') {
    const { data, error } = await supabase
      .from('stock_pharmacie')
      .select('pharmacie_id,pharmacie_nom,medicament,quantite_recue,quantite_reservee')
      .limit(500);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  // ── Authentification JWT obligatoire pour toutes les routes suivantes ────────
  // ── POST inscription SANS token : création du COMPTE PRINCIPAL (V2.14) ────
  // Si un Bearer est présent, on n'entre PAS ici : le middleware puis la route
  // authentifiée (membre famille) plus bas s'appliquent, inchangés.
  const aBearer = String(req.headers['authorization'] || '').startsWith('Bearer ');
  if (req.method === 'POST' && action === 'inscription' && !aBearer) {
    const b = req.body || {};
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || null;

    // Rate limiting (pattern auth.js V2.0, table auth_attempts) — fail-open
    try {
      const depuis = new Date(Date.now() - 15 * 60 * 1000).toISOString();
      const { count } = await supabase.from('auth_attempts')
        .select('id', { count: 'exact', head: true })
        .eq('identifiant', 'ins:' + (ip || 'sans-ip')).gte('created_at', depuis);
      if ((count || 0) >= 5)
        return res.status(429).json({ error: 'Trop de créations de compte — réessayez dans 15 minutes' });
      await supabase.from('auth_attempts').insert({ identifiant: 'ins:' + (ip || 'sans-ip'), ip });
    } catch (e) {}

    // patient_id N'EST PLUS accepté du client (2026-12) : généré serveur, non devinable.
    if (!b.email || !b.code_acces || !b.prenom || !b.nom)
      return res.status(400).json({ error: 'email, code_acces, prenom et nom requis' });
    if (b.compte_parent_id)
      return res.status(400).json({ error: "compte_parent_id interdit à l'inscription" });

    const email = String(b.email).toLowerCase().trim();

    // Anti-doublon SERVEUR : un seul compte principal par email.
    // (Le check front est fail-open ; l'index unique partiel viendra au lot P1 —
    //  course résiduelle entre deux requêtes simultanées acceptée d'ici là.)
    const { data: dejaLa, error: eDup } = await supabase.from('patients')
      .select('id').eq('email', email).is('compte_parent_id', null).limit(1);
    if (eDup) return res.status(500).json({ error: eDup.message });
    if (dejaLa && dejaLa.length)
      return res.status(409).json({ error: 'Un compte existe déjà avec cet email' });

    // Parrain vérifié serveur ; credit dérivé (jamais pris du body)
    let parrainId = null;
    if (b.parrain_id) {
      const { data: par } = await supabase.from('patients').select('id').eq('id', b.parrain_id).limit(1);
      if (par && par.length) parrainId = par[0].id;
    }

    // Whitelist stricte — jamais insert(body) brut sur une route publique
    const safe = {
      prenom: b.prenom, nom: b.nom,
      date_naissance: b.date_naissance || null,
      sexe: b.sexe || null,
      poids: b.poids || null,
      telephone: b.telephone || null,
      email,
      ville: b.ville || 'Abidjan',
      groupe_sanguin: b.groupe_sanguin || null,
      langue_preferee: b.langue_preferee || null,
      patient_id: genererPatientId(b.prenom, b.nom, b.date_naissance),
      code_acces: String(b.code_acces),
      lien_familial: 'moi',
      parrain_id: parrainId,
      credit_reduction: parrainId ? 10 : 0
    };
    const { data, error } = await supabase.from('patients').insert(safe).select('id, patient_id').single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(201).json(data);
  }

  await new Promise((resolve, reject) => {
    authMiddleware(req, res, (err) => err ? reject(err) : resolve());
  }).catch(() => null);
  if (res.writableEnded) return;

  await new Promise((resolve, reject) => {
    rbacPatient(req, res, (err) => err ? reject(err) : resolve());
  }).catch(() => null);
  if (res.writableEnded) return;

  const patientUuid = req.user.id;          // UUID Supabase (table patients.id)
  const patientId = req.user.patient_id || req.user.id;  // PAT-XX-... (consultations, examens, ordonnances)

  try {

    // ── GET ──────────────────────────────────────────────────────────────────

    // GET /api/patient?action=profil[&for=PAT-XX] (membre famille)
    if (req.method === 'GET' && action === 'profil') {
      const forId = req.query.for;
      if (forId && forId !== patientId) {
        // Profil d'un membre famille — vérifier le lien compte_parent_id
        const { data: fam, error: famErr } = await supabase
          .from('patients').select('*')
          .eq('patient_id', forId).eq('compte_parent_id', patientUuid).limit(1);
        if (famErr) return res.status(500).json({ error: famErr.message });
        if (!fam || !fam.length) return res.status(403).json({ error: 'Non autorisé' });
        return res.status(200).json(fam[0]);
      }
      const { data, error } = await supabase
        .from('patients').select('*').eq('id', patientUuid).single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=profils_famille
    if (req.method === 'GET' && action === 'profils_famille') {
      // Utiliser SERVICE_ROLE_KEY pour bypasser RLS — lecture cross-patient nécessaire
      const SUPA_URL = process.env.SUPABASE_URL;
      const SUPA_SRK = process.env.SUPABASE_SERVICE_ROLE_KEY;

      // 1. Récupérer le profil principal pour avoir son UUID exact
      const profilRes = await fetch(
        `${SUPA_URL}/rest/v1/patients?id=eq.${patientUuid}&select=id,email&limit=1`,
        { headers: { 'apikey': SUPA_SRK, 'Authorization': `Bearer ${SUPA_SRK}` } }
      );
      const profilRows = await profilRes.json();
      const profil = Array.isArray(profilRows) ? profilRows[0] : null;
      const parentUuid = profil ? profil.id : patientUuid;

      // 2. Chercher les membres famille par compte_parent_id (UUID exact)
      const familleRes = await fetch(
        `${SUPA_URL}/rest/v1/patients?compte_parent_id=eq.${parentUuid}&select=*`,
        { headers: { 'apikey': SUPA_SRK, 'Authorization': `Bearer ${SUPA_SRK}` } }
      );
      let membres = await familleRes.json();
      if (!Array.isArray(membres)) membres = [];

      // 3. Si pas de membres par compte_parent_id, chercher par email (fallback)
      if (membres.length === 0 && profil && profil.email) {
        const emailRes = await fetch(
          `${SUPA_URL}/rest/v1/patients?email=eq.${encodeURIComponent(profil.email)}&select=*`,
          { headers: { 'apikey': SUPA_SRK, 'Authorization': `Bearer ${SUPA_SRK}` } }
        );
        const byEmail = await emailRes.json();
        if (Array.isArray(byEmail)) {
          membres = byEmail.filter(p => p.id !== parentUuid);
        }
      }

      // Exclure le profil principal (sécurité supplémentaire)
      membres = membres.filter(p => p.id !== parentUuid);

      console.log('profils_famille — parentUuid:', parentUuid, '| membres:', membres.length);
      return res.status(200).json(membres);
    }

    // GET /api/patient?action=consultations[&for=PAT-XX-...]
    // for= permet de charger les consultations d'un membre de la famille
    if (req.method === 'GET' && action === 'consultations') {
      const limit = parseInt(req.query.limit) || 50;
      let targetId = patientId; // par défaut : le profil du JWT

      // Si for= est fourni, vérifier que ce patient est dans la famille
      if (req.query.for && req.query.for !== patientId) {
        const forId = req.query.for;
        // Vérifier : même email OU compte_parent_id = patientUuid
        const { data: famCheck } = await supabase
          .from('patients')
          .select('id, patient_id, compte_parent_id, email')
          .eq('patient_id', forId)
          .limit(1);
        const member = famCheck && famCheck[0];
        if (!member) return res.status(403).json({ error: 'Patient non trouvé' });

        // Autoriser si : lié par compte_parent_id OU même email
        const { data: self } = await supabase
          .from('patients').select('email').eq('id', patientUuid).single();
        const isFamille = member.compte_parent_id === patientUuid ||
                          (self && member.email && member.email === self.email);
        if (!isFamille) return res.status(403).json({ error: 'Accès non autorisé' });
        targetId = forId;
      }

      const { data, error } = await supabase
        .from('consultations')
        .select('*')
        .eq('patient_id', targetId)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=consultation&id=xxx
    if (req.method === 'GET' && action === 'consultation') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data, error } = await supabase
        .from('consultations').select('*')
        .eq('id', id).eq('patient_id', patientId).single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=examens[&consultation_id=xxx][&statut=xxx][&for=PAT-XX]
    if (req.method === 'GET' && action === 'examens') {
      if (req.query.for && req.query.for !== patientId && !(await estMembreFamille(req.query.for, patientUuid))) {
        return res.status(403).json({ error: 'Accès non autorisé' });
      }
      const examTarget = req.query.for || patientId;
      let query = supabase.from('examens').select('*').eq('patient_id', examTarget);
      if (req.query.consultation_id) query = query.eq('consultation_id', req.query.consultation_id);
      if (req.query.statut) query = query.eq('statut', req.query.statut);
      if (req.query.obligatoire) query = query.eq('obligatoire', req.query.obligatoire === 'true');
      const { data, error } = await query.order('created_at', { ascending: false }).limit(50);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=examen&id=xxx
    if (req.method === 'GET' && action === 'examen') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data, error } = await supabase
        .from('examens').select('*')
        .eq('id', id).eq('patient_id', patientId).single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=ordonnances[&for=PAT-XX]
    if (req.method === 'GET' && action === 'ordonnances') {
      if (req.query.for && req.query.for !== patientId && !(await estMembreFamille(req.query.for, patientUuid))) {
        return res.status(403).json({ error: 'Accès non autorisé' });
      }
      const ordTarget = req.query.for || patientId;
      let query = supabase.from('ordonnances').select('*').eq('patient_id', ordTarget);
      if (req.query.statut) query = query.eq('statut', req.query.statut);
      if (req.query.consultation_id) query = query.eq('consultation_id', req.query.consultation_id);
      const { data, error } = await query.order('created_at', { ascending: false }).limit(20);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=ordonnance&consultation_id=xxx
    if (req.method === 'GET' && action === 'ordonnance') {
      const consultId = req.query.consultation_id;
      if (!consultId) return res.status(400).json({ error: 'consultation_id requis' });
      const { data, error } = await supabase
        .from('ordonnances').select('*')
        .eq('consultation_id', consultId)
        .limit(1);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=dossier[&for=PAT-XX]
    if (req.method === 'GET' && action === 'dossier') {
      if (req.query.for && req.query.for !== patientId && !(await estMembreFamille(req.query.for, patientUuid))) {
        return res.status(403).json({ error: 'Accès non autorisé' });
      }
      const { data, error } = await supabase
        .from('dossier_medical')
        .select('id,patient_id,nom,type_document,mime_type,taille_octets,source,statut,valeur,note,created_at,visible_medecin,resultat_ia,extraction_json')
        .eq('patient_id', req.query.for || patientId)
        .eq('statut', 'actif')
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=appels_offres[&consultation_id=xxx][&for=PAT-XX]
    if (req.method === 'GET' && action === 'appels_offres') {
      if (req.query.for && req.query.for !== patientId && !(await estMembreFamille(req.query.for, patientUuid))) {
        return res.status(403).json({ error: 'Accès non autorisé' });
      }
      const aoTarget = req.query.for || patientId;
      let query = supabase.from('appels_offres').select('*').eq('patient_id', aoTarget);
      if (req.query.consultation_id) query = query.eq('consultation_id', req.query.consultation_id);
      if (req.query.statut) query = query.eq('statut', req.query.statut);
      const { data, error } = await query.order('created_at', { ascending: false }).limit(20);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=ao&id=xxx  (AO unique par id — patient lui-même OU membre famille)
    if (req.method === 'GET' && action === 'ao') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data, error } = await supabase
        .from('appels_offres').select('*')
        .eq('id', id).single();
      if (error) return res.status(500).json({ error: error.message });
      // Vérifier appartenance — AO du patient lui-même OU d'un membre lié par compte_parent_id
      if (data.patient_id !== patientId) {
        const { data: famCheck } = await supabase.from('patients')
          .select('id').eq('patient_id', data.patient_id)
          .eq('compte_parent_id', patientUuid).limit(1);
        if (!famCheck || !famCheck.length) return res.status(403).json({ error: 'Non autorisé' });
      }
      return res.status(200).json(data);
    }

    // GET /api/patient?action=rdv  (V2.15 : support for= profils famille — était
    // la SEULE route lecture RDV sans ce correctif ; RDV d'un membre famille
    // invisible côté patient tant qu'on filtrait sur le seul patient_id du JWT)
    if (req.method === 'GET' && action === 'rdv') {
      if (req.query.for && req.query.for !== patientId && !(await estMembreFamille(req.query.for, patientUuid)))
        return res.status(403).json({ error: 'Non autorisé' });
      const rdvTarget = req.query.for || patientId;
      let query = supabase.from('rendez_vous').select('*').eq('patient_id', rdvTarget);
      if (req.query.statut) query = query.eq('statut', req.query.statut);
      if (req.query.etablissement_id) query = query.eq('etablissement_id', req.query.etablissement_id);
      const { data, error } = await query.order('created_at', { ascending: false }).limit(20);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=disponibilites&etablissement_id=xxx
    if (req.method === 'GET' && action === 'disponibilites') {
      const etabId = req.query.etablissement_id;
      if (!etabId) return res.status(400).json({ error: 'etablissement_id requis' });
      const aujourd = new Date().toISOString().slice(0, 10);
      const { data, error } = await supabase
        .from('disponibilites')
        .select('*')
        .eq('etablissement_id', etabId)
        .gte('date_specifique', aujourd)
        .order('date_specifique', { ascending: true })
        .order('heure_debut', { ascending: true })
        .limit(100);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // GET /api/patient?action=parrainage
    if (req.method === 'GET' && action === 'parrainage') {
      const { data, error } = await supabase
        .from('patients')
        .select('code_parrainage,credit_reduction,nb_remboursements')
        .eq('id', patientUuid).single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json(data);
    }

    // ── PATCH ────────────────────────────────────────────────────────────────

    // PATCH /api/patient?action=profil
    if (req.method === 'PATCH' && action === 'profil') {
      const updates = req.body;
      // V2.16 — whitelist DURCIE : retrait des champs sensibles (email, parrain_id,
      // credit_reduction, statut_compte, alerte_abus, nb_remboursements,
      // code_parrainage) qu'un patient ne doit pas pouvoir modifier via l'édition de
      // son profil (privilèges/identité/facturation). + colonne fantôme 'naiss' retirée
      // (vraie colonne : date_naissance, déjà envoyée par le front).
      const allowed = [
        'prenom','nom','date_naissance','sexe','poids','taille','groupe_sanguin',
        'langue_preferee','telephone','ville','antecedents','allergies',
        'ia_consent','ia_consent_date','ia_consent_version','ao_soumis'
      ];
      const safe = {};
      allowed.forEach(k => { if (updates[k] !== undefined) safe[k] = updates[k]; });

      // V2.16 — CIBLAGE PAR for= (profils famille). SANS for= : compte principal (JWT).
      // AVEC for= différent : vérifier estMembreFamille AVANT toute écriture, sinon le
      // PATCH écrivait TOUJOURS sur le compte principal (bug d'écrasement d'identité).
      const forId = req.query.for;
      if (forId && forId !== patientId) {
        if (!(await estMembreFamille(forId, patientUuid)))
          return res.status(403).json({ error: 'Non autorisé' });
        const { error } = await supabase.from('patients').update(safe).eq('patient_id', forId);
        if (error) return res.status(500).json({ error: error.message });
        return res.status(200).json({ ok: true });
      }

      const { error } = await supabase.from('patients').update(safe).eq('id', patientUuid);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/patient?action=examen&id=xxx
    if (req.method === 'PATCH' && action === 'examen') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      // Vérifier appartenance
      const { data: check } = await supabase.from('examens').select('id')
        .eq('id', id).eq('patient_id', patientId).limit(1);
      if (!check || !check.length) return res.status(403).json({ error: 'Non autorisé' });
      const allowed = ['statut','resultat','extraction_json','resultat_ia','note'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      const { error } = await supabase.from('examens').update(safe).eq('id', id);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/patient?action=ordonnance&id=xxx  (ou &consultation_id=xxx)
    if (req.method === 'PATCH' && action === 'ordonnance') {
      const id = req.query.id;
      const consultationId = req.query.consultation_id;
      if (!id && !consultationId) return res.status(400).json({ error: 'id ou consultation_id requis' });
      // FIX 2026-06-17 : le front envoie AO_SESSION_ID (un consultation_id, pas
      // l'id PK de l'ordonnance) sous le paramètre id — confirmé par audit, ce
      // PATCH échouait systématiquement en 403 (aucune ligne trouvée par id).
      // On filtre par consultation_id si fourni, sinon on garde le filtre par id
      // pour compatibilité avec un éventuel appelant qui utiliserait le vrai id.
      const filterCol = consultationId ? 'consultation_id' : 'id';
      const filterVal = consultationId || id;
      const { data: check } = await supabase.from('ordonnances').select('id,patient_id')
        .eq(filterCol, filterVal).limit(1);
      if (!check || !check.length) return res.status(403).json({ error: 'Non autorisé' });
      const ordPatientId = check[0].patient_id;
      if (ordPatientId !== patientId) {
        const { data: famCheck } = await supabase.from('patients')
          .select('id').eq('patient_id', ordPatientId)
          .eq('compte_parent_id', patientUuid).limit(1);
        if (!famCheck || !famCheck.length) return res.status(403).json({ error: 'Non autorisé' });
      }
      const allowed = ['ao_soumis','statut'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      const { error } = await supabase.from('ordonnances').update(safe).eq(filterCol, filterVal);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/patient?action=ao&id=xxx
    if (req.method === 'PATCH' && action === 'ao') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      // Vérifier appartenance — patient lui-même OU membre de la famille
      const { data: check } = await supabase.from('appels_offres').select('id,patient_id')
        .eq('id', id).limit(1);
      if (!check || !check.length) return res.status(403).json({ error: 'Non autorisé' });
      const aoPatientId = check[0].patient_id;
      // Autoriser si : AO du patient lui-même OU AO d'un membre lié par compte_parent_id
      if (aoPatientId !== patientId) {
        const { data: famCheck } = await supabase.from('patients')
          .select('id').eq('patient_id', aoPatientId)
          .eq('compte_parent_id', patientUuid).limit(1);
        if (!famCheck || !famCheck.length) return res.status(403).json({ error: 'Non autorisé' });
      }
      const allowed = ['statut','code_retrait','pharmacie_selectionnee','pharmacie_tel','date_retrait'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      // SERVICE_ROLE_KEY pour bypasser RLS — sinon update silencieux 0 lignes
      const { createClient } = require('@supabase/supabase-js');
      const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { error, data: updated } = await supabaseAdmin.from('appels_offres').update(safe).eq('id', id).select('id');
      if (error) return res.status(500).json({ error: error.message });
      console.log('PATCH ao:', id, '→', safe.statut, '| lignes:', updated?.length||0);
      return res.status(200).json({ ok: true, updated: updated?.length||0 });
    }

    // PATCH /api/patient?action=consultation&id=xxx (avis patient uniquement)
    if (req.method === 'PATCH' && action === 'consultation') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data: check } = await supabase.from('consultations').select('id,patient_id')
        .eq('id', id).limit(1);
      if (!check || !check.length) return res.status(403).json({ error: 'Non autorisé' });
      if (check[0].patient_id !== patientId) {
        const { data: famCheck } = await supabase.from('patients')
          .select('id').eq('patient_id', check[0].patient_id)
          .eq('compte_parent_id', patientUuid).limit(1);
        if (!famCheck || !famCheck.length) return res.status(403).json({ error: 'Non autorisé' });
      }
      // Patient peut seulement écrire ses avis et demander remboursement
      const allowed = ['note_medecin','note_afribot','commentaire_patient','rembourse'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      const { error } = await supabase.from('consultations').update(safe).eq('id', id);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /api/patient?action=rdv&id=xxx
    if (req.method === 'PATCH' && action === 'rdv') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id requis' });
      const { data: check } = await supabase.from('rendez_vous').select('id')
        .eq('id', id).eq('patient_id', patientId).limit(1);
      if (!check || !check.length) return res.status(403).json({ error: 'Non autorisé' });
      const allowed = ['statut','date_confirmee','creneau_choisi'];
      const safe = {};
      allowed.forEach(k => { if (req.body[k] !== undefined) safe[k] = req.body[k]; });
      const { error } = await supabase.from('rendez_vous').update(safe).eq('id', id);
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // ── POST ─────────────────────────────────────────────────────────────────

    // POST /api/patient?action=document
    if (req.method === 'POST' && action === 'document') {
      const { nom, type_document, mime_type, contenu_base64, taille_octets, note, source } = req.body;
      const { data, error } = await supabase
        .from('dossier_medical')
        .insert({
          patient_id: patientId,
          nom, type_document, mime_type, contenu_base64,
          taille_octets, note,
          source: source || 'patient',
          statut: 'actif',
          visible_medecin: true
        })
        .select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // POST /api/patient?action=ao
    if (req.method === 'POST' && action === 'ao') {
      // Garder le patient_id du body si c'est un membre de la famille
      // (le front envoie PROFILS[SEL].patientId qui peut être différent du JWT)
      const b = req.body || {};
      const bodyPatientId = b.patient_id || patientId;
      // 2026-12 — le patient_id doit être le sien ou celui d'un membre de sa famille
      if (bodyPatientId !== patientId && !(await estMembreFamille(bodyPatientId, patientUuid)))
        return res.status(403).json({ error: 'patient_id non autorisé' });
      // 2026-12 — whitelist : l'insert({...req.body}) brut permettait de fixer statut,
      // livraison_at, total_fcfa, pharmacie_nom (XSS stockée dans l'admin facturation)...
      // Nom et numéro de la pharmacie sont relus en base depuis pharmacie_id.
      if (!b.pharmacie_id) return res.status(400).json({ error: 'pharmacie_id requis' });
      let pharma = null;
      {
        const { data: et } = await supabase.from('etablissements')
          .select('id, nom, whatsapp, telephone').eq('id', b.pharmacie_id).eq('type', 'pharmacie').limit(1);
        if (et && et.length) pharma = { nom: et[0].nom, tel: et[0].whatsapp || et[0].telephone || null };
        else {
          const { data: ph } = await supabase.from('pharmacies')
            .select('id, nom, telephone').eq('id', b.pharmacie_id).limit(1);
          if (ph && ph.length) pharma = { nom: ph[0].nom, tel: ph[0].telephone || null };
        }
      }
      if (!pharma) return res.status(400).json({ error: 'Pharmacie inconnue' });
      const body = {
        ao_id: b.ao_id,
        consultation_id: b.consultation_id,
        patient_id: bodyPatientId,
        pharmacie_id: b.pharmacie_id,
        pharmacie_nom: pharma.nom,
        pharmacie_tel: pharma.tel,
        medicaments: b.medicaments,
        stock_theorique: b.stock_theorique,
        rayon_km: b.rayon_km,
        patient_lat: b.patient_lat,
        patient_lng: b.patient_lng,
        date_envoi: b.date_envoi || new Date().toISOString(),
        statut: 'en_attente'
      };
      Object.keys(body).forEach(k => { if (body[k] === undefined) delete body[k]; });
      const { data, error } = await supabase
        .from('appels_offres').insert(body).select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // POST /api/patient?action=remboursement
    if (req.method === 'POST' && action === 'remboursement') {
      // 2026-12 — whitelist ; statut forcé
      const b = req.body || {};
      const body = {
        consultation_ref: b.consultation_ref,
        type_signalement: b.type_signalement,
        raison: b.raison,
        patient_id: patientId,
        statut: 'en_attente'
      };
      Object.keys(body).forEach(k => { if (body[k] === undefined) delete body[k]; });
      const { data, error } = await supabase
        .from('remboursements').insert(body).select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // POST /api/patient?action=rdv
    if (req.method === 'POST' && action === 'rdv') {
      // 2026-12 — whitelist (plus de medecin_id / date_confirmee / note_praticien du body)
      const b = req.body || {};
      const body = {
        patient_nom: b.patient_nom,
        etablissement_id: b.etablissement_id,
        etablissement_nom: b.etablissement_nom,
        type_rdv: b.type_rdv,
        motif: b.motif,
        disponibilite_id: b.disponibilite_id,
        patient_id: patientId,
        statut: 'demande',
        creneaux_proposes: []
      };
      Object.keys(body).forEach(k => { if (body[k] === undefined) delete body[k]; });
      const { data, error } = await supabase
        .from('rendez_vous').insert(body).select('id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }

    // POST /api/patient?action=inscription (créer compte famille)
    if (req.method === 'POST' && action === 'inscription') {
      // Vérifier que l'email correspond au patient connecté (même famille)
      const { data: self } = await supabase.from('patients').select('email').eq('id', patientUuid).single();
      const b = req.body || {};
      if (b.email && b.email !== self.email) {
        return res.status(403).json({ error: 'Email doit correspondre au compte principal' });
      }
      // V2.14 — whitelist + compte_parent_id FORCÉ au compte connecté (l'insert(body)
      // brut permettait code_acces/credit/statut arbitraires et le rattachement à
      // la famille d'autrui). Comportement du flux front inchangé.
      const safe = {
        prenom: b.prenom || '', nom: b.nom || '',
        patient_id: genererPatientId(b.prenom, b.nom, b.date_naissance), // jamais du body
        compte_parent_id: patientUuid,
        lien_familial: b.lien_familial || 'autre',
        date_naissance: b.date_naissance || null,
        telephone: b.telephone || null,
        ville: b.ville || null,
        poids: b.poids || null,
        sexe: b.sexe || null,
        email: self.email
      };
      const { data, error } = await supabase.from('patients').insert(safe).select('id, patient_id').single();
      if (error) return res.status(500).json({ error: error.message });
      return res.status(201).json(data);
    }


    // POST /api/patient?action=analyser_resultats
    // Analyse IA feuille labo + upload Storage + PATCH toutes lignes exam
    if (req.method === 'POST' && action === 'analyser_resultats') {
      const { contenu_base64, mime_type, examens, consultation_id, sauvegarder } = req.body;
      if (!contenu_base64 || !mime_type || !examens || !examens.length) {
        return res.status(400).json({ error: 'contenu_base64, mime_type et examens requis' });
      }
      if (req.query.for && req.query.for !== patientId && !(await estMembreFamille(req.query.for, patientUuid))) {
        return res.status(403).json({ error: 'Accès non autorisé' });
      }

      const targetPatientId = req.query.for || patientId;
      const { data: consult } = await supabase.from('consultations').select('id')
        .eq('id', consultation_id).eq('patient_id', targetPatientId).single();
      if (!consult) return res.status(403).json({ error: 'Consultation non trouvée' });

      const ANTHROPIC_KEY = process.env.ANTHROPIC_KEY;
      if (!ANTHROPIC_KEY) return res.status(500).json({ error: 'ANTHROPIC_KEY manquant — ajouter dans Vercel env vars heydoc' });

      const SUPA_SRK = process.env.SUPABASE_SERVICE_ROLE_KEY;

      // Construire prompt
      const examensList = examens.map(e => `- ${e.type_examen} (${e.obligatoire ? 'OBL' : 'REC'})`).join('\n');
      const prompt = `Tu es un expert en analyses biologiques africaines (Côte d'Ivoire).
Analyse ce document de résultats de laboratoire et identifie les examens prescrits.

EXAMENS PRESCRITS :
${examensList}

Pour chaque examen prescrit, détermine :
1. S'il est présent dans le document (trouve: true/false)
2. La valeur exacte extraite du document (valeur)
3. L'interprétation clinique (interpretation) — OBLIGATOIREMENT l'une de ces 4 valeurs exactes :
   - "Normal"     → résultat dans les valeurs de référence attendues
   - "Anormal"    → résultat hors normes, test positif, présence d'agent pathogène, valeur basse ou élevée
   - "Critique"   → résultat sévèrement anormal nécessitant une prise en charge urgente
   - "En attente" → résultat incomplet, illisible ou non interprétable

Réponds UNIQUEMENT avec ce JSON valide, sans texte avant ou après :
{
  "matches": [
    {
      "type_examen": "nom exact de l'examen prescrit (recopié)",
      "trouve": true,
      "valeur": "valeur ou résultat extrait, ou null si absent",
      "interpretation": "Normal|Anormal|Critique|En attente"
    }
  ],
  "labo": "nom du laboratoire si visible, sinon null",
  "date_document": "date du document si visible, sinon null"
}

RÈGLES ABSOLUES :
- Ne jamais inventer un résultat absent du document
- Si document illisible pour un examen → trouve: false
- Matching sémantique : NFS = Numération Formule Sanguine = Hémogramme
- TDR Paludisme = Test rapide Plasmodium = Test antigénique paludisme
- GE = Goutte épaisse = Frottis sanguin paludisme
- "interpretation" doit être EXACTEMENT l'un des 4 mots ci-dessus, rien d'autre`;

      const messageContent = [];
      if (mime_type === 'application/pdf') {
        messageContent.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: contenu_base64 } });
      } else {
        messageContent.push({ type: 'image', source: { type: 'base64', media_type: mime_type, data: contenu_base64 } });
      }
      messageContent.push({ type: 'text', text: prompt });

      const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 1000, messages: [{ role: 'user', content: messageContent }] })
      });
      const claudeData = await claudeRes.json();
      const rawText = claudeData?.content?.[0]?.text || '';

      let matches = [], laboNom = null, dateDoc = null;
      try {
        const parsed = JSON.parse(rawText.replace(/```json|```/g, '').trim());
        matches = parsed.matches || [];
        laboNom = parsed.labo || null;
        dateDoc = parsed.date_document || null;
      } catch(ep) {
        console.error('Parse IA err:', ep.message, rawText.substring(0,200));
        return res.status(200).json({ matches: [], error: 'Extraction IA échouée', raw: rawText.substring(0,200) });
      }

      // Upload Supabase Storage
      let pdfUrl = null;
      if (sauvegarder && SUPA_SRK) {
        try {
          const ext = mime_type === 'application/pdf' ? 'pdf' : 'jpg';
          const storagePath = `${targetPatientId}/${consultation_id}/${Date.now()}.${ext}`;
          const buf = Buffer.from(contenu_base64, 'base64');
          const upRes = await fetch(
            `${process.env.SUPABASE_URL}/storage/v1/object/resultats-labo/${storagePath}`,
            { method: 'POST', headers: { 'apikey': SUPA_SRK, 'Authorization': `Bearer ${SUPA_SRK}`, 'Content-Type': mime_type, 'x-upsert': 'false' }, body: buf }
          );
          if (upRes.ok) {
            pdfUrl = `${process.env.SUPABASE_URL}/storage/v1/object/resultats-labo/${storagePath}`;
            console.log('Storage upload OK:', storagePath);
          } else { console.error('Storage err:', await upRes.text()); }
        } catch(eS) { console.error('Storage exception:', eS.message); }
      }

      const now = new Date().toISOString();

      // PATCH avec client admin (SERVICE_ROLE_KEY) pour bypasser RLS
      const { createClient } = require('@supabase/supabase-js');
      const supabaseAdmin = createClient(
        process.env.SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY
      );

      for (const match of matches) {
        const matched = match.trouve !== undefined ? match.trouve : (match['trouvé'] !== undefined ? match['trouvé'] : false);
        if (!matched) continue;
        const exam = examens.find(e =>
          e.type_examen.toLowerCase().includes(match.type_examen.toLowerCase().substring(0,5)) ||
          match.type_examen.toLowerCase().includes(e.type_examen.toLowerCase().substring(0,5))
        );
        if (exam?.id) {
          const patch = {
            statut: 'resultat_recu',
            resultat: match.valeur || '',
            interpretation: match.interpretation || 'En attente',
            date_resultat: now,
            extraction_json: { type_examen: match.type_examen, valeur: match.valeur, interpretation: match.interpretation, labo: laboNom, extrait_le: now }
          };
          if (pdfUrl) patch.resultat_pdf_url = pdfUrl;
          if (laboNom) patch.labo_nom = laboNom;
          const { error: pe } = await supabaseAdmin.from('examens').update(patch).eq('id', exam.id);
          if (pe) console.error('PATCH err:', exam.type_examen, pe.message);
          else console.log('PATCH OK:', exam.type_examen);
        }
      }
      if (pdfUrl) {
        const { error: pe2 } = await supabaseAdmin.from('examens')
          .update({ resultat_pdf_url: pdfUrl, labo_nom: laboNom || null })
          .eq('consultation_id', consultation_id);
        if (pe2) console.error('PDF URL err:', pe2.message);
        else console.log('PDF URL OK');
      }

      return res.status(200).json({
        matches, labo: laboNom, date_document: dateDoc,
        pdf_url: pdfUrl,
        nb_trouvés: matches.filter(m => m.trouve || m['trouvé']).length,
        nb_total: matches.length
      });
    }


    // GET /api/patient?action=signed_url&path=xxx
    // Génère une URL signée temporaire pour accéder à un fichier Storage
    if (req.method === 'GET' && action === 'signed_url') {
      const filePath = req.query.path;
      if (!filePath) return res.status(400).json({ error: 'path requis' });
      if (req.query.for && req.query.for !== patientId && !(await estMembreFamille(req.query.for, patientUuid))) {
        return res.status(403).json({ error: 'Accès non autorisé' });
      }

      // Vérifier que le fichier appartient au patient (path commence par patient_id)
      const targetPatientId2 = req.query.for || patientId;
      if (!filePath.startsWith(targetPatientId2 + '/')) {
        return res.status(403).json({ error: 'Accès refusé' });
      }

      const SUPA_SRK = process.env.SUPABASE_SERVICE_ROLE_KEY;
      try {
        const signRes = await fetch(
          `${process.env.SUPABASE_URL}/storage/v1/object/sign/resultats-labo/${filePath}`,
          {
            method: 'POST',
            headers: {
              'apikey': SUPA_SRK,
              'Authorization': `Bearer ${SUPA_SRK}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ expiresIn: 3600 }) // 1 heure
          }
        );
        const signData = await signRes.json();
        if (!signRes.ok) return res.status(500).json({ error: signData.message || 'Erreur signature' });
        const signedUrl = `${process.env.SUPABASE_URL}/storage/v1${signData.signedURL}`;
        return res.status(200).json({ url: signedUrl, expires_in: 3600 });
      } catch (eSign) {
        return res.status(500).json({ error: eSign.message });
      }
    }

    return res.status(404).json({ error: 'Action non reconnue: ' + action });

  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
