import type { NextStep, NextStepKind } from "./next-steps";

/**
 * How one person's steps are ordered once every rule has proposed its own
 * (specs 0004, 0007, 0008): which step stands in for which, and which leads.
 */

const URGENCY_RANK: Record<NextStep["urgency"], number> = { now: 2, soon: 1, later: 0 };
export const moreUrgent = (a: NextStep["urgency"], b: NextStep["urgency"]) => (URGENCY_RANK[a] >= URGENCY_RANK[b] ? a : b);

/**
 * A deal's step is its company's wording of a first contact, and at New of the
 * intro to answer ("Take Paul's intro to Halcyon"): one act, so it is shown
 * once, in the deal's words. At New the deal step keeps the rank the step it
 * replaces had; later in the deal the table's own urgency stands. An LP's
 * intro keeps its own step: it moves their stage.
 */
export function standInForFirstTouch(steps: NextStep[], deal: NextStep, isNew: boolean): void {
  const same = (s: NextStep) => s.kind === "first_contact" || (isNew && s.kind === "meet_intro" && s.nextStage == null);
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!same(s)) continue;
    if (isNew) {
      deal.score = Math.max(deal.score, s.score);
      deal.urgency = moreUrgent(deal.urgency, s.urgency);
    }
    steps.splice(i, 1);
  }
}

/** Owed to someone who sent the owner a person or a deal: it leads even a reach-out with wording of its own. */
const LOOPS: NextStepKind[] = ["close_intro_loop", "source_loop"];
/** Reasons to get in touch that say more than a generic "Reach out". */
const STANDS_IN: NextStepKind[] = ["keep_promise", "promise_soon", "open_promise", "deal", "ask", ...LOOPS];
const hasTarget = (s: NextStep) => s.followUpId != null || s.reminderId != null;

/**
 * Order the steps. A specific reason to get in touch (a promise, a deal's
 * step, something a company asked for, a thank-you) stands in for a generic "Reach out" and is at least as
 * urgent; a thank-you, or word back to whoever sent a deal, leads a cold
 * introducer; "nothing needed" only stands alone; the same action never shows
 * twice (a promise or reminder keeps its one-tap action). Slipping is a
 * reach-out the rhythm raised, and is treated as one; whatever leads in its
 * place is marked `slipping`.
 */
export function rank(steps: NextStep[]): NextStep[] {
  let out = [...steps];
  const reach = out.find((s) => s.kind === "reach_out" || s.kind === "slipping");
  const slip = reach?.kind === "slipping" ? reach : null;
  if (reach) {
    const kinds = reach.generic ? STANDS_IN : LOOPS;
    const specific = out.filter((s) => kinds.includes(s.kind)).sort((a, b) => b.score - a.score)[0];
    if (specific) {
      const lifted = specific.score <= reach.score;
      if (lifted) specific.score = reach.score + 1;
      // Whatever leads or replaces the reach-out is at least as urgent as it was.
      if (lifted || reach.generic) specific.urgency = moreUrgent(specific.urgency, reach.urgency);
      if (reach.generic) out = out.filter((s) => s !== reach);
    }
  }
  if (out.some((s) => s.kind !== "all_good" && s.kind !== "set_cadence" && s.urgency !== "later")) out = out.filter((s) => s.kind !== "all_good");
  out.sort((a, b) => b.score - a.score);
  const kept: NextStep[] = [];
  const at = new Map<string, number>();
  for (const s of out) {
    const key = s.title.trim().toLowerCase();
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, kept.length);
      kept.push(s);
    } else if (!hasTarget(kept[i]) && hasTarget(s)) {
      // Same words twice: keep the higher rank, but as the promise or reminder it is.
      kept[i] = { ...s, score: kept[i].score, urgency: moreUrgent(kept[i].urgency, s.urgency) };
    }
  }
  // When a promise or thank-you leads instead, it says they are slipping and why, so This week still lists them.
  if (slip && kept[0] && kept[0] !== slip) kept[0] = { ...kept[0], slipping: true, learnedNote: kept[0].learnedNote ?? slip.learnedNote };
  return kept;
}
