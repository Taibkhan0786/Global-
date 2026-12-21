// smoke-sim.js - har persona ke liye simulation chala ke rounds + QA print karo
const path = require('path').resolve(process.argv[2] || require('path').join(__dirname, '..'));
const S = require(path + '/simulator');
const C = require(path + '/conversation');
const K = require(path + '/agent-knowledge');

const lead = { name: 'Sharma Electricals', hasWebsite: false, category: 'electrician', city: 'Mancherial' };
let fails = 0;
for (const id of S.PERSONA_IDS) {
  for (const aiDisclosure of ['upfront', 'on_ask']) {
    const r = S.runSimulation({ lead, cfg: { agentName: 'Priya', aiDisclosure }, persona: id, seed: 7 });
    const stages = r.rounds.map(x => x.stage);
    const failed = r.qa.checks.filter(c => !c.pass);
    const ok = r.outcome === S.PERSONAS[id].outcome;
    if (!ok || failed.length) fails++;
    console.log(`\n=== ${id} (${aiDisclosure}) -> ${r.outcome} | expected ${S.PERSONAS[id].outcome} | ${r.endedReason} | QA ${r.qa.score} | stages ${stages.join('>')} | cb ${r.callbackAt ? r.callbackAt.toISOString() : '-'}`);
    for (const c of r.qa.checks) console.log(`   ${c.pass ? 'PASS' : 'FAIL'} ${c.id} - ${c.label}`);
    if (process.argv[3] === 'full') for (const x of r.rounds) console.log(`   [${x.stage}${x.ok ? '' : ' X'}] A: ${x.agent}\n      U(${x.intent}): ${x.customer}`);
  }
}
console.log(`\npersonas with unexpected outcome/failed checks: ${fails}`);
// classifier smoke: simulated messages ko label karo
const r = S.runSimulation({ lead, cfg: {}, persona: 'price_shopper', seed: 3 });
const cls = C.classifyMessages(r.report.message.artifact.messages);
console.log('\nclassifier stages  :', cls.map(x => x.stage).join('>'));
console.log('simulator stages   :', r.rounds.map(x => x.stage).join('>'));
// callback time parser
const now = new Date('2026-12-21T08:00:00Z');
for (const t of ['kal shaam 6 baje', 'tomorrow 5pm', 'monday morning', '2026-12-25T11:00:00', '2 din baad', 'aaj dopahar 2 baje', 'parson', 'shaam ko', 'subah 9 baje']) console.log('cb', JSON.stringify(t), '->', C.parseCallbackTime(t, now).toISOString());
