// playwright.config.js — tests e2e navigateur (pages réelles + handlers réels + base en mémoire)
const { defineConfig, devices } = require('@playwright/test');

const PORT = Number(process.env.E2E_PORT || 4173);

module.exports = defineConfig({
  testDir: 'tests/e2e/browser',
  fullyParallel: false,
  workers: 1,               // une seule base en mémoire partagée, réinitialisée avant chaque test
  retries: process.env.CI ? 1 : 0,
  timeout: 30000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    serviceWorkers: 'block', // sw.js intercepterait les requêtes avant page.route
    locale: 'fr-FR',
    trace: 'retain-on-failure'
  },
  webServer: {
    command: 'node tests/e2e/serve.js',
    url: `http://127.0.0.1:${PORT}/__test__/state`,
    reuseExistingServer: !process.env.CI,
    env: { E2E_PORT: String(PORT) }
  }
});
