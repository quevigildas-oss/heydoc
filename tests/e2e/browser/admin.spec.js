// Parcours admin (admin.html) : connexion par JWT, facturation sans XSS, déconnexion
const { test, expect, APP } = require('./fixtures');
const { COMPTES } = require('../../support/seed');

async function connexion(page, pwd) {
  await page.goto(APP + '/admin');
  await page.fill('#adminPwd', pwd);
  await page.getByRole('button', { name: /Accéder/ }).click();
}

test('admin : mauvais mot de passe → refus', async ({ page, app }) => {
  await connexion(page, 'faux');
  await expect(page.locator('#loginErr')).toBeVisible();
  await expect(page.locator('#adminApp')).toBeHidden();
});

test('admin : connexion → jeton en session, mot de passe jamais stocké', async ({ page, app }) => {
  await connexion(page, COMPTES.admin.password);
  await expect(page.locator('#adminApp')).toBeVisible();
  const stockage = await page.evaluate(() => ({ ...sessionStorage }));
  expect(stockage.dk_admin_token).toMatch(/^eyJ/);
  expect(JSON.stringify(stockage)).not.toContain(COMPTES.admin.password);
});

test('admin facturation : noms piégés affichés comme du texte (pas de XSS)', async ({ page, app }) => {
  await connexion(page, COMPTES.admin.password);
  await page.click('#tabFacturation');
  await page.click('#btnFactCharger');
  const contenu = page.locator('#factContenu');
  await expect(contenu).toContainText('Pharmacie du Plateau');
  await expect(contenu).toContainText('<img src=x onerror="window.__xss=1">'); // nom du médecin, rendu en texte
  await expect(contenu.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
});

test('admin : déconnexion → jeton supprimé, appels refusés', async ({ page, app }) => {
  await connexion(page, COMPTES.admin.password);
  await expect(page.locator('#adminApp')).toBeVisible();
  await page.getByRole('button', { name: 'Déconnexion' }).click();
  await expect(page.locator('#loginScreen')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('dk_admin_token'))).toBeNull();
  const status = await page.evaluate(async () => (await fetch('/api/admin?action=ping', { headers: { 'x-admin-token': 'admin-e2e' } })).status);
  expect(status).toBe(401);
});
