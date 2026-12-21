// db.js - PostgreSQL (Neon) layer - Global Admire AI Sales Caller v4
// Ek hi JSONB-dominant schema: hot fields extracted columns me (unique + index), poora document data JSONB me.
const { Pool } = require('pg');

let pool = null;
let readyState = 'down'; // down | connected

const SCHEMA = `
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
  place_id TEXT, phone TEXT, status TEXT, source TEXT,
  next_call_at TIMESTAMPTZ, callback_at TIMESTAMPTZ,
  is_practice BOOLEAN, score NUMERIC
);
CREATE UNIQUE INDEX IF NOT EXISTS leads_place_id_uq ON leads (place_id) WHERE place_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_status_next_idx ON leads (status, next_call_at);
CREATE INDEX IF NOT EXISTS leads_phone_idx ON leads (phone);
CREATE INDEX IF NOT EXISTS leads_practice_idx ON leads (is_practice);

CREATE TABLE IF NOT EXISTS admins (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
  email TEXT, google_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS admins_email_uq ON admins (email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS admins_google_uq ON admins (google_id) WHERE google_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS training_docs (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
  uploaded_at TIMESTAMPTZ, active BOOLEAN
);
CREATE INDEX IF NOT EXISTS training_docs_uploaded_idx ON training_docs (uploaded_at DESC);

CREATE TABLE IF NOT EXISTS agent_configs (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
  key TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_configs_key_uq ON agent_configs (key) WHERE key IS NOT NULL;

CREATE TABLE IF NOT EXISTS call_logs (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
  call_id TEXT, lead_id TEXT, outcome TEXT, mode TEXT, is_practice BOOLEAN
);
CREATE INDEX IF NOT EXISTS call_logs_call_id_idx ON call_logs (call_id);
CREATE INDEX IF NOT EXISTS call_logs_lead_id_idx ON call_logs (lead_id);
CREATE INDEX IF NOT EXISTS call_logs_created_idx ON call_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
  at TIMESTAMPTZ, type TEXT
);
CREATE INDEX IF NOT EXISTS audit_logs_at_idx ON audit_logs (at DESC);

CREATE TABLE IF NOT EXISTS dnc (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
  phone TEXT, at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS dnc_phone_uq ON dnc (phone) WHERE phone IS NOT NULL;
`;

function connect() {
  if (pool) return pool;
  const uri = process.env.DATABASE_URL;
  if (!uri) throw new Error('DATABASE_URL set nahi hai - Neon PostgreSQL connection string chahiye (.env ya Render env me)');
  // Neon TLS mangta hai; sslmode param ya neon.tech host par ssl on
  const needsSsl = /neon\.tech/i.test(uri) || /sslmode=(require|verify|prefer)/i.test(uri);
  pool = new Pool({
    connectionString: uri,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  pool.on('error', (e) => console.error('[db] pool error:', e.message));
  return pool;
}

function q(text, params = []) {
  return connect().query(text, params);
}

// boot par schema ensure (idempotent - Render par har restart safe)
async function init() {
  const p = connect();
  await p.query(SCHEMA);
  readyState = 'connected';
  return true;
}

function state() { return readyState; }
function pool_() { return pool; }
async function close() {
  if (pool) { const p = pool; pool = null; readyState = 'down'; await p.end(); }
}

module.exports = { connect, q, init, state, close, pool: pool_ };
