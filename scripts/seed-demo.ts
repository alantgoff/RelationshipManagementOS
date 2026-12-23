/**
 * Seed a realistic demo network for local exploration: a microfund owner about
 * six months into the app, with enough logged for it to have learned from
 * (spec 0005).
 *
 *   npm run seed:demo            # seeds DEV_USER_ID (default "dev-user") if it has no people
 *   npm run seed:demo -- --reset # deletes that user's data first
 *
 * Dates are relative to today so relationship health looks right whenever
 * you run it. Refuses to touch non-local databases unless --force is given.
 */
import { config } from "dotenv";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { InteractionType, LpStage } from "../src/domain/enums";
import { addDays, localDate, zonedTimeToUtc } from "../src/lib/time";

config({ path: ".env.local" });
config();

const TIME_ZONE = "America/New_York";
/** The owner has been logging for this many days; anything older was logged that first day, backdated. */
const STARTED = 186;
const today = localDate(new Date(), TIME_ZONE);
/** `hour` o'clock on the owner's calendar day `days` ago (negative: ahead). The app counts days on that calendar. */
const at = (days: number, hour = 12) => zonedTimeToUtc(addDays(today, -days), hour, 0, TIME_ZONE);

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  const local = /@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
  if (!local && !process.argv.includes("--force")) {
    console.error("Refusing to seed demo data into a non-local database. Pass --force if you really mean it.");
    process.exit(2);
  }
  const userId = process.env.DEV_USER_ID ?? "dev-user";
  process.env.DEV_USER_ID = userId;

  const { getDb, closeDb } = await import("../src/db/client");
  const schema = await import("../src/db/schema");
  const { runAsOwner } = await import("../src/server/auth");
  const { createPerson, setLpStage } = await import("../src/server/actions/people");
  const { logInteraction } = await import("../src/server/actions/interactions");
  const { createReminder } = await import("../src/server/actions/reminders");
  const { updateSettings } = await import("../src/server/actions/settings");
  const db = getDb();

  try {
    const existing = await db.select({ id: schema.people.id }).from(schema.people).where(eq(schema.people.userId, userId));
    if (existing.length && !process.argv.includes("--reset")) {
      console.log(`${userId} already has ${existing.length} people. Use --reset to replace them.`);
      return;
    }
    if (existing.length) {
      const ids = existing.map((p) => p.id);
      await db.delete(schema.memoryFacts).where(eq(schema.memoryFacts.userId, userId));
      await db.delete(schema.pendingActions).where(eq(schema.pendingActions.userId, userId));
      await db.delete(schema.interactions).where(inArray(schema.interactions.personId, ids));
      await db.delete(schema.reminders).where(eq(schema.reminders.userId, userId));
      await db.delete(schema.people).where(eq(schema.people.userId, userId));
      // Adding a person with a company creates the company, so those go too.
      await db.delete(schema.companies).where(eq(schema.companies.userId, userId));
      await db.delete(schema.tags).where(eq(schema.tags.userId, userId));
      console.log(`Removed ${ids.length} people for ${userId}.`);
    }

    await runAsOwner(userId, "script", async () => {
      await updateSettings({ timezone: TIME_ZONE, defaultCadences: {} });

      type Seed = Parameters<typeof createPerson>[0];
      // A schedule set today is not second-guessed from older history, so each record and its schedule are dated to when it was added.
      const add = async (p: Seed, addedDaysAgo = STARTED) => {
        const { id } = await createPerson(p);
        const added = at(addedDaysAgo, 9);
        await db.update(schema.people).set({ createdAt: added, updatedAt: added, cadenceSetAt: added }).where(eq(schema.people.id, id));
        return id;
      };

      // Prospective and committed LPs
      const priya = await add({ fullName: "Priya Patel", roles: ["prospective_lp"], company: "Halcyon Family Office", title: "Partner", email: "priya@halcyonfo.com", location: "New York", tags: ["family office", "climate"], howWeMet: "Intro from Leo at a Climate Week dinner" }, 50);
      const marcus = await add({ fullName: "Marcus Webb", roles: ["prospective_lp"], company: "Webb Capital", title: "Principal", location: "Boston", tags: ["fund of funds"] }, 82);
      const elena = await add({ fullName: "Elena Rossi", roles: ["prospective_lp", "mentor"], company: "Ex-Stripe", title: "Angel", location: "San Francisco", tags: ["operator"] });
      const hiro = await add({ fullName: "Hiro Tanaka", roles: ["committed_lp"], company: "Tanaka Ventures", title: "Founder", location: "Tokyo" });
      const grace = await add({ fullName: "Grace Okafor", roles: ["prospective_lp"], company: "Okafor Endowment", title: "CIO", location: "Chicago", tags: ["endowment"] }, 20);
      const ben = await add({ fullName: "Ben Lerner", roles: ["prospective_lp"], company: "Lerner Family Trust", location: "Miami" }, 140);

      // Founders and deal sources
      const raj = await add({ fullName: "Raj Mehta", roles: ["founder"], company: "Acme Robotics", title: "CEO", email: "raj@acmerobotics.ai", tags: ["robotics", "portfolio"] });
      const sarah = await add({ fullName: "Sarah Chen", roles: ["deal_source"], company: "Sequoia", title: "Scout", tags: ["ai"], dealSourceQuality: "high" });
      const maya = await add({ fullName: "Maya Singh", roles: ["founder"], company: "Loom Labs", title: "Co-founder", email: "maya@loomlabs.io", tags: ["ai", "pipeline"] }, 13);
      const omar = await add({ fullName: "Omar Haddad", roles: ["deal_source", "founder"], company: "Haddad Studio", tags: ["fintech"], dealSourceQuality: "medium" });
      const jules = await add({ fullName: "Jules Moreau", roles: ["founder"], company: "Tidepool Energy", title: "CEO", tags: ["climate", "pipeline"] }, 83);

      // Co-investors, friends and family
      const leo = await add({ fullName: "Leo Park", roles: ["co_investor"], company: "Northstar Ventures", title: "Partner", email: "leo@northstar.vc" });
      const ana = await add({ fullName: "Ana Lima", roles: ["co_investor"], company: "Seedwell", title: "GP" }, 96);
      const dana = await add({ fullName: "Dana Lee", roles: ["friend"], location: "Brooklyn", howWeMet: "College roommate" });
      const chris = await add({ fullName: "Chris Doyle", roles: ["friend", "mentor"], title: "Former boss" });
      const mom = await add({ fullName: "Linda Goodwin", preferredName: "Mom", roles: ["family"], cadenceDays: 14 });
      await add({ fullName: "Tom Becker", roles: ["prospective_lp"], company: "Becker Family Office", title: "Managing Partner", tags: ["family office"] }, 2);

      // Every role comes with a schedule; these two are kept without one, so theirs can be suggested from the log.
      await db.update(schema.people).set({ cadenceDays: null }).where(inArray(schema.people.id, [dana, chris]));

      // LP pipeline. The stage clock, and the record's last edit, start the day each stage was set.
      const stage = async (id: string, lpStage: LpStage, daysAgo: number, commitmentUsd?: number) => {
        await setLpStage(id, lpStage, commitmentUsd);
        const since = at(daysAgo, 17);
        await db.update(schema.people).set({ lpStageSince: since, updatedAt: since }).where(eq(schema.people.id, id));
      };
      await stage(priya, "first_meeting", 27);
      await stage(marcus, "data_room", 38);
      await stage(elena, "soft_commit", 45, 250_000);
      await stage(hiro, "committed", 95, 500_000);
      await stage(grace, "intro_made", 20);
      await stage(ben, "passed", 140);

      // Six months of conversations: days ago, type, summary. Over the last ten weeks they fall 1, 3, 4 and 6 days
      // back from today and every seven days before that, each with someone different, so any Monday-to-Sunday
      // week reaches four people whichever day this runs. Keep to that grid for anything more recent than day 70.
      type Talk = [daysAgo: number, type: InteractionType, summary: string, extra?: Partial<Parameters<typeof logInteraction>[0]>];
      const history: [string, Talk[]][] = [
        // The raise. Priya's promise is due in two days; Elena has sat at soft commit and Marcus in the data room;
        // Grace's stage still says intro made, though they have since had a first call.
        [priya, [
          [27, "meeting", "Coffee at Bluestone; keen on Fund I's climate thesis", {
            notes: "Wants to see the pipeline and our first two deals. Their investment committee meets next month.",
            followUps: [{ description: "Send Fund I deck and pipeline memo", dueAt: at(-2, 17) }],
          }],
          [34, "email", "Set up coffee; she asked for a one-pager first"],
          [48, "call", "Intro call; walked through the Fund I thesis"],
        ]],
        [marcus, [
          [6, "call", "Follow-up on fees and the key-person clause"],
          [25, "email", "Sent the fee comparison against peer emerging managers"],
          [38, "call", "Walked through the data room; questions on fees"],
          [59, "meeting", "First meeting at his office"],
          [80, "email", "Cold intro; he asked for the deck"],
        ]],
        [elena, [
          [4, "call", "Quick call; her lawyer is still reviewing the LPA"],
          [24, "email", "Sent the draft LPA and side letter"],
          [45, "meeting", "Lunch; soft-circled $250k"],
          [55, "call", "Diligence call on portfolio construction"],
          [73, "meeting", "Coffee; walked her through the first two deals"],
          [101, "call", "Advice on LP outreach and fund terms"],
          [150, "meeting", "Breakfast; told her about the fund"],
        ]],
        [hiro, [
          [53, "email", "Sent the quarterly portfolio update"],
          [95, "email", "Signed the LPA"],
          [137, "call", "Walked through the subscription docs"],
          [172, "meeting", "Dinner; he's in for $500k"],
        ]],
        [grace, [
          [11, "call", "First call; she asked how we source climate deals"],
          [20, "intro", "Intro via Chris"],
        ]],
        // Portfolio, pipeline and deal flow. Raj's promise is overdue; Maya's has no date and is ten days old.
        [raj, [
          [8, "meeting", "Board prep: Series A timing", { followUps: [{ description: "Intro Raj to 3 Series A leads", dueAt: at(3, 17) }] }],
          [36, "message", "Monthly check-in; pilot with a logistics customer"],
          [64, "message", "Monthly check-in; hiring a head of sales"],
          [92, "meeting", "Site visit to the Acme workshop"],
          [120, "message", "Monthly check-in; runway and burn"],
          [148, "message", "Monthly check-in; first enterprise pilot signed"],
        ]],
        [sarah, [
          [13, "intro", "Introduced Maya Singh (Loom Labs)", { introducedPersonId: maya }],
          [41, "call", "Sent over two climate deals"],
          [69, "call", "Caught up on what she's seeing in AI infrastructure"],
          [97, "meeting", "Coffee; she flagged Tidepool Energy"],
          [125, "call", "Traded notes on seed valuations"],
        ]],
        [maya, [
          [10, "meeting", "First pitch: Loom Labs seed round", {
            notes: "Raising $3M; strong technical team; Sarah's referral.",
            followUps: [{ description: "Send feedback on the deck" }],
          }],
        ]],
        [jules, [
          [18, "call", "Pilot update; results due any day"],
          [39, "meeting", "Diligence session on unit economics"],
          [60, "call", "Second call; grid storage pipeline"],
          [81, "call", "Intro call; grid storage"],
        ]],
        // Omar's schedule says every month; the log says every six weeks.
        [omar, [
          [32, "message", "Congrats on the launch"],
          [77, "call", "He's seeing more fintech infrastructure than consumer"],
          [121, "meeting", "Coffee; two founders he rates"],
          [168, "call", "Caught up; Haddad Studio's first spin-out"],
          [213, "meeting", "Drinks after a fintech meetup"],
        ]],
        [leo, [
          [1, "call", "Deal sync; he's leaning in on Tidepool"],
          [15, "meeting", "Dinner; compared notes on robotics deals"],
          [29, "call", "Deal sync; two climate seeds worth a look"],
          [43, "call", "Deal sync; passed on the drone round together"],
          [57, "message", "Swapped references on a founder"],
          [71, "call", "Deal sync; Northstar's reserves strategy"],
          [85, "meeting", "Coffee; agreed to share pipeline every other week"],
          [127, "call", "Caught up; first co-investment closed"],
          [162, "meeting", "Lunch; Northstar's new fund"],
        ]],
        [ana, [
          [3, "email", "Shared co-invest memo on Tidepool"],
          [17, "call", "Compared diligence notes on Loom Labs"],
          [31, "meeting", "Coffee; Seedwell's view on climate hardware"],
          [52, "call", "Talked allocation on a shared deal"],
          [66, "email", "Sent her our robotics market map"],
          [94, "meeting", "Met at a seed investor dinner"],
        ]],
        // Friends and family. Dana: every month until two months ago. Chris: steady. Mom: every two weeks was the plan.
        [dana, [
          [62, "call", "Caught up about her move"],
          [91, "meeting", "Dinner in Brooklyn"],
          [118, "call", "Long call; her new job"],
          [147, "meeting", "Brunch with the college crew"],
          [174, "call", "Caught up after her trip"],
        ]],
        [chris, [
          [22, "meeting", "Breakfast; advice on LP outreach"],
          [50, "call", "Talked through the first-close timeline"],
          [79, "meeting", "Breakfast; how to pitch endowments"],
          [106, "call", "Advice on hiring a part-time CFO"],
          [135, "meeting", "Lunch; he offered intros to two family offices"],
        ]],
        [mom, [
          [46, "call", "Caught up on the phone"],
          [67, "call", "Long call; her garden project"],
          [89, "meeting", "Dinner at home"],
          [112, "call", "Caught up on the phone"],
          [134, "call", "Called for her birthday"],
          [158, "call", "Caught up on the phone"],
        ]],
      ];
      for (const [personId, talks] of history) {
        for (const [daysAgo, type, summary, extra] of talks) await logInteraction({ personId, type, summary, occurredAt: at(daysAgo), ...extra });
      }

      // Each conversation was saved the day it happened: a pace is only measured once the log itself is weeks old.
      const started = at(STARTED, 9).toISOString();
      await db
        .update(schema.interactions)
        .set({ createdAt: sql`greatest(${schema.interactions.occurredAt}, ${started}::timestamptz)` })
        .where(eq(schema.interactions.userId, userId));

      // A dated reminder is a plan: it keeps Marcus's stalled stage quiet until then.
      await createReminder({ personId: marcus, dueAt: at(-6, 9), reason: "Ask where his investment committee landed" });
      await createReminder({ personId: jules, dueAt: at(-3, 9), reason: "Check in after Tidepool's pilot results" });

      const fact = (personId: string | null, text: string) =>
        db.insert(schema.memoryFacts).values({ userId, personId, fact: text, sourceKind: "import", validFrom: at(10) });
      await fact(priya, "Prefers email over calls; assistant is Jamie");
      await fact(raj, "Hates phone calls; text only");
      await fact(elena, "Wants quarterly updates, not monthly");
      await fact(null, "Raising Fund I: $25M target, first close planned for next quarter");
    });

    const [{ n }] = await db
      .select({ n: sql<number>`count(*)` })
      .from(schema.people)
      .where(and(eq(schema.people.userId, userId)));
    console.log(`Seeded ${n} people for ${userId}.`);
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
