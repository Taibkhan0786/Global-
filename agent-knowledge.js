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

// key = short slug (pitch rules isko reference karte hain)
const SERVICES = [
  { id: 1, key: 'seo', name: 'SEO & Search Strategy', desc: 'Technical SEO + high-intent keyword targeting se sustainable organic traffic. Search results mein top visibility.' },
  { id: 2, key: 'ads', name: 'Google & Meta Paid Advertising', desc: 'Data-backed performance marketing - lowest CPA aur highest ROAS ke liye optimized campaigns.' },
  { id: 3, key: 'social', name: 'Social Media Management & Content', desc: 'Instagram/Facebook par brand authority, scroll-stopping creative aur consistent posting strategy.' },
  { id: 4, key: 'website', name: 'Website Development', desc: 'Fast, modern, conversion-focused websites - clean code, premium design.' },
  { id: 5, key: 'app', name: 'App Development', desc: 'Custom mobile/web apps jo business ke saath scale karte hain.' },
  { id: 6, key: 'landing', name: 'Landing Page Design & Optimization', desc: 'High-converting landing pages jo leads capture aur sales close karte hain.' },
  { id: 7, key: 'analytics', name: 'Analytics & ROI Tracking', desc: 'Full-funnel attribution, transparent reporting - har marketing dollar ka hisaab.' },
  { id: 8, key: 'crm', name: 'Lead Nurturing & CRM Integration', desc: 'Automated workflows + CRM setup, koi lead miss nahi hota.' },
  { id: 9, key: 'brand', name: 'Brand Strategy & Identity', desc: 'Bold, memorable brand positioning jo competition se alag karta hai.' },
  { id: 10, key: 'email', name: 'Email Marketing', desc: 'Targeted campaigns aur automated sequences se retention aur repeat business.' },
  { id: 11, key: 'recruitment', name: 'Recruitment & HR Services', desc: 'Top talent source, vet aur place - growth objectives ke liye sahi log.' },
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
  { q: 'Tum AI ho?', key: 'ai', a: 'Ji Sir, main Global Admire ki AI sales assistant hoon - isliye main 24x7 available hoon. Hamari expert team aapse next step par baat karegi.' },
  { q: 'Price kitna hai?', key: 'price', a: 'Sir, final quote aapke goals par depend karta hai. Isliye hum free consultation dete hain jismein custom plan + transparent pricing milta hai - koi hidden charge nahi.' },
  { q: 'Guaranteed #1 ranking doge?', key: 'guarantee', a: 'Sir, jo bhi guarantee kare wo jhooth hai. Hum data-backed process dete hain - 200+ clients, transparent reporting. Results measurable hote hain, promises nahi.' },
  { q: 'Meri dukaan chhoti hai, iska faayda kya?', key: 'small', a: 'Sir, aaj 80% customers Google par search karke jaate hain. Chhote business ke liye ye sabse sasta customer-lana tarika hai - hamari starter plans isi liye hain.' },
  { q: 'Pehle result phir payment?', key: 'result_first', a: 'Sir, hum monthly model par kaam karte hain - koi bada upfront nahi. First month mein hi aapko reporting mein kaam dikhta hai, portfolio bhi dekh sakte hain.' },
  { q: 'Budget kam hai', key: 'budget', a: 'Samajh sakti hoon Sir. Isliye hi hum starter plans rakhte hain jo chhote business ke budget ke hisaab se bante hain - consultation mein wo bhi discuss ho jayega.' },
  { q: 'Abhi sochna hai', key: 'think', a: 'Bilkul Sir. Aap soch lijiye - main kal details ke saath WhatsApp message bhej deti hoon, phir aap batana kab discuss karna hai.' },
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
  'Exact price kabhi mat bolo - hamesha FREE consultation par le jao',
];

// Discovery: qualification ke liye kya poochna hai (order me)
const DISCOVERY_QUESTIONS = [
  'Abhi aap apne business ko Google ya social media par promote karte hain kya?',
  'Aapke customers zyada tar online se aate hain ya reference se?',
  'Aapki website hai? Agar hai toh usse kitne customers aate hain?',
];

// Situation -> kaunsi service pitch karni hai (CALL_FLOW step 5 ka structured roop)
const PITCH_RULES = [
  { signal: 'needs_staff', service: 'recruitment' },
  { signal: 'needs_leads_fast', service: 'ads' },
  { signal: 'no_website', service: 'website' },
  { signal: 'website_no_traffic', service: 'seo' },
  { signal: 'social_inactive', service: 'social' },
  { signal: 'default', service: 'seo' },
];

// Customer ke intent pehchanne ke liye Hinglish cues (regex)
const PHRASES = {
  dnc: /\b(dnc|do\s?not\s?call|don'?t\s?call|call\s?mat\s?(karo|karna)|mat\s?call|doba?ra\s?call\s?mat|call\s?band|disturb\s?mat|pareshan\s?mat|block\s?(karo|kar\s?do)|list\s?se\s?hata|remove\s?my\s?number)/i,
  notInterested: /\b(not\s?interested|koi\s?zaroorat\s?nahi|zaroorat\s?nahi|abhi\s?nahi\s?chahiye|nahi\s?chahiye|kuch\s?nahi\s?chahiye|mana\s?kar\s?raha|no\s?thanks|no\s?thank\s?you|interest\s?nahi|bajaar\s?nahi)/i,
  busy: /\b(busy|haste|jaaldi|kaam\s?par|meeting|baad\s?mein|baad\s?me|later|thodi\s?der|shaam\s?ko|subah|kal\s?milte|time\s?nahi)/i,
  price: /(price|kitna|cost|charge|fees?|paisa|rate|package\s?ka|plan\s?ka|budget|kitne\s?ka|kya\s?kharcha)/i,
  ai: /\b(ai|a\.?i\.?|bot|robot|machine|automated|computer|tum\s?ai|ai\s?ho|robot\s?ho|insaan|human|real\s?person)\b/i,
  think: /(soch|sochunga|sochungi|sochenge|decide|dekh|baat\s?karunga|baat\s?karungi|consult|partner|wife|husband|family|pucca|pakka\s?nahi)/i,
  guarantee: /(guarantee|guaranteed|pakka\s?rank|number\s?one|no\.?\s?1|top\s?rank|#1)/i,
  small: /(chhoti|chhota|chhote|small|naya\s?business|shuru\s?hua\s?hai|startup|abhi\s?shuru)/i,
  resultFirst: /(pehle\s?result|result\s?phir|pehle\s?kaam|phir\s?payment|advance\s?nahi)/i,
  yes: /\b(haan|haanji|haan\s?ji|yes|boliye|bolo|suno|theek|thik|ok|okay|sure|ji\s?boliye|kyu\s?nahi|batai?ye)\b/i,
  no: /\b(nahi|nahin|no|nahi\s?hai)\b/i,
  whatsapp: /(whatsapp|wattsapp|whats\s?app|message)/i,
  online: /(online|google|instagram|facebook|social|website|justdial|indiamart)/i,
  abuse: /\b(bhen\s?chod|bhenchod|madar\s?chod|madarchod|bhonsdi|chutiya|chutiye|gandu|gand mara|harami|kamina|kaminae|bkl|bhosdi|lodu|lawda|lund|randi|tatto|kutte)\b/i,
  callbackTime: /(subah|morning|shaam|evening|dopahar|afternoon|noon|kal|tomorrow|parson|after\s?two|2\s?baje|3\s?baje|4\s?baje|5\s?baje|6\s?baje|7\s?baje|8\s?baje|9\s?baje|10\s?baje|11\s?baje|12\s?baje|\d{1,2}(\s|:|\.)*\d{0,2}\s*(am|pm|baje))/i,
};

// Simulated customer ke liye "ai disclosure" line (agent isse bolti hai jab config 'upfront' ho)
const AI_DISCLOSURE = {
  upfront: 'main {AGENT} bol rahi hoon - {COMPANY} ki AI sales assistant.',
  onAsk: 'Ji haan Sir/Ma\'am, main {COMPANY} ki AI sales assistant hoon - isliye main 24x7 available hoon. Aage ki baat hamari expert team aapse directly karegi.',
};

module.exports = {
  COMPANY, SERVICES, PACKAGES, METHODOLOGY, CALL_FLOW, FOLLOWUP_RULES, OBJECTIONS, HARD_RULES,
  DISCOVERY_QUESTIONS, PITCH_RULES, PHRASES, AI_DISCLOSURE,
};
