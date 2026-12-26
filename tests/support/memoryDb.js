// tests/support/memoryDb.js
// Base de données en mémoire pour les tests e2e.
// Elle imite les deux façons dont l'app parle à Supabase :
//  - le client supabase-js (api/_lib/supabase.js)         → db.client()
//  - l'API REST PostgREST via fetch (save.js, db.js)       → db.rest(url, opts)
// Seul le sous-ensemble utilisé par l'app est implémenté (eq, neq, in, or, gte, gt, lt,
// lte, ilike, like, is, order, limit, single, select de colonnes, count head, insert,
// update, delete).

const crypto = require('crypto');

function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }

// ── Évaluation des filtres ──────────────────────────────────────────────────
function castLike(valeurLigne, valeur) {
  if (valeur === 'null') return null;
  if (valeur === 'true') return true;
  if (valeur === 'false') return false;
  if (typeof valeurLigne === 'number' && valeur !== '' && !isNaN(Number(valeur))) return Number(valeur);
  return valeur;
}

function likeRegex(motif, insensible) {
  const re = '^' + String(motif).split('%').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$';
  return new RegExp(re, insensible ? 'i' : '');
}

function compare(a, b) {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  return a < b ? -1 : 1;
}

// Applique un filtre { op, col, val } à une ligne
function matchFiltre(row, f) {
  const v = row[f.col];
  switch (f.op) {
    case 'eq': return v === castLike(v, f.val) || (v !== null && v !== undefined && String(v) === String(f.val));
    case 'neq': return !(v === castLike(v, f.val) || String(v) === String(f.val));
    case 'in': return f.val.map(String).includes(String(v));
    case 'gte': return v !== null && v !== undefined && compare(v, castLike(v, f.val)) >= 0;
    case 'gt': return v !== null && v !== undefined && compare(v, castLike(v, f.val)) > 0;
    case 'lte': return v !== null && v !== undefined && compare(v, castLike(v, f.val)) <= 0;
    case 'lt': return v !== null && v !== undefined && compare(v, castLike(v, f.val)) < 0;
    case 'ilike': return v !== null && v !== undefined && likeRegex(f.val, true).test(String(v));
    case 'like': return v !== null && v !== undefined && likeRegex(f.val, false).test(String(v));
    case 'is': return f.val === null || f.val === 'null' ? (v === null || v === undefined) : v === castLike(v, f.val);
    case 'or': return f.val.some(sous => matchFiltre(row, sous));
    default: throw new Error('memoryDb : filtre non géré ' + f.op);
  }
}

// "medecin_id.eq.X,etablissement_id.in.(a,b)" → [{col, op, val}]
function parseOr(expr) {
  const parts = [];
  let depth = 0, cur = '';
  for (const c of String(expr)) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += c;
  }
  if (cur) parts.push(cur);
  return parts.map(p => {
    const [col, op, ...reste] = p.split('.');
    let val = reste.join('.');
    if (op === 'in') val = val.replace(/^\(|\)$/g, '').split(',').filter(Boolean);
    return { col, op, val };
  });
}

function projeter(row, colonnes) {
  if (!colonnes || colonnes.trim() === '*' || colonnes.includes('*')) return clone(row);
  const out = {};
  colonnes.split(',').map(c => c.trim()).filter(Boolean).forEach(c => {
    if (c.includes('(')) return; // jointures non gérées
    out[c] = row[c] === undefined ? null : clone(row[c]);
  });
  return out;
}

class MemoryDb {
  constructor(seed) {
    this.reset(seed);
  }

  reset(seed) {
    this.tables = {};
    this.outbox = { whatsapp: [], emails: [] };
    Object.entries(clone(seed || {})).forEach(([t, rows]) => {
      this.tables[t] = rows.map(r => this._completer(r));
    });
  }

  table(nom) {
    if (!this.tables[nom]) this.tables[nom] = [];
    return this.tables[nom];
  }

  _completer(row) {
    return { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...row };
  }

  // Exécute une requête décrite { table, op, payload, filters, orders, limit, single, colonnes, head }
  executer(q) {
    const rows = this.table(q.table);
    const filtrer = () => rows.filter(r => q.filters.every(f => matchFiltre(r, f)));

    if (q.op === 'insert' || q.op === 'upsert') {
      const liste = (Array.isArray(q.payload) ? q.payload : [q.payload]).map(p => this._completer(clone(p)));
      liste.forEach(r => rows.push(r));
      return this._resultat(q, liste);
    }
    if (q.op === 'update') {
      const cibles = filtrer();
      cibles.forEach(r => Object.assign(r, clone(q.payload)));
      return this._resultat(q, cibles);
    }
    if (q.op === 'delete') {
      const cibles = filtrer();
      this.tables[q.table] = rows.filter(r => !cibles.includes(r));
      return this._resultat(q, cibles);
    }
    // select
    let res = filtrer();
    const count = res.length;
    (q.orders || []).slice().reverse().forEach(o => {
      res = res.slice().sort((a, b) => compare(a[o.col], b[o.col]) * (o.asc ? 1 : -1));
    });
    if (q.limit !== undefined && q.limit !== null) res = res.slice(0, q.limit);
    if (q.head) return { data: null, error: null, count };
    return this._resultat(q, res, count);
  }

  _resultat(q, lignes, count) {
    const data = lignes.map(r => projeter(r, q.colonnes));
    if (q.single) {
      if (data.length !== 1) return { data: null, error: { message: data.length ? 'Plusieurs lignes' : 'Aucune ligne', code: 'PGRST116' }, count };
      return { data: data[0], error: null, count };
    }
    return { data, error: null, count };
  }

  // ── Client façon supabase-js ───────────────────────────────────────────────
  client() {
    const db = this;
    return {
      from(table) {
        const q = { table, op: 'select', payload: null, filters: [], orders: [], limit: null, single: false, colonnes: '*', head: false };
        const b = {
          select(cols, opts) {
            if (q.op === 'select') q.colonnes = cols || '*';
            else q.colonnes = cols || '*'; // insert(...).select('id') : colonnes renvoyées
            if (opts && opts.head) q.head = true;
            return b;
          },
          insert(p) { q.op = 'insert'; q.payload = p; q.colonnes = '*'; return b; },
          upsert(p) { q.op = 'upsert'; q.payload = p; q.colonnes = '*'; return b; },
          update(p) { q.op = 'update'; q.payload = p; q.colonnes = '*'; return b; },
          delete() { q.op = 'delete'; return b; },
          eq(c, v) { q.filters.push({ op: 'eq', col: c, val: v }); return b; },
          neq(c, v) { q.filters.push({ op: 'neq', col: c, val: v }); return b; },
          in(c, v) { q.filters.push({ op: 'in', col: c, val: v }); return b; },
          gte(c, v) { q.filters.push({ op: 'gte', col: c, val: v }); return b; },
          gt(c, v) { q.filters.push({ op: 'gt', col: c, val: v }); return b; },
          lte(c, v) { q.filters.push({ op: 'lte', col: c, val: v }); return b; },
          lt(c, v) { q.filters.push({ op: 'lt', col: c, val: v }); return b; },
          ilike(c, v) { q.filters.push({ op: 'ilike', col: c, val: v }); return b; },
          like(c, v) { q.filters.push({ op: 'like', col: c, val: v }); return b; },
          is(c, v) { q.filters.push({ op: 'is', col: c, val: v }); return b; },
          or(expr) { q.filters.push({ op: 'or', val: parseOr(expr) }); return b; },
          order(c, opts) { q.orders.push({ col: c, asc: !opts || opts.ascending !== false }); return b; },
          limit(n) { q.limit = n; return b; },
          range(a, z) { q.limit = z - a + 1; return b; },
          single() { q.single = true; return b; },
          maybeSingle() { q.single = true; return b; },
          then(resolve, reject) {
            return Promise.resolve().then(() => {
              const r = db.executer(q);
              if (q.single && r.error && r.error.code === 'PGRST116' && !r.data) {
                // supabase-js : .single() sans ligne → error ; on garde ce comportement
              }
              return r;
            }).then(resolve, reject);
          }
        };
        return b;
      },
      storage: {
        from() {
          return {
            upload: async () => ({ data: { path: 'x' }, error: null }),
            createSignedUrl: async (p) => ({ data: { signedUrl: 'https://storage.test/' + p }, error: null })
          };
        }
      }
    };
  }

  // ── API REST PostgREST (fetch) ─────────────────────────────────────────────
  // Renvoie { status, json }
  rest(urlStr, opts = {}) {
    const url = new URL(urlStr);
    const table = url.pathname.replace(/^\/rest\/v1\//, '');
    const methode = (opts.method || 'GET').toUpperCase();
    const q = { table, op: 'select', payload: null, filters: [], orders: [], limit: null, single: false, colonnes: '*', head: false };
    for (const [k, v] of url.searchParams.entries()) {
      if (k === 'select') { q.colonnes = v; continue; }
      if (k === 'order') {
        v.split(',').forEach(o => { const [col, dir] = o.split('.'); q.orders.push({ col, asc: dir !== 'desc' }); });
        continue;
      }
      if (k === 'limit') { q.limit = Number(v); continue; }
      if (k === 'or') { q.filters.push({ op: 'or', val: parseOr(v.replace(/^\(|\)$/g, '')) }); continue; }
      const i = v.indexOf('.');
      const op = v.slice(0, i);
      let val = v.slice(i + 1);
      if (op === 'in') val = val.replace(/^\(|\)$/g, '').split(',');
      q.filters.push({ op, col: k, val });
    }
    if (methode === 'POST') { q.op = 'insert'; q.payload = JSON.parse(opts.body || '{}'); }
    if (methode === 'PATCH') { q.op = 'update'; q.payload = JSON.parse(opts.body || '{}'); }
    if (methode === 'DELETE') q.op = 'delete';
    if (q.op !== 'select') q.colonnes = '*';
    const r = this.executer(q);
    if (r.error) return { status: 400, json: r.error };
    return { status: methode === 'POST' ? 201 : 200, json: r.data };
  }
}

module.exports = { MemoryDb, parseOr, matchFiltre };
