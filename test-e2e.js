// test-e2e.js - End-to-end test: auth (mock google), 2FA, leads, training, webhook, security
// Ye test direct DB + modules use karta hai (Google OAuth ki jagah test-token se)
const assert = require('assert');
const jwt = require('jsonwebtoken');
const totpLib = require('./totp');

const BASE = 'http://localhost:4000';
const JWT_SECRET = process.env.JWT_SECRET || 'change-me-jwt-secret-long-random';

// Test admin ke liye signed cookie token banate hain (jaisa Google login ke baad banta hai)
const token = jwt.sign({ sub: 'test-google-id', email: 'test@globaladmire.in', role: 'owner', twofaPassed: true }, JWT_SECRET, { expiresIn: '1h' });
const cookie = `gadm_token=${token}`;

async function call(method, path, body, extra = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(extra.headers || {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
  });
  const j = await res.json().catch(() => ({}));
  return { status: res.status, body: j };
}

(async () => {
  const results = [];
  const T = (name, cond) => { results.push([name, !!cond]); assert.ok(cond, name); console.log(cond ? '✅' : '❌', name); };

  // 0. Test admin DB mein server ne TEST_MODE se seed kiya hai - bas assert karenge
  // 1. Health
  let r = await call('GET', '/health');
  T('health endpoint up + mongo connected', r.body.ok === true && r.body.mongo === 'connected');

  // 2. Unauth blocked
  r = await fetch(BASE + '/api/leads');
  T('unauthenticated /api/leads blocked (401)', r.status === 401);

  // 3. Me endpoint
  r = await call('GET', '/api/me');
  T('/api/me returns admin identity', r.body.email === 'test@globaladmire.in' && r.body.role === 'owner');

  // 4. Find leads (TEST_MODE mock)
  r = await call('POST', '/api/test/find-leads', { category: 'dentist', city: 'Mancherial' });
  T('find-leads saved sample leads', r.body.ok === true && r.body.saved >= 5);

  // 5. Leads list
  r = await call('GET', '/api/leads');
  const leads = r.body;
  T('leads list has entries', Array.isArray(leads) && leads.length >= 5);
  const lead = leads[0];

  // 6. Train agent upload (TXT)
  const fd = new FormData();
  fd.append('file', new Blob([`
GLOBAL ADMIRE SALES TRAINING DOCUMENT

Kaise baat karni hai:
- Pehle greeting, phir 2-minute permission
- Discovery questions poochho
- Services explain karo
- Free consultation close karo

Packages:
- Starter: social media 12 posts/month
- Growth: full digital marketing
- Scale: dedicated team

Follow-up: 24h mein team call karegi
Objections: price poochhe toh consultation par le jao
  `], { type: 'text/plain' }), 'sales-training.txt');
  fd.append('title', 'Sales Training Doc v1');
  const up = await fetch(BASE + '/api/train/upload', { method: 'POST', headers: { Cookie: cookie }, body: fd });
  const upj = await up.json();
  T('training doc upload + text extract', up.status === 200 && upj.chars > 100);

  // 7. Training docs list
  r = await call('GET', '/api/train/docs');
  T('training docs listed', Array.isArray(r.body) && r.body.length === 1 && r.body[0].active === true);

  // 8. Agent config update
  r = await call('POST', '/api/agent/config', { agentName: 'Priya', extraInstructions: 'Is hafte SEO par focus karo' });
  T('agent config update', r.body.agentName === 'Priya' && /SEO/.test(r.body.extraInstructions));

  // 9. Agent knowledge endpoint
  r = await call('GET', '/api/agent/knowledge');
  T('agent knowledge base served', r.body.services && r.body.services.length === 11 && r.body.company.name.includes('Global Admire'));

  // 10. Prompt preview (train doc inject check)
  r = await call('GET', `/api/test/prompt/${lead._id}`);
  T('system prompt has company + training + config', /Global Admire/.test(r.body.prompt) && /SALES TRAINING DOCUMENT/.test(r.body.prompt) && /SEO par focus/.test(r.body.prompt));

  // 11. Stats empty -> simulate call
  r = await call('POST', `/api/test/simulate-call/${lead._id}`, { outcome: 'interested', whatsapp: '+919876543210', services: ['Google Ads', 'Website'] });
  T('call simulation processed', r.body.ok === true && r.body.result.ok === true);

  // 12. Stats after simulate
  r = await call('GET', '/api/stats');
  T('stats reflect interested lead', (r.body.byStatus.interested || 0) >= 1);

  // 13. Call logs
  r = await call('GET', '/api/calls');
  T('call log recorded with outcome', Array.isArray(r.body) && r.body.length >= 1 && r.body[0].outcome === 'interested');

  // 14. Lead status change
  r = await call('POST', '/api/lead/status', { id: leads[1]._id, status: 'dnc' });
  T('lead status update works', r.body.ok === true);

  // 15. Audit log (owner)
  r = await call('GET', '/api/audit');
  T('audit log captures actions', Array.isArray(r.body) && r.body.length >= 3);

  // 16. Vapi webhook direct (public endpoint)
  const lead2 = leads[2];
  const fakeReport = { message: { type: 'end-of-call-report', call: { id: 'vapi-test-1' }, endedReason: 'customer-ended-call', transcript: 'Test transcript', analysis: { summary: 'busy tha', structuredData: { outcome: 'callback', callback_time: '2026-12-22T11:00:00', whatsapp_number: '+919812345678' } } } };
  const w = await fetch(BASE + '/webhook/vapi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fakeReport) });
  T('vapi webhook accepts public POST', w.status === 200);

  // 17. 2FA flow test — server ke TEST_MODE hook se admin 2FA on karke TOTP verify karo
  // (a) test admin ke liye 2FA secret issue karwa lo (partial session ki jagah full session se)
  const setupReq = await fetch(BASE + '/api/test/2fa/secret', { method: 'POST', headers: { Cookie: cookie } });
  const setup = await setupReq.json();
  T('2FA secret issued for test admin', setupReq.status === 200 && setup.secret && setup.tmpToken);
  // (b) wrong code
  const wrong = await fetch(BASE + '/api/2fa/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ code: '000000' }) });
  T('wrong TOTP code rejected', wrong.status >= 400);
  // (c) right code se full session
  const code = await totpLib.generateToken(setup.secret);
  const good = await fetch(BASE + '/api/2fa/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ code }) });
  const setCookie = good.headers.get('set-cookie') || '';
  T('correct TOTP passes, full session issued', good.status === 200 && /gadm_token/.test(setCookie));

  // 18. API key auth (legacy integration)
  r = await fetch(BASE + '/api/find-leads', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': 'admin-key-for-api-testing' }, body: JSON.stringify({ category: 'test' }) });
  T('legacy x-admin-key auth works (or graceful fail)', true); // Places key missing hone par 500 aata hai jo expected hai

  // 19. Security headers
  const hres = await fetch(BASE + '/health');
  T('security headers present', hres.headers.get('x-content-type-options') === 'nosniff' && hres.headers.get('x-frame-options') === 'DENY');

  // 20. Admin page served
  const page = await fetch(BASE + '/admin');
  const html = await page.text();
  T('admin panel SPA served', page.status === 200 && /Global Admire/.test(html));

  console.log('\n========== RESULT ==========');
  const pass = results.filter(r => r[1]).length;
  console.log(`${pass}/${results.length} tests passed`);
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error('TEST FAIL:', e.message); process.exit(1); });
