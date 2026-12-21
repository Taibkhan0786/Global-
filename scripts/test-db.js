// scripts/test-db.js - tests ke liye REAL embedded PostgreSQL boot (Mongoose/Mongo ka jagah)
// embedded-postgres devDependency se aata hai; production me zaroori nahi.
const path = require('path');
const os = require('os');
const fs = require('fs');

async function startEmbeddedDb({ dbName } = {}) {
  const m = require('embedded-postgres');
  const EmbeddedPostgres = m.default || m; // package ESM wrapper hai (.default export)
  const port = 5500 + Math.floor(Math.random() * 400);
  const name = dbName || `caller_test_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-test-'));
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'pgtestpw', port, persistent: false });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase(name);
  const uri = `postgres://postgres:pgtestpw@127.0.0.1:${port}/${name}`;
  return {
    uri, port, name,
    stop: async () => {
      try { await pg.stop(); } catch { /* already stopped */ }
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
    },
  };
}

module.exports = { startEmbeddedDb };
