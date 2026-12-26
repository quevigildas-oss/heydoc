// tests/support/server.js
// Serveur local pour les tests e2e : sert les pages HTML et exécute les vrais handlers
// api/*.js, branchés sur une base en mémoire (MemoryDb). Les appels sortants sont
// interceptés : Supabase REST → MemoryDb, Twilio / Resend → boîte d'envoi, Anthropic → réponse fixe.
//
// Routes réservées aux tests :
//   POST /__test__/reset   → recharge les données de départ
//   GET  /__test__/state   → { tables, outbox }

const http = require('http');
const fs = require('fs');
const path = require('path');
const { MemoryDb } = require('./memoryDb');

const ROOT = path.join(__dirname, '..', '..');
const API = path.join(ROOT, 'api');

const ENV_TEST = {
  JWT_SECRET: 'secret-e2e',
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_KEY: 'anon-e2e',
  SUPABASE_SERVICE_ROLE_KEY: 'service-e2e',
  DOKITA_SECRET: 'dk-2026-prod-x9f7m',
  DOKITA_ENV: 'prod',
  TWILIO_ACCOUNT_SID: 'AC_e2e',
  TWILIO_AUTH_TOKEN: 'tw_e2e',
  BASE_URL: 'https://heydoc-mu.vercel.app',
  ADMIN_PWD: 'admin-e2e',
  ANTHROPIC_KEY: 'sk-ant-e2e'
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.css': 'text/css'
};
const REWRITES = { '/': '/index.html', '/admin': '/admin.html', '/pharmacie': '/pharmacie.html', '/video': '/video.html' };

function installerFetch(db) {
  const original = global.fetch;
  global.fetch = async (input, opts = {}) => {
    const url = String(input && input.url ? input.url : input);
    const reponse = (status, json) => ({
      ok: status >= 200 && status < 300, status,
      json: async () => json, text: async () => JSON.stringify(json)
    });
    if (url.startsWith(ENV_TEST.SUPABASE_URL + '/rest/v1/')) {
      const r = db.rest(url, opts);
      return reponse(r.status, r.json);
    }
    if (url.includes('api.twilio.com')) {
      const p = new URLSearchParams(opts.body);
      db.outbox.whatsapp.push({ to: p.get('To'), from: p.get('From'), body: p.get('Body') });
      return reponse(201, { sid: 'SM' + db.outbox.whatsapp.length });
    }
    if (url.includes('api.resend.com')) {
      db.outbox.emails.push(JSON.parse(opts.body || '{}'));
      return reponse(200, { id: 'email-' + db.outbox.emails.length });
    }
    if (url.includes('api.anthropic.com')) {
      return reponse(200, { content: [{ type: 'text', text: '{"valeurs":[],"resume":"Résultats normaux (test)"}' }] });
    }
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) return original(input, opts);
    return reponse(599, { error: 'Appel externe bloqué en test : ' + url });
  };
  return () => { global.fetch = original; };
}

function chargerHandlers(db) {
  Object.assign(process.env, ENV_TEST);
  Object.keys(require.cache).forEach(k => { if (k.startsWith(API)) delete require.cache[k]; });
  const supaPath = require.resolve(path.join(API, '_lib', 'supabase.js'));
  require.cache[supaPath] = { id: supaPath, filename: supaPath, loaded: true, exports: db.client() };
  const handlers = {};
  fs.readdirSync(API).filter(f => f.endsWith('.js')).forEach(f => {
    handlers[f.replace(/\.js$/, '')] = require(path.join(API, f));
  });
  return handlers;
}

// Adaptateur requête/réponse façon Vercel (req.query, req.body, res.status().json())
function adapterRes(res) {
  let ended = false;
  const r = {
    get writableEnded() { return ended || res.writableEnded; },
    setHeader: (k, v) => res.setHeader(k, v),
    status(c) { res.statusCode = c; return r; },
    json(b) {
      if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
      ended = true; res.end(JSON.stringify(b)); return r;
    },
    send(b) { ended = true; res.end(typeof b === 'string' ? b : JSON.stringify(b)); return r; },
    end(b) { ended = true; res.end(b); return r; }
  };
  return r;
}

function lireBody(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', c => { data += c; });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { resolve(data); }
    });
  });
}

function creerServeur({ seed } = {}) {
  const db = new MemoryDb(seed);
  const restaurerFetch = installerFetch(db);
  const handlers = chargerHandlers(db);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    try {
      if (url.pathname === '/__test__/reset' && req.method === 'POST') {
        db.reset(seed);
        res.setHeader('Content-Type', 'application/json');
        return res.end('{"ok":true}');
      }
      if (url.pathname === '/__test__/state') {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ tables: db.tables, outbox: db.outbox }));
      }

      const m = url.pathname.match(/^\/api\/([a-z-]+)\/?$/);
      if (m) {
        const handler = handlers[m[1]];
        if (!handler) { res.statusCode = 404; return res.end('{"error":"not found"}'); }
        const vreq = {
          method: req.method,
          headers: req.headers,
          query: Object.fromEntries(url.searchParams.entries()),
          body: ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) ? await lireBody(req) : undefined,
          url: req.url
        };
        const vres = adapterRes(res);
        await Promise.race([
          handler(vreq, vres),
          // authMiddleware / rbac* répondent sans appeler next() : on n'attend pas la fin du handler
          new Promise(r => res.on('finish', r))
        ]);
        if (!res.writableEnded) { res.statusCode = 204; res.end(); }
        return;
      }

      const fichier = REWRITES[url.pathname] || url.pathname;
      const chemin = path.join(ROOT, path.normalize(fichier).replace(/^(\.\.[/\\])+/, ''));
      if (!chemin.startsWith(ROOT) || chemin.includes(`${path.sep}node_modules${path.sep}`) || !fs.existsSync(chemin) || fs.statSync(chemin).isDirectory()) {
        res.statusCode = 404; return res.end('not found');
      }
      res.setHeader('Content-Type', MIME[path.extname(chemin)] || 'application/octet-stream');
      fs.createReadStream(chemin).pipe(res);
    } catch (e) {
      if (!res.headersSent) { res.statusCode = 500; res.end(JSON.stringify({ error: e.message })); }
    }
  });

  return {
    db, server,
    listen(port = 0) {
      return new Promise(r => server.listen(port, '127.0.0.1', () => r(server.address().port)));
    },
    close() {
      restaurerFetch();
      return new Promise(r => server.close(() => r()));
    }
  };
}

module.exports = { creerServeur, ENV_TEST };
