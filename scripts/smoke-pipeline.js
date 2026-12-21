// smoke-pipeline.js - in-memory Mongo par pipeline (lead finder, scheduler, retry, reaper, followups, webhook shapes) test
process.env.TEST_MODE = 'true';
process.env.JWT_SECRET = 'x'.repeat(40);
const path = require('path').resolve(process.argv[2] || require('path').join(__dirname, '..'));
const { MongoMemoryServer } = require(path + '/node_modules/mongodb-memory-server');
const mongoose = require(path + '/node_modules/mongoose');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => { if (cond) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra === undefined ? '' : JSON.stringify(extra)); } };

(async () => {
  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const { Lead, CallLog, Dnc, AgentConfig } = require(path + '/models');
  const P = require(path + '/pipeline');
  const C = require(path + '/conversation');

  /* 1. classifyEndedReason */
  console.log('\n[1] endedReason classification');
  const table = [
    ['customer-did-not-answer', 'no_answer'], ['silence-timed-out', 'no_answer'], ['twilio-reported-customer-misdialed', 'no_answer'], ['call.dial-timeout', 'no_answer'],
    ['voicemail', 'voicemail'], ['customer-busy', 'busy'],
    ['customer-ended-call', 'completed'], ['assistant-ended-call', 'completed'], ['exceeded-max-duration', 'completed'],
    ['call.start.error-401-authorization', 'failed'], ['pipeline-error-llm-failed', 'failed'], ['manually-canceled', 'failed'], ['worker-shutdown', 'failed'], ['twilio-failed', 'failed'], ['vonage-rejected', 'failed'], ['500-server-error', 'failed'],
  ];
  for (const [r, want] of table) ok(P.classifyEndedReason(r) === want, `${r} -> ${want}`, P.classifyEndedReason(r));

  /* 2. parseReport - naya + purana shape */
  console.log('\n[2] parseReport shapes');
  const newShape = { type: 'end-of-call-report', call: { id: 'c_new' }, endedReason: 'customer-ended-call', startedAt: '2026-12-21T08:00:00Z', endedAt: '2026-12-21T08:02:30Z', cost: 0.21,
    artifact: { transcript: 'AI: Hello\nUser: Haan boliye', messages: [{ role: 'bot', message: 'Hello, main Priya bol rahi hoon Global Admire ki AI sales assistant', time: 1, secondsFromStart: 1 }, { role: 'user', message: 'Haan boliye', time: 3, secondsFromStart: 3 }, { role: 'bot', message: 'Kya aapke paas 2 minute hain?', time: 4, secondsFromStart: 4 }, { role: 'user', message: 'Haan', time: 5, secondsFromStart: 5 }],
      structuredOutputs: { outcome: { name: 'outcome', result: { outcome: 'callback', callback_time: 'kal shaam 6 baje', whatsapp_number: '+919876543210', services_wanted: ['SEO'] } } } },
    analysis: { summary: 'Customer ne kal shaam 6 baje callback mangi.' } };
  const a = P.parseReport(newShape);
  ok(a.callId === 'c_new' && a.category === 'completed' && a.outcome === 'callback' && a.structured.whatsapp_number === '+919876543210', 'naya shape (artifact.structuredOutputs)', a);
  ok(a.durationSeconds === 150, 'duration startedAt/endedAt se', a.durationSeconds);
  ok(a.rounds.length === 2 && a.rounds[0].stage === 'greeting' && a.rounds[1].stage === 'permission', 'classifier rounds (bot+user = 1 round) ban gaye', a.rounds.map(r => r.stage));
  const legacy = { type: 'end-of-call-report', call: { id: 'c_old' }, endedReason: 'customer-ended-call', transcript: 'AI: Namaste\nUser: Nahi chahiye', summary: 'purana summary', durationSeconds: 42, structuredData: { outcome: 'not_interested' } };
  const b = P.parseReport(legacy);
  ok(b.callId === 'c_old' && b.outcome === 'not_interested' && b.summary === 'purana summary' && b.durationSeconds === 42 && b.transcript.includes('Namaste'), 'purana shape (transcript/structuredData/summary)', b);
  const legacy2 = { type: 'end-of-call-report', call: { id: 'c_old2' }, endedReason: 'customer-ended-call', analysis: { summary: 's', structuredData: { outcome: 'interested', callback_time: 'monday 11am' } } };
  const c2 = P.parseReport(legacy2);
  ok(c2.outcome === 'interested' && c2.summary === 's', 'legacy analysisPlan shape (analysis.structuredData)', c2);

  /* 3. webhook secret */
  console.log('\n[3] webhook secret');
  process.env.VAPI_WEBHOOK_SECRET = 'whsec_test123';
  ok(P.webhookAuthorized({ headers: { 'x-vapi-secret': 'whsec_test123' } }) === true, 'sahi X-Vapi-Secret header -> authorized');
  ok(P.webhookAuthorized({ headers: { authorization: 'Bearer whsec_test123' } }) === true, 'sahi Bearer header -> authorized');
  ok(P.webhookAuthorized({ headers: { 'x-vapi-secret': 'galat' } }) === false, 'galat secret -> rejected');
  ok(P.webhookAuthorized({ headers: {} }) === false, 'header nahi -> rejected');
  delete process.env.VAPI_WEBHOOK_SECRET;
  ok(P.webhookAuthorized({ headers: {} }) === true, 'secret set nahi -> open (warn)',
  );

  /* 4. buildVapiPayload */
  console.log('\n[4] Vapi call payload');
  const cfg = await P.getAgentConfig();
  const lead0 = { _id: '64b000000000000000000001', name: 'Test Lead', phone: '+919876543210', category: 'electrician', city: 'Mancherial' };
  process.env.VAPI_WEBHOOK_SECRET = 'whsec_abc'; process.env.PUBLIC_URL = 'https://caller.example.com'; process.env.VAPI_STRUCTURED_OUTPUT_ID = 'so_123';
  const payload = P.buildVapiPayload(lead0, cfg, 'SYSTEM PROMPT', 'Namaste');
  ok(payload.assistant.server.url === 'https://caller.example.com/webhook/vapi' && payload.assistant.server.headers['X-Vapi-Secret'] === 'whsec_abc', 'server.url + X-Vapi-Secret header');
  ok(payload.customer.number === '+919876543210' && payload.assistant.firstMessage === 'Namaste' && payload.assistant.model.messages[0].content === 'SYSTEM PROMPT', 'customer/firstMessage/system prompt');
  ok(JSON.stringify(payload.assistant.analysisPlan.structuredDataSchema) === JSON.stringify(P.OUTCOME_SCHEMA), 'legacy analysisPlan schema');
  ok(payload.assistant.artifactPlan && payload.assistant.artifactPlan.structuredOutputIds[0] === 'so_123', 'naya artifactPlan.structuredOutputIds');
  ok(payload.metadata && payload.metadata.leadId === String(lead0._id), 'metadata.leadId');
  delete process.env.VAPI_STRUCTURED_OUTPUT_ID;
  const payload2 = P.buildVapiPayload(lead0, cfg, 'sp', 'hi');
  ok(!payload2.assistant.artifactPlan, 'artifactPlan sirf env set ho toh');

  /* 5. findLeads (TEST_MODE mock) */
  console.log('\n[5] findLeads');
  const cfg0 = await P.getAgentConfig();
  cfg0.leadSkipWebsite = false; await cfg0.save(); // website wale bhi (default config skip karta hai)
  const fl = await P.findLeads({ category: 'electrician', city: 'Mancherial' });
  ok(fl.mock === true && fl.saved === 12, '12 mock leads save hue', fl);
  ok((await Lead.countDocuments()) === 12 && (await Lead.find({ source: 'test' })).length === 12, 'Lead collection me 12 test leads');
  const fl2 = await P.findLeads({ category: 'electrician', city: 'Mancherial' });
  ok(fl2.saved === 0 && fl2.skipped === 12, 'dobara find -> duplicate skip');
  await P.findLeads({ category: 'plumber', city: 'Ramagundam' });
  ok((await Lead.countDocuments()) === 24, 'doosri category/city -> 24 leads');
  await Lead.deleteMany({ city: 'Ramagundam' });
  const cfg2 = await P.getAgentConfig();
  cfg2.leadSkipWebsite = true; await cfg2.save();
  const fl3 = await P.findLeads({ category: 'plumber', city: 'Ramagundam' });
  ok(fl3.saved === 9 && fl3.skipped === 3, 'leadSkipWebsite=true (default) -> 3 website wale skip', fl3);
  await Lead.deleteMany({ city: 'Ramagundam' });
  cfg2.leadSkipWebsite = false; await cfg2.save();
  try { await P.findLeads({ category: 'x' }); ok(false, 'city ke bina error'); } catch (e) { ok(e.status === 400, 'city ke bina 400'); }

  /* 6. scheduler: saare leads ko calls lagao */
  console.log('\n[6] scheduler ticks');
  Object.assign(cfg, { callingEnabled: true, maxParallel: 10, dailyCallLimit: 100, callGapSeconds: 0, maxAttempts: 3, leadSkipWebsite: false });
  await cfg.save();
  const now = new Date('2026-12-21T08:00:00Z'); // IST 13:30, Monday
  const t1 = await P.callNext({ now });
  ok(t1.placed.length === 10 && t1.reaped === 0, 'pehla tick: maxParallel (10) calls', { placed: t1.placed.length, skipped: t1.skipped });
  const t2 = await P.callNext({ now: new Date(now.getTime() + 60000) });
  ok(t2.placed.length === 2, 'doosra tick: bache 2 calls', t2.placed.length);
  const statuses = {};
  for (const l of await Lead.find()) statuses[l.status] = (statuses[l.status] || 0) + 1;
  console.log('   statuses:', JSON.stringify(statuses), 'personas:', t1.placed.concat(t2.placed).map(x => x.persona).join(','));
  const personasUsed = new Set(t1.placed.concat(t2.placed).map(x => x.persona));
  ok(personasUsed.size >= 6, 'rotation se kam se kam 6 alag personas', [...personasUsed]);
  ok((await Lead.countDocuments({ status: 'new', $or: [{ nextCallAt: null }, { nextCallAt: { $exists: false } }] })) === 0, 'koi lead bina nextCallAt ke "new" me nahi');
  ok((await CallLog.countDocuments({ mode: 'simulated' })) === 12, '12 CallLogs (simulated)');
  const dncLeads = await Lead.find({ status: 'dnc' });
  ok(dncLeads.length >= 1 && (await Dnc.countDocuments()) >= 1, 'DNC entry bani (dnd persona)', { dncLeads: dncLeads.length, dnc: await Dnc.countDocuments() });
  ok(dncLeads.length === (await Dnc.countDocuments()), 'har dnc lead Dnc list me');
  const t3 = await P.callNext({ now: new Date(now.getTime() + 120000) });
  ok(t3.placed.length === 0 && t3.skipped === 'no_leads', 'teesra tick: no_leads', t3.skipped);

  /* 7. retry schedule + nextCallAt */
  console.log('\n[7] retry / nextCallAt');
  const na = await Lead.findOne({ status: 'new', lastOutcome: 'no_answer' });
  ok(!!na && na.nextCallAt && Math.abs(na.nextCallAt.getTime() - (now.getTime() + 24 * 3600000)) <= 60000, 'no_answer -> 24h baad retry', na && na.nextCallAt);
  ok(na && na.attempts === 1, 'attempts = 1');
  // scheduleRetry (pure) table: busy 2h, failed 15 min, maxAttempts -> failed
  const mk = (o) => Object.assign({ attempts: 0, status: 'calling' }, o);
  const s1 = mk({}); ok(P.scheduleRetry(s1, 'busy', cfg, now) === true && s1.nextCallAt.getTime() === now.getTime() + 2 * 3600000 && s1.status === 'new', 'scheduleRetry busy -> +2h');
  const s2 = mk({}); ok(P.scheduleRetry(s2, 'failed', cfg, now) === true && s2.nextCallAt.getTime() === now.getTime() + 15 * 60000, 'scheduleRetry failed -> +15 min');
  const s3 = mk({}); ok(P.scheduleRetry(s3, 'no_answer', cfg, now) === true && s3.nextCallAt.getTime() === now.getTime() + 24 * 3600000, 'scheduleRetry no_answer -> +24h');
  const s4 = mk({ attempts: 3 }); ok(P.scheduleRetry(s4, 'no_answer', cfg, now) === false && s4.status === 'failed' && s4.nextCallAt === undefined, 'attempts>=max -> failed');
  const t4 = await P.callNext({ now: new Date(now.getTime() + 3600000) });
  ok(t4.placed.length === 0 && t4.skipped === 'no_leads', '1h baad: koi retry due nahi', t4.skipped);
  const dueCount = await Lead.countDocuments({ status: 'new', nextCallAt: { $lte: new Date(now.getTime() + 24 * 3600000 + 1000) } });
  const t5 = await P.callNext({ now: new Date(now.getTime() + 24 * 3600000 + 1000) });
  ok(t5.placed.length === dueCount && dueCount >= 1, '24h baad: saare due no-answer retries', { placed: t5.placed.length, dueCount });
  const retried = await Lead.findById(t5.placed[0].id);
  ok(retried.attempts === 2, 'retry ke baad attempts 2');
  // no-answer 3 baar -> failed
  const naLead = await Lead.create({ placeId: 'na-test', name: 'No Answer Co', phone: '+919900000001', source: 'test', status: 'new' });
  let t = now;
  for (let i = 0; i < 3; i++) {
    await Lead.updateOne({ _id: naLead._id }, { $set: { status: 'new', nextCallAt: null } });
    const tick = await P.callNext({ now: t });
    const got = tick.placed.find(x => x.id === String(naLead._id));
    if (got) {
      const after = await Lead.findById(naLead._id);
      console.log(`   attempt ${after.attempts}: ${got.outcome} -> ${after.status} next=${after.nextCallAt ? after.nextCallAt.toISOString() : '-'}`);
    } else console.log('   (lead not picked:', tick.skipped, ')');
    t = new Date(t.getTime() + 24 * 3600000 + 60000);
  }
  const naAfter = await Lead.findById(naLead._id);
  ok(naAfter.attempts >= 3 && ['failed', 'new', 'callback', 'interested', 'not_interested', 'dnc'].includes(naAfter.status), '3 attempts ke baad status valid', { attempts: naAfter.attempts, status: naAfter.status });

  /* 8. maxAttempts guard */
  console.log('\n[8] maxAttempts guard');
  const mx = await Lead.create({ placeId: 'max-test', name: 'Max Attempts', phone: '+919900000002', source: 'test', status: 'new', attempts: 3 });
  const t6 = await P.callNext({ now: new Date(now.getTime() + 7 * 86400000), force: true });
  ok(!t6.placed.find(x => x.id === String(mx._id)), 'attempts >= maxAttempts wala lead pick nahi hota');

  /* 9. stale call reaper */
  console.log('\n[9] stale reaper');
  const stale = await Lead.create({ placeId: 'stale-test', name: 'Stale Co', phone: '+919900000003', source: 'test', status: 'calling', calledAt: new Date(now.getTime() - 30 * 60000), attempts: 1 });
  const reaped = await P.reapStaleCalls(cfg, new Date(now.getTime() + 31 * 60000));
  const staleAfter = await Lead.findById(stale._id);
  ok(reaped === 1 && staleAfter.status === 'new' && (await CallLog.countDocuments({ leadId: stale._id, mode: 'stale' })) === 1, '30 min purani calling -> reaped + stale CallLog', { reaped, status: staleAfter.status });

  /* 10. followups */
  console.log('\n[10] followups');
  const cb = await Lead.create({ placeId: 'cb-test', name: 'Callback Co', phone: '+919900000004', source: 'test', status: 'callback', callbackAt: new Date(now.getTime() - 60000), callbackTime: 'kal shaam 6 baje', attempts: 1 });
  const cbFuture = await Lead.create({ placeId: 'cb-future', name: 'Future CB', phone: '+919900000005', source: 'test', status: 'callback', callbackAt: new Date(now.getTime() + 86400000), attempts: 1 });
  const cbLegacy = await Lead.create({ placeId: 'cb-legacy', name: 'Legacy CB', phone: '+919900000006', source: 'test', status: 'callback', callbackTime: 'kal subah 10 baje', attempts: 1 });
  const fu = await P.processFollowups(new Date(now.getTime()));
  ok(fu.queued === 1, '1 due callback queue me wapas', fu);
  const cbAfter = await Lead.findById(cb._id); const cbfAfter = await Lead.findById(cbFuture._id); const cblAfter = await Lead.findById(cbLegacy._id);
  ok(cbAfter.status === 'new' && !cbAfter.nextCallAt, 'due callback -> new');
  ok(cbfAfter.status === 'callback', 'future callback callback hi rehta hai');
  ok(cblAfter.status === 'callback' && cblAfter.callbackAt, 'legacy callbackTime parse ho gaya', cblAfter.callbackAt);
  // daily limit
  console.log('\n[11] daily limit / window');
  Object.assign(cfg, { dailyCallLimit: 1, maxParallel: 5 }); await cfg.save();
  await Lead.updateMany({ isPractice: { $ne: true }, status: { $in: ['new', 'calling'] } }, { $set: { status: 'called' } });
  await CallLog.deleteMany({});
  await Lead.updateMany({ _id: { $in: [naLead._id, stale._id] } }, { $set: { status: 'new', nextCallAt: null, attempts: 0 } });
  const d1 = await P.callNext({ now, force: true });
  ok(d1.placed.length === 1, 'dailyCallLimit=1 -> 1 call', d1.placed.length);
  const d2 = await P.callNext({ now, force: true });
  ok(d2.placed.length === 0 && d2.skipped === 'daily_limit', 'agla tick daily_limit', d2.skipped);
  await Lead.updateMany({}, { $set: { status: 'called' } });
  Object.assign(cfg, { dailyCallLimit: 100, maxParallel: 5 }); await cfg.save();
  // window
  Object.assign(cfg, { callStartHour: 10, callEndHour: 19, callDays: [1, 2, 3, 4, 5, 6] }); await cfg.save();
  const night = new Date('2026-12-21T18:00:00Z'); // IST 23:30
  ok(P.callingWindow(cfg, night).reason === 'outside_hours', 'IST 23:30 -> outside_hours', P.callingWindow(cfg, night));
  const sunday = new Date('2026-12-27T08:00:00Z'); // IST Sunday 13:30
  ok(P.callingWindow(cfg, sunday).reason === 'non_calling_day', 'Sunday -> non_calling_day');
  const day = new Date('2026-12-21T08:00:00Z');
  ok(P.callingWindow(cfg, day).open === true, 'Monday 13:30 IST -> open');
  cfg.callingEnabled = false; await cfg.save();
  ok((await P.callNext({ now: day, force: true })).skipped === 'calling_disabled', 'callingEnabled=false -> skipped');
  cfg.callingEnabled = true; await cfg.save();

  /* 12. callNow + DNC guard */
  console.log('\n[12] callNow + DNC guard');
  const cn = await Lead.create({ placeId: 'cn-test', name: 'Call Now Co', phone: '+919900000007', source: 'test', status: 'new' });
  const r1 = await P.callNow(cn._id, { persona: 'interested', by: 'tester' });
  ok(r1.simulated === true && r1.outcome === 'interested', 'callNow interested persona -> interested', r1);
  const cnAfter = await Lead.findById(cn._id);
  ok(cnAfter.status === 'interested' && cnAfter.attempts === 1 && cnAfter.qaScore >= 70, 'lead interested, attempts 1, QA>=70', { s: cnAfter.status, qa: cnAfter.qaScore });
  const dncPhone = dncLeads[0].phone;
  let err = null; try { await P.callNow(dncLeads[0]._id, { force: true }); } catch (e) { err = e; }
  ok(err && err.status === 409, 'DNC lead par callNow -> 409');
  const fresh = await Lead.create({ placeId: 'dnc-fresh', name: 'DNC Fresh', phone: '+919900000008', source: 'test', status: 'new' });
  await P.addToDnc(fresh.phone, { reason: 'admin', source: 'admin', addedBy: 'owner' });
  err = null; try { await P.callNow(fresh._id, { force: true }); } catch (e) { err = e; }
  ok(err && err.status === 409 && (await Lead.findById(fresh._id)).status === 'dnc', 'Dnc list me number -> 409 + lead dnc');
  const r2 = await P.callNow(cn._id, { persona: 'not_interested', force: true });
  ok(r2.outcome === 'not_interested', 'not_interested persona');
  const r3 = await P.callNow(cn._id, { persona: 'dnd', force: true });
  ok(r3.outcome === 'dnc' && !!(await Dnc.findOne({ phone: cn.phone })), 'dnc persona -> Dnc entry', r3);
  const naLead2 = await Lead.create({ placeId: 'cn-na', name: 'No Answer Now', phone: '+919900000017', source: 'test', status: 'new' });
  const r4 = await P.callNow(naLead2._id, { persona: 'no_answer', force: true });
  const cn4 = await Lead.findById(naLead2._id);
  ok(r4.outcome === 'no_answer' && cn4.status === 'new' && cn4.nextCallAt, 'no_answer -> retry scheduled', { o: r4.outcome, s: cn4.status });

  /* 13. webhook shapes (live path) */
  console.log('\n[13] webhook processing');
  const wl = await Lead.create({ placeId: 'wl-test', name: 'Webhook Lead', phone: '+919900000009', source: 'test', status: 'calling', callId: 'c_new', attempts: 1 });
  const live = await P.handleVapiWebhook(newShape);
  const wlAfter = await Lead.findById(wl._id);
  ok(live.ok && live.outcome === 'callback' && wlAfter.status === 'callback' && wlAfter.callbackAt && wlAfter.summary === 'Customer ne kal shaam 6 baje callback mangi.', 'live shape callId se lead mila -> callback + summary', { live, status: wlAfter.status });
  const logLive = await CallLog.findById(live.callLogId);
  ok(logLive.mode === 'live' && logLive.structured.outcome === 'callback' && logLive.rounds.length >= 2 && logLive.qa.score > 0, 'CallLog live banaya (rounds+QA)', { mode: logLive.mode, rounds: logLive.rounds.length, qa: logLive.qa.score });
  const wl2 = await Lead.create({ placeId: 'wl2-test', name: 'Webhook 2', phone: '+919900000010', source: 'test', status: 'calling', attempts: 1 });
  const viaMeta = await P.handleVapiWebhook({ ...newShape, call: { id: 'call_meta' }, metadata: { leadId: String(wl2._id) } });
  ok(viaMeta.ok && (await Lead.findById(wl2._id)).status === 'callback', 'metadata.leadId fallback');
  const orphan = await P.handleVapiWebhook({ ...legacy, call: { id: 'call_unknown' }, customer: { number: '+919999999999', name: 'Unknown' } });
  const orphanLog = await CallLog.findById(orphan.callLogId);
  ok(orphan.orphan === true && orphanLog.orphan === true && orphanLog.leadId === null && orphanLog.transcript, 'unknown call -> orphan CallLog (transcript saved)');
  const dncW = await P.handleVapiWebhook({ type: 'end-of-call-report', call: { id: 'x' }, endedReason: 'customer-ended-call', analysis: { structuredData: { outcome: 'interested' } }, artifact: { messages: [{ role: 'bot', message: 'Hello' }, { role: 'user', message: 'Haan' }, { role: 'user', message: 'Dobara call mat karna, number hata do' }] } }, { leadId: String(wl2._id) });
  ok(dncW.outcome === 'dnc' && (await Lead.findById(wl2._id)).status === 'dnc', 'structured "interested" par transcript me DNC -> dnc');
  const noAns = await P.handleVapiWebhook({ type: 'end-of-call-report', call: { id: 'x' }, endedReason: 'customer-did-not-answer', artifact: { structuredOutputs: { o: { result: { outcome: 'interested' } } } } }, { leadId: String(wl._id) });
  const noAnsLead = await Lead.findById(wl._id);
  ok(noAns.outcome === 'no_answer' && noAnsLead.status === 'new', 'no-answer endedReason structured outcome ko override karta hai');
  const niW = await P.handleVapiWebhook({ type: 'end-of-call-report', call: { id: 'x' }, endedReason: 'customer-ended-call', artifact: { messages: [{ role: 'bot', message: 'Hello sir' }, { role: 'user', message: 'Nahi chahiye, mujhe koi zaroorat nahi hai' }] }, analysis: { structuredData: { outcome: 'interested' } } }, { leadId: String(wl._id) });
  ok(niW.outcome === 'not_interested', 'structured interested vs transcript mana -> not_interested');
  const okW = await P.handleVapiWebhook({ type: 'end-of-call-report', call: { id: 'x' }, endedReason: 'customer-ended-call', artifact: { messages: [{ role: 'bot', message: 'Hello sir, kya 2 minute hain?' }, { role: 'user', message: 'Haan boliye' }] }, analysis: { structuredData: { outcome: 'interested', callback_time: 'tomorrow 5pm' } } }, { leadId: String(wl._id), now: '2026-12-21T08:00:00Z' });
  ok(okW.outcome === 'interested', 'haan + structured interested -> interested');
  ok((await P.handleVapiWebhook({ type: 'something-else' })).ignored === true, 'non-report message ignored');

  /* 14. live placeCall with mocked fetch */
  console.log('\n[14] live Vapi placeCall (mock fetch)');
  process.env.TEST_MODE = 'false';
  process.env.VAPI_API_KEY = 'vapi_test_key_1234567890'; process.env.VAPI_PHONE_NUMBER_ID = 'pn_123';
  let captured = null;
  const mockFetch = async (url, init) => { captured = { url, init }; return { ok: true, json: async () => ({ id: 'call_live_999' }) }; };
  const lv = await Lead.create({ placeId: 'lv-test', name: 'Live Vapi', phone: '+919900000011', source: 'test', status: 'new' });
  const lr = await P.callNow(lv._id, { force: true, fetch: mockFetch, by: 't' });
  const lvAfter = await Lead.findById(lv._id);
  ok(lr.simulated === false && lr.callId === 'call_live_999' && captured.url === 'https://api.vapi.ai/call' && captured.init.headers.Authorization === 'Bearer vapi_test_key_1234567890', 'POST api.vapi.ai/call + Bearer key', lr);
  const body = JSON.parse(captured.init.body);
  ok(body.phoneNumberId === 'pn_123' && body.customer.number === '+919900000011' && body.assistant.model.messages[0].content.includes('Global Admire'), 'payload fields');
  ok(lvAfter.status === 'calling' && lvAfter.callId === 'call_live_999', 'lead calling + callId saved');
  const mockFail = async () => ({ ok: false, status: 401, json: async () => ({ message: 'invalid key' }) });
  const lv2 = await Lead.create({ placeId: 'lv2-test', name: 'Live Fail', phone: '+919900000012', source: 'test', status: 'new' });
  err = null; try { await P.callNow(lv2._id, { force: true, fetch: mockFail }); } catch (e) { err = e; }
  const lv2After = await Lead.findById(lv2._id);
  ok(err && err.message.includes('invalid key') && lv2After.status === 'new' && lv2After.nextCallAt && lv2After.lastError.includes('invalid key') && (await CallLog.countDocuments({ leadId: lv2._id, outcome: 'failed' })) === 0, 'Vapi 401 -> error, retry scheduled (15 min), lastError', { status: lv2After.status, next: lv2After.nextCallAt });
  delete process.env.VAPI_API_KEY; delete process.env.VAPI_PHONE_NUMBER_ID;
  err = null; try { await P.callNow((await Lead.create({ placeId: 'nk', name: 'No Key', phone: '+919900000013', source: 'test' }))._id, { force: true }); } catch (e) { err = e; }
  ok(err && err.status === 400, 'keys ke bina -> 400');
  process.env.TEST_MODE = 'true';

  /* 15. health */
  console.log('\n[15] pipeline health');
  const h = await P.pipelineHealth();
  ok(h.checks.length >= 8 && h.checks.every(c => ['ok', 'warn', 'fail'].includes(c.status)) && typeof h.summary.todayCalls === 'number', 'health checks', h.checks.map(c => `${c.id}:${c.status}`).join(' '));
  ok(h.ok === true, 'health ok');

  console.log(`\nRESULT: ${pass} pass, ${fail} fail`);
  await mongoose.disconnect(); await mongo.stop();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('SMOKE CRASH', e); process.exit(2); });
