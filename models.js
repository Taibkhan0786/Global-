// models.js - PostgreSQL data layer (Neon) - Mongoose-compatible API - Global Admire AI Sales Caller v4
// Poora app v3 ke Mongoose calls par likha tha; ye layer wahi API deta hai (findOne/find/create/save/aggregate...)
// lekin peeche PostgreSQL hai: hot fields extracted columns (unique + index), poora document data JSONB me.
const crypto = require('crypto');
const db = require('./db');

// Lead lifecycle. 'no_answer' sirf purane data ke liye - naya engine no-answer ko CallLog outcome maanta hai.
const LEAD_STATUSES = ['new', 'calling', 'called', 'interested', 'not_interested', 'callback', 'dnc', 'failed', 'no_answer'];
const OUTCOMES = ['interested', 'not_interested', 'callback', 'dnc', 'no_answer', 'busy', 'failed', 'called'];
const STAGES = ['greeting', 'permission', 'discovery', 'pitch', 'objection', 'close', 'wrapup'];

const newId = () => crypto.randomBytes(12).toString('hex');
const NUMERIC = new Set(['score', 'qaScore', 'attempts', 'rating', 'reviews', 'size', 'durationSeconds']);
const REVIVE_RX = /(^at$|At$|lockUntil)/; // in fields ko Date bana ke wapas do (comparison + JSON output same wire format)

const TABLES = { Lead: 'leads', Admin: 'admins', TrainingDoc: 'training_docs', AgentConfig: 'agent_configs', CallLog: 'call_logs', AuditLog: 'audit_logs', Dnc: 'dnc' };
const COMMON_COLS = { _id: 'id', createdAt: 'created_at', updatedAt: 'updated_at' };
const COLS = {
  Lead: { placeId: 'place_id', phone: 'phone', status: 'status', source: 'source', nextCallAt: 'next_call_at', callbackAt: 'callback_at', isPractice: 'is_practice', score: 'score' },
  Admin: { email: 'email', googleId: 'google_id' },
  TrainingDoc: { uploadedAt: 'uploaded_at', active: 'active' },
  AgentConfig: { key: 'key' },
  CallLog: { callId: 'call_id', leadId: 'lead_id', outcome: 'outcome', mode: 'mode', isPractice: 'is_practice' },
  AuditLog: { at: 'at', type: 'type' },
  Dnc: { phone: 'phone', at: 'at' },
};
const TIMESTAMPS = new Set(['Lead', 'AgentConfig', 'CallLog']);
// schema defaults (fresh objects per call - arrays/dates share na ho)
const DEFAULTS = {
  Lead: () => ({ source: 'google', status: 'new', score: 0, attempts: 0, isPractice: false }),
  Admin: () => ({ role: 'admin', authProvider: 'google', twofaEnabled: false, tokenVersion: 0, active: true, failedLogins: 0, mustChangePassword: false, createdAt: new Date() }),
  TrainingDoc: () => ({ active: true, uploadedAt: new Date() }),
  AgentConfig: () => ({ key: 'global', agencyName: 'Global Admire Digital Marketing', agentName: 'Priya', agentPersona: 'Global Admire ki senior sales executive',
    dailyCallLimit: 60, callStartHour: 10, callEndHour: 19, callingEnabled: true, maxParallel: 2, leadSkipWebsite: true, maxAttempts: 3,
    noAnswerRetryHours: 24, retryBackoffMinutes: 15, staleCallMinutes: 10, callGapSeconds: 90, callDays: [1, 2, 3, 4, 5, 6],
    aiDisclosure: 'upfront', services: [], packages: [], objections: [], companyFacts: [] }),
  CallLog: () => ({ mode: 'live', isPractice: false, orphan: false }),
  AuditLog: () => ({ type: 'admin', at: new Date() }),
  Dnc: () => ({ source: 'admin', at: new Date() }),
};

/* ---------------- where-builder (Mongoose filter -> SQL) ---------------- */
const fieldExpr = (model, f) => COMMON_COLS[f] || COLS[model][f] || `(data->>'${f}')`;
const param = (vals, v) => { vals.push(v); return `$${vals.length}`; };
const likeFromRegex = (src) => '%' + src.replace(/%/g, '\\%').replace(/_/g, '\\_') + '%';
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;

function eqClause(model, f, v, vals) {
  const e = fieldExpr(model, f);
  const col = COMMON_COLS[f] || COLS[model][f];
  if (v instanceof RegExp) return `${e} ILIKE ${param(vals, likeFromRegex(v.source))}`;
  if (v === null || v === undefined) return `${e} IS NULL`;
  if (typeof v === 'number') return col && f === '_id' ? `id = ${param(vals, String(v))}` : col ? `${e} = ${param(vals, v)}` : `(${e})::numeric = ${param(vals, v)}`;
  if (typeof v === 'boolean') return col ? `${e} = ${v ? 'TRUE' : 'FALSE'}` : `${e} = ${param(vals, v ? 'true' : 'false')}`;
  if (v instanceof Date) return col ? `${e} = ${param(vals, v)}` : `${e} = ${param(vals, v.toISOString())}`;
  return `${e} = ${param(vals, String(v))}`;
}
function cmpClause(model, f, op, v, vals) {
  const e = fieldExpr(model, f);
  const col = COMMON_COLS[f] || COLS[model][f];
  const num = typeof v === 'number';
  const lhs = col ? e : num ? `(${e})::numeric` : e;
  let val = v;
  if (!col && v instanceof Date) val = v.toISOString(); // ISO text lexicographic compare = chronological
  return `${lhs} ${op} ${param(vals, val)}`;
}
function buildWhere(model, filter, vals) {
  const parts = [];
  for (const [f, v] of Object.entries(filter || {})) {
    if (f === '$or') { parts.push(`(${v.map(sub => buildWhere(model, sub, vals)).join(' OR ')})`); continue; }
    const e = fieldExpr(model, f);
    const col = COMMON_COLS[f] || COLS[model][f];
    if (v && typeof v === 'object' && !(v instanceof RegExp) && !(v instanceof Date) && !Array.isArray(v)) {
      for (const [op, ov] of Object.entries(v)) {
        if (op === '$in') {
          if (!Array.isArray(ov) || !ov.length) { parts.push('FALSE'); continue; }
          parts.push(`${e} = ANY(${param(vals, ov.map(x => x instanceof Date ? x.toISOString() : x))})`);
        } else if (op === '$nin') {
          const list = Array.isArray(ov) ? ov : [];
          const any = list.length ? `${e} = ANY(${param(vals, list)})` : 'FALSE';
          parts.push(list.length ? `(${e} IS NULL OR NOT (${any}))` : 'TRUE');
        } else if (op === '$ne') {
          if (ov === null || ov === undefined) parts.push(`${e} IS NOT NULL`);
          else if (ov instanceof RegExp) parts.push(`NOT (${e} ILIKE ${param(vals, likeFromRegex(ov.source))})`);
          else if (typeof ov === 'boolean') parts.push(col ? `${e} IS DISTINCT FROM ${ov ? 'TRUE' : 'FALSE'}` : `${e} IS DISTINCT FROM ${param(vals, ov ? 'true' : 'false')}`);
          else parts.push(`${e} IS DISTINCT FROM ${param(vals, typeof ov === 'number' ? ov : ov instanceof Date ? ov.toISOString() : String(ov))}`);
        } else if (['$gte', '$lte', '$lt', '$gt', '$eq'].includes(op)) {
          if (op === '$eq') parts.push(eqClause(model, f, ov, vals));
          else parts.push(cmpClause(model, f, { $gte: '>=', $lte: '<=', $lt: '<', $gt: '>' }[op], ov, vals));
        } else throw new Error(`unsupported filter operator ${op} on ${f}`);
      }
    } else {
      parts.push(eqClause(model, f, v, vals));
    }
  }
  return parts.length ? parts.join(' AND ') : 'TRUE';
}
function orderSql(model, sortSpec) {
  if (!sortSpec || !Object.keys(sortSpec).length) return '';
  return ' ORDER BY ' + Object.entries(sortSpec).map(([f, dir]) => {
    const d = Number(dir) < 0 ? 'DESC' : 'ASC';
    const nl = d === 'DESC' ? 'NULLS LAST' : 'NULLS FIRST';
    const col = COMMON_COLS[f] || COLS[model][f];
    if (col) return `${col} ${d} ${nl}`;
    const e = `(data->>'${f}')`;
    return NUMERIC.has(f) ? `(${e})::numeric ${d} ${nl}` : `${e} ${d} ${nl}`;
  }).join(', ');
}

/* ---------------- doc helpers ---------------- */
function dataOf(model, doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (typeof v === 'function' || k === '_id' || v === undefined) continue;
    if (TIMESTAMPS.has(model) && (k === 'createdAt' || k === 'updatedAt')) continue;
    out[k] = v;
  }
  return out;
}
function applyUpdate(doc, update = {}) {
  for (const [k, v] of Object.entries(update)) {
    if (k === '$set') { for (const [fk, fv] of Object.entries(v)) doc[fk] = fv; }
    else if (k === '$inc') { for (const [fk, fv] of Object.entries(v)) doc[fk] = (doc[fk] || 0) + fv; }
    else if (k === '$setOnInsert') { /* sirf insert path me */ }
    else if (k.startsWith('$')) throw new Error(`unsupported update operator ${k}`);
    else doc[k] = v;
  }
}
function buildDoc(model, input = {}) {
  const doc = { ...(DEFAULTS[model] ? DEFAULTS[model]() : {}), ...input };
  for (const k of Object.keys(doc)) if (doc[k] === undefined) delete doc[k];
  doc._id = doc._id || newId();
  attachMethods(model, doc);
  return doc;
}
function attachMethods(model, doc) {
  doc.save = async () => saveDoc(model, doc);
  doc.toObject = () => { const c = {}; for (const [k, v] of Object.entries(doc)) if (typeof v !== 'function') c[k] = v; return c; };
  doc.get = (k) => doc[k];
  return doc;
}
function colNamesValues(model, doc) {
  const names = ['id', 'data', 'created_at', 'updated_at'];
  const vals = [doc._id, JSON.stringify(dataOf(model, doc)), doc.createdAt || new Date(), doc.updatedAt || new Date()];
  for (const [f, c] of Object.entries(COLS[model])) { names.push(c); vals.push(doc[f] === undefined ? null : doc[f]); }
  return { names, vals };
}
async function insertDoc(model, doc, client) {
  const { names, vals } = colNamesValues(model, doc);
  await (client || db.connect()).query(`INSERT INTO ${TABLES[model]} (${names.join(',')}) VALUES (${vals.map((_, i) => '$' + (i + 1)).join(',')})`, vals);
}
async function updateDoc(model, doc, client) {
  if (TIMESTAMPS.has(model)) doc.updatedAt = new Date();
  const { names, vals } = colNamesValues(model, doc);
  const sets = names.slice(1).map((n, i) => `${n} = $${i + 2}`);
  await (client || db.connect()).query(`UPDATE ${TABLES[model]} SET ${sets.join(', ')} WHERE id = $1`, vals);
}
async function saveDoc(model, doc) {
  const ex = await db.q(`SELECT 1 FROM ${TABLES[model]} WHERE id = $1`, [doc._id]);
  if (ex.rows.length) await updateDoc(model, doc);
  else await insertDoc(model, doc);
  return doc;
}
function revive(doc) {
  for (const [k, v] of Object.entries(doc)) {
    if (typeof v === 'string' && REVIVE_RX.test(k) && !isNaN(Date.parse(v))) doc[k] = new Date(v);
  }
  return doc;
}
function rowToDoc(model, row) {
  const doc = { ...(row.data || {}) };
  doc._id = row.id;
  if (row.created_at) doc.createdAt = row.created_at;
  if (row.updated_at) doc.updatedAt = row.updated_at;
  revive(doc);
  attachMethods(model, doc);
  return doc;
}
function projectSelect(doc, sel) {
  if (!sel) return doc;
  const tokens = String(sel).trim().split(/\s+/);
  if (tokens.some(t => !t.startsWith('-'))) {
    const out = { _id: doc._id };
    for (const t of tokens) if (!t.startsWith('-') && doc[t] !== undefined) out[t] = doc[t];
    return out;
  }
  const out = { ...doc };
  for (const t of tokens) {
    const f = t.slice(1);
    if (f.includes('.')) { const [a, b] = f.split('.'); if (out[a] && typeof out[a] === 'object') { const c = { ...out[a] }; delete c[b]; out[a] = c; } }
    else delete out[f];
  }
  for (const k of Object.keys(out)) if (typeof out[k] === 'function') delete out[k];
  return out;
}

/* ---------------- query builder (chainable, thenable) ---------------- */
function makeQuery(model, filter, multi) {
  const q = { filter: filter || {}, sortSpec: null, skip: 0, limit: multi ? null : 1, sel: null };
  const api = {
    sort(s) { q.sortSpec = s; return api; },
    skip(n) { q.skip = Number(n) || 0; return api; },
    limit(n) { q.limit = n == null ? null : Number(n); return api; },
    select(s) { q.sel = s; return api; },
  };
  api.then = (res, rej) => exec(model, q, multi).then(res, rej);
  api.catch = (rej) => exec(model, q, multi).catch(rej);
  return api;
}
async function exec(model, q, multi) {
  const vals = [];
  const where = buildWhere(model, q.filter, vals);
  let text = `SELECT id, data, created_at, updated_at FROM ${TABLES[model]} WHERE ${where}${orderSql(model, q.sortSpec)}`;
  if (q.limit != null) text += ` LIMIT ${Number(q.limit)}`;
  if (q.skip) text += ` OFFSET ${Number(q.skip)}`;
  const r = await db.q(text, vals);
  const docs = r.rows.map(row => projectSelect(rowToDoc(model, row), q.sel));
  return multi ? docs : (docs[0] || null);
}

/* ---------------- aggregate ($match + $group subset) ---------------- */
function fieldRef(model, s) {
  const path = String(s).slice(1);
  if (path.includes('.')) { const [a, b] = path.split('.'); return `(data->'${a}'->>'${b}')`; }
  return fieldExpr(model, path);
}
function condExpr(model, c) {
  const [op, arg] = Object.entries(c)[0];
  if (op === '$eq') return `${fieldRef(model, arg[0])} = ${lit(arg[1])}`;
  if (op === '$in') return `${fieldRef(model, arg[0])} IN (${arg[1].map(lit).join(', ')})`;
  throw new Error(`unsupported $cond operator ${op}`);
}
function accExpr(model, spec) {
  const [op, arg] = Object.entries(spec)[0];
  if (op === '$sum') {
    if (arg === 1) return 'COUNT(*)';
    if (typeof arg === 'string') return `SUM((${fieldRef(model, arg)})::numeric)`;
    if (arg && arg.$cond) return `SUM(CASE WHEN ${condExpr(model, arg.$cond[0])} THEN ${arg.$cond[1]} ELSE ${arg.$cond[2]} END)`;
  }
  if (op === '$avg' && typeof arg === 'string') return `AVG((${fieldRef(model, arg)})::numeric)`;
  throw new Error(`unsupported accumulator ${op}`);
}
function groupKeyExpr(model, g) {
  if (g == null) return null;
  if (typeof g === 'string' && g.startsWith('$')) return fieldRef(model, g);
  const dt = g.$dateToString;
  if (dt) {
    const dateField = dt.date.startsWith('$') ? dt.date.slice(1) : dt.date;
    const col = COMMON_COLS[dateField] || COLS[model][dateField];
    const fmt = String(dt.format || '%Y-%m-%d').replace(/%Y/g, 'YYYY').replace(/%m/g, 'MM').replace(/%d/g, 'DD').replace(/%H/g, 'HH24').replace(/%M/g, 'MI').replace(/%S/g, 'SS');
    const tz = dt.timezone && /^\+?\d{2}:\d{2}$/.test(dt.timezone) ? `AT TIME ZONE '${dt.timezone}'` : '';
    return `to_char(${col || `(data->>'${dateField}')::timestamptz`} ${tz}, '${fmt}')`;
  }
  throw new Error('unsupported $group._id');
}
async function runAggregate(model, pipeline) {
  const match = (pipeline.find(s => s.$match) || {}).$match || {};
  const group = (pipeline.find(s => s.$group) || {}).$group;
  if (!group) throw new Error('aggregate: $group zaroori hai');
  const vals = [];
  const where = buildWhere(model, match, vals);
  const idExpr = groupKeyExpr(model, group._id);
  const accs = Object.entries(group).filter(([k]) => k !== '_id').map(([k, spec]) => `${accExpr(model, spec)} AS "${k}"`);
  let text;
  if (idExpr) text = `SELECT (${idExpr}) AS _id, ${accs.join(', ')} FROM ${TABLES[model]} WHERE ${where} GROUP BY 1`;
  else text = `SELECT NULL::text AS _id, ${accs.join(', ')} FROM ${TABLES[model]} WHERE ${where}`;
  const r = await db.q(text, vals);
  return r.rows.map(row => {
    const out = { _id: row._id === undefined ? null : row._id };
    for (const [k] of Object.entries(group)) if (k !== '_id') out[k] = row[k] == null ? null : Number(row[k]);
    return out;
  });
}

/* ---------------- Model ---------------- */
class Model {
  constructor(m) { this._m = m; }
  get table() { return TABLES[this._m]; }
  find(filter) { return makeQuery(this._m, filter, true); }
  findOne(filter) { return makeQuery(this._m, filter, false); }
  findById(id) { return makeQuery(this._m, { _id: id }, false); }
  async create(input) {
    if (Array.isArray(input)) return Promise.all(input.map(d => this.create(d)));
    const doc = buildDoc(this._m, input);
    await insertDoc(this._m, doc);
    return doc;
  }
  async countDocuments(filter) {
    const vals = [];
    const r = await db.q(`SELECT COUNT(*)::int AS n FROM ${TABLES[this._m]} WHERE ${buildWhere(this._m, filter, vals)}`, vals);
    return Number(r.rows[0].n);
  }
  async updateOne(filter, update, opts = {}) {
    const existing = await this.findOne(filter);
    if (!existing) {
      if (!opts.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      const doc = buildDoc(this._m, (update && update.$setOnInsert) || {});
      try { await insertDoc(this._m, doc); return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: doc._id }; }
      catch (e) { if (String(e.code) === '23505') return { matchedCount: 1, modifiedCount: 0, upsertedCount: 0 }; throw e; }
    }
    applyUpdate(existing, update);
    await updateDoc(this._m, existing);
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }
  async updateMany(filter, update) {
    const rows = await this.find(filter);
    for (const doc of rows) { applyUpdate(doc, update); await updateDoc(this._m, doc); }
    return { matchedCount: rows.length, modifiedCount: rows.length };
  }
  async deleteMany(filter) {
    const vals = [];
    const r = await db.q(`DELETE FROM ${TABLES[this._m]} WHERE ${buildWhere(this._m, filter, vals)}`, vals);
    return { deletedCount: r.rowCount };
  }
  async findOneAndUpdate(filter, update, opts = {}) {
    const client = await db.pool().connect();
    try {
      await client.query('BEGIN');
      const vals = [];
      const where = buildWhere(this._m, filter, vals);
      let text = `SELECT id, data, created_at, updated_at FROM ${TABLES[this._m]} WHERE ${where}${orderSql(this._m, opts.sort)} LIMIT 1 FOR UPDATE`;
      const r = await client.query(text, vals);
      if (!r.rows.length) { await client.query('COMMIT'); return null; }
      const doc = rowToDoc(this._m, r.rows[0]);
      const before = doc.toObject();
      applyUpdate(doc, update);
      await updateDoc(this._m, doc, client);
      await client.query('COMMIT');
      return opts.new ? doc : before;
    } catch (e) { try { await client.query('ROLLBACK'); } catch { /* noop */ } throw e; }
    finally { client.release(); }
  }
  async findByIdAndDelete(id) {
    const vals = [String(id)];
    const r = await db.q(`SELECT id, data, created_at, updated_at FROM ${TABLES[this._m]} WHERE id = $1`, vals);
    if (!r.rows.length) return null;
    await db.q(`DELETE FROM ${TABLES[this._m]} WHERE id = $1`, vals);
    return rowToDoc(this._m, r.rows[0]);
  }
  async distinct(field) {
    const e = fieldExpr(this._m, field);
    const r = await db.q(`SELECT DISTINCT ${e} AS v FROM ${TABLES[this._m]} WHERE ${e} IS NOT NULL`);
    return r.rows.map(x => x.v);
  }
  aggregate(pipeline) { return runAggregate(this._m, pipeline); }
}

module.exports = {
  Lead: new Model('Lead'), Admin: new Model('Admin'), TrainingDoc: new Model('TrainingDoc'),
  AgentConfig: new Model('AgentConfig'), CallLog: new Model('CallLog'), AuditLog: new Model('AuditLog'),
  Dnc: new Model('Dnc'), LEAD_STATUSES, OUTCOMES, STAGES,
};
