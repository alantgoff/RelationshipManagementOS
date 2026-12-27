import { safeTimeZone } from "@/lib/time";
import { calendarDaysBetween } from "./calendar-days";
import type { CandidateState } from "./enums";
import { hasPlan } from "./learned-steps";
import type { ContactSnapshot, NextStep } from "./next-steps";
import { ago } from "./phrases";
import type { FeatureFlags } from "./progression";

/**
 * Next steps that come from what a company has asked for (spec 0008 section
 * 3). Pure, like the rest of the decision model. An ask's steps are carried by
 * people: the company's lead contact while nobody has been suggested and after
 * an intro is made, and each person the owner thought of while the intro is on
 * its way. Days are calendar days in the owner's timezone.
 */

/** An open ask at this person's company, when they are its lead contact. */
export interface OpenAsk {
  askId: string;
  companyId: string;
  company: string;
  title: string;
  openedAt: Date;
  /** Candidates not at `no_fit`: someone has been suggested. */
  live: number;
  /** Candidates at `no_fit`: someone was suggested, and it came to nothing. */
  declined: number;
  /** Candidates now at `introduced`: who, and when the state was set. */
  introduced: { name: string; at: Date }[];
}

/** An open ask this person might help with. */
export interface Candidacy {
  askId: string;
  candidateId: string;
  companyId: string;
  company: string;
  title: string;
  state: CandidateState;
  stateSince: Date;
}

/** An ask nobody has been suggested for waits this long before it is a step, and this long before it is urgent. */
export const FIND_SOMEONE_DAYS = { soon: 3, now: 14 };
/** Someone the owner thought of is asked after this long. */
export const IDEA_DAYS = 2;
/** Someone asked is chased after this long without a word from them. */
export const HEAR_BACK_DAYS = 5;
/** The founder is asked how an intro went this long after it was made. */
export const HOW_IT_WENT_DAYS = 14;

/** A step and what it has waited since: the highest score leads, then the longest wait. */
interface Proposal {
  step: NextStep;
  since: Date;
}

/**
 * The one step asks give this person, or none: without the portfolio tools,
 * or when the owner already has a plan for them.
 */
export function askSteps(c: ContactSnapshot, now: Date, timeZone: string, features: FeatureFlags): NextStep[] {
  if (!features.portfolio || (!c.asks?.length && !c.candidacies?.length)) return [];
  const tz = safeTimeZone(timeZone);
  if (hasPlan(c, now, tz)) return [];
  const days = (from: Date, to: Date = now) => calendarDaysBetween(from, to, tz);
  // A conversation on a later day than `at`: the same day is the act itself (asking them, making the intro).
  const spokenSince = (at: Date) => c.lastContactAt != null && days(at, c.lastContactAt) > 0;
  const out: Proposal[] = [];

  for (const a of c.asks ?? []) {
    const about = { kind: "ask" as const, askId: a.askId, companyId: a.companyId, company: a.company };
    const age = days(a.openedAt);
    if (a.live === 0 && age >= FIND_SOMEONE_DAYS.soon) {
      const late = age >= FIND_SOMEONE_DAYS.now;
      out.push({
        since: a.openedAt,
        step: {
          ...about,
          title: `Find someone for ${a.company}: ${a.title}`,
          why: a.declined > 0
            ? `You took this on ${ago(age)}; nobody suggested so far was a fit.`
            : late
              ? `You took this on ${ago(age)} and haven't suggested anyone.`
              : `You took this on ${ago(age)}; nobody suggested yet.`,
          urgency: late ? "now" : "soon",
          score: late ? 67 : 57,
          findSomeone: true,
        },
      });
    }
    // One question per ask: about the intro that has waited longest.
    const made = a.introduced.filter((i) => days(i.at) >= HOW_IT_WENT_DAYS && !spokenSince(i.at)).sort((x, y) => x.at.getTime() - y.at.getTime())[0];
    if (made) {
      out.push({ since: made.at, step: { ...about, title: `Ask ${c.name} how it went with ${made.name}`, why: `You introduced them ${ago(days(made.at))}.`, urgency: "soon", score: 62 } });
    }
  }

  for (const k of c.candidacies ?? []) {
    const about = { kind: "ask" as const, askId: k.askId, companyId: k.companyId, company: k.company };
    const waited = days(k.stateSince);
    if (k.state === "idea" && waited >= IDEA_DAYS) {
      const step: NextStep = { ...about, title: `Ask ${c.name} if they're open to meeting ${k.company}`, why: `For ${k.company}: ${k.title}.`, urgency: "soon", score: 61, candidate: { id: k.candidateId, from: "idea", to: "asked" } };
      out.push({ since: k.stateSince, step });
    } else if (k.state === "asked" && spokenSince(k.stateSince)) {
      // They have had the chance to answer. A yes is worth nothing until the intro is made; a no is one tap on the ask.
      const step: NextStep = { ...about, title: `Introduce ${c.name} to ${k.company}`, why: `You asked ${ago(waited)} and have spoken since. If they're open to it, make the intro.`, urgency: "soon", score: 63, candidate: { id: k.candidateId, from: "asked", to: "introduced" } };
      out.push({ since: k.stateSince, step });
    } else if (k.state === "asked" && waited >= HEAR_BACK_DAYS) {
      out.push({ since: k.stateSince, step: { ...about, title: `Hear back from ${c.name} about ${k.company}`, why: `You asked ${ago(waited)}.`, urgency: "soon", score: 61 } });
    }
  }

  const best = out.sort((x, y) => y.step.score - x.step.score || x.since.getTime() - y.since.getTime())[0];
  return best ? [best.step] : [];
}

/** A portfolio founder's ordinary reach-out, worded for the job (spec 0008 section 3). */
export function portfolioReachOut(c: ContactSnapshot, features: FeatureFlags): { reachOut: string; first: string } | null {
  if (!features.portfolio || !c.portfolioCompany || !c.roles.includes("founder")) return null;
  return { reachOut: `Ask what ${c.portfolioCompany} needs this month`, first: `Ask what ${c.portfolioCompany} needs first` };
}
