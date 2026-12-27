import type { InteractionType, Round } from "@/domain/enums";

/** The words the sentence reader knows (spec 0006 section 1). English only. */

const set = (words: string) => new Set(words.split(/\s+/).filter(Boolean));

/** A type word names the kind of contact. The first one in a clause decides. */
const TYPE_WORDS: [InteractionType, string][] = [
  ["call", "video call|google meet|hopped on|calls|called|call|phoned|phone|rang|spoke|talked|zoom|facetime"],
  [
    "meeting",
    "coffee|lunch|dinner|breakfast|brunch|drinks|meeting|met|sat down|walk|saw|ran into|bumped into|caught up|hung out|visited|pitch|pitched|1:1|in person",
  ],
  ["email", "emailed|email|replied|wrote|sent|forwarded"],
  ["message", "voice note|messaged|message|texted|text|dm'?d|dm|whatsapp|slack|signal|linkedin|pinged"],
  ["event", "conference|summit|demo day|party|wedding|panel|happy hour|meetup|offsite|gala"],
];
const TYPE_OF = new Map(TYPE_WORDS.flatMap(([type, words]) => words.split("|").map((w) => [w.replace("'?", ""), type] as const)));
const TYPE_RE = new RegExp(String.raw`(?<![\w'’])(?:${TYPE_WORDS.map(([, w]) => w).join("|")})(?![\w'’])`, "i");

export function contactType(text: string): InteractionType | null {
  const m = TYPE_RE.exec(text);
  return m ? (TYPE_OF.get(m[0].toLowerCase().replace(/['’]/, "")) ?? null) : null;
}

/** Past-tense contact: the clause says it happened. */
export const HAPPENED = /\b(?:had|met|spoke|talked|called|phoned|rang|saw|ran into|bumped into|caught up|hung out|visited|sat down|emailed|texted|messaged|pinged|wrote|replied|sent|hopped on|was|were|went)\b/i;

/** First words of a promise written as an instruction to oneself. */
export const ACTION =
  "send|email|call|text|intro|introduce|share|follow up|ping|schedule|book|forward|invite|draft|write|connect|circle back|check in|check back";
/** "Call with Dana", "Email from Sam", "Intro via Paul": the word is the thing, not the deed. */
export const NOUN_NEXT = String.raw`(?!\s+(?:with|from|via|by|through|today|tonight|yesterday|this|last|re|about|on|was|went)\b)`;

/** Everyday words that are also names: they count as a name only where only a name fits. */
export const WORD_NAMES = set(
  "will may mark grace june april august art bill bob chase chance chip christian dale dawn dean dick don drew earnest ernest faith frank gene grant hope hunter jack jade jay jewel joy king lance max melody miles nick olive pat paige pierce ray rich rob robin rose ruby rusty sandy skip sterling sue summer trip victor violet wade ward woody young price banks case cook field rice law long short best good park lane bush day",
);
/** Company names that are everyday words. */
export const WORD_COMPANIES = set(
  "ramp front notion scale square stripe match clay linear mercury block target gap apple harvest compass wonder hinge even current level ladder stash branch bolt flex pilot beam arc box bench brex carrot clear column common dash drift fast figure forward found future gem glean gong grid guide handle harness hopper honey ideal impulse index instant intercom lattice layer lead ledger line loom merge method mode monday next noon open orbit order pave persona pipe point post pulse relay remote render rho ro rally root route runway sage scout shift sierra signal slack snap source spring sprout stage standard statement stream summit sunday swift tally tempo thread toast trace track truth unit upstart vault vanta wave wing with work zip acme".replace(" acme", ""),
);

/** Never part of a new name, however they are capitalised. */
export const NOT_NAMES = set(`
  i i'm i'll i've i'd we we're we'll we've he she they it you us me my our your his her their him them its who whom whose
  the a an and or but so then also just not no yes ok okay this that these those there here to too from with without at of on in into for by via through about re as if
  is are was were be been am do does did done has have had will would could should can may might must shall
  monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun
  january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
  today tonight yesterday tomorrow tmrw morning afternoon evening night week weeks month months day days year quarter next last ago
  call called calls phone phoned rang spoke talked zoom facetime google meet meeting met hopped coffee lunch dinner breakfast brunch drinks sat walk saw ran bumped caught hung visited pitch pitched
  email emailed replied wrote sent forwarded message messaged text texted dm whatsapp slack signal linkedin pinged voice note notes conference summit demo party wedding panel happy hour meetup offsite gala
  send share shared intro intros intro'd introduced introduce connected connect follow followed ping schedule scheduled book booked forward invite invited draft write circle check checked remind reminder remember fyi todo
  passed passing pass moving moved move taking took parking parked tracking invested lost started starting raising closed closing signed too early great good quick long short nice first second third new old catch catching had got gave made need
  founder cofounder co-founder ceo cto coo cfo cmo cpo vp svp evp head partner principal director investor associate engineer managing general chief president chairman operator angel team everyone someone folks
  pre-seed preseed seed series growth round diligence dd ic term sheet partners memo deck data room board q1 q2 q3 q4 eod eow eom usd lp lps gp vc vcs ai saas b2b
`);

/** Sectors read from a sentence when it names one (spec 0006 section 6). The owner's own are added to these. */
export const SECTORS = [
  "developer tools", "dev tools", "devtools", "consumer health", "digital health", "health tech", "healthtech", "healthcare", "health care",
  "fintech", "insurtech", "proptech", "edtech", "biotech", "medtech", "agtech", "legaltech", "legal tech", "martech", "adtech", "hrtech",
  "climate tech", "climate", "energy", "cybersecurity", "security", "robotics", "logistics", "supply chain", "manufacturing", "marketplace", "marketplaces",
  "e-commerce", "ecommerce", "consumer", "enterprise software", "vertical saas", "saas", "ai infrastructure", "ai infra", "infrastructure", "ai", "hardware", "semiconductors",
  "defense", "aerospace", "space", "crypto", "web3", "gaming", "media", "travel", "mobility", "payments", "real estate", "construction", "food", "agriculture", "education", "insurance",
];

/** "seed investor", "Series A fund": what someone does, not what the company is raising. */
const NOT_A_ROUND = String.raw`(?![\s-]+(?:investors?|funds?|vcs?|firms?|leads?|partners?|stage\s+(?:investors?|funds?|vcs?|firms?)|money))`;
const ROUND_RULES: [RegExp, Round][] = [
  [new RegExp(String.raw`\bpre-?\s?seed\b${NOT_A_ROUND}`, "i"), "pre_seed"],
  [new RegExp(String.raw`(?<!pre-)(?<!pre )\bseed\b${NOT_A_ROUND}`, "i"), "seed"],
  [new RegExp(String.raw`\bseries[\s-]a\b${NOT_A_ROUND}`, "i"), "series_a"],
  [new RegExp(String.raw`\bseries[\s-]b\b${NOT_A_ROUND}`, "i"), "series_b"],
  [new RegExp(String.raw`\b(?:series[\s-][c-h]|growth[\s-](?:round|stage))\b${NOT_A_ROUND}`, "i"), "growth"],
];

export function roundIn(text: string): Round | null {
  let first: { at: number; round: Round } | null = null;
  for (const [re, round] of ROUND_RULES) {
    const m = re.exec(text);
    if (m && (!first || m.index < first.at)) first = { at: m.index, round };
  }
  return first?.round ?? null;
}

export const TITLE = String.raw`(?:co-?\s?founders?(?:\s*(?:and|&|\/)\s*(?:ceo|cto|coo))?|founders?(?:\s*(?:and|&|\/)\s*(?:ceo|cto|coo))?|(?:ceo|cto|coo)(?:\s*(?:and|&|\/)\s*(?:co-?\s?)?founder)?|cfo|cmo|cpo|cro|ciso|(?:svp|evp|vp)(?:\s+of)?(?:\s+(?!at\b|of\b|from\b|for\b)[a-z]+){0,2}|head\s+of(?:\s+(?!at\b|from\b)[a-z]+){1,2}|chief\s+of\s+staff|general\s+partner|managing\s+(?:partner|director)|venture\s+partner|partner|principal|gp|investor|associate|product\s+manager|engineer|president|chairman)`;

export const NICKNAMES: Record<string, string> = {
  alex: "alexander alexandra", andy: "andrew", ben: "benjamin", beth: "elizabeth", bill: "william", bob: "robert", cathy: "catherine", charlie: "charles", chris: "christopher christina",
  dan: "daniel", dave: "david", ed: "edward", greg: "gregory", jen: "jennifer", jeff: "jeffrey", jim: "james", joe: "joseph", jon: "jonathan", josh: "joshua", kate: "katherine", katie: "katherine",
  ken: "kenneth", liz: "elizabeth", matt: "matthew", meg: "megan margaret", mike: "michael", nate: "nathan nathaniel", nick: "nicholas", pam: "pamela", pat: "patrick patricia", pete: "peter",
  rob: "robert", ron: "ronald", sam: "samuel samantha", steve: "steven stephen", sue: "susan", tim: "timothy", tom: "thomas", tony: "anthony", will: "william", zach: "zachary",
};
