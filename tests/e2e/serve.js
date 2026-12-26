// tests/e2e/serve.js — démarre le serveur e2e (utilisé par Playwright via webServer)
const { creerServeur } = require('../support/server');
const { seed } = require('../support/seed');

const port = Number(process.env.E2E_PORT || 4173);
const srv = creerServeur({ seed });
srv.listen(port).then(p => console.log(`Serveur e2e prêt sur http://127.0.0.1:${p}`));
process.on('SIGTERM', () => srv.close().then(() => process.exit(0)));
