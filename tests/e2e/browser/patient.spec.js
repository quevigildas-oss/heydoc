// Parcours patient (index.html) : connexion, création de compte, RDV, annuaire, consultation → /api/save
const { test, expect, APP } = require('./fixtures');
const { COMPTES } = require('../../support/seed');

async function seConnecter(page, email = COMPTES.patient.email, code = COMPTES.patient.code) {
  await page.goto(APP + '/');
  await page.fill('#lEmail', email);
  await page.fill('#lCode', code);
  await page.locator('#panelConnexion button.btn-p').click();
}

test('connexion : mauvais code → message d\'erreur, aucune session', async ({ page, app }) => {
  await seConnecter(page, COMPTES.patient.email, '0000');
  await expect(page.locator('#lErr')).toContainText('Identifiants incorrects');
  expect(await page.evaluate(() => localStorage.getItem('dk_jwt'))).toBeNull();
});

test('connexion : bon code → liste des profils', async ({ page, app }) => {
  await seConnecter(page);
  await expect(page.locator('#profilsScreen')).toHaveClass(/\bon\b/);
  await expect(page.locator('#profilList')).toContainText('Awa');
  expect(await page.evaluate(() => localStorage.getItem('dk_jwt'))).toBeTruthy();
});

test('création de compte : patient_id généré par le serveur, connexion automatique', async ({ page, app }) => {
  await page.goto(APP + '/');
  await page.click('#tabCreer');
  await page.fill('#cEmail', 'nouvelle@test.ci');
  await page.fill('#cCode', '4321');
  await page.fill('#cCode2', '4321');
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await expect(page.locator('#addProfilScreen')).toHaveClass(/\bon\b/);
  await page.fill('#fPrenom', 'Fatou');
  await page.fill('#fNom', 'Diallo');
  await page.fill('#fNaiss', '1995-07-21');
  await page.click('#sxF');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.locator('.toast', { hasText: 'Profil créé' })).toBeVisible();

  const { tables } = await app.state();
  const cree = tables.patients.find(p => p.email === 'nouvelle@test.ci');
  expect(cree.patient_id).toMatch(/^PAT-FD-19950721-[A-Z2-9]{6}$/);
  expect(cree.patient_id).not.toMatch(/-001$/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dk_jwt'))).toBeTruthy();
  const profils = await page.evaluate(() => JSON.parse(localStorage.getItem('hd_profils') || '[]'));
  expect(profils[0].patientId).toBe(cree.patient_id);
});

test('rendez-vous : le patient ne voit que les siens', async ({ page, app }) => {
  await seConnecter(page);
  await page.locator('#profilList .p-card').first().click();
  await expect(page.locator('#espaceProfilScreen')).toHaveClass(/\bon\b/);
  await page.click('#rdvTile');
  await expect(page.locator('#rdvListBody')).toContainText('Clinique des Deux Plateaux');
  await expect(page.locator('#rdvListBody')).not.toContainText('confidentiel');
});

test('annuaire des établissements : liste publique, colonnes internes non exposées', async ({ page, app }) => {
  await seConnecter(page);
  await expect(page.locator('#profilsScreen')).toHaveClass(/\bon\b/);
  await page.evaluate(() => ouvrirNouveauRDV());
  const reponse = page.waitForResponse(r => r.url().includes('/api/db?table=etablissements'));
  await page.selectOption('#rdvTypeEtab', 'clinique');
  const rows = await (await reponse).json();
  expect(rows.map(r => r.nom)).toContain('Clinique des Deux Plateaux');
  expect(JSON.stringify(rows)).not.toContain('NE-PAS-EXPOSER');
  await expect(page.locator('#rdvEtabListe')).toContainText('Clinique des Deux Plateaux');
});

test('consultation : dossier envoyé avec le JWT, enregistré pour le bon patient', async ({ page, app, rag }) => {
  await page.addInitScript(() => sessionStorage.setItem('dk_disclaimer_ok', '1'));
  rag.push({ answer: 'Suspicion de paludisme simple. Je vais vous proposer un médecin.' });
  rag.push({
    answer: JSON.stringify({ nom: 'Awa Konan', age: 36, ville: 'Abidjan', symptomes: 'Fièvre depuis 2 jours',
      diagnostic: 'Paludisme simple', recommandations: 'TDR', examens: 'TDR paludisme' }),
    red_flags: { gravite: false }
  });

  await seConnecter(page);
  await page.locator('#profilList .p-card').first().click();
  await page.getByText('Nouvelle consultation').click();
  await expect(page.locator('#chatScreen')).toHaveClass(/\bon\b/);
  await page.fill('#chatInp', 'J\'ai de la fièvre depuis 2 jours');
  await page.click('.send-btn');
  await expect(page.locator('#recoBox .r-card').first()).toBeVisible();

  const save = page.waitForRequest(r => r.url().endsWith('/api/save'));
  await page.locator('#recoBox .r-card #btnDossier').first().click();
  const req = await save;
  expect(req.headers()['authorization']).toMatch(/^Bearer /);
  expect(req.headers()['x-dokita-key']).toBeUndefined();
  await expect(page.locator('.toast', { hasText: 'Dossier envoyé' })).toBeVisible();

  const { tables } = await app.state();
  const c = tables.consultations.find(x => x.symptomes === 'Fièvre depuis 2 jours');
  expect(c.patient_id).toBe(COMPTES.patient.patient_id);
  expect(tables.medecins.filter(m => m.statut === 'Actif').map(m => m.id)).toContain(c.medecin_id);
});
