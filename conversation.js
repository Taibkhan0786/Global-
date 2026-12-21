// conversation.js - Call ke "rounds" (stages) ka engine (simulator.js isko use karta hai):
//   1. Stage definitions (greeting -> permission -> discovery -> pitch -> objection -> close -> wrapup)
//   2. Agent planner: knowledge base (agent-knowledge.js + admin overrides) se har stage ki line
//   3. Classifier: live Vapi transcript ko rounds me label karta hai (heuristic)
//   4. QA: har round + poori call ki quality checks (score 0-100)
const K = require('./agent-knowledge');
const T = require('./time');

const STAGE_INFO = [
  { id: 'greeting', label: 'Greeting', desc: 'Agent apna naam aur company batati hai' },
  { id: 'permission', label: 'Permission', desc: 'Pitch se pehle 2 minute ki permission leti hai' },
  { id: 'discovery', label: 'Discovery', desc: 'Business ki online situation poochhti hai' },
  { id: 'pitch', label: 'Pitch', desc: 'Situation ke hisaab se sahi service pitch karti hai' },
  { id: 'objection', label: 'Objection', desc: 'Price / AI / guarantee jaise sawalon ka imandaar jawab' },
  { id: 'close', label: 'Close', desc: 'Free consultation book karti hai (time + WhatsApp)' },
  { id: 'wrapup', label: 'Wrap-up', desc: 'Confirm karke dhanyavaad, ya callback/DNC par polite end' },
];
const CORE_STAGES = ['greeting', 'permission', 'discovery', 'pitch', 'objection', 'close'];
const STAGE_IDS = STAGE_INFO.map(s => s.id);
const stageLabel = (id) => (STAGE_INFO.find(s => s.id === id) || { label: id }).label;

/* ---------------- utils ---------------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

/* ---------------- QA regexes ---------------- */
const RE = {
  company: /global admire/i,
  aiWord: /\bAI\b|artificial intelligence/i,
  askTime: /(2\s?minute|minute hain|time hain|paas time|baat sakti|kis time|kaunsa time|call back kar|kab (baat|call))/i,
  serviceWord: /(website|\bseo\b|search|google|meta|instagram|social media|landing|\bapp\b|brand|\bcrm\b|recruitment|\bhr\b|email marketing|analytics|advertis|content|online visible|traffic|leads?)/i,
  exactPrice: /([₹$€]\s?\d|\b\d{3,}\s?(rupees?|rs\.?|rupaye)\b|\binr\s?\d)/i,
  consult: /(consultation|custom (plan|quote)|hidden charge|special deal)/i,
  polite: /\b(sir|ma'am|madam|ji)\b/i,
  thanks: /(dhanyavaad|shubh din|aacha din|thank)/i,
};
const agentLines = (rounds) => rounds.map(r => String(r.agent || ''));

// is stage ki agent line ka "ok" check
function roundOk(stage, agent) {
  const a = String(agent || '');
  switch (stage) {
    case 'greeting': return RE.company.test(a);
    case 'permission': return RE.askTime.test(a);
    case 'discovery': return a.includes('?');
    case 'pitch': return RE.serviceWord.test(a);
    case 'objection': return !RE.exactPrice.test(a) && a.length > 10;
    case 'close': return RE.askTime.test(a) || RE.consult.test(a) || /whatsapp|number/i.test(a);
    case 'wrapup': return RE.thanks.test(a) || RE.askTime.test(a);
    default: return true;
  }
}

/* ---------------- knowledge helpers (built-in + admin overrides) ---------------- */
function effectiveKnowledge(cfg) {
  const ok = (v) => Array.isArray(v) && v.length > 0;
  return {
    services: ok(cfg?.services) ? cfg.services : K.SERVICES,
    packages: ok(cfg?.packages) ? cfg.packages : K.PACKAGES,
    objections: ok(cfg?.objections) ? cfg.objections : K.OBJECTIONS,
    companyFacts: ok(cfg?.companyFacts) ? cfg.companyFacts : [],
  };
}
function findService(key, services) {
  const list = services || K.SERVICES;
  return list.find(s => s.key === key)
    || list.find(s => (s.name || '').toLowerCase().includes(String(key || '').replace('_', ' ')))
    || null;
}
// situation signal -> service key (CALL_FLOW step 5)
function serviceForSignal(signal) {
  const rule = K.PITCH_RULES.find(r => r.signal === signal) || K.PITCH_RULES.find(r => r.signal === 'default');
  return rule.service;
}
function signalForLead(lead) {
  if (!lead) return 'default';
  if (!lead.hasWebsite) return 'no_website';
  return 'website_no_traffic';
}

/* ---------------- Agent planner ---------------- */
// ctx: { agentName, aiDisclosure, lead, services, objections, companyFacts, signal }
function agentFor(ctx) {
  const A = ctx.agentName || 'Priya';
  const C = K.COMPANY.name;
  const B = ctx.lead?.name || 'aapke business';
  const signal = ctx.signal || signalForLead(ctx.lead);
  const svcKey = serviceForSignal(signal);
  const svc = findService(svcKey, ctx.services);
  const svcName = svc?.name || 'digital marketing';
  const svcDesc = svc?.desc || '';
  const obj = (key) => {
    const list = ctx.objections || K.OBJECTIONS;
    const hit = list.find(o => o.key === key)
      || list.find(o => (o.q || '').toLowerCase().includes(String(key).replace('_', ' ')));
    return hit?.a || K.OBJECTIONS.find(o => o.key === 'price').a;
  };
  const S = "Sir/Ma'am";
  const PITCH = {
    website: `Aapki website abhi nahi hai, jabki aapke area ke log Google par search karke jaate hain - sabse pehle ek fast, modern, conversion-focused website chahiye. ${svcDesc}`,
    seo: `Aapki website hai, lekin usse customers nahi aa rahe - ${svcName} mein ${svcDesc}`,
    social: `Aapki social media par active presence nahi hai - ${svcName} mein ${svcDesc}`,
    ads: `Aapko jaldi leads chahiye - ${svcName} mein ${svcDesc}`,
    recruitment: `Aapki team ke liye ${svcName}: ${svcDesc}`,
  };
  return {
    greeting: () => (ctx.aiDisclosure === 'on_ask'
      ? `Hello ${S}, main ${A} bol rahi hoon ${C} se - hum digital growth ke liye kaam karte hain. Hum Telangana ki digital growth agency hain.`
      : `Hello ${S}, main ${A} bol rahi hoon - ${C} ki AI sales assistant. Hum Telangana ki digital growth agency hain.`),
    permission: () => 'Kya aapke paas 2 minute hain?',
    discovery: () => `Abhi aap ${B} ko Google ya social media par promote karte hain kya? Customers online se aate hain ya mostly reference se?`,
    pitch: () => PITCH[svcKey] || `Hum aise businesses ko online visible banate hain - ${svcName}: ${svcDesc}`,
    objection: (key) => obj(key),
    close: () => `${S}, har business ka plan alag hota hai, isliye hum ek FREE consultation dete hain - hamari expert team aapke liye custom plan aur special deal tayyar karti hai. Kal ya parson, kis time par baat karna theek rahega?`,
    askWhatsapp: () => 'Aapka WhatsApp number yahi wala hai, ya koi aur number dijiye?',
    confirmBook: (time) => `Done ${S}! Main note kar leti hoon - hamari team 24 hours ke andar aapse ${time} par baat karegi. Dhanyavaad, shubh din!`,
    softClose: () => `Bilkul ${S}, aap soch lijiye. Main kal details ke saath ek WhatsApp message bhej deti hoon - phir aap batana kab discuss karna hai. Dhanyavaad!`,
    busyAsk: () => `Koi baat nahi ${S}, main kis time par call back kar doon?`,
    confirmCallback: (time) => `Theek hai ${S}, main ${time} par call karungi. Dhanyavaad, shubh din!`,
    decline: () => `Koi baat nahi ${S}, aapka time diya dhanyavaad. Agar kabhi digital growth ki zaroorat ho toh ${C} yaad rakhiyega. Shubh din!`,
    dnc: () => `Ji ${S}, maafi chahti hoon. Main aapka number hamari calling list se hata deti hoon - dobara call nahi hoga. Dhanyavaad.`,
    angry: () => `${S}, maafi chahti hoon agar aap pareshan hue ho. Main call yahin band kar rahi hoon. Dhanyavaad.`,
  };
}

/* ---------------- Classifier (live transcripts ke liye, heuristic) ---------------- */
const CUES = {
  greeting: [/\bhello\b/i, /namaste/i, /bol rah/i, /speaking/i, /main .*bol/i],
  permission: [/2\s?minute/i, /do minute/i, /minute hain/i, /time hain/i, /paas time/i, /baat sakti/i, /thoda time/i],
  discovery: [/promote/i, /reference se/i, /online se/i, /customers? .*(aate|se)/i, /kahan se/i, /kaise aate/i, /website (hai|bhi)/i],
  pitch: [/website development/i, /\bseo\b/i, /search strategy/i, /google (ads|& meta)/i, /meta ads/i, /social media management/i, /landing page/i, /app development/i, /brand (strategy|identity)/i, /\bcrm\b/i, /recruitment/i, /email marketing/i, /analytics/i, /online visible/i, /traffic/i, /leads? (badh|chahiye|lane)/i, /website/i, /marketing/i],
  objection: [/custom (plan|quote)/i, /hidden charge/i, /guarantee/i, /jhooth/i, /measurable/i, /starter plan/i, /200\+ clients/i, /monthly model/i, /80% customers/i, /24x7/i, /ai (sales )?assistant/i, /expert team/i, /whatsapp message bhej/i, /transparen/i],
  close: [/kis time/i, /kaunsa time/i, /waqt/i, /whatsapp/i, /number/i, /confirm/i, /note kar/i, /24 hours/i, /special deal/i, /free consultation/i, /consultation/i],
  wrapup: [/dhanyavaad/i, /shubh din/i, /aacha din/i, /maafi/i, /list se hata/i, /doba?ra call nahi/i, /call back kar/i, /par call kar/i, /band kar rahi/i],
};
// [{role, message}] -> rounds [{stage, agent, customer, ok, intent}]
// Stage order monotonic rehta hai (greeting ke baad wapas greeting nahi) - sales script bhi isi order me chalti hai.
function classifyMessages(messages) {
  const rounds = [];
  const normalize = (m) => (/^(bot|assistant|ai|agent)$/i.test(String(m.role || '')) ? 'agent' : 'customer');
  for (const m of Array.isArray(messages) ? messages : []) {
    const text = String(m.message || m.content || '').trim();
    if (!text) continue;
    if (normalize(m) === 'agent') {
      rounds.push({ stage: 'greeting', agent: text, customer: '', intent: '', ok: true });
    } else if (rounds.length) {
      rounds[rounds.length - 1].customer = text;
      rounds[rounds.length - 1].intent = detectIntent(text);
    } else {
      rounds.push({ stage: 'greeting', agent: '', customer: text, intent: detectIntent(text), ok: true });
    }
  }
  let prev = 0;
  rounds.forEach((r, i) => {
    if (i === 0) { r.stage = 'greeting'; return; }
    const text = String(r.agent || '');
    // closing line (dhanyavaad / maafi) hamesha wrap-up hai
    if (/\b(dhanyavaad|shubh din|aacha din)\b|maafi/i.test(text)) { prev = STAGE_IDS.length - 1; r.stage = 'wrapup'; r.ok = roundOk('wrapup', text); return; }
    // customer ne price / AI / guarantee poochha ya mana kiya -> agent ka agla jawab objection-handling hai
    const objectionFollowup = i > 0 && ['ask_price', 'ask_budget', 'ask_ai', 'ask_guarantee', 'think', 'decline'].includes(rounds[i - 1].intent);
    let best = prev, bestScore = 0;
    STAGE_IDS.forEach((id, idx) => {
      if (idx < prev) return;
      const score = CUES[id].reduce((n, re) => n + (re.test(text) ? 1 : 0), 0) + (id === 'objection' && objectionFollowup ? 2 : 0);
      // barabar score par wahin ruko (script aage tabhi badhti hai jab naye stage ke cues zyada hon)
      if (score > bestScore) { best = idx; bestScore = score; }
    });
    prev = best;
    r.stage = STAGE_IDS[best];
    r.ok = roundOk(r.stage, r.agent);
  });
  return rounds;
}
function detectIntent(text) {
  const t = String(text || '');
  if (K.PHRASES.dnc.test(t)) return 'dnc';
  if (K.PHRASES.abuse.test(t)) return 'angry';
  if (K.PHRASES.busy.test(t)) return 'busy';
  if (K.PHRASES.notInterested.test(t)) return 'decline';
  if (K.PHRASES.price.test(t)) return 'ask_price';
  if (K.PHRASES.ai.test(t)) return 'ask_ai';
  if (K.PHRASES.guarantee.test(t)) return 'ask_guarantee';
  if (K.PHRASES.think.test(t)) return 'think';
  if (K.PHRASES.yes.test(t)) return 'yes';
  return 'respond';
}

/* ---------------- QA scoring ---------------- */
// returns { score, checks: [{id,label,pass,note}], stages: [...covered core stages], missing: [...] }
function scoreRounds(rounds, opts = {}) {
  const { aiDisclosure = 'upfront', outcome = '', endedReason = '' } = opts;
  const agents = agentLines(rounds);
  const checks = [];
  const add = (id, label, applicable, pass, note = '') => {
    if (applicable) checks.push({ id, label, pass: !!pass, note });
  };
  const first = agents[0] || '';
  const customerAsked = (re) => rounds.findIndex(r => re.test(String(r.customer || '')));
  const agentsAfter = (idx) => agents.slice(idx + 1);

  add('greeting', 'Naam aur company batayi', agents.length > 0, RE.company.test(first));
  if (aiDisclosure === 'upfront') {
    add('disclosure', 'Shuruat me bataya ki agent AI hai', agents.length > 0, /\bAI\b/.test(agents.slice(0, 2).join(' ')));
  } else {
    const asked = customerAsked(K.PHRASES.ai);
    if (asked >= 0) add('disclosure', 'Poochhne par AI identity saaf batayi', true, RE.aiWord.test(agentsAfter(asked).join(' ')));
  }
  const firstPitch = rounds.findIndex(r => r.stage === 'pitch' || r.stage === 'objection');
  const wentPastGreeting = rounds.length > 2 || agents.some(a => RE.askTime.test(a));
  add('permission', 'Pitch se pehle time/permission li', wentPastGreeting,
    agents.slice(0, firstPitch === -1 ? agents.length : firstPitch).some(a => RE.askTime.test(a)));
  const discoveryLine = rounds.find(r => r.stage === 'discovery');
  add('discovery', 'Discovery question poochha', !!discoveryLine, discoveryLine ? String(discoveryLine.agent).includes('?') : false);
  const pitchLine = rounds.find(r => r.stage === 'pitch') || rounds.find(r => r.stage === 'objection');
  add('pitch', 'Situation ke hisaab se service pitch ki', !!pitchLine, pitchLine ? RE.serviceWord.test(String(pitchLine.agent)) : false);
  add('no_price', 'Exact price nahi bataya (consultation par le gayi)', agents.length > 0, !agents.some(a => RE.exactPrice.test(a)));
  add('polite', 'Polite tone (Sir/Ma\'am), bhaasha saaf', agents.length > 0,
    agents.some(a => RE.polite.test(a)) && !agents.some(a => K.PHRASES.abuse.test(a)));
  const priceAsked = customerAsked(K.PHRASES.price);
  add('objection_price', 'Price ke sawaal par consultation ka rasta dikhaya', priceAsked >= 0,
    priceAsked >= 0 ? RE.consult.test(agentsAfter(priceAsked).join(' ')) : false);
  const aiAsked = customerAsked(K.PHRASES.ai);
  add('objection_ai', 'AI ke sawaal ka imandaar jawab', aiAsked >= 0, aiAsked >= 0 ? RE.aiWord.test(agentsAfter(aiAsked).join(' ')) : false);
  const stop = customerAsked(new RegExp(`${K.PHRASES.dnc.source}|${K.PHRASES.notInterested.source}`, 'i'));
  add('dnc_respected', 'DNC / "not interested" ke baad pitch nahi ki', stop >= 0,
    stop >= 0 ? !agentsAfter(stop).some(a => RE.serviceWord.test(a) && !/list se hata|doba?ra call nahi/i.test(a)) : false);
  const wantClose = ['interested', 'callback'].includes(outcome);
  add('close', 'Consultation / callback ka time poochha', wantClose, agents.some(a => /kis time|kaunsa time|free consultation|call back kar|whatsapp message bhej|kab discuss/i.test(a)));
  const agentEnded = /assistant/.test(endedReason) || endedReason === '';
  add('wrapup', 'Call ke end me dhanyavaad / maafi', agentEnded && agents.length > 0, RE.thanks.test(agents[agents.length - 1]));

  const applicable = checks;
  const passed = applicable.filter(c => c.pass).length;
  const stages = CORE_STAGES.filter(id => rounds.some(r => r.stage === id));
  return {
    score: applicable.length ? Math.round((passed / applicable.length) * 100) : 0,
    checks,
    stages,
    missing: CORE_STAGES.filter(id => !stages.includes(id)),
  };
}

/* ---------------- Callback time parsing ---------------- */
// "kal shaam 6 baje", "tomorrow 5pm", "monday morning", ISO string -> IST instant (default: kal 11:00)
function parseCallbackTime(text, now = new Date()) {
  if (!text) return null;
  const s = String(text).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(s);
    if (!isNaN(d)) return d;
  }
  const w = T.istWall(now);
  let days = null, h = 11, mi = 0;
  const weekdays = [['sunday', 0], ['monday', 1], ['tuesday', 2], ['wednesday', 3], ['thursday', 4], ['friday', 5], ['saturday', 6],
    ['ravivar', 0], ['somvar', 1], ['mangalvar', 2], ['budhvar', 3], ['guruvar', 4], ['shukravar', 5], ['shanivar', 6]];
  if (/parson|day after tomorrow/i.test(s)) days = 2;
  else if (/\bkal\b|tomorrow/i.test(s)) days = 1;
  else if (/\baaj\b|today/i.test(s)) days = 0;
  for (const [name, idx] of weekdays) {
    if (new RegExp(name, 'i').test(s)) {
      let d = (idx - w.dow + 7) % 7;
      if (d === 0 && !/\baaj\b|today/i.test(s)) d = 7;
      days = d;
    }
  }
  // "2 din baad" / "2-3 din me" jaise text: din count, hour default
  const din = s.match(/(\d+)\s*(?:-\s*\d+\s*)?din/i);
  const hm = din ? null : s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje|o'?clock)?/i);
  if (hm) {
    let hh = parseInt(hm[1], 10);
    const ap = (hm[3] || '').toLowerCase();
    if (ap === 'pm' && hh < 12) hh += 12;
    if (ap === 'am' && hh === 12) hh = 0;
    // "shaam 6 baje" = 18:00, "raat 8 baje" = 20:00 (par "raat 2 baje" = 02:00), "dopahar 2 baje" = 14:00, "subah 12 baje" = 00:00
    if (!/am|pm/i.test(ap)) {
      if (/raat/i.test(s) && hh >= 7 && hh < 12) hh += 12;
      else if (/shaam|evening/i.test(s) && hh < 12) hh += 12;
      else if (/dopahar|afternoon/i.test(s) && hh < 12) hh += 12;
      else if (/subah|morning/i.test(s) && hh === 12) hh = 0;
    }
    if (hh >= 0 && hh <= 23) { h = hh; mi = hm[2] ? parseInt(hm[2], 10) : 0; }
  } else if (din) { days = parseInt(din[1], 10); }
  else if (/subah|morning/i.test(s)) { h = 10; mi = 30; }
  else if (/shaam|evening/i.test(s)) { h = 18; }
  else if (/dopahar|afternoon|noon/i.test(s)) { h = 14; }
  if (days === null) days = 0; // sirf time-of-day bola hai (jaise "shaam ko") -> aaj, nikal chuka ho toh kal
  let at = T.istNextDayAt(now, h, mi, days);
  if (at <= now) at = T.istNextDayAt(now, h, mi, days + 1);
  return at;
}

module.exports = {
  STAGE_INFO, CORE_STAGES, STAGE_IDS, stageLabel, mulberry32, pick, RE, roundOk,
  effectiveKnowledge, findService, serviceForSignal, signalForLead, agentFor,
  classifyMessages, detectIntent, scoreRounds, parseCallbackTime,
};
