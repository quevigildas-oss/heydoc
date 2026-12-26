// tests/support/seed.js
// Données de départ des tests e2e (rechargées avant chaque test via POST /__test__/reset).
// Les dates sont calculées par rapport au mois courant pour que la facturation admin
// trouve les actes.

const now = new Date();
const mois = now.toISOString().slice(0, 7);          // YYYY-MM
const dansLeMois = mois + '-02T10:00:00.000Z';
const demain = new Date(now.getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10);

const XSS = '<img src=x onerror="window.__xss=1">';

const IDS = {
  patient: '11111111-1111-4111-8111-111111111111',
  autrePatient: '11111111-2222-4111-8111-111111111111',
  medecin: '22222222-1111-4222-8222-222222222222',
  autreMedecin: '22222222-2222-4222-8222-222222222222',
  medecinXss: '22222222-3333-4222-8222-222222222222',
  clinique: '33333333-1111-4333-8333-333333333333',
  pharmacie: '33333333-2222-4333-8333-333333333333',
  aoEnAttente: '44444444-1111-4444-8444-444444444444',
  aoAutrePatient: '44444444-2222-4444-8444-444444444444',
  aoLivre: '44444444-3333-4444-8444-444444444444',
  consultation: '55555555-1111-4555-8555-555555555555',
  consultationAutre: '55555555-2222-4555-8555-555555555555',
  rdvMoi: '66666666-1111-4666-8666-666666666666',
  rdvAutre: '66666666-2222-4666-8666-666666666666',
  docAutre: '77777777-1111-4777-8777-777777777777'
};

const COMPTES = {
  patient: { email: 'awa@test.ci', code: '2468', patient_id: 'PAT-AK-19900512-K7Q2ZX' },
  autrePatient: { email: 'bamba@test.ci', code: '1111', patient_id: 'PAT-BB-19850312-001' },
  medecin: { ordre: 'CI-2018-00456', code: '1357' },
  autreMedecin: { ordre: 'CI-2019-00999', code: '9753' },
  admin: { password: 'admin-e2e' }
};

const seed = {
  patients: [
    { id: IDS.patient, patient_id: COMPTES.patient.patient_id, prenom: 'Awa', nom: 'Konan', email: COMPTES.patient.email,
      code_acces: COMPTES.patient.code, date_naissance: '1990-05-12', sexe: 'F', telephone: '+2250500000099',
      ville: 'Abidjan', lien_familial: 'moi', compte_parent_id: null, ia_consent: true, is_test: false },
    { id: IDS.autrePatient, patient_id: COMPTES.autrePatient.patient_id, prenom: 'Bakary', nom: 'Bamba', email: COMPTES.autrePatient.email,
      code_acces: COMPTES.autrePatient.code, date_naissance: '1985-03-12', sexe: 'M', telephone: '+2250500000011',
      ville: 'Bouaké', lien_familial: 'moi', compte_parent_id: null, allergies: 'Pénicilline', antecedents: 'Diabète',
      ia_consent: true, is_test: false }
  ],
  medecins: [
    { id: IDS.medecin, prenom: 'Jean', nom: 'Kouassi', nom_complet: 'Dr. Jean Kouassi', email: 'jean@test.ci',
      numero_ordre: COMPTES.medecin.ordre, code_acces: COMPTES.medecin.code, statut: 'Actif', partenaire_dokita: true,
      specialite: 'Médecine générale', ville: 'Abidjan' },
    { id: IDS.autreMedecin, prenom: 'Marie', nom: 'Yao', nom_complet: 'Dr. Marie Yao', email: 'marie@test.ci',
      numero_ordre: COMPTES.autreMedecin.ordre, code_acces: COMPTES.autreMedecin.code, statut: 'Actif', partenaire_dokita: true,
      specialite: 'Pédiatrie', ville: 'Abidjan' },
    { id: IDS.medecinXss, prenom: 'X', nom: XSS, nom_complet: XSS, email: 'x@test.ci', numero_ordre: 'CI-XSS',
      code_acces: '0000', statut: 'Inactif', partenaire_dokita: false }
  ],
  etablissements: [
    { id: IDS.clinique, nom: 'Clinique des Deux Plateaux', type: 'clinique', ville: 'Abidjan', actif: true, accepte_rdv: true,
      medecin_id: IDS.medecin, whatsapp: '+2250700000010', telephone: '+2250700000010', email: 'clinique@test.ci',
      code_interne: 'NE-PAS-EXPOSER' },
    { id: IDS.pharmacie, nom: 'Pharmacie du Plateau', type: 'pharmacie', ville: 'Abidjan', actif: true, accepte_rdv: false,
      accepte_ao: true, whatsapp: '+2250700000001', telephone: '+2250700000001' }
  ],
  pharmacies: [],
  consultations: [
    { id: IDS.consultation, consultation_id: 'DOS-1', patient_id: COMPTES.patient.patient_id, medecin_id: IDS.medecin,
      statut: 'en_attente', symptomes: 'Fièvre', is_test: false },
    { id: IDS.consultationAutre, consultation_id: 'DOS-2', patient_id: COMPTES.autrePatient.patient_id, medecin_id: IDS.autreMedecin,
      statut: 'valide', symptomes: 'Toux', diagnostic_medecin: 'Bronchite', is_test: false }
  ],
  appels_offres: [
    { id: IDS.aoEnAttente, ao_id: 'ph1-abcd1234', consultation_id: IDS.consultation, patient_id: COMPTES.patient.patient_id,
      pharmacie_id: IDS.pharmacie, pharmacie_nom: 'Pharmacie du Plateau', pharmacie_tel: '+2250700000001', statut: 'en_attente',
      medicaments: [{ nom: 'Paracétamol ' + XSS, poso: '1 cp x 3/j', conditionnement: 'boîte de 8' }] },
    { id: IDS.aoAutrePatient, ao_id: 'ph1-zzzz9999', consultation_id: IDS.consultationAutre, patient_id: COMPTES.autrePatient.patient_id,
      pharmacie_id: IDS.pharmacie, pharmacie_nom: 'Pharmacie du Plateau', pharmacie_tel: '+2250700000001', statut: 'en_attente',
      medicaments: [{ nom: 'Amoxicilline' }] },
    { id: IDS.aoLivre, ao_id: 'ph1-livre001', patient_id: COMPTES.patient.patient_id, pharmacie_id: IDS.pharmacie,
      pharmacie_nom: XSS, statut: 'livre', total_fcfa: 12000, livraison_at: dansLeMois, medicaments: [] }
  ],
  ordonnances: [
    { consultation_id: IDS.consultation, medecin_id: IDS.medecinXss, statut: 'envoyee_patient', validee_at: dansLeMois }
  ],
  examens: [],
  dossier_medical: [
    { id: IDS.docAutre, patient_id: COMPTES.autrePatient.patient_id, nom: 'NFS Bamba', type_document: 'analyse',
      contenu_base64: 'JVBERi0x', mime_type: 'application/pdf', statut: 'actif', visible_medecin: true }
  ],
  rendez_vous: [
    { id: IDS.rdvMoi, medecin_id: IDS.medecin, etablissement_id: IDS.clinique, patient_id: COMPTES.patient.patient_id,
      patient_nom: 'Awa Konan', etablissement_nom: 'Clinique des Deux Plateaux', motif: 'Contrôle', statut: 'confirme', date_confirmee: demain, heure_confirmee: '10:30:00' },
    { id: IDS.rdvAutre, medecin_id: IDS.autreMedecin, etablissement_id: null, patient_id: COMPTES.autrePatient.patient_id,
      patient_nom: 'Bakary Bamba', etablissement_nom: 'Cabinet Yao', motif: 'Suivi diabète (confidentiel)', statut: 'confirme', date_confirmee: demain, heure_confirmee: '15:00:00' }
  ],
  disponibilites: [
    { medecin_id: IDS.medecin, etablissement_id: IDS.clinique, date_specifique: demain, heure_debut: '09:00', duree_minutes: 30, statut: 'disponible' }
  ],
  auth_attempts: [],
  remboursements: [],
  familles: [],
  stock_pharmacie: [],
  paiements: [],
  agenda: [],
  catalogue_examens: []
};

module.exports = { seed, IDS, COMPTES, XSS, mois };
