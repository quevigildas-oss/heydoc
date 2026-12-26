// tests/e2e/browser/fixtures.js
// - Réinitialise la base avant chaque test.
// - Les pages sont ouvertes sur https://heydoc-mu.vercel.app (même origine que les appels API
//   codés en dur dans le front) mais toutes les requêtes vers ce domaine sont servies par le
//   serveur local. Le RAG (heydoc-medecin) est simulé ; tout autre domaine est bloqué.
const base = require('@playwright/test');

const PORT = Number(process.env.E2E_PORT || 4173);
const LOCAL = `http://127.0.0.1:${PORT}`;
const APP = 'https://heydoc-mu.vercel.app';

const test = base.test.extend({
  // Réponses du RAG : file d'attente que les tests remplissent (rag.push({...}))
  rag: async ({}, use) => { await use([]); },

  app: async ({ request }, use) => {
    await request.post(`${LOCAL}/__test__/reset`);
    await use({
      APP, LOCAL,
      state: async () => (await request.get(`${LOCAL}/__test__/state`)).json()
    });
  },

  context: async ({ context, rag }, use) => {
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (url.startsWith(APP)) {
        const response = await route.fetch({ url: LOCAL + url.slice(APP.length) });
        return route.fulfill({ response });
      }
      if (url.startsWith('https://heydoc-medecin.vercel.app/api/rag')) {
        const r = rag.shift() || { answer: 'Pouvez-vous préciser vos symptômes ?' };
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(r) });
      }
      if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      return route.abort(); // polices Google, wa.me, etc.
    });
    await use(context);
  }
});

module.exports = { test, expect: base.expect, APP };
