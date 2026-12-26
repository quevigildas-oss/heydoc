// Parcours pharmacie (pharmacie.html) : lien d'appel d'offres, offre, notification patient
const { test, expect, APP } = require('./fixtures');

test('pharmacie : lien invalide → message d\'erreur', async ({ page, app }) => {
  await page.goto(APP + '/pharmacie?id=inexistant');
  await expect(page.locator('#mainContent')).toContainText('introuvable');
});

test('pharmacie : noms de médicaments piégés affichés comme du texte', async ({ page, app }) => {
  await page.goto(APP + '/pharmacie?id=ph1-abcd1234');
  await expect(page.locator('#mainContent')).toContainText('Paracétamol <img src=x onerror="window.__xss=1">');
  await expect(page.locator('#mainContent img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
});

test('pharmacie : offre soumise → AO mis à jour et patient notifié par WhatsApp', async ({ page, app }) => {
  await page.goto(APP + '/pharmacie?id=ph1-abcd1234');
  await page.check('#dispo_0');
  await page.fill('#boites_0', '2');
  await page.fill('#prix_0', '1500');
  await page.getByRole('button', { name: /Soumettre mon offre/ }).click();

  await expect.poll(async () => (await app.state()).tables.appels_offres.find(a => a.ao_id === 'ph1-abcd1234').statut)
    .toBe('offres_recues');
  const { tables, outbox } = await app.state();
  expect(tables.appels_offres.find(a => a.ao_id === 'ph1-abcd1234').total_fcfa).toBe(3000);
  expect(outbox.whatsapp).toHaveLength(1);
  expect(outbox.whatsapp[0].to).toBe('whatsapp:+2250500000099');
  expect(outbox.whatsapp[0].body).toContain('Pharmacie du Plateau');
});
