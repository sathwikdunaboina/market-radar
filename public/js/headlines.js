// Reads a headline with word rules: which way it is likely to move the stocks it names (or the market as a whole),
// how strongly and why. Free and instant, but it reads words, not meaning: it can miss subtle or mixed news.
// Shared by the server (lib/news.js), the sample data (demo.js) and the tests.

const UP = 'ris(?:e|es|ing)|rose|jump(?:s|ed)?|surg(?:e|es|ed)|soar(?:s|ed)?|climb(?:s|ed)?|gr(?:ow|ows|ew)|up|doubl(?:e|es|ed)|tripl(?:e|es|ed)|increas(?:e|es|ed)|higher|zoom(?:s|ed)?|spurt(?:s|ed)?|leap(?:s|t)?|improv(?:e|es|ed)|expand(?:s|ed)?|widen(?:s|ed)?|beat(?:s)?|top(?:s|ped)?';
const DOWN = 'fall(?:s)?|fell|drop(?:s|ped)?|declin(?:e|es|ed)|slump(?:s|ed)?|plung(?:e|es|ed)|tank(?:s|ed)?|sink(?:s)?|sank|down|lower|dip(?:s|ped)?|slid(?:e|es)?|halv(?:e|es|ed)|shrink(?:s)?|shrank|decreas(?:e|es|ed)|contract(?:s|ed)?|slip(?:s|ped)?|weak(?:er|en|ens|ened)?|narrow(?:s|ed)?|squeez(?:e|ed)|hit';
const re = (s, f = 'i') => new RegExp(s, f);
// A subject, then within 30 characters one of the verbs, with none of the opposite verbs in between.
const near = (subject, verbs, opposite, guard = '') => String.raw`\b(?:${subject})\b${guard}(?:(?!\b(?:${opposite})\b)[^.;]){0,30}?\b(?:${verbs})\b`;
const PROFIT = 'profits?|pat|earnings|net income', NOT_BOOKING = String.raw`(?!\s*(?:booking|-?taking))`;
const SALES = 'revenues?|sales|topline|top line|ebitda|margins?|deliveries|dispatches|deposits?|loans?|advances|aum|order ?book|bookings|nii|net interest income';
// tone +1 positive, -1 negative, 0 neutral; w strength 1 to 3; label the reason shown; unless: a pattern that cancels
// the rule; legal: allegations that a denial or a court's relief cancels.
const R = (tone, w, label, pattern, o = {}) => ({ tone, w, label, re: re(pattern, o.flags || 'i'), unless: o.unless ? re(o.unless) : null, legal: !!o.legal });

export const STOCK_RULES = [
  // results
  R(1, 2, 'Results above estimates', String.raw`\b(?:beat|beats|tops?|above|ahead of|exceeds?|surpass(?:es)?)\b[^.;]{0,25}?\b(?:estimates?|expectations?|forecasts?|street|consensus|projections?)\b`),
  R(-1, 2, 'Results below estimates', String.raw`\b(?:miss(?:es|ed)?|below|lags?|trails?|short of|disappoint(?:s|ed)?)\b[^.;]{0,25}?\b(?:estimates?|expectations?|forecasts?|street|consensus|projections?)\b`),
  R(1, 2, 'Profit up', near(PROFIT, UP, DOWN, NOT_BOOKING)),
  R(-1, 2, 'Profit down', near(PROFIT, DOWN, UP, NOT_BOOKING)),
  R(1, 2, 'Turns profitable', String.raw`\b(?:turns? (?:to )?(?:a )?(?:net )?profit(?:able)?|swings? (?:back )?to (?:a )?(?:net )?profit|returns? to (?:a )?profit|back in (?:the )?black)\b`),
  R(1, 1, 'Loss narrows', String.raw`\bloss(?:es)?\b[^.;]{0,25}?\bnarrow(?:s|ed|ing)?\b|\bnarrow(?:s|ed)? (?:its |the )?(?:net )?loss`),
  R(-1, 2, 'Reports a loss', String.raw`\bloss(?:es)?\b[^.;]{0,25}?\bwiden(?:s|ed|ing)?\b|\b(?:posts?|reports?|swings? to|slips? (?:in)?to|turns? to|records?|books?)\b[^.;]{0,25}?\b(?:net )?loss(?:es)?\b`, { unless: String.raw`\bnarrow|\b(?:vs\.?|versus|against|from) (?:a )?(?:net )?loss` }),
  R(-1, 2, 'Loss, write-down or warning', String.raw`\b(?:one-?time|one-?off|exceptional) (?:loss|charge|hit)\b|\bwrite-?(?:offs?|downs?)\b|\bimpairments?\b|\bprofit warning\b|\bwarns?\b`),
  R(1, 1, 'Sales or margins up', near(SALES, UP, DOWN)),
  R(-1, 1, 'Sales or margins down', near(SALES, DOWN, UP) + String.raw`|\bmargin (?:pressure|squeeze)\b`),
  R(1, 2, 'Outlook raised', String.raw`\b(?:rais(?:e|es|ed)|hik(?:e|es|ed)|ups|upgrad(?:e|es|ed)|lift(?:s|ed)?|improv(?:e|es|ed)|boost(?:s|ed)?)\b[^.;]{0,30}?\b(?:guidance|outlook|forecasts?)\b|\b(?:guidance|outlook)\b[^.;]{0,15}?\b(?:raised|upgraded|improved|upbeat|strong|bright)\b`),
  R(-1, 2, 'Outlook cut', String.raw`\b(?:cut(?:s)?|lower(?:s|ed)?|slash(?:es|ed)?|trim(?:s|med)?|reduc(?:e|es|ed)|withdraw(?:s|n)?|downgrad(?:e|es|ed))\b[^.;]{0,30}?\b(?:guidance|outlook|forecasts?)\b|\b(?:guidance|outlook)\b[^.;]{0,15}?\b(?:cut|lowered|weak|muted|soft|grim|downgraded)\b`),
  // brokers and rating agencies
  R(1, 2, 'Upgrade', String.raw`\bupgrad(?:e|es|ed|ing)\b`),
  R(-1, 2, 'Downgrade', String.raw`\bdowngrad(?:e|es|ed|ing)\b`),
  R(1, 1, 'Target price raised', String.raw`\b(?:rais(?:e|es|ed)|hik(?:e|es|ed)|ups|increas(?:e|es|ed)|lift(?:s|ed)?|revis(?:e|es|ed) up)\b[^.;]{0,50}?\btargets?\b|\btargets?(?: price)? (?:raised|hiked|increased|revised up)`),
  R(-1, 1, 'Target price cut', String.raw`\b(?:cut(?:s)?|slash(?:es|ed)?|lower(?:s|ed)?|trim(?:s|med)?|reduc(?:e|es|ed)|pare(?:s|d)?)\b[^.;]{0,50}?\btargets?\b|\btargets?(?: price)? (?:cut|lowered|slashed|trimmed|reduced)`),
  R(1, 1, 'Buy rating', String.raw`\b(?:buy|outperform|overweight|accumulate) (?:rating|call|recommendation)\b|\b(?:rates?|rated|initiates?|starts?|maintains?|retains?|reiterates?|keeps?)\b[^.;]{0,40}?\b(?:buy|outperform|overweight|accumulate)\b|\bbuy\b[^.;]{0,40}?\btargets?\b`),
  R(-1, 1, 'Sell rating', String.raw`\b(?:sell|underperform|underweight) (?:rating|call|recommendation)\b|\b(?:rates?|rated|initiates?|starts?|maintains?|retains?|reiterates?|keeps?)\b[^.;]{0,40}?\b(?:sell|underperform|underweight|reduce)\b|\bsell\b[^.;]{0,40}?\btargets?\b`),
  // orders, approvals, growth
  R(1, 2, 'Wins an order or contract', String.raw`\b(?:wins?|won|bag(?:s|ged)?|secur(?:e|es|ed)|land(?:s|ed)?|receiv(?:e|es|ed)|gets?|got|clinch(?:es|ed)?|grabs?|strikes?|signs?|inks?)\b[^.;]{0,45}?\b(?:orders?|contracts?|deals?|projects?|mandates?|LoAs?|letters? of award|tenders?)\b|\border (?:wins?|inflows?)\b`, { unless: String.raw`\b(?:los(?:e|es|t)|cancel\w*|scrap\w*) [^.;]{0,20}(?:order|contract|deal)` }),
  R(-1, 2, 'Loses an order or deal', String.raw`\b(?:los(?:e|es|t)|cancel(?:s|led|ed)?|scrap(?:s|ped)?|terminat(?:e|es|ed))\b[^.;]{0,30}?\b(?:orders?|contracts?|deals?|projects?|mandates?)\b`),
  R(1, 1, 'Gets an approval', String.raw`\b(?:gets?|got|receiv(?:e|es|ed)|wins?|won|secur(?:e|es|ed)|bags?)\b[^.;]{0,35}?\b(?:approvals?|nod|clearance|licen[cs]es?|go-?ahead|permission|EIR)\b|\b(?:usfda|fda|dcgi|cdsco|sebi|rbi|cci|nclt) (?:approves?|approval|nod|clears)\b|\b(?:zero|nil|no) observations?\b`),
  R(1, 1, 'Expansion or launch', String.raw`\b(?:expan(?:d|ds|ded|sion)|new (?:plant|factory|facility|unit|stores?|capacity)|capacity (?:addition|expansion)|commission(?:s|ed)|capex|launch(?:es|ed)?|unveil(?:s|ed)?|foray(?:s|ed)?)\b`),
  R(1, 1, 'Cuts debt', String.raw`\b(?:debt-?free|repa(?:y|ys|id)|prepa(?:y|ys|id)|deleverag\w*|cuts? debt|reduc(?:e|es|ed) debt)\b`),
  // shareholders
  R(1, 2, 'Share buyback', String.raw`\bbuy-?backs?\b|\bshare repurchases?\b`),
  R(1, 1, 'Dividend', String.raw`\bdividends?\b`),
  R(1, 1, 'Bonus shares or split', String.raw`\bbonus (?:issue|shares?)\b|\b(?:stock|share) split\b|\bsplits? (?:its )?shares?\b`),
  R(1, 1, 'Promoter or investor buys shares', String.raw`\b(?:promoters?|lic|fiis?|fpis?|mutual funds?|mfs?|diis?|investors?|founders?|parent)\b[^.;]{0,25}?\b(?:buys?|bought|rais(?:e|es|ed)|hik(?:e|es|ed)|increas(?:e|es|ed)|ups|picks? up|add(?:s|ed)?)\b[^.;]{0,25}?\bstakes?\b|\bcreeping acquisition\b`),
  R(-1, 1, 'Stake sale adds supply', String.raw`\b(?:promoters?|investors?|pe (?:firm|fund|investors?)|government|govt|centre|stakeholders?|parent|founders?|lic)\b[^.;]{0,25}?\b(?:sells?|sold|offload(?:s|ed)?|dilut(?:e|es|ed)|trim(?:s|med)?|cut(?:s)?|exit(?:s|ed)?|pare(?:s|d)?|divest(?:s|ed)?)\b[^.;]{0,25}?\b(?:stakes?|shares?|holdings?)\b|\b(?:OFS|offer for sale)\b`),
  R(1, 1, 'Pledge released', String.raw`\bpledg\w*\b[^.;]{0,20}?\b(?:releas|revok|reduc|cut|lower)\w*|\b(?:releas|revok|reduc|cut|lower)\w*\b[^.;]{0,20}?\bpledg\w*`),
  R(-1, 1, 'Shares pledged', String.raw`\bpledg(?:e|es|ed|ing)\b`, { unless: String.raw`\b(?:releas|revok|reduc|cut|lower)\w*` }),
  R(1, 1, 'Joins an index', String.raw`\b(?:inclusion|included|added|to be added|joins?|entry)\s+(?:in|to|into)?\s*(?:the )?(?:nifty|sensex|msci|ftse|f&o)\b`),
  R(-1, 1, 'Leaves an index', String.raw`\b(?:exclusion|excluded|dropped|removed|exits?|deleted)\s+from\s+(?:the )?(?:nifty|sensex|msci|ftse|f&o)\b`),
  // courts, regulators, accidents
  R(1, 2, 'Relief from a court or regulator', String.raw`\b(?:quash(?:es|ed)?|sets? aside|set aside|stay(?:s|ed)? (?:the |on )?(?:order|penalty|demand|notice|proceedings|probe)|acquitt?(?:ed|al)|cleared of|clean chit|relief(?! rally)|wins? (?:the |a )?(?:case|appeal|arbitration|lawsuit|dispute|award)|withdraw(?:s|n)? (?:the )?(?:notice|demand|order|case))\b`),
  R(-1, 2, 'Regulator or legal action', String.raw`\b(?:penalt(?:y|ies)|penali[sz](?:e|es|ed)|fin(?:ed|es)\b|fine of|imposes? (?:a )?fine|show[- ]cause|(?:tax|gst|demand|legal) notices?|notices? (?:from|by|over)|probes?|investigat(?:e|es|ed|ion)|raids?|raided|ban(?:s|ned)?|barr(?:ed|s)|suspend(?:s|ed)?|suspension|tax demand|gst demand|lawsuits?|sues?|sued|import alert|warning letter|form 483|class action|antitrust|CBI|enforcement directorate|income tax (?:raid|search|survey)|with (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) observations?)\b`, { legal: true }),
  R(-1, 2, 'Regulator or legal action', String.raw`\bED\b`, { flags: '', legal: true }),
  R(-1, 3, 'Fraud, default or insolvency', String.raw`\b(?:fraud\w*|scam|arrest(?:s|ed)?|default(?:s|ed)?|insolvency|bankrupt\w*|nclt admits|forensic audit|auditors? resign\w*|resign(?:s|ed)? as auditor|accounting (?:lapses?|irregularit\w+)|money laundering|siphon\w*|wilful defaulter|ponzi)\b`, { legal: true }),
  R(-1, 2, 'Top executive leaves', String.raw`\b(?:ceo|cfo|coo|md|chairman|chairperson|managing director|chief executive|chief financial officer|top executive|president)\b[^.;]{0,30}?\b(?:resign(?:s|ed)?|quit(?:s)?|steps? down|stepped down|exit(?:s|ed)?|sacked|ousted|removed)\b|\bresign(?:s|ed|ation)? (?:of |as )?(?:the )?(?:ceo|cfo|md|chairman)\b`),
  R(-1, 2, 'Fire, outage or shutdown', String.raw`\b(?:fire|blast|explosion|accident|mishap|gas leak) (?:at|in|hits?)\b|\bstrikes? at\b|\bplant (?:shut\w*|closure)|\bshut(?:s|down)\b|\bhalt(?:s|ed)? (?:production|operations|output)\b|\boutage\b|\brecall(?:s|ed)?\b|\bcyber ?attack\b|\bdata breach\b|\bransomware\b`),
  // neutral: news, but no clear direction
  R(0, 0, 'Raising funds', String.raw`\b(?:QIP|rights issue|fund ?rais\w*|rais(?:e|es|ed|ing) (?:funds|capital|money|₹|rs\.?|\$|inr)|NCDs?|preferential (?:issue|allotment)|IPO)\b`),
  R(0, 0, 'Board meeting or results due', String.raw`\bboard (?:meeting|to (?:consider|meet))|\bAGM\b|\brecord date\b|\bresults? (?:date|on)\b|\bto (?:announce|declare) (?:q[1-4] )?results\b|\bresults? preview\b`),
  R(0, 0, 'Merger, acquisition or deal', String.raw`\b(?:acquir(?:e|es|ed|ing)|acquisitions?|merg(?:e|er|es|ed|ing)|amalgamation|demerger|takeover|joint venture|JV)\b`),
  R(0, 0, 'Block deal', String.raw`\b(?:block|bulk) deals?\b|\blarge trade\b`),
];

export const MARKET_RULES = [
  R(1, 2, 'Foreign investors buying', String.raw`\b(?:fiis?|fpis?|foreign (?:portfolio )?(?:investors?|funds?))\b[^.;]{0,35}?\b(?:buy(?:s|ing|ers?)?|bought|net buyers?|inflows?|pump(?:s|ed)?|invest(?:s|ed)?|return(?:s|ed)?)\b|\bforeign inflows?\b`),
  R(-1, 2, 'Foreign investors selling', String.raw`\b(?:fiis?|fpis?|foreign (?:portfolio )?(?:investors?|funds?))\b[^.;]{0,35}?\b(?:sell(?:s|ing|ers?)?|sold|net sellers?|outflows?|pull(?:s|ed)? out|withdr[ae]w\w*|dump(?:s|ed)?|exodus|flee)\b|\bforeign outflows?\b`),
  R(1, 1, 'Domestic funds buying', String.raw`\b(?:diis?|domestic (?:institutions?|investors?|funds?)|mutual funds?|sip inflows?)\b[^.;]{0,30}?\b(?:buy\w*|bought|inflows?|record)\b`),
  R(1, 2, 'Interest rate cut', String.raw`\b(?:rate cuts?|cuts? (?:the )?(?:repo|policy|interest|key|benchmark) rates?|repo rate cut|dovish|easing cycle)\b`),
  R(-1, 2, 'Interest rate hike', String.raw`\b(?:rate hikes?|(?:hikes?|raises?) (?:the )?(?:repo|policy|interest|key|benchmark) rates?|hawkish|tightening)\b`),
  R(1, 1, 'Rupee stronger', String.raw`\brupee\b[^.;]{0,20}?\b(?:ris(?:e|es)|rose|gain(?:s|ed)?|strengthen(?:s|ed)?|recover(?:s|ed)?|climb(?:s|ed)?|jump(?:s|ed)?|up)\b`),
  R(-1, 1, 'Rupee weaker', String.raw`\brupee\b[^.;]{0,20}?\b(?:fall(?:s)?|fell|weaken(?:s|ed)?|slip(?:s|ped)?|drop(?:s|ped)?|declin(?:e|es|ed)|(?:record|lifetime|all-time) low|hits? (?:a )?(?:fresh |new )?low|slump(?:s|ed)?|down)\b`),
  R(-1, 1, 'Oil costlier', String.raw`\b(?:crude|oil prices?|brent)\b[^.;]{0,20}?\b(?:${UP}|spik(?:e|es|ed)|hits? (?:a )?high)\b`),
  R(1, 1, 'Oil cheaper', String.raw`\b(?:crude|oil prices?|brent)\b[^.;]{0,20}?\b(?:${DOWN}|eas(?:e|es|ed)|cool(?:s|ed)?)\b`),
  R(1, 1, 'Inflation easing', String.raw`\b(?:inflation|cpi|wpi|price rise)\b[^.;]{0,25}?\b(?:eas(?:e|es|ed)|cool(?:s|ed)?|slow(?:s|ed)?|${DOWN}|moderat\w*|soften(?:s|ed)?|lowest)\b`),
  R(-1, 1, 'Inflation rising', String.raw`\b(?:inflation|cpi|wpi|price rise)\b[^.;]{0,25}?\b(?:accelerat\w*|${UP}|spik(?:e|es|ed)|hits? (?:a )?high|highest)\b`),
  R(1, 1, 'Economy growing', String.raw`\b(?:gdp|economy|iip|industrial output|pmi|gst collections?|exports?)\b[^.;]{0,25}?\b(?:grows?|grew|expand(?:s|ed)?|accelerat\w*|${UP}|strong|robust|record)\b`),
  R(-1, 1, 'Economy slowing', String.raw`\b(?:gdp|economy|iip|industrial output|pmi|gst collections?|exports?)\b[^.;]{0,25}?\b(?:slow(?:s|ed|down)?|contract(?:s|ed)?|miss(?:es|ed)?|${DOWN}|weak\w*)\b`),
  R(1, 1, 'Trade deal or tax relief', String.raw`\btrade (?:deal|pact|agreement)\b|\bceasefire\b|\btariffs? (?:cut|eased|removed|paused|relief)\b|\b(?:tax cuts?|stimulus|gst (?:cut|rationali[sz]ation|relief)|stt cut)\b`),
  R(-1, 1, 'Global tensions or tariffs', String.raw`\b(?:war|tariffs?|sanctions?|geopolitical|tensions?|conflict|missile)\b`, { unless: String.raw`\bceasefire\b|\btrade (?:deal|pact|agreement)\b|\btariffs? (?:cut|eased|removed|paused|relief)\b` }),
  R(-1, 1, 'Tax on markets raised', String.raw`\b(?:stt (?:hike|raised)|raises? (?:stt|capital gains tax|ltcg|stcg)|windfall tax|capital gains tax (?:hike|raised))\b`),
];

const BOOST = re(String.raw`\b(?:record|largest|biggest|highest|all-time|massive|mega|huge|multi-?(?:year|fold)|sharp(?:ly)?|steep|plung(?:e|es|ed)|soar(?:s|ed)?|skyrocket\w*|crash(?:es|ed)?|doubl(?:e|es|ed)|tripl(?:e|es|ed)|halv(?:e|es|ed))\b|\b[1-9]\d%`);
const DENIAL = re(String.raw`\b(?:den(?:y|ies|ied)|refut(?:e|es|ed)|reject(?:s|ed)? (?:the )?(?:reports?|allegations?|claims?)|clarif(?:y|ies|ied)|baseless|no wrongdoing)\b`);
// A headline counts as market-wide when it names no stock, or names some but only says how an index moved.
const MARKET_WORDS = re(String.raw`\b(?:nifty|sensex|market|markets|dalal street|d-street|stocks|shares|equit(?:y|ies)|fiis?|fpis?|diis?|rbi|repo|rupee|crude|oil|brent|gdp|inflation|cpi|wpi|iip|pmi|fed|fomc|budget|gst|stt|monsoon|bond yields?|yields?|sebi|economy|tariffs?|exports?|imports?|india inc|foreign investors?|mutual funds?|vix)\b`);
const INDEX_WORDS = re(String.raw`\b(?:nifty|sensex|markets?|dalal street|d-street)\b`);
const MAX_STOCKS = 3; // a headline naming more stocks is a list ("stocks to watch"), not news about each

const clean = (t) => String(t || '').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');

// The rules that fire on a title, after cancellations.
function fire(rules, t) {
  let hits = [];
  for (const r of rules) {
    const m = r.re.exec(t);
    if (m && !(r.unless && r.unless.test(t))) hits.push({ ...r, words: m[0] });
  }
  const relief = hits.some((h) => h.label === 'Relief from a court or regulator'), denied = DENIAL.test(t);
  if (relief || denied) hits = hits.filter((h) => !h.legal);
  if (denied && !hits.some((h) => h.tone)) hits.push({ tone: 0, w: 0, label: 'Denies a report', words: (DENIAL.exec(t) || [''])[0] });
  return hits;
}

// One reading from the rules that fired: the side with more weight wins. Strength is the strongest rule on that
// side, plus one for words such as "record" or a move of 10% or more, minus one when the other side also fired.
export function weigh(hits, t) {
  const pos = hits.filter((h) => h.tone > 0), neg = hits.filter((h) => h.tone < 0);
  const sum = (a) => a.reduce((s, h) => s + h.w, 0), net = sum(pos) - sum(neg);
  const labels = (a) => [...new Set([...a].sort((x, y) => y.w - x.w).map((h) => h.label))];
  const words = hits.filter((h) => h.words).map((h) => h.words.trim());
  if (!pos.length && !neg.length) {
    const n = hits.find((h) => h.tone === 0);
    return { tone: 'neutral', strength: 0, reason: n ? n.label : '', words };
  }
  if (!net) {
    const a = labels(pos)[0], b = labels(neg)[0];
    return { tone: 'neutral', strength: 0, reason: `Mixed: ${a.toLowerCase()}, but ${b.toLowerCase()}`, words };
  }
  const win = net > 0 ? pos : neg, other = net > 0 ? neg : pos;
  let strength = Math.max(...win.map((h) => h.w)) + (BOOST.test(t) ? 1 : 0) - (other.length ? 1 : 0);
  strength = Math.max(1, Math.min(3, strength));
  const l = labels(win);
  let reason = l.slice(0, 2).map((x, i) => (i ? x.toLowerCase() : x)).join('; ');
  if (other.length) reason += `; but ${labels(other)[0].toLowerCase()}`;
  return { tone: net > 0 ? 'positive' : 'negative', strength, reason, words };
}

// title: the headline; syms: the stocks it names (from the name matcher). Returns [{symbol, tone, strength, reason,
// words}]: one entry per named stock, or one for MARKET when the headline is about the market as a whole, or none.
export function readHeadline(title, syms = []) {
  const t = clean(title);
  if (syms.length && syms.length <= MAX_STOCKS) {
    const hits = fire(STOCK_RULES, t);
    if (!hits.some((h) => h.tone) && INDEX_WORDS.test(t)) return readMarket(t);
    const r = weigh(hits, t);
    return syms.map((symbol) => ({ symbol, ...r }));
  }
  return MARKET_WORDS.test(t) ? readMarket(t) : [];
}
function readMarket(t) {
  return [{ symbol: 'MARKET', ...weigh(fire(MARKET_RULES, t), t) }];
}
