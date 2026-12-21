// agent-knowledge.js - Global Admire company facts, services, pitch, follow-up rules
// Source: globaladmire.in (home, /services, /about, /contact) - Dec 2026 research

const COMPANY = {
  name: 'Global Admire Digital Marketing',
  legalName: 'Global Admire Private Limited',
  website: 'https://globaladmire.in',
  tagline: 'Boost Your Brand. Grow Your Business. Reach The World.',
  founded: 'Mancherial, Telangana',
  founder: 'Mohammed Sohail',
  ceo: 'MD Azeem',
  managingDirector: 'Shaik Haseena',
  hq: '10-129/1, Gandhi Nagar, CCC, Mancherial, Telangana 504302, India',
  email: 'Globaladmire1@gmail.com',
  phone: '+91 93815 28832',
  stats: [
    '200+ Clients Served',
    '5+ Years Combined Experience',
    '98% Client Satisfaction',
    '4 Core Service Verticals',
  ],
  values: ['Data-Backed Decisions', 'High Standards', 'Full Transparency'],
  divisions: [
    'Digital Lead Generation',
    'Branding',
    'Recruitment & HR Services',
  ],
  team: [
    'MD Azeem - CEO',
    'Shaik Haseena - Managing Director',
    'Enayat Warsi - Digital Marketing Reporting Manager',
    'Afreen - Digital Marketing Team Leader',
    'Monalisa - Digital Marketing Executive',
  ],
};

const SERVICES = [
  { id: 1, name: 'SEO & Search Strategy', desc: 'Technical SEO + high-intent keyword targeting se sustainable organic traffic. Search results mein top visibility.' },
  { id: 2, name: 'Google & Meta Paid Advertising', desc: 'Data-backed performance marketing - lowest CPA aur highest ROAS ke liye optimized campaigns.' },
  { id: 3, name: 'Social Media Management & Content', desc: 'Instagram/Facebook par brand authority, scroll-stopping creative aur consistent posting strategy.' },
  { id: 4, name: 'Website Development', desc: 'Fast, modern, conversion-focused websites - clean code, premium design.' },
  { id: 5, name: 'App Development', desc: 'Custom mobile/web apps jo business ke saath scale karte hain.' },
  { id: 6, name: 'Landing Page Design & Optimization', desc: 'High-converting landing pages jo leads capture aur sales close karte hain.' },
  { id: 7, name: 'Analytics & ROI Tracking', desc: 'Full-funnel attribution, transparent reporting - har marketing dollar ka hisaab.' },
  { id: 8, name: 'Lead Nurturing & CRM Integration', desc: 'Automated workflows + CRM setup, koi lead miss nahi hota.' },
  { id: 9, name: 'Brand Strategy & Identity', desc: 'Bold, memorable brand positioning jo competition se alag karta hai.' },
  { id: 10, name: 'Email Marketing', desc: 'Targeted campaigns aur automated sequences se retention aur repeat business.' },
  { id: 11, name: 'Recruitment & HR Services', desc: 'Top talent source, vet aur place - growth objectives ke liye sahi log.' },
];

// Website par published pricing nahi hai (free consultation model).
// Packages indicative hain - final quote consultation ke baad custom banta hai.
const PACKAGES = [
  {
    id: 'starter',
    name: 'Starter Growth',
    for: 'Naye aur chhote businesses jo online shuru karna chahte hain',
    includes: ['Google Business Profile optimization', 'Basic SEO setup', 'Social media - 8-12 posts/month', 'Monthly performance report'],
    note: 'Entry-level monthly plan, exact pricing consultation ke baad confirm hota hai',
  },
  {
    id: 'growth',
    name: 'Growth Engine',
    for: 'Established businesses jo leads aur sales badhana chahte hain',
    includes: ['Full SEO + content strategy', 'Google & Meta ads management', 'Social media - 16-20 posts/month + reels', 'Landing page design', 'Analytics & ROI dashboard', 'Lead nurturing setup'],
    note: 'Sabse popular full-funnel plan - custom quote par available',
  },
  {
    id: 'scale',
    name: 'Scale & Dominate',
    for: 'Bade brands jo market domination chahte hain',
    includes: ['Dedicated growth team', 'Website/app development', 'Full-funnel paid ads at scale', 'Brand strategy & identity', 'CRM integration', 'Recruitment & HR support', 'Priority 24h response'],
    note: 'Enterprise-level custom engagement',
  },
];

const METHODOLOGY = [
  '01 Audit - current digital footprint, tech stack aur competitors ka analysis',
  '02 Strategy - revenue goals ke hisaab se custom roadmap',
  '03 Execution - campaigns, creative aur technical optimization deploy',
  '04 Scale - performance tracking, continuous optimization, jo kaam karta hai usse scale',
];

// Call flow: greeting se lekar follow-up tak - sales agent ki poori script discipline
const CALL_FLOW = [
  'Greet: "Hello Sir/Ma\'am, main {AGENT_NAME} bol rahi hoon Global Admire Digital Marketing se - hum Telangana ki digital growth agency hain. Kya aapke paas 2 minute hain?"',
  'Agar time nahi: "Koi baat nahi Sir, main kis time par call back kar doon?" - preferred time note karo.',
  'Permission ke baad hook: aapne {BUSINESS_NAME} ki online presence dekhi - unke area mein log Google/Instagram par search karte hain jahan wo abhi dikhte nahi. Hum aise businesses ko online visible banate hain.',
  'Discovery question: "Sir, abhi aap apne business ko Google ya social media par promote karte hain kya? Customers online se aate hain ya mostly reference se?"',
  'Situation ke hisaab se pitch: website nahi -> Website Development; website hai par traffic nahi -> SEO & Search Strategy; social media inactive -> Social Media Management; leads chahiye jaldi -> Google & Meta Ads; team chahiye -> Recruitment & HR.',
  'Trust building: 200+ clients served, data-backed approach, full transparency reporting, HQ Mancherial Telangana - serving clients nationally. Guarantee sirf process ki, ranking ki nahi.',
  'Pricing question par: "Sir, har business ka need alag hai, isliye hum pehle aapka FREE consultation karte hain - hamari expert team aapke liye best plan aur special deal tayyar karti hai. Quote bilkul custom hota hai, koi hidden charges nahi."',
  'Objection "budget kam hai": "Samajh sakti hoon Sir. Isliye hi hum starter plans rakhte hain jo chhote business ke budget ke hisaab se bante hain - consultation mein wo bhi discuss ho jayega."',
  'Objection "abhi sochna hai": "Bilkul Sir. Aap soch lijiye - main kal ek WhatsApp message bhej deti hoon details ke saath, phir aap batana kab discuss karna hai."',
  'Close: FREE consultation book karo - best time + WhatsApp number lo. Confirm karke thanks bolke call end.',
  'Interested lead ko assure karo: 24 hours ke andar team contact karegi.',
];

const FOLLOWUP_RULES = [
  'Interested lead: 24h ke andar team follow-up - lead Telegram/dashboard par highlighted',
  'Callback request: requested time par dobara call',
  'No answer (1st): agli din dubara try',
  'No answer (2nd baad): failed mark, aage nahi call',
  'Not interested/DNC: kabhi dobara call nahi - turant DND list mein daal',
  'Busy: jo time bola wahi callback set karo',
];

const OBJECTIONS = [
  { q: 'Tum AI ho?', a: 'Ji Sir, main Global Admire ki AI sales assistant hoon - isliye main 24x7 available hoon. Hamari expert team aapse next step par baat karegi.' },
  { q: 'Price kitna hai?', a: 'Sir, final quote aapke goals par depend karta hai. Isliye hum free consultation dete hain jismein custom plan + transparent pricing milta hai - koi hidden charge nahi.' },
  { q: 'Guaranteed #1 ranking doge?', a: 'Sir, jo bhi guarantee kare wo jhooth hai. Hum data-backed process dete hain - 200+ clients, transparent reporting. Results measurable hote hain, promises nahi.' },
  { q: 'Meri dukaan chhoti hai, iska faayda kya?', a: 'Sir, aaj 80% customers Google par search karke jaate hain. Chhote business ke liye ye sabse sasta customer-lana tarika hai - hamari starter plans isi liye hain.' },
  { q: 'Pehle result phir payment?', a: 'Sir, hum monthly model par kaam karte hain - koi bada upfront nahi. First month mein hi aapko reporting mein kaam dikhta hai, portfolio bhi dekh sakte hain.' },
];

const HARD_RULES = [
  'Sir/Ma\'am use karo, polite tone, ek baar mein 1-2 sentences max',
  'Natural Hinglish - Hindi + thoda English, robotic nahi',
  'Jhooth mat bolo, fake guarantees mat do',
  '"Not interested / DND / mat call karo" -> maafi mango, dhanyavaad, call end',
  'Gaali/abuse -> politely call end karo',
  'AI ho toh honestly batao',
  'Legal/medical/financial advice mat do',
  'Agar customer confuse ho jaye ya angry ho toh politely call end karo',
];

module.exports = { COMPANY, SERVICES, PACKAGES, METHODOLOGY, CALL_FLOW, FOLLOWUP_RULES, OBJECTIONS, HARD_RULES };
