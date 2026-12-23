import { addDays, localDate, safeTimeZone, zonedParts } from "@/lib/time";
import { DEAL_STAGE_LABELS, OPEN_DEAL_STAGES, ROUND_LABELS, type DealStage, type Round } from "./enums";
import { calendarDaysBetween } from "./next-steps";

/**
 * This week's deal flow as plain text for the Monday meeting (spec 0007
 * section 4). Pure: a function of the deals, the moment and the owner's
 * timezone. Days are calendar days in that timezone.
 */

export interface DealLine {
  company: string;
  round: Round | null;
  sector: string | null;
  stage: DealStage;
  /** When the stage last changed to its current value. */
  stageSince: Date | null;
  /** Who sent the deal, as the notes should name them. */
  sourceName: string | null;
  /** The lead contact's next step. */
  step: { title: string; urgency: "now" | "soon" | "later" } | null;
}

/** A stage whose clock started today or up to this many days ago is this week's news. */
const NEWS_DAYS = 7;
/** Deals that can be waiting on the owner: the ones still being worked, and the ones to check back on. */
const WAITING_STAGES: readonly DealStage[] = [...OPEN_DEAL_STAGES, "tracking"];

/** "Acme Robotics · Seed · Robotics, from Paul Chen", leaving out whatever is not known. */
function addedLine(l: DealLine): string {
  const facts = [l.company, l.round && ROUND_LABELS[l.round], l.sector?.trim()].filter(Boolean).join(" · ");
  const from = l.sourceName?.trim();
  return from ? `${facts}, from ${from}` : facts;
}

/** "Close Halcyon: where is the term sheet?" already names the company; a promise to its founder ("Send the memo") does not, so it is named first. */
const waitingLine = (company: string, title: string) => (title.includes(company) ? title : `${company}: ${title}`);

/** The Monday of the week `now` falls in, as "Dec 21". */
function weekOf(now: Date, tz: string): string {
  const monday = addDays(localDate(now, tz), -((zonedParts(now, tz).weekday + 6) % 7));
  return new Date(`${monday}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * The notes: companies added in the last 7 days (with who sent them), stage
 * moves in the last 7 days, and what is waiting on the owner. Lines keep the
 * order they were given in, and a section with nothing in it is left out.
 */
export function dealFlowNotes(lines: DealLine[], now: Date, timeZone: string): string {
  const tz = safeTimeZone(timeZone);
  const recent = lines.filter((l) => {
    if (!l.stageSince) return false;
    const days = calendarDaysBetween(l.stageSince, now, tz);
    return days >= 0 && days <= NEWS_DAYS;
  });
  const sections = [
    { title: "New", items: recent.filter((l) => l.stage === "new").map(addedLine) },
    { title: "Moved", items: recent.filter((l) => l.stage !== "new").map((l) => `${l.company} → ${DEAL_STAGE_LABELS[l.stage]}`) },
    {
      title: "Waiting on me",
      items: lines.flatMap((l) => (l.step?.urgency === "now" && WAITING_STAGES.includes(l.stage) ? [waitingLine(l.company, l.step.title)] : [])),
    },
  ].filter((s) => s.items.length > 0);
  if (sections.length === 0) return "Nothing new in deal flow this week.";
  return [`Deal flow, week of ${weekOf(now, tz)}`, ...sections.map((s) => [`${s.title} (${s.items.length})`, ...s.items.map((item) => `- ${item}`)].join("\n"))].join("\n\n");
}
