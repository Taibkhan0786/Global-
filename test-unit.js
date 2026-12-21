// test-unit.js - v3 unit tests (bina DB / server): time, phone, scoring, classifier, QA, callback parser, webhook parsing, auth policy, config validation, text extraction
const assert = require('assert');
const zlib = require('zlib');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => { if (cond) { pass++; } else { fail++; console.log('  FAIL', label, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
const eq = (a, b, label) => ok(a === b, label, { got: a, want: b });
const throws = (fn, label) => { try { fn(); fail++; console.log('  FAIL', label, 'no throw'); } catch { pass++; } };

(async () => {
  const T = require('./time');
  const P = require('./pipeline');
  const C = require('./conversation');
  const S = require('./simulator');
  const K = require('./agent-knowledge');
  const M = require('./models');
  const totp = require('./totp');
  const auth = require('./auth');
  const train = require('./train');
  const sec = require('./middleware-security');

  /* ---------- time ---------- */
  console.log('[time]');
  const t0 = new Date('2026-12-21T08:00:00Z'); // 13:30 IST, Monday
  const w = T.istWall(t0);
  eq(w.y, 2026, 'istWall year'); eq(w.mo, 11, 'istWall month'); eq(w.da, 21, 'istWall day'); eq(w.h, 13, 'istWall hour (UTC+5:30)'); eq(w.mi, 30, 'istWall minute'); eq(w.dow, 1, 'istWall weekday');
  eq(T.istDayStart(t0).toISOString(), '2026-12-20T18:30:00.000Z', 'istDayStart = IST midnight');
  eq(T.istAt(2026, 11, 21, 9, 15).toISOString(), '2026-12-21T03:45:00.000Z', 'istAt');
  // UTC date boundary par IST day key change: 2026-12-20 20:00Z = 21 Dec 01:30 IST
  eq(T.istDayKey(new Date('2026-12-20T20:00:00Z')), '2026-12-21', 'istDayKey across UTC midnight');
  eq(T.istNextDayAt(t0, 11, 0).toISOString(), '2026-12-22T05:30:00.000Z', 'istNextDayAt');
  eq(T.istNextDayAt(new Date('2026-12-31T10:00:00Z'), 10, 30).toISOString(), '2027-01-01T05:00:00.000Z', 'istNextDayAt year rollover');
  ok(T.isWithinHours(T.istAt(2026, 11, 21, 10), 10, 19) && !T.isWithinHours(T.istAt(2026, 11, 21, 19), 10, 19) && T.isWithinHours(T.istAt(2026, 11, 21, 18, 59), 10, 19), 'isWithinHours start inclusive, end exclusive');
  ok(T.isWithinHours(T.istAt(2026, 11, 21, 23), 20, 2) && T.isWithinHours(T.istAt(2026, 11, 21, 1), 20, 2) && !T.isWithinHours(T.istAt(2026, 11, 21, 3), 20, 2), 'isWithinHours overnight window');
  ok(/21 Dec 2026, 1:30 pm IST/.test(T.fmtIst(t0)), 'fmtIst', T.fmtIst(t0));
  eq(T.fmtIst(''), '', 'fmtIst empty'); eq(T.fmtIst('not-a-date'), 'not-a-date', 'fmtIst invalid passthrough');

  /* ---------- phone + score ---------- */
  console.log('[phone + score]');
  eq(P.normPhone('9876543210'), '+919876543210', 'normPhone 10 digit');
  eq(P.normPhone('+91 98765 43210'), '+919876543210', 'normPhone spaced +91');
  eq(P.normPhone('919876543210'), '+919876543210', 'normPhone 91 prefix');
  eq(P.normPhone('09876543210'), '+919876543210', 'normPhone leading 0');
  eq(P.normPhone('00919876543210'), '+919876543210', 'normPhone 0091 prefix');
  eq(P.normPhone('+91 88765 43210'), '+918876543210', 'normPhone valid 8-series');
  eq(P.normPhone('12345'), null, 'normPhone invalid short'); eq(P.normPhone('+12025550123'), null, 'normPhone non-Indian'); eq(P.normPhone('+915876543210'), null, 'normPhone invalid series');
  eq(P.normPhone('040-27891234'), null, 'normPhone landline rejected'); eq(P.normPhone(''), null, 'normPhone empty'); eq(P.normPhone(null), null, 'normPhone null');
  eq(P.scoreLead({ rating: 4.5, reviews: 60, hasWebsite: false, category: 'electrician' }), 95, 'scoreLead top');
  eq(P.scoreLead({ rating: 3, reviews: 5, hasWebsite: true, category: 'plumber' }), 40 + 6 + 3 + 5, 'scoreLead low');
  eq(P.scoreLead({ hasWebsite: true, category: 'dentist' }), 50, 'scoreLead default + premium category');
  eq(P.scoreLead({ rating: 5, reviews: 5000, hasWebsite: false, category: 'salon' }), 100, 'scoreLead capped 100');

  /* ---------- ended reason + report parsing ---------- */
  console.log('[ended reason + report]');
  const table = { 'customer-did-not-answer': 'no_answer', 'customer-did-not-answer-v2': 'no_answer', 'silence-timed-out': 'no_answer', 'dial-timeout': 'no_answer', 'voicemail': 'voicemail', 'customer-busy': 'busy', 'call.start.error': 'failed', 'pipeline-error': 'failed', 'customer-ended-call': 'completed', 'assistant-ended-call': 'completed', '': 'completed' };
  for (const [k, v] of Object.entries(table)) eq(P.classifyEndedReason(k), v, `classifyEndedReason(${k || '""'})`);
  const rep = P.parseReport({ call: { id: 'c1' }, endedReason: 'customer-ended-call', startedAt: '2026-12-21T08:00:00Z', endedAt: '2026-12-21T08:02:30Z', cost: 0.42,
    artifact: { messages: [{ role: 'bot', message: 'Hello sir, Global Admire ki AI sales assistant' }, { role: 'user', message: 'Haan boliye' }], structuredOutputs: { s1: { result: { outcome: 'callback', callback_time: 'kal 6pm' } } } }, analysis: { summary: 'Theek call.' } });
  eq(rep.callId, 'c1', 'parseReport callId'); eq(rep.category, 'completed', 'parseReport category'); eq(rep.outcome, 'callback', 'parseReport structured output outcome'); eq(rep.durationSeconds, 150, 'parseReport duration from timestamps'); eq(rep.cost, 0.42, 'parseReport cost');
  eq(rep.rounds.length, 1, 'parseReport rounds from messages'); eq(rep.rounds[0].stage, 'greeting', 'parseReport first stage'); eq(rep.summary, 'Theek call.', 'parseReport summary'); ok(/AI: Hello/.test(rep.transcript), 'parseReport transcript built');
  const legacy = P.parseReport({ callId: 'c2', messages: [{ role: 'assistant', message: 'Hello' }, { role: 'user', message: 'Kitna paisa?' }], analysis: { structuredData: { outcome: 'not_interested' } } });
  eq(legacy.callId, 'c2', 'parseReport legacy callId'); eq(legacy.outcome, 'not_interested', 'parseReport legacy structuredData'); eq(legacy.rounds[0].intent, 'ask_price', 'parseReport legacy messages classified');
  const bare = P.parseReport({ durationSeconds: 'x' });
  eq(bare.callId, null, 'parseReport no call'); eq(bare.category, 'completed', 'parseReport no reason'); eq(bare.durationSeconds, undefined, 'parseReport bad duration'); eq(bare.rounds.length, 0, 'parseReport no messages');
  // webhook secret
  delete process.env.VAPI_WEBHOOK_SECRET;
  ok(P.webhookAuthorized({ headers: {} }) === true, 'webhook: secret unset -> open');
  process.env.VAPI_WEBHOOK_SECRET = 'whsec_unit';
  ok(P.webhookAuthorized({ headers: { 'x-vapi-secret': 'whsec_unit' } }) === true, 'webhook: x-vapi-secret match');
  ok(P.webhookAuthorized({ headers: { authorization: 'Bearer whsec_unit' } }) === true, 'webhook: bearer match');
  ok(P.webhookAuthorized({ headers: { 'x-vapi-secret': 'nope' } }) === false, 'webhook: mismatch denied');
  ok(P.webhookAuthorized({ headers: {} }) === false, 'webhook: missing denied');
  // Vapi payload
  process.env.PUBLIC_URL = 'https://caller.example.in'; process.env.VAPI_PHONE_NUMBER_ID = 'phone_1'; process.env.OPENAI_MODEL = 'gpt-4.1-mini';
  const vp = P.buildVapiPayload({ _id: 'l1', phone: '+919876543210', name: 'Sharma Electricals' }, { agentName: 'Priya' }, 'SYS', 'Hello');
  eq(vp.phoneNumberId, 'phone_1', 'vapi payload phoneNumberId'); eq(vp.customer.number, '+919876543210', 'vapi payload customer'); eq(vp.metadata.leadId, 'l1', 'vapi payload metadata.leadId');
  eq(vp.assistant.firstMessage, 'Hello', 'vapi payload firstMessage'); eq(vp.assistant.model.model, 'gpt-4.1-mini', 'vapi payload model'); eq(vp.assistant.model.messages[0].content, 'SYS', 'vapi payload system prompt');
  eq(vp.assistant.server.url, 'https://caller.example.in/webhook/vapi', 'vapi payload server url'); eq(vp.assistant.server.headers['X-Vapi-Secret'], 'whsec_unit', 'vapi payload server secret header');
  ok(vp.assistant.serverMessages.includes('end-of-call-report') && vp.assistant.endCallFunctionEnabled === true && vp.assistant.maxDurationSeconds === 300, 'vapi payload assistant settings');
  eq(vp.assistant.analysisPlan.structuredDataSchema.properties.outcome.enum.length, 5, 'vapi payload analysis schema'); eq(vp.assistant.artifactPlan, undefined, 'vapi payload no artifactPlan by default');
  process.env.VAPI_STRUCTURED_OUTPUT_ID = 'so_9';
  ok(P.buildVapiPayload({}, {}, '', '').assistant.artifactPlan.structuredOutputIds[0] === 'so_9', 'vapi payload artifactPlan when configured');
  // scheduleRetry
  const cfg = { maxAttempts: 3, noAnswerRetryHours: 24, retryBackoffMinutes: 15 };
  const lead = { attempts: 1 }; const now = new Date('2026-12-21T08:00:00Z');
  ok(P.scheduleRetry(lead, 'no_answer', cfg, now) === true && lead.nextCallAt - now === 24 * 3600 * 1000 && lead.status === 'new', 'scheduleRetry no_answer 24h');
  lead.attempts = 1; P.scheduleRetry(lead, 'busy', cfg, now); eq(lead.nextCallAt - now, 2 * 3600 * 1000, 'scheduleRetry busy 2h');
  lead.attempts = 1; P.scheduleRetry(lead, 'failed', cfg, now); eq(lead.nextCallAt - now, 15 * 60 * 1000, 'scheduleRetry failed 15m');
  lead.attempts = 3; ok(P.scheduleRetry(lead, 'no_answer', cfg, now) === false && lead.status === 'failed' && lead.nextCallAt === undefined, 'scheduleRetry max attempts -> failed');
  ok(Array.isArray(P.OUTCOME_SCHEMA.required) && P.OUTCOME_SCHEMA.required[0] === 'outcome', 'OUTCOME_SCHEMA');

  /* ---------- knowledge + conversation engine ---------- */
  console.log('[knowledge + engine]');
  eq(K.SERVICES.length, 11, '11 built-in services'); eq(K.PACKAGES.length, 3, '3 packages'); ok(K.OBJECTIONS.length >= 5, 'objection bank', K.OBJECTIONS.length); eq(K.DISCOVERY_QUESTIONS.length, 3, '3 discovery questions'); ok(K.PITCH_RULES.length >= 2, 'pitch rules');
  eq(C.STAGES || C.STAGE_IDS.length, 7, '7 stages'); eq(C.CORE_STAGES.join(), 'greeting,permission,discovery,pitch,objection,close', 'core stage order');
  eq(C.stageLabel('objection'), 'Objection', 'stageLabel');
  const eff = C.effectiveKnowledge({ services: [{ key: 'x', name: 'Only', desc: '' }] });
  eq(eff.services.length, 1, 'effectiveKnowledge override'); eq(eff.packages, K.PACKAGES, 'effectiveKnowledge fallback');
  eq(C.findService('website_development').name, 'Website Development', 'findService by key'); ok(C.findService('seo')?.key === 'seo', 'findService fuzzy');
  eq(C.serviceForSignal('no_website'), 'website', 'serviceForSignal no_website'); eq(C.serviceForSignal('website_no_traffic'), 'seo', 'serviceForSignal traffic'); ok(C.serviceForSignal('weird'), C.serviceForSignal('default'), 'serviceForSignal default');
  eq(C.signalForLead({ hasWebsite: false }), 'no_website', 'signalForLead no site'); eq(C.signalForLead({ hasWebsite: true }), 'website_no_traffic', 'signalForLead site');
  const ctx = { agentName: 'Priya', aiDisclosure: 'upfront', lead: { name: 'Sharma Electricals', hasWebsite: false }, signal: 'no_website' };
  const A = C.agentFor(ctx);
  ok(/Global Admire/.test(A.greeting()) && /AI sales assistant/.test(A.greeting()), 'greeting: company + AI disclosure (upfront)');
  ok(/Global Admire/.test(C.agentFor({ ...ctx, aiDisclosure: 'on_ask' }).greeting()) && !/AI sales assistant/.test(C.agentFor({ ...ctx, aiDisclosure: 'on_ask' }).greeting()), 'greeting: on_ask me AI word nahi');
  ok(/2 minute/.test(A.permission()), 'permission: 2 minute'); ok(/\?/.test(A.discovery()), 'discovery: question'); ok(/website/i.test(A.pitch()), 'pitch: website for no-site lead');
  ok(!/[₹$€]\s?\d/.test(A.objection('price')) && A.objection('price').length > 10, 'objection: no exact price');
  ok(/FREE consultation/i.test(A.close()) && /kis time/.test(A.close()), 'close: free consultation + time ask'); ok(/note kar/.test(A.confirmBook('kal 6pm')), 'confirmBook');
  ok(/list se hata/.test(A.dnc()) && /maafi/.test(A.angry()) && /call back kar/.test(A.busyAsk()), 'dnc / angry / busy lines');
  ok(C.roundOk('greeting', 'Hello from Global Admire') && !C.roundOk('greeting', 'Hello'), 'roundOk greeting');
  ok(C.roundOk('objection', 'Sir, price custom plan par depend karta hai') && !C.roundOk('objection', 'Rs 5000'), 'roundOk objection price leak');
  eq(C.detectIntent('do not call again'), 'dnc', 'detectIntent dnc'); eq(C.detectIntent('kitna kharcha hoga'), 'ask_price', 'detectIntent price'); eq(C.detectIntent('mujhe time chahiye sochne ka'), 'think', 'detectIntent think'); eq(C.detectIntent('haan boliye'), 'yes', 'detectIntent yes');
  const msgs = [{ role: 'bot', message: 'Hello sir, Global Admire ki AI sales assistant' }, { role: 'user', message: 'Haan' }, { role: 'bot', message: 'Kya aapke paas 2 minute hain?' }, { role: 'user', message: 'Haan boliye' }, { role: 'bot', message: 'Abhi aap Sharma ko Google par promote karte hain kya?' }, { role: 'user', message: 'Nahi, reference se aate hain' }, { role: 'bot', message: 'Website development zaroori hai - fast modern website.' }, { role: 'user', message: 'Kitna paisa?' }, { role: 'bot', message: 'Sir, custom plan par depend karta hai, free consultation me quote milta hai' }, { role: 'user', message: 'Theek hai' }, { role: 'bot', message: 'Kis time par baat karna theek rahega? Free consultation hai' }, { role: 'user', message: 'Kal 6pm' }, { role: 'bot', message: 'Done sir! Dhanyavaad, shubh din!' }, { role: 'user', message: 'Bye' }];
  const rounds = C.classifyMessages(msgs);
  eq(rounds.length, 7, 'classifyMessages pairs 7 rounds');
  eq(rounds.map(r => r.stage).join(), 'greeting,permission,discovery,pitch,objection,close,wrapup', 'classifyMessages stage order');
  eq(rounds[3].intent, 'ask_price', 'classifyMessages intent');
  ok(rounds.every(r => r.ok), 'classifyMessages all ok', rounds.filter(r => !r.ok));
  const qa = C.scoreRounds(rounds, { aiDisclosure: 'upfront', outcome: 'callback', endedReason: 'customer-ended-call' });
  ok(qa.score > 0 && qa.score <= 100 && qa.checks.length >= 9, 'scoreRounds checks (applicable only)', qa.checks.length);
  ok(qa.stages.includes('close'), 'scoreRounds covered stages'); eq(qa.missing.length, 0, 'scoreRounds nothing missing');
  const bad = C.scoreRounds([{ stage: 'greeting', agent: 'Hello', customer: 'Hi' }], { aiDisclosure: 'upfront', outcome: 'called' });
  ok(bad.score < qa.score && bad.missing.includes('close'), 'scoreRounds penalizes short call');
  // callback parser
  const n = new Date('2026-12-21T08:00:00Z');
  eq(C.parseCallbackTime('kal shaam 6 baje', n).toISOString(), '2026-12-22T12:30:00.000Z', 'callback: kal shaam 6 baje');
  eq(C.parseCallbackTime('tomorrow 5pm', n).toISOString(), '2026-12-22T11:30:00.000Z', 'callback: tomorrow 5pm');
  eq(C.parseCallbackTime('monday morning', n).toISOString(), '2026-12-28T05:00:00.000Z', 'callback: monday morning (agle Monday)');
  eq(C.parseCallbackTime('2 din baad', n).toISOString(), '2026-12-23T05:30:00.000Z', 'callback: 2 din baad');
  eq(C.parseCallbackTime('aaj dopahar 2 baje', n).toISOString(), '2026-12-21T08:30:00.000Z', 'callback: aaj dopahar 2 baje = 14:00 IST');
  eq(C.parseCallbackTime('raat 8 baje', n).toISOString(), '2026-12-21T14:30:00.000Z', 'callback: raat 8 baje = 20:00 IST');
  eq(C.parseCallbackTime('parson subah 10 baje', n).toISOString(), '2026-12-23T04:30:00.000Z', 'callback: parson subah 10');
  eq(C.parseCallbackTime('2026-12-25T11:00:00', n).getFullYear(), 2026, 'callback: ISO passthrough');
  eq(C.parseCallbackTime('', n), null, 'callback: empty -> null');
  ok(C.parseCallbackTime('shaam ko', new Date('2026-12-21T14:00:00Z')).toISOString() === '2026-12-22T12:30:00.000Z', 'callback: shaam ko (nikal chuka -> kal)');

  /* ---------- simulator: rounds back-and-forth ---------- */
  console.log('[simulator]');
  eq(S.PERSONA_IDS.length, 11, '11 personas'); eq(S.SIM_ROTATION.length, 10, 'rotation me 10 personas (no_answer alag)');
  ok(S.listPersonas().every(p => p.id && p.label && p.outcome), 'listPersonas fields');
  for (const id of S.PERSONA_IDS) {
    const r = S.runSimulation({ lead: { name: 'Sharma Electricals', hasWebsite: false, category: 'electrician', city: 'Mancherial' }, cfg: { agentName: 'Priya', aiDisclosure: 'upfront' }, persona: id, seed: 7 });
    eq(r.outcome, S.PERSONAS[id].outcome, `persona ${id} outcome`);
    ok((['no_answer','voicemail'].includes(id) ? r.rounds.length === 0 : r.rounds.length >= 1) && r.rounds.every(x => x.agent && x.customer !== undefined && x.stage && typeof x.ok === 'boolean'), `persona ${id} rounds complete`);
    ok(r.report.message.type === 'end-of-call-report' && r.report.message.call && r.report.message.endedReason, `persona ${id} Vapi-shaped report`);
    ok(typeof r.qa.score === 'number' && Array.isArray(r.qa.checks), `persona ${id} QA`);
  }
  const full = S.runSimulation({ lead: { name: 'Sharma Electricals', hasWebsite: false }, cfg: {}, persona: 'interested', seed: 7 });
  ok(full.rounds.length >= 6, 'interested persona me 6+ back-and-forth rounds', full.rounds.length);
  ok(C.CORE_STAGES.every(s => full.rounds.some(r => r.stage === s)), 'interested persona saare core stages cover karta hai', full.rounds.map(r => r.stage));
  ok(full.rounds.every(r => r.ok), 'interested rounds sab ok');
  ok(full.qa.score >= 90, 'interested QA score 90+', full.qa.score);
  const same1 = S.runSimulation({ lead: {}, cfg: {}, persona: 'price_shopper', seed: 3 }), same2 = S.runSimulation({ lead: {}, cfg: {}, persona: 'price_shopper', seed: 3 });
  eq(JSON.stringify(same1.rounds), JSON.stringify(same2.rounds), 'seeded simulation deterministic');
  const onAsk = S.runSimulation({ lead: {}, cfg: { aiDisclosure: 'on_ask' }, persona: 'ai_skeptic', seed: 2 });
  ok(!/AI sales assistant/.test(onAsk.rounds[0].agent), 'on_ask greeting me AI nahi');
  ok(S.runSimulation({ lead: {}, cfg: {}, persona: 'no_such', seed: 1 }).outcome, 'unknown persona fallback chalta hai');
  ok(/^2026-/.test(S.slotToTime('tomorrow_6pm', new Date('2026-12-21T08:00:00Z')).toISOString()), 'slotToTime');

  /* ---------- auth policy + totp ---------- */
  console.log('[auth policy + totp]');
  ok(auth.passwordProblem('short1') !== null, 'password: short rejected');
  ok(auth.passwordProblem('longpassword') !== null, 'password: no digit rejected');
  ok(auth.passwordProblem('123456789012') !== null, 'password: no letter rejected');
  ok(auth.passwordProblem('globaladmire123') !== null, 'password: common word rejected');
  ok(auth.passwordProblem('Str0ngPass!') === null, 'password: strong accepted');
  ok(auth.passwordProblem('abcde12345') === null, 'password: 10 chars letter+digit accepted');
  const gen = [...Array(30)].map(() => auth.genPassword());
  ok(gen.every(p => auth.passwordProblem(p) === null) && new Set(gen).size === 30, 'genPassword policy + unique');
  eq(auth.publicAdmin({ _id: 'x', email: 'a@b.in', role: 'viewer', passwordHash: 'secret', twofaSecret: 's' }).passwordHash, undefined, 'publicAdmin hides hash');
  eq(auth.publicAdmin(null), null, 'publicAdmin null');
  const sec1 = await totp.generateSecret();
  ok(typeof sec1 === 'string' && sec1.length >= 16, 'totp secret', typeof sec1);
  ok((await totp.verifyToken(sec1, await totp.generateToken(sec1))) === true, 'totp verify valid');
  ok((await totp.verifyToken(sec1, '000000')) === false, 'totp reject invalid');
  ok(/otpauth:\/\/totp\//.test(await totp.buildURI(sec1, 'a@b.in', 'Global Admire')), 'totp uri');
  eq(M.LEAD_STATUSES.length, 9, 'lead status enum'); eq(M.OUTCOMES.join(), 'interested,not_interested,callback,dnc,no_answer,busy,failed,called', 'outcome enum');
  ok(M.CallLog && typeof M.CallLog.findById === 'function' && typeof M.Lead.aggregate === 'function' && typeof M.Admin.create === 'function', 'v4 data layer models (PostgreSQL)');

  /* ---------- config + knowledge validation ---------- */
  console.log('[config validation]');
  const base = () => ({ agentName: 'Priya', callStartHour: 10, callEndHour: 19, callDays: [1, 2, 3, 4, 5, 6] });
  let c = base(); eq(train.validateConfig({ agentName: '  Riya  ', dailyCallLimit: 100 }, c, 'owner').length, 0, 'validateConfig ok'); eq(c.agentName, 'Riya', 'agentName trimmed'); eq(c.dailyCallLimit, 100, 'dailyCallLimit set');
  c = base(); ok(train.validateConfig({ dailyCallLimit: 100 }, c, 'admin').some(e => /owner/.test(e)), 'admin scheduler change rejected');
  c = base(); eq(train.validateConfig({ agentName: 'Riya' }, c, 'admin').length, 0, 'admin agent change ok');
  c = base(); ok(train.validateConfig({ dailyCallLimit: 0 }, c, 'owner').length > 0, 'dailyCallLimit range');
  c = base(); ok(train.validateConfig({ callStartHour: 20 }, c, 'owner').some(e => /callEndHour/.test(e)), 'end <= start rejected');
  c = base(); ok(train.validateConfig({ callDays: [] }, c, 'owner').length > 0, 'empty callDays rejected');
  c = base(); eq(train.validateConfig({ callDays: [2, 2, 99] }, c, 'owner').length, 0, 'callDays dedupe'); eq(c.callDays.join(), '2', 'callDays set');
  c = base(); ok(train.validateConfig({ aiDisclosure: 'never' }, c, 'owner').length > 0, 'bad aiDisclosure rejected');
  c = base(); train.validateConfig({ aiDisclosure: 'on_ask' }, c, 'owner'); eq(c.aiDisclosure, 'on_ask', 'aiDisclosure set');
  c = base(); ok(train.validateConfig({ services: [{ name: 'SEO Pro', desc: 'x' }, { name: '' }] }, c, 'owner').some(e => /services\[2\]/.test(e)), 'knowledge error index');
  const kn = train.validateKnowledge({ packages: [{ id: 'p1', name: 'Starter', for: 'small', includes: ['a', 'b'] }] });
  eq(kn.errors.length, 0, 'validateKnowledge ok'); eq(kn.values.packages[0].includes.length, 2, 'packages includes');
  ok(train.validateKnowledge({ services: 'x' }).errors.length > 0, 'services non-array rejected');

  /* ---------- text extraction ---------- */
  console.log('[text extraction]');
  eq(train.extractText({ originalname: 'a.txt', buffer: Buffer.from('Hello script') }), 'Hello script', 'txt extract');
  eq(train.extractText({ originalname: 'a.HTML', buffer: Buffer.from('<html><style>p{}</style><script>var x</script><p>Hello &amp; hi</p></html>') }), 'Hello & hi', 'html extract');
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj<<>>stream\n'), zlib.deflateSync(Buffer.from('BT (Global Admire) Tj (script) Tj ET')), Buffer.from('\nendstream\nendobj\n%%EOF')]);
  eq(train.extractText({ originalname: 'a.pdf', buffer: pdf }), 'Global Admire script', 'pdf extract');
  const xml = Buffer.from('<w:document><w:body><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r><w:r><w:t> to Global</w:t></w:r></w:p><w:p><w:r><w:t>Admire</w:t></w:r></w:p></w:body></w:document>');
  const mkZip = (entries, withCentral) => {
    const parts = []; const central = []; let off = 0;
    for (const [name, data] of entries) {
      const nb = Buffer.from(name); const comp = zlib.deflateRawSync(data);
      const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt16LE(nb.length, 26);
      parts.push(lh, nb, comp);
      const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
      central.push(Buffer.concat([ch, nb]));
      off += 30 + nb.length + comp.length;
    }
    if (!withCentral) return Buffer.concat(parts);
    const cd = Buffer.concat(central);
    const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(off, 16);
    return Buffer.concat([...parts, cd, eocd]);
  };
  const docx = (withCentral) => mkZip([['[Content_Types].xml', '<Types/>'], ['word/document.xml', xml]], withCentral);
  eq(train.extractText({ originalname: 'a.docx', buffer: docx(true) }), 'Hello & welcome to Global\nAdmire', 'docx extract (central directory)');
  eq(train.extractText({ originalname: 'a.docx', buffer: docx(false) }), 'Hello & welcome to Global\nAdmire', 'docx extract (local headers fallback)');
  throws(() => train.extractText({ originalname: 'a.docx', buffer: Buffer.from('not a zip') }), 'docx invalid rejected');

  /* ---------- security middleware ---------- */
  console.log('[security middleware]');
  const fake = () => ({ headers: {}, ip: '1.2.3.4', method: 'GET', path: '/x', query: {} });
  const res = () => { const r = { statusCode: 200, headers: {}, body: null }; r.setHeader = (k, v) => { r.headers[k] = v; }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; r.end = () => {}; r.removeHeader = () => {}; return r; };
  const rl = sec.rateLimit({ windowMs: 60000, max: 2 });
  let rr = res(); rl(fake(), rr, () => { rr.called = true; }); ok(rr.statusCode === 200, 'rateLimit 1 ok');
  rr = res(); rl(fake(), rr, () => {}); ok(rr.statusCode === 200, 'rateLimit 2 ok');
  rr = res(); rl(fake(), rr, () => {}); ok(rr.statusCode === 429 && rr.body.retryAfterSeconds > 0, 'rateLimit 3 -> 429', rr.body);
  ok(sec.rateLimit({ windowMs: 60000, max: 2, skip: () => true })(fake(), res(), () => {}) === undefined, 'rateLimit skip');
  const ocReq = (origin, host) => ({ ...fake(), method: 'POST', headers: { origin, host }, get: (h) => ({ origin, host })[h] });
  let ocr = res(); sec.originCheck(ocReq('https://evil.example', 'app.example.in'), ocr, () => { ocr.called = true; }); ok(ocr.statusCode === 403, 'originCheck mismatch 403');
  ocr = res(); sec.originCheck(ocReq('https://app.example.in', 'app.example.in'), ocr, () => { ocr.called = true; }); ok(ocr.called, 'originCheck same host ok');
  ocr = res(); sec.originCheck(ocReq(undefined, 'app'), ocr, () => { ocr.called = true; }); ok(ocr.called, 'originCheck missing origin allowed');
  ocr = res(); sec.originCheck({ ...ocReq('https://app', 'app'), method: 'GET' }, ocr, () => { ocr.called = true; }); ok(ocr.called, 'originCheck GET skip');
  const sh = res(); sec.securityHeaders(fake(), sh, () => {}); ok(/frame-ancestors 'none'/.test(sh.headers['Content-Security-Policy']) && sh.headers['X-Frame-Options'] === 'DENY', 'security headers set');
  const er = res(); sec.errorHandler({ status: 404, message: 'nf' }, { headers: {}, method: 'GET', ip: 'x' }, er, () => {}); ok(er.body && er.body.error === 'nf' && er.statusCode === 404, 'errorHandler json');
  const limitErr = res(); sec.errorHandler(Object.assign(new Error('too big'), { type: 'entity.too.large' }), { headers: {}, method: 'POST', ip: 'x' }, limitErr, () => {}); ok(limitErr.statusCode === 413, 'errorHandler payload 413');
  const ar = sec.asyncRouter(); let routed = null;
  ar.get('/t', async () => { throw new Error('boom'); });
  ok(typeof ar === 'function' && typeof ar.get === 'function', 'asyncRouter usable');
  const wreq = { ...fake(), url: '/t', method: 'GET' }; const wres = res(); let passed = null;
  // handler stack manually chalao: async error next tak pahunchta hai
  const layer = ar.stack.find(l => l.route && l.route.path === '/t');
  await new Promise((done) => { const h = layer.route.stack[0].handle; const out = h(wreq, wres, (e) => { passed = e; done(); }); if (out && out.then) out.then(done, done); });
  ok(passed && passed.message === 'boom', 'asyncRouter error -> next', passed && passed.message);

  console.log(`\nUNIT RESULT: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('UNIT CRASH', e); process.exit(2); });
