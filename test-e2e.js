// test-e2e.js - v3 end-to-end: server ko TEST_MODE me spawn karke HTTP par auth, roles, leads, personas, scheduler, webhook, training, export, SSE verify karo
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const fs = require('fs');
const otplib = require('otplib');

const PORT = 3900 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const ok = (cond, label, extra) => { if (cond) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };

const jars = new Map(); // name -> cookie string
const cookieOf = (name) => jars.get(name) || '';
async function req(name, method, p, body, headers = {}, raw = false) {
  const h = { ...headers };
  const c = cookieOf(name); if (c) h.Cookie = c;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(BASE + p, { method, headers: h, body: payload, redirect: 'manual' });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (sc.length) {
    const map = new Map((jars.get(name) || '').split('; ').filter(Boolean).map(kv => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
    for (const line of sc) { const [pair] = line.split(';'); const i = pair.indexOf('='); const k = pair.slice(0, i); const v = pair.slice(i + 1); if (v === '') map.delete(k); else map.set(k, v); }
    jars.set(name, [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; '));
  }
  if (raw) return r;
  const text = await r.text();
  let data = {}; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}
const spawnServer = (env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, TEST_MODE: 'true', PORT: String(PORT), JWT_SECRET: 'e2e-secret-'.padEnd(48, 'x'), LOGIN_RATE_LIMIT: '1000', AUTH_RATE_LIMIT: '5000', API_RATE_LIMIT: '5000', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; if (out.includes('READY')) resolve(child); });
  child.stderr.on('data', d => { out += d; });
  child.on('exit', (code) => { if (!out.includes('READY')) reject(new Error(`server exited ${code}: ${out.slice(-800)}`)); });
  setTimeout(() => { if (!out.includes('READY')) reject(new Error(`server not ready: ${out.slice(-800)}`)); }, 40000);
});
const totp = (secret) => otplib.generate({ secret });

(async () => {
  // v4: tests REAL PostgreSQL par chalte hain (embedded-postgres, koi Mongo nahi)
  const { startEmbeddedDb } = require('./scripts/test-db');
  const pgdb = await startEmbeddedDb();
  process.env.DATABASE_URL = pgdb.uri;
  console.log('[e2e] embedded PostgreSQL ready (port ' + pgdb.port + ')');
  const child = await spawnServer({ ADMIN_API_KEY: 'e2e-admin-key-123', VAPI_WEBHOOK_SECRET: 'whsec_e2e' });
  try {
    /* ---------- A. boot + setup ---------- */
    console.log('\n[A] boot, headers, closed setup');
    const idx = await fetch(BASE + '/').then(r => r.text());
    const idxRes = await fetch(BASE + '/');
    ok(idx.includes('id="login"') && idx.includes('Global Admire'), 'GET / -> admin panel html');
    ok(idxRes.headers.get('content-security-policy')?.includes("frame-ancestors 'none'") && idxRes.headers.get('x-frame-options') === 'DENY' && idxRes.headers.get('x-content-type-options') === 'nosniff', 'security headers (CSP, X-Frame-Options, nosniff)');
    let r = await req('a', 'GET', '/api/auth/methods');
    ok(r.status === 200 && r.data.needsSetup === true && r.data.test === true, 'methods: needsSetup + test mode', r.data);
    r = await req('a', 'GET', '/api/leads');
    ok(r.status === 401, 'bina login leads -> 401');
    r = await req('a', 'GET', '/api/events');
    ok(r.status === 401, 'bina login SSE -> 401');
    r = await req('a', 'POST', '/api/auth/setup', { name: 'Owner Ji', email: 'owner@test.in', password: 'short1' });
    ok(r.status === 400, 'setup weak password -> 400');
    r = await req('a', 'POST', '/api/auth/setup', { name: 'Owner Ji', email: 'owner@test.in', password: 'OwnerPass12345' });
    ok(r.status === 200 && r.data.admin.role === 'owner' && cookieOf('a').includes('gadm_token='), 'setup owner -> session cookie', r.data);
    r = await req('b', 'POST', '/api/auth/setup', { name: 'X', email: 'x@test.in', password: 'AnotherPass123' });
    ok(r.status === 403, 'dobara setup -> 403 (closed registration)');
    r = await req('a', 'GET', '/api/auth/me');
    ok(r.status === 200 && r.data.admin.email === 'owner@test.in', 'me -> owner');
    r = await req('a', 'POST', '/api/auth/login', { email: 'owner@test.in', password: 'OwnerPass12345' }, { Origin: 'https://evil.example' });
    ok(r.status === 403 && r.data.error === 'origin_mismatch', 'galat Origin -> 403 (CSRF)');
    r = await req('a', 'POST', '/api/auth/login', { email: 'owner@test.in', password: 'OwnerPass12345' }, { Origin: `http://127.0.0.1:${PORT}` });
    ok(r.status === 200, 'sahi Origin -> login ok');

    /* ---------- B. lockout + API key ---------- */
    console.log('\n[B] lockout, API key, roles');
    r = await req('k', 'GET', '/api/stats', undefined, { 'X-Admin-Key': 'e2e-admin-key-123' });
    ok(r.status === 200 && r.data.leads, 'API key se stats');
    r = await req('k', 'GET', '/api/stats', undefined, { 'X-Admin-Key': 'galat' });
    ok(r.status === 401, 'galat API key -> 401');
    r = await req('a', 'POST', '/api/auth/admins/invite', { name: 'Admin Bee', email: 'bee@test.in', role: 'admin' });
    ok(r.status === 200 && r.data.tempPassword && r.data.admin.mustChangePassword === true, 'owner ne admin invite kiya (temp password)', r.data);
    const beeTemp = r.data.tempPassword, beeId = r.data.admin.id;
    for (let i = 1; i <= 5; i++) r = await req('bee', 'POST', '/api/auth/login', { email: 'bee@test.in', password: 'GalatPass' + i });
    ok(r.status === 429 && r.data.retryAfterMinutes > 0, '5 galat password -> lock (429)', r.data);
    r = await req('bee', 'POST', '/api/auth/login', { email: 'bee@test.in', password: beeTemp });
    ok(r.status === 429, 'lock ke dauran sahi password bhi -> 429');
    r = await req('a', 'POST', `/api/auth/admins/${beeId}/reset-password`);
    ok(r.status === 200 && r.data.tempPassword, 'owner reset-password -> lock khatam, naya temp', r.data);
    const beeTemp2 = r.data.tempPassword;
    r = await req('bee', 'POST', '/api/auth/login', { email: 'bee@test.in', password: beeTemp2 });
    ok(r.status === 200 && r.data.mustChangePassword === true, 'naye temp se login');
    r = await req('bee', 'GET', '/api/leads');
    ok(r.status === 403 && r.data.error === 'must_change_password', 'temp password ke saath API band (403 must_change_password)');
    r = await req('bee', 'POST', '/api/auth/change-password', { currentPassword: 'Galat', newPassword: 'BeeNewPass123' });
    ok(r.status === 400, 'galat current password -> 400', { s: r.status, d: r.data });
    r = await req('bee', 'POST', '/api/auth/change-password', { currentPassword: beeTemp2, newPassword: 'BeeNewPass123' });
    ok(r.status === 200, 'password change -> ok', { s: r.status, d: r.data });
    r = await req('bee', 'GET', '/api/auth/me');
    ok(r.status === 200 && r.data.admin.mustChangePassword === false, 'ab API khuli', { s: r.status, d: r.data });
    r = await req('bee', 'POST', '/api/auth/admins/invite', { name: 'Z', email: 'z@test.in', role: 'viewer' });
    ok(r.status === 403, 'admin role invite nahi kar sakta (403)');
    r = await req('a', 'POST', '/api/auth/admins/invite', { name: 'Viewer C', email: 'vee@test.in', role: 'viewer' });
    ok(r.status === 200, 'owner ne viewer invite kiya');
    const veeTemp = r.data.tempPassword, veeId = r.data.admin.id;
    r = await req('vee', 'POST', '/api/auth/login', { email: 'vee@test.in', password: veeTemp });
    ok(r.status === 200, 'viewer temp login');
    await req('vee', 'POST', '/api/auth/change-password', { currentPassword: veeTemp, newPassword: 'VeeNewPass123' });
    r = await req('vee', 'GET', '/api/leads');
    ok(r.status === 200, 'viewer read ok', { s: r.status, d: r.data });
    r = await req('vee', 'POST', '/api/leads', { name: 'V Lead', phone: '9876500001' });
    ok(r.status === 403, 'viewer create -> 403');
    r = await req('vee', 'POST', '/api/pipeline/tick', {});
    ok(r.status === 403, 'viewer tick -> 403');
    r = await req('vee', 'GET', '/api/auth/admins');
    ok(r.status === 403, 'viewer admins list -> 403');
    r = await req('vee', 'PUT', '/api/train/config', { agentName: 'Hack' });
    ok(r.status === 403, 'viewer config -> 403');
    r = await req('vee', 'POST', '/api/auth/2fa/setup', {});
    ok(r.status === 403, 'viewer 2FA setup -> 403'); // 2FA setup admin+ (viewer apna password badal sakta hai)
    r = await req('bee', 'PUT', '/api/train/config', { dailyCallLimit: 5 });
    ok(r.status === 400, 'admin scheduler field -> 400 (sirf owner)', { s: r.status, d: r.data });
    r = await req('bee', 'PUT', '/api/train/config', { agentName: 'Priya' });
    ok(r.status === 200, 'admin agent config -> ok', { s: r.status, d: r.data });
    r = await req('bee', 'POST', '/api/pipeline/tick', {});
    ok(r.status === 403, 'admin tick -> 403');
    r = await req('bee', 'GET', '/api/auth/admins');
    ok(r.status === 200 && r.data.admins.length === 3, 'admin team dekh sakta hai', { s: r.status, d: r.data });
    r = await req('a', 'PATCH', `/api/auth/admins/${veeId}`, { role: 'owner' });
    ok(r.status === 200 && r.data.admin.role === 'owner', 'owner role badal sakta hai');
    r = await req('a', 'PATCH', `/api/auth/admins/${veeId}`, { role: 'viewer' });
    ok(r.status === 200, 'wapas viewer');
    const ownerMe = (await req('a', 'GET', '/api/auth/me')).data.admin;
    r = await req('a', 'PATCH', `/api/auth/admins/${ownerMe.id}`, { active: false });
    ok(r.status === 409, 'khud ko deactivate -> 409');
    r = await req('a', 'PATCH', `/api/auth/admins/${ownerMe.id}`, { role: 'viewer' });
    ok(r.status === 409, 'aakhri owner ki role -> 409');
    r = await req('a', 'DELETE', `/api/auth/admins/${veeId}`);
    ok(r.status === 200 && r.data.admin.active === false, 'DELETE = deactivate');
    r = await req('vee', 'POST', '/api/auth/login', { email: 'vee@test.in', password: 'VeeNewPass123' });
    ok(r.status === 403, 'deactivated login -> 403');
    r = await req('a', 'PATCH', `/api/auth/admins/${veeId}`, { active: true });
    ok(r.status === 200, 'reactivate');
    r = await req('vee', 'POST', '/api/auth/login', { email: 'vee@test.in', password: 'VeeNewPass123' });
    ok(r.status === 200, 'reactivate ke baad dobara login (purane sessions mar gaye)');

    /* ---------- C. 2FA + password + logout-all ---------- */
    console.log('\n[C] 2FA, password, sessions');
    r = await req('bee', 'POST', '/api/auth/2fa/setup', {});
    ok(r.status === 200 && r.data.secret && r.data.qr && r.data.qr.startsWith('data:image/png'), '2FA setup -> secret + QR', { s: r.status, keys: Object.keys(r.data || {}), qr: String(r.data && r.data.qr).slice(0, 30) });
    const secret = r.data.secret;
    r = await req('bee', 'POST', '/api/auth/2fa/enable', { code: '000000' });
    ok(r.status === 400, 'galat code -> 400');
    r = await req('bee', 'POST', '/api/auth/2fa/enable', { code: await totp(secret) });
    ok(r.status === 200, 'sahi code -> 2FA on');
    await req('bee', 'POST', '/api/auth/logout');
    r = await req('bee', 'POST', '/api/auth/login', { email: 'bee@test.in', password: 'BeeNewPass123' });
    ok(r.status === 200 && r.data.twofaRequired === true, 'login ab 2FA maangta hai');
    r = await req('bee', 'GET', '/api/stats');
    ok(r.status === 403 && r.data.error === 'twofa_required', '2FA pending me API -> 403');
    r = await req('bee', 'POST', '/api/auth/2fa/verify', { code: '123456' });
    ok(r.status === 400, 'galat 2FA code -> 400');
    r = await req('bee', 'POST', '/api/auth/2fa/verify', { code: await totp(secret) });
    ok(r.status === 200, '2FA verify -> ok');
    r = await req('bee', 'GET', '/api/stats');
    ok(r.status === 200, '2FA ke baad API khuli');
    r = await req('bee', 'POST', '/api/auth/2fa/disable', { code: '000000' });
    ok(r.status === 400, '2FA disable ko sahi code chahiye');
    r = await req('bee', 'POST', '/api/auth/2fa/disable', { code: await totp(secret) });
    ok(r.status === 200, '2FA band');
    const beeCookieBefore = cookieOf('bee');
    r = await req('bee', 'POST', '/api/auth/logout-all');
    ok(r.status === 200, 'logout-all');
    r = await fetch(BASE + '/api/stats', { headers: { Cookie: beeCookieBefore } }).then(x => x.status);
    ok(r === 401, 'purana cookie ab kaam nahi karta (tokenVersion)');
    r = await req('a', 'POST', '/api/auth/admins/' + (await req('a', 'GET', '/api/auth/me')).data.admin.id + '/reset-password');
    ok(r.status === 400, 'apna password reset-password se nahi');

    /* ---------- D. leads ---------- */
    console.log('\n[D] leads');
    r = await req('a', 'PUT', '/api/train/config', { leadSkipWebsite: false, callingEnabled: true, maxParallel: 20, dailyCallLimit: 500, callGapSeconds: 0 });
    ok(r.status === 200, 'config update (owner)');
    r = await req('a', 'POST', '/api/leads/find', { category: 'electrician', city: 'Mancherial' });
    ok(r.status === 200 && r.data.saved === 12 && r.data.mock, 'find leads -> 12 mock', r.data);
    r = await req('a', 'POST', '/api/leads/find', { category: 'electrician' });
    ok(r.status === 400, 'find bina city -> 400');
    r = await req('a', 'GET', '/api/leads?limit=5');
    ok(r.status === 200 && r.data.total === 12 && r.data.leads.length === 5 && r.data.pages === 3 && r.data.counts.new === 12, 'list + pagination + counts', { total: r.data.total, pages: r.data.pages });
    r = await req('a', 'GET', '/api/leads?search=' + encodeURIComponent('sharma'));
    ok(r.status === 200 && r.data.total === 1 && /Sharma/.test(r.data.leads[0].name), 'search');
    r = await req('a', 'GET', '/api/leads?status=interested');
    ok(r.status === 200 && r.data.total === 0, 'status filter');
    r = await req('a', 'POST', '/api/leads', { name: 'Bad Phone', phone: '12345' });
    ok(r.status === 400, 'galat phone -> 400');
    r = await req('a', 'POST', '/api/leads', { name: 'Manual Kumar', phone: '9876512345', category: 'plumber', city: 'Ramagundam', notes: 'reference se' });
    ok(r.status === 200 && r.data.lead.source === 'manual' && r.data.lead.phone === '+919876512345', 'manual lead (+91 normalize)', r.data);
    const manualId = r.data.lead._id;
    r = await req('a', 'POST', '/api/leads', { name: 'Dup', phone: '9876512345' });
    ok(r.status === 409, 'duplicate phone -> 409');
    r = await req('a', 'PATCH', '/api/leads/' + manualId, { notes: 'updated notes', status: 'callback', callbackAt: new Date(Date.now() - 60000).toISOString() });
    ok(r.status === 200 && r.data.lead.status === 'callback' && r.data.lead.notes === 'updated notes', 'patch lead');
    r = await req('a', 'PATCH', '/api/leads/' + manualId, { status: 'weird' });
    ok(r.status === 400, 'galat status -> 400');
    r = await req('a', 'GET', '/api/leads/' + manualId);
    ok(r.status === 200 && r.data.lead.name === 'Manual Kumar' && Array.isArray(r.data.calls), 'lead detail');
    r = await req('a', 'GET', '/api/leads/000000000000000000000000');
    ok(r.status === 404, 'lead nahi mila -> 404');

    /* ---------- E. calls: saare personas ---------- */
    console.log('\n[E] call now - saare personas');
    const personas = (await req('a', 'GET', '/api/simulate/personas')).data;
    ok(personas.personas.length === 11, '11 personas listed', personas.personas.length);
    for (const p of personas.personas) {
      const lead = (await req('a', 'POST', '/api/leads', { name: `Lead ${p.id}`, phone: '9876' + String(200000 + Math.floor(Math.random() * 700000)), category: 'electrician', city: 'Mancherial' })).data.lead;
      const c = await req('a', 'POST', `/api/leads/${lead._id}/call`, { persona: p.id });
      const after = (await req('a', 'GET', '/api/leads/' + lead._id)).data;
      ok(c.status === 200 && c.data.simulated && c.data.outcome === p.outcome && (['no_answer', 'voicemail'].includes(p.id) ? c.data.rounds.length === 0 : c.data.rounds.length >= 1) && c.data.qa.score >= 0, `persona ${p.id} -> ${p.outcome}`, { got: c.data.outcome, want: p.outcome, rounds: c.data.rounds?.length });
      ok(after.calls.length === 1 && after.calls[0].outcome === p.outcome && after.calls[0].rounds.length === c.data.rounds.length && (c.data.rounds.length === 0 || after.calls[0].qa.checks.length > 0), `  call log + rounds + QA checks (${p.id})`);
    }
    const dncLead = (await req('a', 'GET', '/api/leads?status=dnc')).data.leads[0];
    r = await req('a', 'POST', `/api/leads/${dncLead._id}/call`, { force: true });
    ok(r.status === 409, 'DNC lead par call -> 409');
    r = await req('a', 'GET', '/api/dnc');
    ok(r.status === 200 && r.data.total >= 1 && r.data.list[0].source === 'customer', 'DNC list me customer entry');
    r = await req('a', 'POST', '/api/dnc', { phone: '9876509999', reason: 'admin test' });
    ok(r.status === 200 && r.data.phone === '+919876509999', 'DNC add');
    r = await req('a', 'POST', '/api/dnc/import', { phones: '9876509998, 9876509997' });
    ok(r.status === 200 && r.data.imported === 2, 'DNC import');
    r = await req('a', 'POST', '/api/leads', { name: 'Blocked', phone: '9876509999' });
    const blocked = r.data.lead;
    r = await req('a', 'POST', `/api/leads/${blocked._id}/call`, { force: true });
    ok(r.status === 409, 'Dnc list wala number -> 409');
    const dncId = (await req('a', 'GET', '/api/dnc?search=9876509999')).data.list[0]._id;
    r = await req('a', 'DELETE', '/api/dnc/' + dncId);
    ok(r.status === 200, 'DNC remove');
    r = await req('a', 'GET', '/api/calls?limit=10');
    ok(r.status === 200 && r.data.total >= 11 && r.data.calls[0].rounds === undefined, 'calls list (bina rounds)');
    const callId = (await req('a', 'GET', '/api/calls?outcome=interested&limit=1')).data.calls[0]._id;
    r = await req('a', 'GET', '/api/calls/' + callId);
    ok(r.status === 200 && r.data.call.rounds.length >= 1 && r.data.call.qa.checks.length > 0 && r.data.call.transcript.length > 0 && r.data.lead, 'call detail (rounds + QA + transcript + lead)');
    r = await req('a', 'GET', '/api/calls?outcome=interested');
    ok(r.status === 200 && r.data.calls.every(c => c.outcome === 'interested'), 'calls outcome filter');

    /* ---------- F. simulate + practice ---------- */
    console.log('\n[F] studio + practice');
    r = await req('a', 'POST', '/api/simulate', { persona: 'price_shopper', name: 'Studio Lead', category: 'dentist', city: 'Ramagundam', hasWebsite: true });
    ok(r.status === 200 && r.data.outcome === 'interested' && r.data.rounds.length > 4 && r.data.report.message.type === 'end-of-call-report', 'simulate preview (Vapi-shaped report)');
    r = await req('a', 'POST', '/api/simulate', { persona: 'nahi_hai' });
    ok(r.status === 200 && r.data.persona === 'interested', 'galat persona -> interested fallback');
    r = await req('a', 'POST', '/api/simulate/practice', { persona: 'ai_skeptic', name: 'Practice Lead', category: 'salon' });
    ok(r.status === 200 && r.data.outcome === 'callback' && r.data.leadId, 'practice call save', r.data);
    r = await req('a', 'GET', '/api/calls?practice=1');
    ok(r.status === 200 && r.data.total >= 1 && r.data.calls.every(c => c.isPractice), 'practice calls alag list me');
    r = await req('a', 'GET', '/api/calls');
    ok(r.data.calls.every(c => !c.isPractice), 'normal list me practice nahi');

    /* ---------- G. scheduler + followups + webhook ---------- */
    console.log('\n[G] scheduler, followups, webhook');
    r = await req('a', 'PUT', '/api/train/config', { dailyCallLimit: 500 });
    r = await req('a', 'POST', '/api/pipeline/tick', { force: true });
    ok(r.status === 200 && r.data.placed.length >= 1 && r.data.skipped !== 'calling_disabled', 'owner tick -> calls place', { placed: r.data.placed?.length, skipped: r.data.skipped });
    const stats = (await req('a', 'GET', '/api/stats')).data;
    ok(stats.leads.total >= 13 && stats.perDay.length === 14 && stats.outcomes.length === 8 && Array.isArray(stats.hotLeads), 'stats shape', { total: stats.leads.total });
    r = await req('a', 'GET', '/api/leads/export.csv', undefined, {}, true);
    const csvBytes = new Uint8Array(await r.arrayBuffer());
    const bom = csvBytes[0] === 0xEF && csvBytes[1] === 0xBB && csvBytes[2] === 0xBF;
    const csv = Buffer.from(csvBytes).toString('utf8');
    ok(r.status === 200 && (r.headers.get('content-type') || '').includes('text/csv') && bom && csv.includes('"Name","Phone"') && csv.split('\n').length >= 13, 'CSV export (BOM + header + rows)', { s: r.status, ct: r.headers.get('content-type'), bom, lines: csv.split('\n').length });
    r = await req('a', 'PUT', '/api/train/config', { dailyCallLimit: 1 });
    r = await req('a', 'POST', '/api/pipeline/tick', { force: true });
    ok(r.status === 200 && (r.data.skipped === 'daily_limit' || r.data.placed.length <= 1), 'daily limit respect', { skipped: r.data.skipped });
    await req('a', 'PUT', '/api/train/config', { dailyCallLimit: 500 });
    r = await req('a', 'POST', '/api/leads', { name: 'Followup Lead', phone: '9876644444' });
    const fuLead = r.data.lead;
    await req('a', 'PATCH', '/api/leads/' + fuLead._id, { status: 'callback', callbackAt: new Date(Date.now() - 1000).toISOString() });
    r = await req('a', 'POST', '/api/pipeline/followups', {});
    ok(r.status === 200 && r.data.queued >= 1, 'followups queue', r.data);
    ok((await req('a', 'GET', '/api/leads/' + fuLead._id)).data.lead.status === 'new', 'callback lead wapas new');
    // webhook (secret set hai)
    const wl = (await req('a', 'GET', '/api/leads?status=calling&limit=1')).data.leads[0] || (await req('a', 'GET', '/api/leads?limit=1')).data.leads[0];
    const report = { message: { type: 'end-of-call-report', call: { id: wl.callId || 'nope' }, metadata: { leadId: wl._id }, endedReason: 'customer-ended-call', startedAt: new Date(Date.now() - 60000).toISOString(), endedAt: new Date().toISOString(), cost: 0.12,
      artifact: { transcript: 'AI: Hello\nUser: Haan', messages: [{ role: 'bot', message: 'Hello sir, Global Admire ki AI sales assistant' }, { role: 'user', message: 'Haan boliye' }, { role: 'bot', message: 'Kya aapke paas 2 minute hain?' }, { role: 'user', message: 'Haan' }], structuredOutputs: { o: { result: { outcome: 'callback', callback_time: 'kal shaam 6 baje' } } } }, analysis: { summary: 'Kal shaam 6 baje callback.' } } };
    r = await req('a', 'POST', '/webhook/vapi', report);
    ok(r.status === 401, 'webhook bina secret -> 401');
    r = await req('a', 'POST', '/webhook/vapi', report, { 'X-Vapi-Secret': 'whsec_e2e' });
    ok(r.status === 200 && r.data.ok && r.data.outcome === 'callback', 'webhook sahi secret se process', r.data);
    ok((await req('a', 'GET', '/api/leads/' + wl._id)).data.lead.status === 'callback', 'webhook ke baad lead callback');
    r = await req('a', 'POST', '/webhook/vapi', { message: { type: 'end-of-call-report', call: { id: 'unknown_call' }, customer: { number: '+919999999999', name: 'Unknown' }, endedReason: 'voicemail', artifact: { transcript: 'VM' } } }, { 'X-Vapi-Secret': 'whsec_e2e' });
    ok(r.status === 200 && r.data.orphan === true, 'unknown call -> orphan log');
    r = await req('a', 'POST', '/webhook/vapi', { message: { type: 'function-call' } }, { 'X-Vapi-Secret': 'whsec_e2e' });
    ok(r.status === 200 && r.data.ignored === true, 'non-report message ignored');

    /* ---------- H. training / knowledge / config / health ---------- */
    console.log('\n[H] training, knowledge, config, health');
    const fd = new FormData();
    fd.append('file', new Blob(["Global Admire sales script. Hamesha Sir/Ma'am bolo. Price mat batao."], { type: 'text/plain' }), 'script.txt');
    fd.append('title', 'Sales script v2');
    r = await req('a', 'POST', '/api/train/docs', fd);
    ok(r.status === 200 && r.data.doc.content.includes('sales script') && r.data.doc.active, 'doc upload (txt)', r.data);
    const docId = r.data.doc._id;
    const fd2 = new FormData();
    fd2.append('file', new Blob(['\x00\x01\x02'], { type: 'application/octet-stream' }), 'x.txt');
    r = await req('a', 'POST', '/api/train/docs', fd2);
    ok(r.status === 400, 'readable text nahi -> 400');
    r = await req('a', 'GET', '/api/train/docs');
    ok(r.status === 200 && r.data.docs.length === 1 && r.data.builtIn.services === 11, 'docs list + built-in counts');
    r = await req('a', 'PATCH', '/api/train/docs/' + docId, { active: false });
    ok(r.status === 200 && r.data.doc.active === false, 'doc deactivate');
    r = await req('a', 'POST', '/api/train/preview', { name: 'Sharma Electricals', category: 'electrician', city: 'Mancherial' });
    ok(r.status === 200 && r.data.systemPrompt.includes('Global Admire') && r.data.systemPrompt.includes('DISCOVERY QUESTIONS') && r.data.greeting.length > 10 && r.data.service, 'prompt preview', { service: r.data.service });
    r = await req('a', 'GET', '/api/train/knowledge');
    ok(r.status === 200 && r.data.builtIn.services.length === 11 && r.data.effective.services.length === 11, 'knowledge get');
    r = await req('a', 'PUT', '/api/train/knowledge', { services: [{ name: 'SEO Pro', desc: 'Advanced SEO' }, { name: '', desc: '' }] });
    ok(r.status === 400, 'knowledge validation (name zaroori)');
    r = await req('a', 'PUT', '/api/train/knowledge', { services: [{ key: 'seo', name: 'SEO Pro', desc: 'Advanced SEO' }], companyFacts: ['2019 se Mancherial me'] });
    ok(r.status === 200 && r.data.effective.services.length === 1 && r.data.effective.services[0].name === 'SEO Pro' && r.data.effective.companyFacts.length === 1, 'knowledge override save');
    r = await req('a', 'GET', '/api/train/knowledge');
    ok(r.data.overrides.services.length === 1 && r.data.overrides.packages.length === 0, 'overrides sirf changed tabs me');
    r = await req('a', 'POST', '/api/train/knowledge/reset', {});
    ok(r.status === 200 && r.data.effective.services.length === 11, 'knowledge reset');
    r = await req('a', 'PUT', '/api/train/config', { callStartHour: 20, callEndHour: 10 });
    ok(r.status === 400, 'end <= start -> 400');
    r = await req('a', 'PUT', '/api/train/config', { aiDisclosure: 'on_ask', callDays: [1, 1, 2], maxAttempts: 4 });
    ok(r.status === 200 && r.data.config.aiDisclosure === 'on_ask' && r.data.config.callDays.join() === '1,2' && r.data.config.maxAttempts === 4, 'config valid update');
    r = await req('a', 'POST', '/api/simulate', { persona: 'interested', aiDisclosure: 'upfront' });
    ok(r.status === 200 && r.data.rounds[0].agent.includes('AI sales assistant'), 'upfront disclosure greeting');
    r = await req('a', 'GET', '/api/pipeline/health');
    ok(r.status === 200 && r.data.checks.length === 8 && r.data.checks.find(c => c.id === 'db').status === 'ok' && r.data.checks.find(c => c.id === 'auth').status === 'ok', 'pipeline health', r.data.checks.map(c => c.id + ':' + c.status));
    r = await req('a', 'GET', '/api/system/info');
    ok(r.status === 200 && r.data.testMode === true && r.data.flags.apiKey === true && r.data.flags.webhookSecret === true && r.data.flags.vapi === false, 'system info');
    r = await req('a', 'GET', '/api/audit?limit=20');
    ok(r.status === 200 && r.data.items.length >= 10 && r.data.items[0].action, 'audit log');
    r = await req('vee', 'GET', '/api/audit');
    ok(r.status === 403, 'viewer audit -> 403', { s: r.status, d: r.data });
    r = await req('a', 'POST', '/api/pipeline/notify-test', {});
    ok(r.status === 200 && r.data.configured === false, 'telegram test (not configured)');

    /* ---------- I. SSE ---------- */
    console.log('\n[I] SSE + demo login');
    const sseRes = await new Promise((resolve) => {
      const httpReq = http.get(BASE + '/api/events', { headers: { Cookie: cookieOf('a') } }, (res) => { let d = ''; res.on('data', (c) => { d += c; if (d.includes('connected')) { res.destroy(); resolve({ status: res.statusCode, ct: res.headers['content-type'], d }); } }); }); httpReq.on('error', () => resolve({ status: 0 })); });
    ok(sseRes.status === 200 && sseRes.ct === 'text/event-stream' && sseRes.d.includes(': connected'), 'SSE stream khula', sseRes);
    r = await req('demo', 'POST', '/api/auth/test-login', { role: 'viewer' });
    ok(r.status === 200 && r.data.admin.role === 'viewer' && r.data.admin.authProvider === 'test', 'demo login viewer');
    r = await req('demo', 'POST', '/api/auth/test-login', { role: 'owner' });
    ok(r.status === 200 && r.data.admin.role === 'owner', 'demo login owner');
    r = await req('a', 'DELETE', '/api/leads/' + manualId);
    ok(r.status === 200, 'lead delete');
    r = await req('a', 'GET', '/api/nothing');
    ok(r.status === 404 && r.data.error === 'not_found', 'unknown api -> 404 json');
    r = await req('a', 'DELETE', '/api/train/docs/' + docId);
    ok(r.status === 200, 'doc delete');
  } finally {
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 1500);
    await pgdb.stop();
  }
  console.log(`\nE2E RESULT: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('E2E CRASH', e); process.exit(2); });
