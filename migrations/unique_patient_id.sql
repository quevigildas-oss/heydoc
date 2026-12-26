-- migrations/unique_patient_id.sql
-- 2026-12 — Correctif sécurité : unicité de patients.patient_id
-- Le patient_id est la clé de rattachement des consultations, examens, ordonnances,
-- dossier_medical, rendez_vous. Deux lignes patients avec le même patient_id donnent
-- au second compte l'accès au dossier médical du premier.
-- À exécuter MANUELLEMENT dans l'éditeur SQL Supabase, en deux temps.

-- 1) Détecter les doublons existants (à traiter AVANT l'étape 2 : la contrainte échouera sinon)
SELECT patient_id, count(*) AS n, array_agg(id ORDER BY created_at) AS ids, array_agg(email ORDER BY created_at) AS emails
FROM patients
WHERE patient_id IS NOT NULL AND patient_id <> ''
GROUP BY patient_id
HAVING count(*) > 1;

-- Les lignes avec patient_id vide ('') de l'ancien flux famille doivent aussi être corrigées :
SELECT id, prenom, nom, email, compte_parent_id FROM patients WHERE patient_id IS NULL OR patient_id = '';

-- 2) Contrainte d'unicité
ALTER TABLE patients ADD CONSTRAINT patients_patient_id_unique UNIQUE (patient_id);
