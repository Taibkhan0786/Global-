// simulator.js - Customer simulator + call simulation (TEST_MODE / Practice ke liye)
// Simulated agent wohi bolti hai jo knowledge base + config kehta hai (conversation.agentFor),
// aur customer 11 me se kisi persona ki tarah react karta hai. Result Vapi ke
// end-of-call-report jaisa shape me nikalta hai, taaki wahi webhook pipeline chale jo live call ke liye hai.
const K = require('./agent-knowledge');
const T = require('./time');
const C = require('./conversation');

// Persona = customer ki personality (flags ke hisaab se har round ka reply chunta jaata hai)
const PERSONAS = {
  interested: { label: 'Interested lead', hint: 'Positive customer - price poochta hai, phir consultation book karta hai', outcome: 'interested', askPrice: true, book: true },
  busy: { label: 'Busy - callback', hint: 'Permission ke waqt busy bolta hai, callback time deta hai', outcome: 'callback', busy: true },
  price_shopper: { label: 'Price objection', hint: 'Price, budget aur guarantee - teen sawaal, phir book karta hai', outcome: 'interested', askPrice: true, askBudget: true, askGuarantee: true, book: true },
  ai_skeptic: { label: 'Tum AI ho?', hint: 'AI identity poochta hai - imandaar jawab ke baad WhatsApp details maangta hai', outcome: 'callback', askAi: true, soft: true },
  think_about_it: { label: 'Sochna hai', hint: 'Pitch ke baad sochne bolta hai - soft close, WhatsApp follow-up', outcome: 'callback', think: true },
  not_interested: { label: 'Not interested', hint: 'Permission ke baad mana kar deta hai', outcome: 'not_interested', declineAt: 'permission' },
  dnd: { label: 'DNC maangta hai', hint: 'Mana karta hai aur dobara call band karne ko kehta hai', outcome: 'dnc', declineAt: 'permission', dnc: true },
  angry: { label: 'Angry customer', hint: 'Greeting par hi gussa - agent politely call band karti hai', outcome: 'not_interested', angry: true },
  hangup: { label: 'Call cut kar deta hai', hint: 'Permission ke sawaal par phone rakh deta hai', outcome: 'no_answer', hangupAt: 'permission' },
  no_answer: { label: 'No answer', hint: 'Call pick hi nahi hoti', outcome: 'no_answer', noAnswer: true },
  voicemail: { label: 'Voicemail', hint: 'Voicemail par chala jata hai', outcome: 'no_answer', voicemail: true },
};
const PERSONA_IDS = Object.keys(PERSONAS);
// TEST_MODE ke automatic calls is order me ghoomte hain
const SIM_ROTATION = ['interested', 'busy', 'price_shopper', 'not_interested', 'think_about_it', 'no_answer', 'ai_skeptic', 'hangup', 'dnd', 'voicemail'];

// Customer ki line pools (Hinglish)
const L = {
  greet: ['Haan boliye', 'Ji haan, boliye', 'Haan, kaun bol raha hai?', 'Ji boliye'],
  angry: ['Kaun hai? Mujhe koi sales call nahi chahiye!', 'Bas karo ye sab! Kaam ke beech me phone kar rahe ho'],
  yes: ['Haan theek hai, boliye', 'Ji haan, 2 minute hain', 'Ok bolo', 'Haan ji, kahiye'],
  busy: ['Arre abhi busy hoon, kaam par hoon', 'Abhi thoda busy hoon, baad me call karo', 'Abhi nahi, shaam ko baat karte hain'],
  decline: ['Nahi nahi, mujhe isme interest nahi hai', 'Nahi chahiye, thanks', 'Aisi koi zaroorat nahi hai'],
  declineDnc: ['Nahi chahiye, aur dobara call mat karna', 'Zaroorat nahi hai. Mera number DNC list me daal do'],
  discoveryNoWebsite: ['Nahi, abhi sirf reference se customers aate hain, online kuch nahi kiya', 'Website toh hai nahi, sirf WhatsApp par order aata hai', 'Google par kuch nahi kiya, jo customer aata hai reference se aata hai'],
  discoveryHasWebsite: ['Website toh hai bas naam ka, usse koi customer nahi aata', 'Google par kuch nahi dikhte, customers reference se hi aate hain', 'Instagram par account hai par chalta nahi'],
  aiAsk: ['Ek minute - tum AI ho ya insaan?', 'Tum toh AI ho na? Mujhe insaan se baat karni hai', 'Ye toh robot bol raha hai!'],
  aiAccept: ['Achha, theek hai. WhatsApp par details bhej do, main dekh lunga', 'Ok. Details WhatsApp kar do, baad me baat karte hain'],
  pitchPrice: ['Achha, ye karengi toh price kitna padega?', 'Theek hai. Iska cost kitna hoga?', 'Aur iska charge kitna hai?'],
  pitchOk: ['Achha, theek hai. Aage kya karna hai?', 'Accha laga, aage kya process hai?', 'Hmm, achha hai. Phir?'],
  think: ['Hmm, main soch ke bataunga', 'Abhi sochna padega, baat karke batayenge'],
  budget: ['Mera budget bahut kam hai, chhoti dukaan hai', 'Budget kam hai, afford nahi hoga shayad'],
  guarantee: ['Aur guaranteed number one ranking milega?', 'Pakka Google par top par aa jaayenge?'],
  satisfied: ['Ok ok, theek hai', 'Hmm, samajh gaya', 'Achha theek hai'],
  softYes: ['Haan WhatsApp bhej do, main baad me dekhunga', 'Haan, message kar dijiye, main dekh ke bata dunga'],
  declineAtClose: ['Nahi, abhi ke liye theek hai', 'Rehne do, zaroorat padegi tab dekhenge'],
  bye: ['Theek hai, dhanyavaad', 'Ok, thanks', 'Ji, dhanyavaad'],
  confirm: ['Haan bilkul, dhanyavaad', 'Ok done, thanks', 'Ji theek hai'],
};
const BOOK_TIMES = [
  { text: 'Kal shaam ko 6 baje theek hai', h: 18, mi: 0, days: 1 },
  { text: 'Parson subah 11 baje baat karte hain', h: 11, mi: 0, days: 2 },
  { text: 'Kal dopahar 2 baje baat karte hain', h: 14, mi: 0, days: 1 },
  { text: 'Parson shaam ko 5 baje', h: 17, mi: 0, days: 2 },
];
const BUSY_TIMES = [
  { text: 'Aaj shaam ko 6 baje ke baad call karo', h: 18, mi: 0, days: 0 },
  { text: 'Kal subah 11 baje call karna', h: 11, mi: 0, days: 1 },
  { text: 'Kal shaam ko 5 baje', h: 17, mi: 0, days: 1 },
  { text: 'Parson dopahar ko call karo', h: 14, mi: 0, days: 2 },
];
const WHATSAPPS = ['+91 98765 43210', '+919876543210', 'Yahi number hai', '+91 91234 56780'];

// "Kal shaam ko 6 baje" jaise slot ko IST instant me badlo ("aaj" ka time nikal chuka ho toh kal)
function slotToTime(slot, now) {
  let at = T.istNextDayAt(now, slot.h, slot.mi, slot.days);
  if (at <= now) at = T.istNextDayAt(now, slot.h, slot.mi, slot.days + 1);
  return at;
}
function listPersonas() {
  return PERSONA_IDS.map(id => ({ id, ...PERSONAS[id] }));
}

/**
 * Simulation chalao.
 * opts: { lead, cfg, persona, now?, seed?, signal? }
 * returns { rounds, report, outcome, endedReason, callbackAt, qa, persona }
 */
function runSimulation(opts = {}) {
  const { lead, cfg = {}, persona: personaId = 'interested', signal } = opts;
  const now = opts.now ? new Date(opts.now) : new Date();
  const persona = PERSONAS[personaId] || PERSONAS.interested;
  const pid = PERSONAS[personaId] ? personaId : 'interested';
  const rng = C.mulberry32(opts.seed || (Date.now() ^ Math.floor(Math.random() * 1e9)));
  const know = C.effectiveKnowledge(cfg);
  const agent = C.agentFor({ agentName: cfg.agentName, aiDisclosure: cfg.aiDisclosure, lead, services: know.services, objections: know.objections, companyFacts: know.companyFacts, signal });
  const service = C.findService(C.serviceForSignal(signal || C.signalForLead(lead)), know.services);
  const callId = `sim-${now.getTime()}-${Math.floor(rng() * 1e6)}`;

  const rounds = [];
  let stage = 'greeting', wrap = null, done = false, turns = 0;
  let outcome = persona.outcome, endedReason = 'assistant-ended-call', callbackAt = null, callbackTime = '';
  let whatsapp = '', objectionsAsked = [], bookSlot = null, usedSlots = new Set();
  const uniq = (arr, used) => { const rest = arr.filter(x => !used.has(x)); const x = C.pick(rng, rest.length ? rest : arr); used.add(x); return x; };

  const addRound = (agentText, reply, as) => {
    const st = as || stage;
    rounds.push({ stage: st, agent: agentText, customer: reply.text, intent: reply.intent, ok: C.roundOk(st, agentText) });
  };
  const finishWith = (o, reason) => { outcome = o; endedReason = reason; done = true; };

  // koi conversation nahi: no answer / voicemail
  if (persona.noAnswer || persona.voicemail) {
    endedReason = persona.voicemail ? 'voicemail' : 'customer-did-not-answer';
    return buildResult({ callId, now, rounds, endedReason, outcome, lead, pid, cfg, callbackAt, callbackTime, whatsapp, service, notes: 'Customer ne call pick nahi ki' });
  }

  while (!done && turns < 16) {
    turns++;
    let reply;

    if (stage === 'greeting') {
      reply = persona.angry ? { text: C.pick(rng, L.angry), intent: 'angry' } : { text: C.pick(rng, L.greet), intent: 'respond' };
      addRound(agent.greeting(), reply);
      stage = persona.angry ? 'wrapup' : 'permission';
      if (persona.angry) wrap = 'angry';
    } else if (stage === 'permission') {
      if (persona.hangupAt === 'permission') {
        reply = { text: '', intent: 'hangup' };
        addRound(agent.permission(), reply);
        finishWith('no_answer', 'customer-ended-call');
      } else if (persona.busy) {
        reply = { text: C.pick(rng, L.busy), intent: 'busy' };
        addRound(agent.permission(), reply);
        stage = 'wrapup'; wrap = 'busyAsk';
      } else if (persona.declineAt === 'permission') {
        reply = persona.dnc ? { text: C.pick(rng, L.declineDnc), intent: 'dnc' } : { text: C.pick(rng, L.decline), intent: 'decline' };
        addRound(agent.permission(), reply);
        stage = 'wrapup'; wrap = persona.dnc ? 'dnc' : 'decline';
      } else {
        reply = { text: C.pick(rng, L.yes), intent: 'yes' };
        addRound(agent.permission(), reply);
        stage = 'discovery';
      }
    } else if (stage === 'discovery') {
      if (persona.askAi) {
        reply = { text: C.pick(rng, L.aiAsk), intent: 'ask_ai' };
        addRound(agent.discovery(), reply);
        objectionsAsked.push('ai'); stage = 'objection';
      } else {
        reply = { text: C.pick(rng, lead && lead.hasWebsite ? L.discoveryHasWebsite : L.discoveryNoWebsite), intent: 'answer' };
        addRound(agent.discovery(), reply);
        stage = 'pitch';
      }
    } else if (stage === 'pitch') {
      if (persona.think) {
        reply = { text: C.pick(rng, L.think), intent: 'think' };
        addRound(agent.pitch(), reply);
        stage = 'wrapup'; wrap = 'softClose';
      } else if (persona.askAi && objectionsAsked.includes('ai')) {
        // AI sawaal ka jawab mil chuka hai - pitch ke baad customer WhatsApp details maangta hai
        reply = { text: C.pick(rng, L.aiAccept), intent: 'soft' };
        addRound(agent.pitch(), reply);
        stage = 'wrapup'; wrap = 'softClose';
      } else if (persona.askPrice) {
        reply = { text: C.pick(rng, L.pitchPrice), intent: 'ask_price' };
        addRound(agent.pitch(), reply);
        objectionsAsked.push('price'); stage = 'objection';
      } else {
        reply = { text: C.pick(rng, L.pitchOk), intent: 'agree' };
        addRound(agent.pitch(), reply);
        stage = 'close';
      }
    } else if (stage === 'objection') {
      const key = objectionsAsked[objectionsAsked.length - 1] || 'price';
      const agentText = agent.objection(key);
      if (key === 'price' && persona.askBudget) {
        reply = { text: C.pick(rng, L.budget), intent: 'ask_budget' };
        addRound(agentText, reply);
        objectionsAsked.push('budget');
      } else if (key === 'budget' && persona.askGuarantee) {
        reply = { text: C.pick(rng, L.guarantee), intent: 'ask_guarantee' };
        addRound(agentText, reply);
        objectionsAsked.push('guarantee');
      } else if (key === 'ai') {
        // imandaar jawab ke baad agent pitch par wapas aati hai
        reply = { text: C.pick(rng, ['Achha, theek hai', 'Ok, phir boliye']), intent: 'satisfied' };
        addRound(agentText, reply);
        stage = 'pitch';
      } else {
        reply = { text: C.pick(rng, L.satisfied), intent: 'satisfied' };
        addRound(agentText, reply);
        stage = 'close';
      }
    } else if (stage === 'close') {
      if (persona.book) {
        bookSlot = uniq(BOOK_TIMES, usedSlots);
        reply = { text: bookSlot.text, intent: 'book' };
        addRound(agent.close(), reply);
        stage = 'wrapup'; wrap = 'askWhatsapp';
      } else if (persona.soft) {
        reply = { text: C.pick(rng, L.softYes), intent: 'soft' };
        addRound(agent.close(), reply);
        stage = 'wrapup'; wrap = 'softClose';
      } else {
        reply = { text: C.pick(rng, L.declineAtClose), intent: 'decline' };
        addRound(agent.close(), reply);
        stage = 'wrapup'; wrap = 'decline';
      }
    } else if (stage === 'wrapup') {
      if (wrap === 'busyAsk') {
        const slot = uniq(BUSY_TIMES, usedSlots);
        reply = { text: slot.text, intent: 'callback_time' };
        addRound(agent.busyAsk(), reply, 'close');
        callbackAt = slotToTime(slot, now); callbackTime = callbackAt.toISOString();
        wrap = 'confirmCallback';
      } else if (wrap === 'confirmCallback') {
        reply = { text: C.pick(rng, L.bye), intent: 'bye' };
        addRound(agent.confirmCallback(T.fmtIst(callbackAt)), reply);
        finishWith('callback', 'assistant-ended-call');
      } else if (wrap === 'decline') {
        reply = { text: C.pick(rng, L.bye), intent: 'bye' };
        addRound(agent.decline(), reply);
        finishWith('not_interested', 'assistant-ended-call');
      } else if (wrap === 'dnc') {
        reply = { text: C.pick(rng, L.bye), intent: 'bye' };
        addRound(agent.dnc(), reply);
        finishWith('dnc', 'assistant-ended-call');
      } else if (wrap === 'angry') {
        reply = { text: C.pick(rng, L.bye), intent: 'bye' };
        addRound(agent.angry(), reply);
        finishWith('not_interested', 'assistant-ended-call');
      } else if (wrap === 'softClose') {
        reply = { text: C.pick(rng, L.bye), intent: 'bye' };
        addRound(agent.softClose(), reply);
        callbackAt = T.istNextDayAt(now, 11, 0, 1); callbackTime = callbackAt.toISOString();
        finishWith('callback', 'assistant-ended-call');
      } else if (wrap === 'askWhatsapp') {
        whatsapp = C.pick(rng, WHATSAPPS);
        reply = { text: whatsapp, intent: 'whatsapp' };
        addRound(agent.askWhatsapp(), reply, 'close');
        wrap = 'confirmBook';
      } else if (wrap === 'confirmBook') {
        reply = { text: C.pick(rng, L.confirm), intent: 'confirm' };
        addRound(agent.confirmBook(T.fmtIst(slotToTime(bookSlot, now))), reply);
        callbackAt = slotToTime(bookSlot, now); callbackTime = callbackAt.toISOString();
        finishWith('interested', 'assistant-ended-call');
      } else { done = true; }
    } else { done = true; }
  }

  const notes = {
    interested: `Consultation book hui: ${callbackAt ? T.fmtIst(callbackAt) : '-'}${whatsapp ? `, WhatsApp ${whatsapp}` : ''}`,
    callback: `Callback scheduled: ${callbackAt ? T.fmtIst(callbackAt) : '-'}`,
    not_interested: 'Customer ne mana kiya',
    dnc: 'Customer ne DNC (do not call) maanga',
    no_answer: 'Customer ne call pick nahi ki',
  }[outcome] || '';
  return buildResult({ callId, now, rounds, endedReason, outcome, lead, pid, cfg, callbackAt, callbackTime, whatsapp, service, notes });
}

// simulator ke rounds + QA se Vapi-jaisa end-of-call-report banao
function buildResult({ callId, now, rounds, endedReason, outcome, lead, pid, cfg, callbackAt, callbackTime, whatsapp, service, notes }) {
  const qa = C.scoreRounds(rounds, { aiDisclosure: cfg.aiDisclosure, outcome, endedReason });
  const transcript = rounds.map(r => `AI: ${r.agent}${r.customer ? `\nUser: ${r.customer}` : ''}`).join('\n');
  const messages = rounds.flatMap(r => [{ role: 'bot', message: r.agent, time: now.getTime() }, ...(r.customer ? [{ role: 'user', message: r.customer, time: now.getTime() + 1000 }] : [])]);
  const durationSeconds = rounds.length ? rounds.length * 14 + 20 : 25;
  const summary = `${lead ? lead.name + ': ' : ''}${notes} (${rounds.length} rounds)`;
  const pitched = rounds.some(r => r.stage === 'pitch');
  const structured = {
    outcome,
    callback_time: callbackTime || undefined,
    whatsapp_number: whatsapp || undefined,
    services_wanted: ['interested', 'callback'].includes(outcome) && pitched && service ? [service.name] : [],
    notes, persona: pid,
  };
  const report = {
    message: {
      type: 'end-of-call-report',
      call: { id: callId },
      endedReason,
      startedAt: now.toISOString(),
      endedAt: new Date(now.getTime() + durationSeconds * 1000).toISOString(),
      cost: 0,
      artifact: { transcript, messages },
      analysis: { summary, structuredData: structured },
      // legacy fields (v2 shape) - purane parser ke liye harmless
      transcript, summary, durationSeconds,
    },
    rounds, qa, callbackAt, persona: pid,
  };
  return { rounds, report, outcome, endedReason, callbackAt, qa, persona: pid };
}

module.exports = { PERSONAS, PERSONA_IDS, SIM_ROTATION, listPersonas, runSimulation, slotToTime };
