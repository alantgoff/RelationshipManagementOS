import { capitalRuns } from "./companies";
import { ACTION, NICKNAMES, NOT_NAMES, TITLE, WORD_NAMES } from "./lexicon";
import type { KnownPerson, PersonRef, Span } from "./types";
import { adjacent, allLowerCase, oneEditAway, overlaps, upperFirst, wordsOf, type Word } from "./words";

/** Who a sentence names (spec 0006 section 1, People). Pure. */

const CONTACT = "met|called|call|emailed|email|texted|text|messaged|pinged|ping|phoned|rang|saw|visited|introduce|introduced|intro['’]?d|intro|invite|invited|connect|connected|told|remind";
/** Right after one of these, an everyday word that is also a name is the name. */
const NAME_NEXT = new RegExp(String.raw`\b(?:with|to|from|via|by|and|${CONTACT})\s+$`, "i");
/** Where someone new can be named. "to" needs a verb that reaches a person; "from" and "via", a thing that comes from one. */
const NEW_SLOTS = [
  new RegExp(String.raw`\b(?:with|${CONTACT}|into)\s+$`, "i"),
  new RegExp(String.raw`\b(?:${CONTACT}|${ACTION}|spoke|talked|sent|forwarded|wrote|replied|shared|connected\s+me|touch)\b[^.;!?\n]*\bto\s+$`, "i"),
  /\b(?:intro|email|call|text|note|message|dm|referral|heard|back|pitch|deck|memo|update)\s+from\s+$/i,
  /\b(?:via|through)\s+$/i,
  /\bintro\s+by\s+$/i,
  new RegExp(String.raw`\b${TITLE},?\s+$`, "i"),
];
const NOT_A_PERSON_NEXT = /\b(?:flew|went|going|moved|travell?ed|drove|trip|up)\s+to\s+$/i;
/** A new name that opens a clause is a person when it does what a person does. */
const PERSON_VERB = /^(?:\s+(?:at|from)\s+[A-Z][\w&-]*(?:\s+[A-Z][\w&-]*){0,2})?\s*(?:['’]ll|will|said|says|promised|is\s+going\s+to|introduced\s+(?:me|us)|intro['’]?d\s+(?:me|us)|connected\s+(?:me|us)|put\s+(?:me|us)|sent\s+(?:me|us))\b/;
/** "To discuss Marcus": named, but not there. */
const TOPIC = /\b(?:about|re|regarding|discuss(?:ed|ing)?|of|on)\s+(?:(?:his|her|their|the)\s+)?$/i;
export const isTopic = (text: string, at: number) => TOPIC.test(text.slice(0, at));

const parts = (name: string) => name.toLowerCase().replace(/\./g, "").split(/\s+/).filter(Boolean);

interface Match {
  person: KnownPerson;
  score: number;
  /** One letter off: never taken without asking. */
  typo: boolean;
}

const TYPO = 60;

/** How well a run of written words names a person; 0 when it does not. */
function scoreOf(p: KnownPerson, run: readonly string[]): number {
  const full = parts(p.fullName);
  const first = full[0];
  const last = full.length > 1 ? full[full.length - 1] : undefined;
  const said = run.join(" ");
  if (said === full.join(" ")) return 100;
  if (run.length === 2 && last && run[0] === first && run[1] === last) return 100;
  if (run.length === 2 && last && run[0] === first && run[1] === last[0]) return 90;
  if (p.preferredName && said === parts(p.preferredName).join(" ")) return 85;
  if (p.preferredName && last && said === `${parts(p.preferredName).join(" ")} ${last}`) return 100;
  if (run.length === 1) {
    const [w] = run;
    if (w === first) return 80;
    if (w === last) return 75;
    if (NICKNAMES[w]?.split(" ").includes(first) || NICKNAMES[first]?.split(" ").includes(w)) return 70;
    if (w.length >= 5 && [first, last].some((x) => x && x.length >= 4 && oneEditAway(w, x))) return TYPO;
  } else if (said.length >= 5 && oneEditAway(said, full.join(" "))) return TYPO;
  else if (last && run[1] === last && NICKNAMES[run[0]]?.split(" ").includes(first)) return 95;
  return 0;
}

export interface FindPeopleInput {
  people: readonly KnownPerson[];
  subjectId?: string;
  /** Spans that name companies, or that a deal's move was read from: nobody is named there. */
  taken?: readonly Span[];
  /** The company written beside a name ("Maya from Benchmark"), by where the name ends. */
  employerAfter?: (end: number) => string | null;
}

type Found = Omit<PersonRef, "key">;
const label = (p: KnownPerson) => (p.company ? `${p.fullName} (${p.company})` : p.fullName);

export function findPeople(text: string, input: FindPeopleInput): PersonRef[] {
  const taken = input.taken ?? [];
  const free = (s: Span) => !taken.some((t) => overlaps(t, s));
  const words = wordsOf(text).filter(free);
  const lower = allLowerCase(text);
  // "VP Sales" is a title, not someone called Sales.
  const runs = capitalRuns(text, words).filter((r) => !/\b(?:svp|evp|vp|head)(?:\s+of)?\s+$/i.test(text.slice(0, r[0].start)));
  const found: Found[] = [];

  const known = (at: Word[]): Match[] => {
    const employer = input.employerAfter?.(at[at.length - 1].end)?.toLowerCase();
    return input.people
      .map((person) => {
        const score = scoreOf(person, at.map((w) => w.key));
        const bonus = !score || !employer ? 0 : person.company?.toLowerCase() === employer ? 15 : person.company ? -20 : 0;
        return { person, score: score && score + bonus, typo: score === TYPO };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score || (b.person.lastInteractionAt?.getTime() ?? 0) - (a.person.lastInteractionAt?.getTime() ?? 0));
  };
  const inSlot = (at: Word) => {
    const before = text.slice(0, at.start);
    return NEW_SLOTS.some((re) => re.test(before)) && !NOT_A_PERSON_NEXT.test(before);
  };
  const add = (at: Word[], matches: Match[], fallback?: string) => {
    const span = { start: at[0].start, end: at[at.length - 1].end };
    const mention = text.slice(span.start, span.end);
    const [best, next] = matches;
    const { typo } = best;
    if (!typo && (!next || best.score - next.score >= 15)) {
      found.push({ mention, span, status: "known", personId: best.person.id, label: best.person.fullName, candidates: [] });
    } else if (typo && matches.length === 1) {
      found.push({ mention, span, status: "maybe", candidates: [{ id: best.person.id, label: label(best.person) }], newPerson: { fullName: fallback ?? upperFirst(mention) } });
    } else {
      const close = matches.filter((m) => best.score - m.score < 15);
      const recent = close.sort((a, b) => (b.person.lastInteractionAt?.getTime() ?? 0) - (a.person.lastInteractionAt?.getTime() ?? 0));
      found.push({ mention, span, status: "ambiguous", candidates: recent.map((m) => ({ id: m.person.id, label: label(m.person) })), newPerson: { fullName: mention } });
    }
  };

  for (let i = 0; i < words.length; ) {
    const run = runs.find((r) => r[0].start === words[i].start);
    // A capitalised name is read whole: "Priya Nakamura" is not the Priya on file.
    if (run && run.length > 1) {
      const whole = known(run);
      if (whole.length) {
        add(run, whole);
        i += run.length;
        continue;
      }
      // "Will Dana" and the like: the first word was not part of a name.
      const everyday = WORD_NAMES.has(run[0].key) && !NAME_NEXT.test(text.slice(0, run[0].start));
      if (everyday && known([run[1]]).length) {
        i += 1;
        continue;
      }
      if (known([run[0]]).some((m) => !m.typo) || inSlot(run[0]) || PERSON_VERB.test(text.slice(run[run.length - 1].end)) || followsPerson(run[0])) {
        addNew(run);
        i += run.length;
        continue;
      }
    }
    let taken = 0;
    for (const n of [3, 2, 1]) {
      const at = words.slice(i, i + n);
      if (at.length < n || !at.every((w, k) => k === 0 || /^\.? $/.test(text.slice(at[k - 1].end, w.start)))) continue;
      if (n === 1 && !nameHere(at[0])) continue;
      const matches = known(at);
      // A near miss counts only where a name fits: "Diana" for Dana, never "plans" for Hans.
      if (!matches.length || (matches[0].typo && !(at[0].capital && (inSlot(at[0]) || PERSON_VERB.test(text.slice(at[n - 1].end)))))) continue;
      add(at, matches);
      taken = n;
      break;
    }
    if (!taken && run) {
      const ends = run[run.length - 1].end;
      if (inSlot(run[0]) || followsPerson(run[0]) || (PERSON_VERB.test(text.slice(ends)) && !WORD_NAMES.has(run[0].key))) {
        addNew(run);
        taken = run.length;
      }
    }
    if (!taken && lower) taken = addLowerCase(i);
    i += taken || 1;
  }

  /** An everyday word is a name only where a name fits. */
  function nameHere(w: Word): boolean {
    if (!WORD_NAMES.has(w.key) && !NOT_NAMES.has(w.key)) return true;
    const before = text.slice(0, w.start);
    if (NAME_NEXT.test(before)) return !lower || !/\bto\s+$/i.test(before);
    return w.capital && !/(?:^|[.!?;\n]\s*)$/.test(before) && WORD_NAMES.has(w.key);
  }
  /** "Dana and Marcus Lee": someone new beside someone just named. */
  function followsPerson(w: Word): boolean {
    const prev = found[found.length - 1];
    return prev?.span != null && /^,?\s*(?:and|&|,)\s*$/i.test(text.slice(prev.span.end, w.start));
  }
  function addNew(run: Word[]): void {
    const span = { start: run[0].start, end: run[run.length - 1].end };
    const mention = text.slice(span.start, span.end);
    found.push({ mention, span, status: "new", candidates: [], newPerson: { fullName: mention } });
  }
  /** With no capitals to go by, only "with {x}" and the ends of an intro name someone new, and never surely. */
  function addLowerCase(i: number): number {
    const w = words[i];
    const before = text.slice(0, w.start);
    const slot = /\bwith\s+$/i.test(before) || /\b(?:introduced|intro['’]?d|connected)\s+(?:me|us)\s+(?:to|with)\s+$/i.test(before) || /\bintro\s+(?:from|via|by|through)\s+$/i.test(before);
    if (!slot || NOT_NAMES.has(w.key) || /\d/.test(w.key)) return 0;
    const second = words[i + 1];
    const pair = second && adjacent(text, w, second) && !NOT_NAMES.has(second.key) && !/\d/.test(second.key) && /^\s*(?:$|[,.;!?]|(?:at|from|today|yesterday|last|on|about|and|this)\b)/i.test(text.slice(second.end));
    const at = pair ? [w, second] : [w];
    const span = { start: w.start, end: at[at.length - 1].end };
    found.push({ mention: text.slice(span.start, span.end), span, status: "maybe", candidates: [], newPerson: { fullName: at.map((x) => upperFirst(x.text)).join(" ") } });
    return at.length;
  }

  // One person, one key, however often they are named; a first name later in the text is the person already named in full.
  const refs: PersonRef[] = [];
  const keys = new Map<string, string>();
  for (const f of found) {
    const same = refs.find(
      (r) => r.status !== "known" && f.status !== "known" && (r.newPerson?.fullName === f.newPerson?.fullName || (f.status === "new" && parts(r.newPerson?.fullName ?? "")[0] === f.mention.toLowerCase())),
    );
    const id = same?.key ?? f.personId ?? `${f.status}:${f.mention.toLowerCase()}`;
    const key = same?.key ?? keys.get(id) ?? `p${new Set(refs.map((r) => r.key)).size + 1}`;
    keys.set(id, key);
    refs.push(same ? { ...same, mention: f.mention, span: f.span } : { ...f, key });
  }
  return refs;
}
