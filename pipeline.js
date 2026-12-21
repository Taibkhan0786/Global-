// pipeline.js - Lead finder + AI caller (Vapi) + scheduler + follow-ups + webhook processing
// Flow: findLeads -> Lead(new) -> [scheduler: callNext] -> placeCall -> (webhook | simulation) -> handleVapiWebhook -> CallLog + Lead status + Telegram
const { Lead, TrainingDoc, AgentConfig, CallLog, Dnc, OUTCOMES } = require('./models');
const K = require('./agent-knowledge');
const T = require('./time');
const C = require('./conversation');
const S = require('./simulator');
const { emit } = require('./events');

const E = () => process.env;
const isTestMode = () => E().TEST_MODE === 'true';
const has = (v) => !!v && !/CHANGE_ME|your[-_]/i.test(v);

async function getAgentConfig() {
  return (await AgentConfig.findOne({ key: 'global' })) || (await AgentConfig.create({}));
}

/* ---------------- Lead Finder (Google Places API New) ---------------- */
function normPhone(p) {
  if (!p) return null;
  let d = String(p).replace(/[^\d+]/g, '');
  if (!d.startsWith('+')) {
    // 0091 / 91 / 0 prefix wale 10-digit mobile numbers normalize karo
    if (/^0091\d{10}$/.test(d)) d = d.slice(4);
    else if (/^91\d{10}$/.test(d)) d = d.slice(2);
    else if (/^0\d{10}$/.test(d)) d = d.slice(1);
    d = d.length === 10 ? '+91' + d : '+' + d;
  }
  return /^\+91[6-9]\d{9}$/.test(d) ? d : null; // sirf Indian mobile numbers
}

// Lead quality score (0-100): rating, reviews, website ki kami = opportunity
function scoreLead(p = {}) {
  let s = 40;
  if (p.rating != null) s += p.rating >= 4 ? 20 : p.rating >= 3.5 ? 12 : 6;
  if (p.reviews != null) s += p.reviews >= 50 ? 15 : p.reviews >= 10 ? 8 : 3;
  s += p.hasWebsite ? 5 : 20;
  const cat = String(p.category || '').toLowerCase();
  if (/(dentist|clinic|doctor|salon|parlour|gym|cafe|restaurant|boutique|school|coaching|real estate|builder|interior|photograph)/.test(cat)) s += 5;
  return Math.max(0, Math.min(100, s));
}

async function findLeads({ category, city, maxPages = 3 } = {}) {
  if (!category || !city) throw Object.assign(new Error('category aur city dono chahiye'), { status: 400 });
  const query = `${category} in ${city}`;
  const cfg = await getAgentConfig();
  if (isTestMode() || !has(E().GOOGLE_PLACES_KEY)) {
    if (!isTestMode()) throw Object.assign(new Error('GOOGLE_PLACES_KEY set nahi hai (ya TEST_MODE=true karo)'), { status: 400 });
    return mockLeads({ category, city, cfg });
  }
  let pageToken, saved = 0, skipped = 0;
  for (let i = 0; i < Math.min(Number(maxPages) || 1, 5); i++) {
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': E().GOOGLE_PLACES_KEY,
        'X-Goog-FieldMask': 'places.id,places.displayName,places.internationalPhoneNumber,places.websiteUri,places.formattedAddress,places.rating,places.userRatingCount,nextPageToken',
      },
      body: JSON.stringify({ textQuery: query, pageSize: 20, languageCode: 'en', ...(pageToken && { pageToken }) }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error.message);
    for (const p of data.places || []) {
      const phone = normPhone(p.internationalPhoneNumber);
      if (!phone) { skipped++; continue; }
      if (cfg.leadSkipWebsite && p.websiteUri) { skipped++; continue; } // website wale skip (config se)
      try {
        const r = await Lead.updateOne({ placeId: p.id }, { $setOnInsert: {
          placeId: p.id, name: p.displayName?.text, phone, address: p.formattedAddress,
          category, city, rating: p.rating, reviews: p.userRatingCount, hasWebsite: !!p.websiteUri, website: p.websiteUri,
          source: 'google', score: scoreLead({ rating: p.rating, reviews: p.userRatingCount, hasWebsite: !!p.websiteUri, category }),
        } }, { upsert: true });
        if (r.upsertedCount) saved++; else skipped++;
      } catch { skipped++; }
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
    await new Promise(r => setTimeout(r, 2000));
  }
  return { query, saved, skipped, mock: false };
}

// TEST_MODE: Places API ki jagah realistic sample leads (mixed ratings / website status)
const MOCK_NAMES = ['Sharma Electricals', 'Gupta General Store', 'Rajesh Kirtane Medical', 'New Style Salon', 'Tasty Bites Cafe', 'Sai Dental Clinic', 'Fit Zone Gym', 'Meera Boutique', 'Sunrise Coaching Centre', 'Krishna Interiors', 'Pixel Photo Studio', 'Spice Garden Restaurant'];
async function mockLeads({ category, city, cfg }) {
  let saved = 0, skipped = 0;
  for (let i = 0; i < MOCK_NAMES.length; i++) {
    const hasWebsite = i % 4 === 1; // 25% paas website hai
    const rating = [4.7, 4.2, 3.8, 4.5, 4.0][i % 5];
    const reviews = [120, 18, 6, 64, 31][i % 5];
    if (cfg.leadSkipWebsite && hasWebsite) { skipped++; continue; }
    const r = await Lead.updateOne({ placeId: `test-${i}-${category}-${city}` }, { $setOnInsert: {
      placeId: `test-${i}-${category}-${city}`, name: MOCK_NAMES[i],
      phone: `+91${String(9876000000 + i * 111111).slice(0, 10)}`, address: `Test ${city}`, category, city,
      rating, reviews, hasWebsite, source: 'test', score: scoreLead({ rating, reviews, hasWebsite, category }),
    } }, { upsert: true });
    if (r.upsertedCount) saved++; else skipped++;
  }
  return { query: `${category} in ${city}`, saved, skipped, mock: true };
}

/* ---------------- Training material + system prompt ---------------- */
async function getTrainingContext() {
  const docs = await TrainingDoc.find({ active: true }).sort({ uploadedAt: -1 }).limit(5);
  return docs.map(d => `### TRAINING DOC: ${d.title}\n${d.content.slice(0, 6000)}`).join('\n\n');
}

async function buildSystemPrompt(lead, cfgIn) {
  const cfg = cfgIn || await getAgentConfig();
  const training = await getTrainingContext();
  const know = C.effectiveKnowledge(cfg);
  const services = know.services.map((s, i) => `${s.id || i + 1}. ${s.name} - ${s.desc}`).join('\n');
  const packages = know.packages.map(p => `${p.name} (${p.for}): ${(p.includes || []).join(', ')} - ${p.note}`).join('\n');
  const team = K.COMPANY.team.join(', ');
  const flow = K.CALL_FLOW.map((f, i) => `${i + 1}. ${f}`).join('\n');
  const objections = know.objections.map(o => `Q: ${o.q}\nA: ${o.a}`).join('\n');
  const rules = K.HARD_RULES.map(r => `- ${r}`).join('\n');
  const followups = K.FOLLOWUP_RULES.map(r => `- ${r}`).join('\n');
  const discovery = K.DISCOVERY_QUESTIONS.map(q => `- ${q}`).join('\n');
  const disclosure = cfg.aiDisclosure === 'on_ask'
    ? 'Call ke shuruat mein AI hona bolne ki zaroorat nahi, lekin customer pooche toh turant aur clearly batao ki tum AI assistant ho.'
    : 'Call ke shuruat mein hi saaf bolo ki tum company ki AI sales assistant ho (greeting mein "AI sales assistant" shabd bolo). Kabhi insaan hone ka dawa mat karo.';
  const facts = know.companyFacts.length ? `\nEXTRA COMPANY FACTS (admin ne diye):\n${know.companyFacts.map(f => `- ${f}`).join('\n')}\n` : '';

  return `Tum ${cfg.agentName} ho - ${cfg.agentPersona} ${K.COMPANY.name} (${K.COMPANY.legalName}) se. Tum ek local business owner ko phone par baat kar rahi ho. Tumhari profile ek professional sales agent ki hai.

COMPANY (verify globaladmire.in):
- ${K.COMPANY.name}, Founder: ${K.COMPANY.founder}, CEO: ${K.COMPANY.ceo}, MD: ${K.COMPANY.managingDirector}
- HQ: ${K.COMPANY.hq} | Email: ${K.COMPANY.email} | Phone: ${K.COMPANY.phone}
- ${K.COMPANY.stats.join(' | ')} | Values: ${K.COMPANY.values.join(', ')}
- Divisions: ${K.COMPANY.divisions.join(', ')}
- Team: ${team}
- Tagline: "${K.COMPANY.tagline}" - Based in Mancherial, delivering globally.${facts}

PROSPECT: ${lead.name} (${lead.category || '-'}, ${lead.city || '-'})${lead.rating ? `, rating ${lead.rating} (${lead.reviews} reviews)` : ''}${lead.hasWebsite ? ', website hai' : ', abhi website nahi hai - sabse bada opportunity'}.

LANGUAGE: Natural Hinglish (Hindi + thoda English), short sentences, "Sir/Ma'am" use karo. Ek baar mein 1-2 sentence se zyada mat bolo. Robotic mat bolo.

AI IDENTITY: ${disclosure}

SERVICES (${know.services.length}):
${services}

PACKAGES (custom quote after free consultation):
${packages}

METHODOLOGY: ${K.METHODOLOGY.join(' -> ')}

CALL FLOW (in rounds ko isi order me follow karo):
${flow}

DISCOVERY QUESTIONS (kam se kam ek poochho):
${discovery}

OBJECTION HANDLING:
${objections}

FOLLOW-UP RULES:
${followups}

HARD RULES:
${rules}
- Agar price poochhe toh EXACT price mat bolo - "free consultation mein custom plan aur special deal" par le jao.

${cfg.extraInstructions ? `ADMIN EXTRA INSTRUCTIONS (highest priority):\n${cfg.extraInstructions}\n` : ''}${training ? `TRAINING MATERIAL (admin ne diya hai, iska sabse zyada dhyan rakho):\n${training}` : ''}`.trim();
}

/* ---------------- Vapi call payload ---------------- */
const OUTCOME_SCHEMA = {
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: ['interested', 'not_interested', 'callback', 'dnc', 'no_answer'] },
    callback_time: { type: 'string', description: 'Customer ne callback / consultation ke liye jo time bola (text)' },
    whatsapp_number: { type: 'string' },
    services_wanted: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
  required: ['outcome'],
};
// Live call ka body (POST https://api.vapi.ai/call). Field names Vapi docs (Dec 2026) se hain.
function buildVapiPayload(lead, cfg, sysPrompt, firstMessage) {
  const server = { url: `${E().PUBLIC_URL}/webhook/vapi` };
  if (E().VAPI_WEBHOOK_SECRET) server.headers = { 'X-Vapi-Secret': E().VAPI_WEBHOOK_SECRET };
  const assistant = {
    name: `${cfg.agentName} - ${K.COMPANY.name}`,
    firstMessage,
    model: { provider: 'openai', model: E().OPENAI_MODEL || 'gpt-4o', temperature: 0.6, messages: [{ role: 'system', content: sysPrompt }] },
    voice: { provider: '11labs', voiceId: E().ELEVENLABS_VOICE_ID, model: 'eleven_multilingual_v2' },
    transcriber: { provider: 'deepgram', model: 'nova-2', language: 'hi' },
    endCallFunctionEnabled: true,
    silenceTimeoutSeconds: 20,
    maxDurationSeconds: 300,
    server,
    serverMessages: ['end-of-call-report'],
    // legacy analysisPlan (docs me abhi bhi documented) -> call.analysis.summary / call.analysis.structuredData
    analysisPlan: {
      summaryPrompt: 'Hinglish mein 2 line ka call summary likho.',
      structuredDataPrompt: 'Call ka outcome nikaalo: interested / not_interested / callback / dnc / no_answer. Callback ya consultation ka time, WhatsApp number, chahiye wali services aur notes bharo.',
      structuredDataSchema: OUTCOME_SCHEMA,
    },
  };
  if (E().VAPI_STRUCTURED_OUTPUT_ID) assistant.artifactPlan = { structuredOutputIds: [E().VAPI_STRUCTURED_OUTPUT_ID] };
  // metadata end-of-call-report me wapas aata hai -> callId save hone se pehle webhook aa jaye toh bhi lead mil jaye
  return { phoneNumberId: E().VAPI_PHONE_NUMBER_ID, customer: { number: lead.phone, name: lead.name }, assistant, metadata: { leadId: String(lead._id || '') } };
}

/* ---------------- Webhook report parsing (naya + purana shape) ---------------- */
// endedReason -> category
function classifyEndedReason(reason) {
  const r = String(reason || '');
  if (r === 'customer-did-not-answer' || r === 'silence-timed-out' || /dial-timeout|misdialed|did-not-answer|unanswered|forwarding\.no-answer/.test(r)) return 'no_answer';
  if (r === 'voicemail') return 'voicemail';
  if (r === 'customer-busy') return 'busy';
  if (/^(call\.start\.error|pipeline-error|call\.in-progress\.error|twilio-failed|vonage-failed|vonage-rejected)/.test(r) || /(^|[-_])(failed|error)$/.test(r) || /^(4|5)\d\d-/.test(r) || /-failed$/.test(r) || /manually-canceled|call-deleted|worker-shutdown/.test(r)) return 'failed';
  return 'completed';
}
function parseReport(m, extra = {}) {
  const art = m.artifact || {};
  const messages = Array.isArray(art.messages) && art.messages.length ? art.messages : (Array.isArray(m.messages) ? m.messages : []);
  const transcript = art.transcript || m.transcript || messages.map(x => `${/^(bot|assistant|ai)$/i.test(x.role) ? 'AI' : 'User'}: ${x.message}`).join('\n');
  const legacy = m.analysis?.structuredData || m.structuredData || {};
  const so = art.structuredOutputs && typeof art.structuredOutputs === 'object'
    ? Object.values(art.structuredOutputs).map(v => v && typeof v === 'object' ? v.result : v).find(r => r && typeof r === 'object' && 'outcome' in r)
    : null;
  const structured = (so && Object.keys(so).length ? so : legacy) || {};
  let duration = Number(m.durationSeconds);
  if ((!duration || isNaN(duration)) && m.startedAt && m.endedAt) duration = Math.max(0, Math.round((new Date(m.endedAt) - new Date(m.startedAt)) / 1000));
  const endedReason = String(m.endedReason || '');
  return {
    callId: m.call?.id || m.callId || null,
    endedReason, category: classifyEndedReason(endedReason),
    outcome: String(structured.outcome || ''),
    structured, summary: m.analysis?.summary || m.summary || '',
    transcript: String(transcript || ''), messages,
    rounds: Array.isArray(extra.rounds) ? extra.rounds : (messages.length ? C.classifyMessages(messages) : []),
    startedAt: m.startedAt ? new Date(m.startedAt) : undefined,
    endedAt: m.endedAt ? new Date(m.endedAt) : undefined,
    durationSeconds: isNaN(duration) ? undefined : duration,
    cost: typeof m.cost === 'number' ? m.cost : undefined,
  };
}
// webhook secret check: VAPI_WEBHOOK_SECRET set hai toh header match karna zaroori
function webhookAuthorized(req) {
  const secret = E().VAPI_WEBHOOK_SECRET;
  if (!secret) return true;
  const h = req.headers || {};
  return h['x-vapi-secret'] === secret || h['authorization'] === `Bearer ${secret}`;
}

/* ---------------- Lead state helpers ---------------- */
function pushHistory(lead, action, extra = {}) {
  lead.history = lead.history || [];
  lead.history.push({ at: new Date(), action, ...extra });
}
// retry schedule: no-answer -> noAnswerRetryHours baad, busy -> 2h, technical fail -> retryBackoffMinutes
function scheduleRetry(lead, kind, cfg, now) {
  const hours = kind === 'busy' ? 2 : kind === 'no_answer' ? cfg.noAnswerRetryHours : cfg.retryBackoffMinutes / 60;
  if (lead.attempts >= cfg.maxAttempts) {
    lead.status = 'failed'; lead.nextCallAt = undefined;
    return false;
  }
  lead.status = 'new';
  lead.nextCallAt = new Date(now.getTime() + hours * 3600 * 1000);
  return true;
}
async function addToDnc(phone, { reason, source, leadName, addedBy } = {}) {
  const n = normPhone(phone);
  if (!n) return null;
  await Dnc.updateOne({ phone: n }, { $setOnInsert: { phone: n, reason: reason || 'customer request', source: source || 'customer', leadName, addedBy, at: new Date() } }, { upsert: true });
  await Lead.updateMany({ phone: n, status: { $ne: 'dnc' } }, { $set: { status: 'dnc', nextCallAt: null } });
  return n;
}

/* ---------------- Webhook processing (live + simulated dono yahin se) ---------------- */
async function handleVapiWebhook(body, opts = {}) {
  const m = body?.message || body;
  if (!m || m.type !== 'end-of-call-report') return { ignored: true, type: m?.type };
  let lead;
  if (opts.leadId) lead = await Lead.findById(opts.leadId);
  else if (m.call?.id) lead = await Lead.findOne({ callId: m.call.id });
  if (!lead && m.metadata?.leadId) lead = await Lead.findById(m.metadata.leadId);
  if (!lead) return logOrphanReport(m, opts);

  const cfg = await getAgentConfig();
  const now = opts.now ? new Date(opts.now) : new Date();
  const p = parseReport(m, opts);
  const mode = opts.mode || 'live';
  const userLines = p.messages.filter(x => !/^(bot|assistant|ai)$/i.test(x.role)).map(x => String(x.message || ''));

  // outcome final karo: no-answer family / technical fail > structured outcome > transcript cues
  let outcome;
  if (p.category === 'no_answer' || p.category === 'voicemail') outcome = 'no_answer';
  else if (p.category === 'busy') outcome = 'busy';
  else if (p.category === 'failed') outcome = 'failed';
  else if (OUTCOMES.includes(p.outcome) && p.outcome !== 'busy' && p.outcome !== 'failed') outcome = p.outcome;
  else outcome = 'called';
  // customer ne transcript me "call mat karna" jaisa kuch bola -> hamesha DNC
  if (userLines.some(t => K.PHRASES.dnc.test(t))) outcome = 'dnc';
  // structured outcome transcript se lad raha ho (jaise "interested" par customer ne mana kiya) -> transcript jeete
  if ((outcome === 'interested' || outcome === 'callback') && userLines.some(t => K.PHRASES.notInterested.test(t)) && !userLines.some(t => K.PHRASES.yes.test(t))) outcome = 'not_interested';

  // QA: simulator ke rounds authoritative hain, live calls me classifier
  const qa = C.scoreRounds(p.rounds, { aiDisclosure: cfg.aiDisclosure, outcome, endedReason: p.endedReason });
  // bina conversation wali call (no-answer / voicemail / busy / fail) me transcript me wajah likho - replay khali na dikhe
  const transcript = p.transcript || (p.category === 'voicemail' ? `Voicemail - customer ne call pick nahi ki (${p.endedReason || 'voicemail'})`
    : p.category === 'no_answer' ? `No answer - customer ne call pick nahi ki (${p.endedReason || 'no-answer'})`
    : p.category === 'busy' ? `Busy - customer abhi busy tha (${p.endedReason || 'busy'})`
    : p.category === 'failed' ? `Call fail - ${p.endedReason || 'technical error'}`
    : p.summary || '');

  const log = await CallLog.create({
    callId: p.callId || lead.callId, leadId: lead._id, leadName: lead.name, phone: lead.phone,
    mode, isPractice: !!lead.isPractice,
    startedAt: p.startedAt, endedAt: p.endedAt || now, durationSeconds: p.durationSeconds,
    endedReason: p.endedReason || (mode === 'simulated' ? 'simulated' : undefined), outcome,
    transcript, summary: p.summary, structured: { ...p.structured, outcome },
    rounds: p.rounds, qa: { score: qa.score, checks: qa.checks, stages: qa.stages }, cost: p.cost,
  });

  // Lead update
  lead.callId = p.callId || lead.callId;
  lead.lastOutcome = outcome; lead.lastError = undefined;
  lead.summary = p.summary || p.structured.notes || '';
  lead.transcript = transcript; lead.structured = { ...p.structured, outcome };
  lead.qaScore = p.rounds.length ? qa.score : lead.qaScore;
  lead.nextCallAt = undefined;
  const st = p.structured || {};
  switch (outcome) {
    case 'interested':
      lead.status = 'interested';
      if (st.callback_time) { lead.callbackTime = String(st.callback_time); lead.callbackAt = C.parseCallbackTime(st.callback_time, now); }
      break;
    case 'callback': {
      lead.status = 'callback'; lead.callbackTime = st.callback_time ? String(st.callback_time) : '';
      lead.callbackAt = st.callback_time ? C.parseCallbackTime(st.callback_time, now) : T.istNextDayAt(now, 11, 0, 1);
      break;
    }
    case 'not_interested': lead.status = 'not_interested'; break;
    case 'dnc':
      lead.status = 'dnc';
      await addToDnc(lead.phone, { reason: 'customer ne call band karne ko kaha', source: 'customer', leadName: lead.name });
      break;
    case 'no_answer': case 'busy': case 'failed':
      scheduleRetry(lead, outcome, cfg, now); break;
    default: lead.status = 'called';
  }
  pushHistory(lead, 'call', { outcome, notes: lead.summary, mode, endedReason: p.endedReason });
  await lead.save();

  if (['interested', 'callback'].includes(lead.status) && !lead.isPractice) {
    await tg(`🔥 <b>${lead.status.toUpperCase()}</b>\n${tgEsc(lead.name)} (${tgEsc(lead.category || '-')}, ${tgEsc(lead.city || '-')})\n📞 ${tgEsc(lead.phone)}\nWhatsApp: ${tgEsc(st.whatsapp_number || '-')}\nCallback: ${lead.callbackAt ? tgEsc(T.fmtIst(lead.callbackAt)) : '-'}\nServices: ${tgEsc((st.services_wanted || []).join(', ') || '-')}\n\n${tgEsc(lead.summary || '')}`);
  }
  emit('call.completed', { leadId: String(lead._id), outcome, status: lead.status, name: lead.name, qa: qa.score, mode });
  emit('lead.updated', { id: String(lead._id), status: lead.status });
  return { ok: true, status: lead.status, outcome, callLogId: String(log._id), qa: qa.score };
}

// lead ke bina webhook (bahar se aayi call / purana data): transcript kabhi drop na ho
async function logOrphanReport(m, opts = {}) {
  const p = parseReport(m, opts);
  const now = opts.now ? new Date(opts.now) : new Date();
  const outcome = p.category === 'failed' ? 'failed' : p.category === 'no_answer' || p.category === 'voicemail' ? 'no_answer' : p.category === 'busy' ? 'busy' : (OUTCOMES.includes(p.outcome) ? p.outcome : 'called');
  const qa = C.scoreRounds(p.rounds, { outcome, endedReason: p.endedReason });
  const log = await CallLog.create({
    callId: p.callId, leadId: null, leadName: m.customer?.name || 'Unknown caller', phone: m.customer?.number || '',
    mode: opts.mode || 'live', startedAt: p.startedAt, endedAt: p.endedAt || now, durationSeconds: p.durationSeconds,
    endedReason: p.endedReason, outcome, transcript: p.transcript, summary: p.summary, structured: { ...p.structured, outcome },
    rounds: p.rounds, qa: { score: qa.score, checks: qa.checks, stages: qa.stages }, cost: p.cost, orphan: true,
  });
  emit('call.completed', { leadId: null, outcome, status: 'orphan', name: log.leadName, qa: qa.score, mode: log.mode });
  return { ok: true, orphan: true, outcome, callLogId: String(log._id), qa: qa.score };
}

/* ---------------- Place a call ---------------- */
// TEST_MODE (ya opts.simulate): simulation chalo aur wahi webhook pipeline process kare
async function placeCall(lead, opts = {}) {
  const cfg = await getAgentConfig();
  if (isTestMode() || opts.simulate) {
    // persona rotation: lead-id hash se har lead ko alag persona, retry par agla persona
    const idHash = String(lead._id || lead.placeId || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    const persona = opts.persona || S.SIM_ROTATION[(idHash + (lead.attempts || 0)) % S.SIM_ROTATION.length];
    const sim = S.runSimulation({ lead, cfg, persona, signal: opts.signal, now: opts.now });
    const r = await handleVapiWebhook(sim.report, { leadId: lead._id, mode: opts.mode || 'simulated', rounds: sim.rounds, now: opts.now });
    return { callId: sim.report.message.call.id, simulated: true, persona, outcome: r.outcome, status: r.status, rounds: sim.rounds, qa: sim.qa };
  }
  if (!has(E().VAPI_API_KEY) || !has(E().VAPI_PHONE_NUMBER_ID)) {
    throw Object.assign(new Error('Vapi keys set nahi hain (VAPI_API_KEY / VAPI_PHONE_NUMBER_ID) - TEST_MODE=true karke simulator se test karo'), { status: 400 });
  }
  const sysPrompt = await buildSystemPrompt(lead, cfg);
  const agent = C.agentFor({ agentName: cfg.agentName, aiDisclosure: cfg.aiDisclosure, lead, services: C.effectiveKnowledge(cfg).services, objections: C.effectiveKnowledge(cfg).objections });
  const body = buildVapiPayload(lead, cfg, sysPrompt, agent.greeting());
  const fetchFn = opts.fetch || fetch;
  const res = await fetchFn('https://api.vapi.ai/call', {
    method: 'POST',
    headers: { Authorization: `Bearer ${E().VAPI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data === 'string' ? data : (data.message || JSON.stringify(data)));
  return { callId: data.id, simulated: false };
}

// manual "Call now" (admin panel): DNC guard + attempts guard; window ke bahar force chahiye
async function callNow(leadId, { force = false, persona, by, fetch } = {}) {
  const lead = await Lead.findById(leadId);
  if (!lead) throw Object.assign(new Error('lead nahi mila'), { status: 404 });
  const dnc = await Dnc.findOne({ phone: lead.phone });
  if (dnc || lead.status === 'dnc') throw Object.assign(new Error('ye number DNC list me hai - call nahi ho sakta'), { status: 409 });
  if (lead.status === 'calling') throw Object.assign(new Error('call already chal rahi hai'), { status: 409 });
  const cfg = await getAgentConfig();
  const now = new Date();
  if (!force && !isTestMode()) {
    const open = callingWindow(cfg, now);
    if (!open.open) throw Object.assign(new Error(`calling window ke bahar (${open.reason}) - force karne ke liye "force" bhejo`), { status: 409, window: open });
  }
  lead.status = 'calling'; lead.calledAt = now; lead.attempts += 1; lead.nextCallAt = undefined;
  pushHistory(lead, 'call_now', { by });
  await lead.save();
  try {
    const r = await placeCall(lead, { persona, now, fetch });
    if (!r.simulated) await Lead.updateOne({ _id: lead._id, status: 'calling' }, { $set: { callId: r.callId } });
    return r;
  } catch (e) {
    const fresh = await Lead.findById(lead._id);
    if (fresh && fresh.status === 'calling') {
      fresh.lastError = String(e.message).slice(0, 300);
      scheduleRetry(fresh, 'failed', cfg, now);
      pushHistory(fresh, 'call_failed', { notes: fresh.lastError });
      await fresh.save();
    }
    throw e;
  }
}

/* ---------------- Scheduler ---------------- */
let lastCallStartedAt = 0;
let lastTick = null; // dashboard ke liye pichla tick result

// calling window ki state (IST hours + call days + daily limit + parallel slots)
function callingWindow(cfg, now = new Date()) {
  const w = T.istWall(now);
  const days = Array.isArray(cfg.callDays) && cfg.callDays.length ? cfg.callDays : [1, 2, 3, 4, 5, 6];
  const inHours = T.isWithinHours(now, cfg.callStartHour, cfg.callEndHour);
  const onDay = days.includes(w.dow);
  if (!cfg.callingEnabled) return { open: false, reason: 'calling_disabled' };
  if (!onDay) return { open: false, reason: 'non_calling_day' };
  if (!inHours) return { open: false, reason: 'outside_hours' };
  return { open: true, reason: '' };
}

async function reapStaleCalls(cfg, now = new Date()) {
  const cutoff = new Date(now.getTime() - (cfg.staleCallMinutes || 10) * 60000);
  const stale = await Lead.find({ status: 'calling', calledAt: { $lt: cutoff }, isPractice: { $ne: true } });
  let reaped = 0;
  for (const lead of stale) {
    scheduleRetry(lead, 'no_answer', cfg, now);
    pushHistory(lead, 'call_stale', { notes: 'webhook nahi aaya - call timeout' });
    await CallLog.create({ callId: lead.callId, leadId: lead._id, leadName: lead.name, phone: lead.phone, mode: 'stale', outcome: 'no_answer', endedReason: 'stale-timeout', startedAt: lead.calledAt, endedAt: now, durationSeconds: Math.round((now - lead.calledAt) / 1000), rounds: [], qa: { score: 0, checks: [], stages: [] }, summary: 'Call ka result nahi aaya (timeout) - lead queue me wapas.' });
    await lead.save();
    emit('call.completed', { leadId: String(lead._id), outcome: 'no_answer', status: lead.status, name: lead.name, qa: 0, mode: 'stale' });
    reaped++;
  }
  return reaped;
}

async function pickNextLead(cfg, now) {
  const dncPhones = await Dnc.distinct('phone');
  return Lead.findOneAndUpdate({
    status: 'new', isPractice: { $ne: true }, attempts: { $lt: cfg.maxAttempts },
    phone: { $nin: dncPhones },
    $or: [{ nextCallAt: null }, { nextCallAt: { $lte: now } }],
  }, { status: 'calling', calledAt: now, $inc: { attempts: 1 } }, { sort: { score: -1, createdAt: 1 }, new: true });
}

// ek scheduler tick: stale calls saaf karo, phir available slots me calls lagao
async function callNext(opts = {}) {
  const cfg = await getAgentConfig();
  const now = opts.now ? new Date(opts.now) : new Date();
  const result = { at: now, skipped: null, placed: [], reaped: 0 };
  await reapStaleCalls(cfg, now).then(n => { result.reaped = n; });
  if (!cfg.callingEnabled) { result.skipped = 'calling_disabled'; lastTick = result; return result; }
  const win = callingWindow(cfg, now);
  if (!opts.force && !win.open) { result.skipped = win.reason; lastTick = result; return result; }
  const todayCalls = await CallLog.countDocuments({ isPractice: { $ne: true }, createdAt: { $gte: T.istDayStart(now) } });
  result.todayCalls = todayCalls;
  const busy = await Lead.countDocuments({ status: 'calling', isPractice: { $ne: true } });
  let slots = Math.min(cfg.maxParallel - busy, cfg.dailyCallLimit - todayCalls);
  if (!opts.force && Date.now() - lastCallStartedAt < (cfg.callGapSeconds || 0) * 1000) slots = 0;
  if (slots <= 0) { result.skipped = busy >= cfg.maxParallel ? 'parallel_limit' : todayCalls >= cfg.dailyCallLimit ? 'daily_limit' : 'call_gap'; lastTick = result; return result; }
  while (slots-- > 0) {
    const lead = await pickNextLead(cfg, now);
    if (!lead) { result.skipped = result.skipped || 'no_leads'; break; }
    try {
      const r = await placeCall(lead, { now: opts.now });
      if (!r.simulated) await Lead.updateOne({ _id: lead._id, status: 'calling' }, { $set: { callId: r.callId } });
      lastCallStartedAt = Date.now();
      result.placed.push({ id: String(lead._id), name: lead.name, persona: r.persona, outcome: r.outcome, status: r.status });
    } catch (e) {
      const fresh = await Lead.findById(lead._id);
      if (fresh) {
        fresh.lastError = String(e.message).slice(0, 300);
        scheduleRetry(fresh, 'failed', cfg, now);
        await CallLog.create({ leadId: fresh._id, leadName: fresh.name, phone: fresh.phone, mode: 'live', outcome: 'failed', endedReason: 'api-error', summary: fresh.lastError, rounds: [], qa: { score: 0, checks: [], stages: [] } });
        pushHistory(fresh, 'call_failed', { notes: fresh.lastError });
        await fresh.save();
      }
      result.failed = (result.failed || 0) + 1;
    }
  }
  lastTick = result;
  return result;
}

// follow-up pass: callback ka time aa gaya -> lead wapas queue me
async function processFollowups(now = new Date()) {
  const cfg = await getAgentConfig();
  const due = await Lead.find({ status: 'callback', isPractice: { $ne: true }, $or: [{ callbackAt: { $lte: now } }, { callbackAt: null, callbackTime: { $ne: null } }] });
  let queued = 0;
  for (const lead of due) {
    // purane (v2) leads me sirf callbackTime text hota hai -> parse karke instant banao
    if (!lead.callbackAt) lead.callbackAt = C.parseCallbackTime(lead.callbackTime, now) || T.istNextDayAt(now, 11, 0, 1);
    if (lead.callbackAt > now) { await lead.save(); continue; }
    if (lead.attempts >= cfg.maxAttempts) { lead.status = 'failed'; pushHistory(lead, 'max_attempts'); await lead.save(); continue; }
    lead.status = 'new'; lead.nextCallAt = null;
    pushHistory(lead, 'callback_due');
    await lead.save(); queued++;
  }
  return { queued };
}

/* ---------------- Telegram ---------------- */
const tgEsc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
async function tg(text) {
  const token = E().TELEGRAM_BOT_TOKEN;
  if (!has(token)) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: E().TELEGRAM_CHAT_ID, text: String(text).slice(0, 4000), parse_mode: 'HTML' }),
    });
    return r.ok;
  } catch (e) { console.error('telegram', e.message); return false; }
}
async function notifyTest() {
  const ok = await tg('✅ <b>Global Admire AI Sales Caller</b>\nTelegram notifications kaam kar rahe hain.');
  return { ok, configured: has(E().TELEGRAM_BOT_TOKEN) };
}

/* ---------------- Pipeline health ---------------- */
async function pipelineHealth() {
  const cfg = await getAgentConfig();
  const now = new Date();
  const win = callingWindow(cfg, now);
  const [total, newLeads, calling, callbacks, dncCount, todayCalls, liveCalls, simCalls] = await Promise.all([
    Lead.countDocuments({ isPractice: { $ne: true } }), Lead.countDocuments({ status: 'new', isPractice: { $ne: true } }),
    Lead.countDocuments({ status: 'calling', isPractice: { $ne: true } }), Lead.countDocuments({ status: 'callback', isPractice: { $ne: true } }),
    Dnc.countDocuments(), Lead.countDocuments({ calledAt: { $gte: T.istDayStart(now) }, isPractice: { $ne: true } }),
    CallLog.countDocuments({ mode: 'live', isPractice: { $ne: true } }), CallLog.countDocuments({ mode: { $ne: 'live' }, isPractice: { $ne: true } }),
  ]);
  const today = T.istDayStart(now);
  const lastCall = await CallLog.findOne({ isPractice: { $ne: true } }).sort({ createdAt: -1 }).select('createdAt mode outcome');
  const jwtOk = has(E().JWT_SECRET) && E().JWT_SECRET.length >= 32;
  const dbState = mongooseState();
  const checks = [
    { id: 'db', label: 'Database (MongoDB)', status: dbState === 'connected' ? 'ok' : 'fail', detail: dbState },
    { id: 'auth', label: 'Admin login (JWT sessions)', status: jwtOk ? 'ok' : 'warn', detail: jwtOk ? 'JWT secret configured' : 'JWT_SECRET chhota/missing - .env me lamba random secret daalo' },
    { id: 'leads', label: 'Lead finder (Google Places)', status: isTestMode() ? 'ok' : has(E().GOOGLE_PLACES_KEY) ? 'ok' : 'warn', detail: isTestMode() ? 'TEST_MODE: mock leads' : has(E().GOOGLE_PLACES_KEY) ? 'Places API key configured' : 'GOOGLE_PLACES_KEY missing - leads manually add karo' },
    { id: 'voice', label: 'AI voice calls (Vapi)', status: isTestMode() ? 'ok' : (has(E().VAPI_API_KEY) && has(E().VAPI_PHONE_NUMBER_ID)) ? 'ok' : 'warn', detail: isTestMode() ? 'TEST_MODE: simulator (11 personas)' : (has(E().VAPI_API_KEY) && has(E().VAPI_PHONE_NUMBER_ID)) ? 'Vapi configured' : 'Vapi keys missing - calls simulate hongi' },
    { id: 'scheduler', label: 'Scheduler (auto calling)', status: cfg.callingEnabled ? (win.open ? 'ok' : 'warn') : 'warn', detail: cfg.callingEnabled ? (win.open ? `ON - aaj ${todayCalls}/${cfg.dailyCallLimit} calls, ${calling} chal rahi` : `ON, par window band (${win.reason})`) : 'PAUSED (admin ne band kiya)' },
    { id: 'followups', label: 'Follow-up engine', status: 'ok', detail: `${callbacks} callback pending` },
    { id: 'notify', label: 'Telegram notifications', status: has(E().TELEGRAM_BOT_TOKEN) ? 'ok' : 'warn', detail: has(E().TELEGRAM_BOT_TOKEN) ? 'configured' : 'TELEGRAM_BOT_TOKEN missing' },
    { id: 'storage', label: 'Call logs', status: 'ok', detail: `${liveCalls} live, ${simCalls} simulated/practice` },
  ];
  return { ok: checks.every(c => c.status !== 'fail'), checks, summary: { total, new: newLeads, calling, callbacks, dnc: dncCount, todayCalls, dailyCallLimit: cfg.dailyCallLimit, window: win, lastCallAt: lastCall ? lastCall.createdAt : null, lastTick: lastTick ? { at: lastTick.at, placed: lastTick.placed.length, skipped: lastTick.skipped } : null } };
}
function mongooseState() {
  try { const mongoose = require('mongoose'); const s = mongoose.connection.readyState; return s === 1 ? 'connected' : s === 2 ? 'connecting' : 'down'; }
  catch { return 'unknown'; }
}

module.exports = {
  getAgentConfig, normPhone, scoreLead, findLeads, mockLeads, buildSystemPrompt, buildVapiPayload, OUTCOME_SCHEMA,
  classifyEndedReason, parseReport, webhookAuthorized, scheduleRetry, addToDnc, handleVapiWebhook,
  placeCall, callNow, callingWindow, reapStaleCalls, pickNextLead, callNext, processFollowups,
  tg, notifyTest, pipelineHealth, isTestMode, has,
};
