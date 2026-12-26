// /api/db.js
// DOKITA — Lecture publique de l'annuaire des établissements
// V2.0 — 2026-12 : SÉCURITÉ — l'ancien proxy Supabase générique (toutes tables,
//        GET/POST/PATCH/DELETE, filtres libres) était protégé uniquement par la clé
//        partagée x-dokita-key, codée en dur dans le front public → accès anonyme en
//        lecture/écriture aux données médicales. Dokita Pro utilise son propre
//        /api/db (heydoc-medecin) ; côté patient, seul l'annuaire des établissements
//        passait par ici. Le endpoint est réduit à cette lecture publique.
//        Ex: GET /api/db?table=etablissements&type=clinique

// Colonnes exposées publiquement (celles utilisées par index.html)
const COLONNES_PUBLIQUES = ['id', 'nom', 'type', 'ville', 'whatsapp', 'telephone', 'email', 'google_rating'];

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Méthode non autorisée' });

  if (req.query.table !== 'etablissements') {
    return res.status(403).json({ error: 'Table non autorisée' });
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_KEY;

  try {
    const params = new URLSearchParams();
    params.append('select', '*');
    params.append('actif', 'eq.true');
    params.append('accepte_rdv', 'eq.true');
    const type = req.query.type;
    if (type) params.append('type', 'eq.' + String(type));
    params.append('order', 'nom.asc');
    params.append('limit', '200');

    const sbRes = await fetch(`${SUPABASE_URL}/rest/v1/etablissements?${params.toString()}`, {
      headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
    });
    const data = await sbRes.json();
    if (!sbRes.ok) {
      console.error('Supabase GET etablissements error:', data);
      return res.status(502).json({ error: 'Erreur base de données' });
    }

    const rows = (Array.isArray(data) ? data : []).map(row => {
      const out = {};
      COLONNES_PUBLIQUES.forEach(k => { if (row[k] !== undefined) out[k] = row[k]; });
      return out;
    });
    return res.status(200).json(rows);
  } catch (e) {
    console.error('DB etablissements error:', e);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
};
