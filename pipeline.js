// pipeline.js - Lead finder (Google Places) + AI Caller (Vapi) + webhook + cron
const { Lead, TrainingDoc, AgentConfig, CallLog } = require('./models');
const K = require('./agent-knowledge');

const {
  PUBLIC_URL, GOOGLE_PLACES_KEY, VAPI_API_KEY, VAPI_PHONE_NUMBER_ID,
  ELEVENLABS_VOICE_ID, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
} = process.env;

const istNow = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));

async function getAgentConfig() {
  return (await AgentConfig.findOne({ key: 'global' })) || (await AgentConfig.create({}));
}

/* ---------------- Lead Finder (Google Places API New) ---------------- */
async function findLeads({ category, city, maxPages = 3 }) {
  const query = `${category} in ${city}`;
  const cfg = await getAgentConfig();
  let pageToken, saved = 0, skipped = 0;
  for (let i = 0; i < maxPages; i++) {
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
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
        await Lead.updateOne({ placeId: p.id }, { $setOnInsert: {
          placeId: p.id, name: p.displayName?.text, phone, address: p.formattedAddress,
          category, city, rating: p.rating, reviews: p.userRatingCount, hasWebsite: !!p.websiteUri,
        } }, { upsert: true });
        saved++;
      } catch { skipped++; }
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
    await new Promise(r => setTimeout(r, 2000));
  }
  return { query, saved, skipped };
}

function normPhone(p) {
  if (!p) return null;
  let d = p.replace(/[^\d+]/g, '');
  if (!d.startsWith('+')) d = d.length === 10 ? '+91' + d : '+' + d;
  return /^\+91[6-9]\d{9}$/.test(d) ? d : null; // sirf Indian mobile numbers
}

/* ---------------- Training material load ---------------- */
async function getTrainingContext(lead) {
  const docs = await TrainingDoc.find({ active: true }).sort({ uploadedAt: -1 }).limit(5);
  return docs.map(d => `### TRAINING DOC: ${d.title}\n${d.content.slice(0, 6000)}`).join('\n\n');
}

/* ---------------- Agent system prompt (Global Admire) ---------------- */
async function buildSystemPrompt(lead) {
  const cfg = await getAgentConfig();
  const training = await getTrainingContext(lead);
  const services = K.SERVICES.map(s => `${s.id}. ${s.name} - ${s.desc}`).join('\n');
  const packages = K.PACKAGES.map(p => `${p.name} (${p.for}): ${p.includes.join(', ')} - ${p.note}`).join('\n');
  const team = K.COMPANY.team.join(', ');
  const flow = K.CALL_FLOW.map((f, i) => `${i + 1}. ${f}`).join('\n');
  const objections = K.OBJECTIONS.map(o => `Q: ${o.q}\nA: ${o.a}`).join('\n');
  const rules = K.HARD_RULES.map(r => `- ${r}`).join('\n');
  const followups = K.FOLLOWUP_RULES.map(r => `- ${r}`).join('\n');

  return `Tum ${cfg.agentName} ho - ${cfg.agentPersona} ${K.COMPANY.name} (${K.COMPANY.legalName}) se. Tum ek local business owner ko phone par baat kar rahi ho. Tumhari profile ek professional sales agent ki hai.

COMPANY (verify globaladmire.in):
- ${K.COMPANY.name}, Founder: ${K.COMPANY.founder}, CEO: ${K.COMPANY.ceo}, MD: ${K.COMPANY.managingDirector}
- HQ: ${K.COMPANY.hq} | Email: ${K.COMPANY.email} | Phone: ${K.COMPANY.phone}
- ${K.COMPANY.stats.join(' | ')} | Values: ${K.COMPANY.values.join(', ')}
- Divisions: ${K.COMPANY.divisions.join(', ')}
- Team: ${team}
- Tagline: "${K.COMPANY.tagline}" - Based in Mancherial, delivering globally.

PROSPECT: ${lead.name} (${lead.category}, ${lead.city})${lead.rating ? `, rating ${lead.rating} (${lead.reviews} reviews)` : ''}${lead.hasWebsite ? ', website hai' : ', abhi website nahi hai - sabse bada opportunity'}.

LANGUAGE: Natural Hinglish (Hindi + thoda English), short sentences, "Sir/Ma'am" use karo. Ek baar mein 1-2 sentence se zyada mat bolo. Robotic mat bolo.

SERVICES (11):
${services}

PACKAGES (custom quote after free consultation):
${packages}

METHODOLOGY: ${K.METHODOLOGY.join(' -> ')}

CALL FLOW:
${flow}

OBJECTION HANDLING:
${objections}

FOLLOW-UP RULES:
${followups}

HARD RULES:
${rules}
- Agar price poochhe toh EXACT price mat bolo - "free consultation mein custom plan aur special deal" par le jao.

${cfg.extraInstructions ? `ADMIN EXTRA INSTRUCTIONS (highest priority):\n${cfg.extraInstructions}\n` : ''}${training ? `TRAINING MATERIAL (admin ne diya hai, iska sabse zyada dhyan rakho):\n${training}` : ''}`.trim();
}

/* ---------------- Vapi call place ---------------- */
async function placeCall(lead) {
  const cfg = await getAgentConfig();
  const sysPrompt = await buildSystemPrompt(lead);
  const body = {
    phoneNumberId: VAPI_PHONE_NUMBER_ID,
    customer: { number: lead.phone, name: lead.name },
    assistant: {
      name: `${cfg.agentName} - ${K.COMPANY.name}`,
      firstMessage: `Hello Sir/Ma'am, main ${cfg.agentName} bol rahi hoon ${K.COMPANY.name} se - hum digital growth ke liye kaam karte hain. Kya aapke paas 2 minute hain?`,
      model: { provider: 'openai', model: 'gpt-4o', temperature: 0.6, messages: [{ role: 'system', content: sysPrompt }] },
      voice: { provider: '11labs', voiceId: ELEVENLABS_VOICE_ID, model: 'eleven_multilingual_v2' },
      transcriber: { provider: 'deepgram', model: 'nova-2', language: 'hi' },
      endCallFunctionEnabled: true,
      silenceTimeoutSeconds: 20,
      maxDurationSeconds: 300,
      server: { url: `${PUBLIC_URL}/webhook/vapi` },
      serverMessages: ['end-of-call-report'],
      analysisPlan: {
        summaryPrompt: 'Hinglish mein 2 line ka call summary likho.',
        structuredDataPlan: {
          enabled: true,
          schema: {
            type: 'object',
            properties: {
              outcome: { type: 'string', enum: ['interested', 'not_interested', 'callback', 'dnc', 'no_answer'] },
              callback_time: { type: 'string' },
              whatsapp_number: { type: 'string' },
              services_wanted: { type: 'array', items: { type: 'string' } },
              notes: { type: 'string' },
            },
          },
        },
      },
    },
  };
  const res = await fetch('https://api.vapi.ai/call', {
    method: 'POST',
    headers: { Authorization: `Bearer ${VAPI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(data));
  return data.id;
}

/* ---------------- Cron: next lead call karo ---------------- */
async function callNext() {
  const cfg = await getAgentConfig();
  if (!cfg.callingEnabled) return;
  const n = istNow();
  const h = n.getHours();
  if (n.getDay() !== 0 && h >= cfg.callStartHour && h < cfg.callEndHour) {
    const start = new Date(n); start.setHours(0, 0, 0, 0);
    const today = await Lead.countDocuments({ calledAt: { $gte: start } });
    if (today >= cfg.dailyCallLimit) return;
    const busy = await Lead.countDocuments({ status: 'calling' });
    if (busy >= cfg.maxParallel) return;
    const lead = await Lead.findOneAndUpdate(
      { status: 'new' }, { status: 'calling', calledAt: new Date(), $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, new: true });
    if (!lead) return;
    try {
      lead.callId = await placeCall(lead); await lead.save();
      console.log('📞 calling', lead.name, lead.phone);
    } catch (e) {
      console.error('call fail', e.message);
      lead.status = 'failed'; lead.summary = String(e.message).slice(0, 300); await lead.save();
    }
  }
}

/* ---------------- Follow-up cron: callback leads ko dobara call ---------------- */
async function processFollowups() {
  const now = new Date();
  const due = await Lead.find({ status: 'callback', callbackTime: { $ne: null } });
  for (const lead of due) {
    const cb = new Date(lead.callbackTime);
    if (isNaN(cb)) continue;
    if (cb <= now && lead.attempts < 4) {
      // callback time aa gaya - lead ko wapas queue mein daal do
      lead.status = 'new'; lead.nextFollowUp = null; await lead.save();
      console.log('🔁 followup queued', lead.name);
    }
  }
}

/* ---------------- Telegram notification ---------------- */
const tg = async (text) => {
  if (!TELEGRAM_BOT_TOKEN) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text, parse_mode: 'HTML' }),
    });
  } catch (e) { console.error('tg', e.message); }
};

/* ---------------- Vapi webhook ---------------- */
async function handleVapiWebhook(body, leadIdOverride) {
  const m = body?.message;
  if (m?.type !== 'end-of-call-report') return { ignored: true };
  const lead = leadIdOverride ? await Lead.findById(leadIdOverride) : await Lead.findOne({ callId: m.call?.id });
  if (!lead) return { noLead: true };
  const s = m.analysis?.structuredData || {};
  const noAnswer = ['customer-did-not-answer', 'customer-busy', 'voicemail'].includes(m.endedReason);
  const outcome = noAnswer ? 'no_answer' : (s.outcome || 'called');

  // CallLog mein hamesha record rakho
  await CallLog.create({
    callId: m.call?.id, leadId: lead._id, leadName: lead.name, phone: lead.phone,
    startedAt: m.startedAt ? new Date(m.startedAt) : undefined,
    endedAt: m.endedAt ? new Date(m.endedAt) : undefined,
    durationSeconds: m.durationSeconds || (m.metadata ? m.metadata.duration : undefined),
    endedReason: m.endedReason, outcome, transcript: m.transcript, summary: m.analysis?.summary, structured: s,
  });

  // history maintain karo
  lead.history = lead.history || [];
  lead.history.push({ at: new Date(), outcome, notes: s.notes || m.endedReason, services: s.services_wanted });

  if (outcome === 'no_answer') {
    lead.status = lead.attempts < 2 ? 'new' : 'failed';
  } else if (outcome === 'callback' && s.callback_time) {
    lead.status = 'callback'; lead.callbackTime = s.callback_time;
  } else {
    lead.status = outcome;
  }
  lead.summary = m.analysis?.summary || m.summary;
  lead.transcript = m.transcript;
  lead.structured = s;
  if (s.callback_time) lead.callbackTime = s.callback_time;
  await lead.save();

  if (['interested', 'callback'].includes(lead.status)) {
    await tg(`🔥 <b>${lead.status.toUpperCase()}</b>\n${lead.name} (${lead.category}, ${lead.city})\n📞 ${lead.phone}\nWhatsApp: ${s.whatsapp_number || '-'}\nCallback: ${s.callback_time || '-'}\nServices: ${(s.services_wanted || []).join(', ') || '-'}\n\n${lead.summary || ''}`);
  }
  return { ok: true, status: lead.status };
}

module.exports = { findLeads, placeCall, callNext, processFollowups, handleVapiWebhook, normPhone, getAgentConfig, buildSystemPrompt, tg };
