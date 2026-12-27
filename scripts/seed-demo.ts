/**
 * Seed a venture investor's book for local exploration (spec 0007): about six
 * months into the app, with a deal at every stage, two portfolio companies and
 * what they have asked for (spec 0008), the
 * people who send deals, a raise in motion, and enough logged for the app to
 * have learned from it (spec 0005). Every person and company here is invented.
 *
 *   npm run seed:demo                       # seeds DEV_USER_ID (default "dev-user") if it has nothing yet
 *   npm run seed:demo -- --reset            # deletes that user's data first
 *   npm run seed:demo -- --reset --level 6  # also sets the owner's level on the guided ramp (default 1)
 *
 * Dates are relative to today so deal clocks and relationship health look
 * right whenever you run it. Refuses to touch non-local databases unless
 * --force is given.
 */
import { config } from "dotenv";
import { eq, sql } from "drizzle-orm";
import type { AskKind, CandidateState, DealStage, InteractionType, LpStage } from "../src/domain/enums";
import { MAX_LEVEL } from "../src/domain/progression";
import { addDays, localDate, zonedTimeToUtc } from "../src/lib/time";

config({ path: ".env.local" });
config();

const TIME_ZONE = "America/New_York";
/** The owner has been logging for this many days; anything older was logged that first day, backdated. */
const STARTED = 186;
const today = localDate(new Date(), TIME_ZONE);
/** `hour` o'clock on the owner's calendar day `days` ago (negative: ahead). The app counts days on that calendar. */
const at = (days: number, hour = 12) => zonedTimeToUtc(addDays(today, -days), hour, 0, TIME_ZONE);

/** `--level 3` or `--level=3`: where the owner is on the guided ramp (spec 0003). Level 1 when not given. */
function levelFlag(argv: string[]): number {
  const i = argv.findIndex((a) => a === "--level" || a.startsWith("--level="));
  if (i < 0) return 1;
  const level = Number(argv[i].includes("=") ? argv[i].split("=")[1] : argv[i + 1]);
  if (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL) {
    console.error(`--level takes a whole number from 1 to ${MAX_LEVEL}.`);
    process.exit(2);
  }
  return level;
}

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  const local = /@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
  if (!local && !process.argv.includes("--force")) {
    console.error("Refusing to seed demo data into a non-local database. Pass --force if you really mean it.");
    process.exit(2);
  }
  const level = levelFlag(process.argv);
  const userId = process.env.DEV_USER_ID ?? "dev-user";
  process.env.DEV_USER_ID = userId;

  const { getDb, closeDb } = await import("../src/db/client");
  const schema = await import("../src/db/schema");
  const { runAsOwner } = await import("../src/server/auth");
  const { addCandidate, closeAsk, createAsk } = await import("../src/server/actions/asks");
  const { createCompany, setDealStage } = await import("../src/server/actions/companies");
  const { createPerson, setLpStage } = await import("../src/server/actions/people");
  const { logInteraction } = await import("../src/server/actions/interactions");
  const { createReminder } = await import("../src/server/actions/reminders");
  const { updateSettings } = await import("../src/server/actions/settings");
  const db = getDb();
  const count = async (table: typeof schema.people | typeof schema.companies) =>
    Number((await db.select({ n: sql<number>`count(*)` }).from(table).where(eq(table.userId, userId)))[0].n);

  try {
    const existing = { people: await count(schema.people), companies: await count(schema.companies) };
    if (existing.people + existing.companies > 0) {
      if (!process.argv.includes("--reset")) {
        console.log(`${userId} already has ${existing.people} people and ${existing.companies} companies. Use --reset to replace them.`);
        return;
      }
      await db.delete(schema.memoryFacts).where(eq(schema.memoryFacts.userId, userId));
      await db.delete(schema.pendingActions).where(eq(schema.pendingActions.userId, userId));
      await db.delete(schema.interactions).where(eq(schema.interactions.userId, userId));
      await db.delete(schema.reminders).where(eq(schema.reminders.userId, userId));
      await db.delete(schema.people).where(eq(schema.people.userId, userId));
      await db.delete(schema.companies).where(eq(schema.companies.userId, userId));
      await db.delete(schema.tags).where(eq(schema.tags.userId, userId));
      console.log(`Removed ${existing.people} people and ${existing.companies} companies for ${userId}.`);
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
      // A company the owner is looking at goes in through the company form, with its round, sector and what it is raising.
      type Startup = Omit<Parameters<typeof createCompany>[0], "kind">;
      const startup = async (c: Startup) => (await createCompany({ ...c, kind: "startup" })).id;

      // Who sends deals and who invests alongside. A firm typed on a person takes its kind from their role;
      // an angel group is an investor, which only the company form can say for someone who is a deal source.
      await createCompany({ name: "Riverbend Angels", kind: "investor", location: "Boston" });
      const paul = await add({ fullName: "Paul Reyes", roles: ["deal_source"], company: "Riverbend Angels", title: "Angel investor", email: "paul@riverbend.example", location: "Boston", tags: ["angel", "climate"], dealSourceQuality: "high", howWeMet: "Co-invested in a seed round years ago" });
      const leo = await add({ fullName: "Leo Park", roles: ["co_investor", "deal_source"], company: "Tern Hill Ventures", title: "Partner", email: "leo@ternhill.example", location: "New York", tags: ["pre-seed"], dealSourceQuality: "high" });
      // Ingrid's schedule says every month; the log says every six weeks.
      const ingrid = await add({ fullName: "Ingrid Solberg", roles: ["co_investor"], company: "Kelpline Capital", title: "General Partner", location: "San Francisco", tags: ["climate"], cadenceDays: 30 });
      // Camille runs an accelerator and sends a company now and then. The latest, Wrenfield Bio, went to another fund.
      const camille = await add({ fullName: "Camille Laurent", roles: ["deal_source"], company: "Northgate Accelerator", title: "Program Director", email: "camille@northgate.example", location: "Boston", tags: ["accelerator"], dealSourceQuality: "medium", cadenceDays: 90, howWeMet: "Judged a demo day together" }, 150);

      // Deal flow: one company at every stage, each with the founder the owner is talking to.
      const petrel = await startup({ name: "Petrel Freight", round: "seed", sector: "Logistics", raisingUsd: 4_000_000, domain: "petrelfreight.example", sourcePersonId: paul });
      await add({ fullName: "Mateo Rivera", roles: ["founder"], company: "Petrel Freight", title: "CEO" }, 2);
      const quillbase = await startup({ name: "Quillbase", round: "pre_seed", sector: "Developer tools", raisingUsd: 1_500_000, domain: "quillbase.example" });
      const hana = await add({ fullName: "Hana Kim", roles: ["founder"], company: "Quillbase", title: "CEO", email: "hana@quillbase.example" }, 5);
      const marlow = await startup({ name: "Marlow Health", round: "seed", sector: "Healthcare", raisingUsd: 5_000_000, domain: "marlowhealth.example" });
      const amara = await add({ fullName: "Amara Okoye", roles: ["founder"], company: "Marlow Health", title: "CEO", location: "Chicago" }, 3);
      const sundial = await startup({ name: "Sundial Payroll", round: "seed", sector: "Fintech", raisingUsd: 3_000_000, domain: "sundialpayroll.example" });
      const jonas = await add({ fullName: "Jonas Weber", roles: ["founder"], company: "Sundial Payroll", title: "CEO", email: "jonas@sundialpayroll.example" }, 9);
      const corvid = await startup({ name: "Corvid Security", round: "series_a", sector: "Security", raisingUsd: 12_000_000, domain: "corvidsecurity.example" });
      const leila = await add({ fullName: "Leila Haddad", roles: ["founder"], company: "Corvid Security", title: "CEO", location: "Austin" }, 16);
      const saltmarsh = await startup({ name: "Saltmarsh Energy", round: "seed", sector: "Climate", raisingUsd: 6_000_000, domain: "saltmarsh.example", location: "Boston" });
      const jules = await add({ fullName: "Jules Moreau", roles: ["founder"], company: "Saltmarsh Energy", title: "CEO", email: "jules@saltmarsh.example", tags: ["climate"] }, 55);
      const wen = await add({ fullName: "Wen Zhao", roles: ["founder"], company: "Saltmarsh Energy", title: "CTO" }, 18);
      const fennel = await startup({ name: "Fennel Robotics", round: "series_a", sector: "Robotics", raisingUsd: 15_000_000, domain: "fennelrobotics.example", location: "Pittsburgh" });
      const ravi = await add({ fullName: "Ravi Menon", roles: ["founder"], company: "Fennel Robotics", title: "CEO", email: "ravi@fennelrobotics.example", tags: ["robotics"] }, 65);
      const halcyon = await startup({ name: "Halcyon", round: "seed", sector: "AI", raisingUsd: 8_000_000, domain: "halcyon.example", location: "New York" });
      const priya = await add({ fullName: "Priya Shah", roles: ["founder"], company: "Halcyon", title: "CEO", email: "priya@halcyon.example", location: "New York", tags: ["ai"], howWeMet: "An AI infrastructure meetup" }, 67);
      const mossgrid = await startup({ name: "Mossgrid", round: "pre_seed", sector: "Climate", raisingUsd: 2_000_000, domain: "mossgrid.example" });
      const sofia = await add({ fullName: "Sofia Lindqvist", roles: ["founder"], company: "Mossgrid", title: "CEO", tags: ["climate"] }, 68);
      const tallybook = await startup({ name: "Tallybook", round: "seed", sector: "Fintech", raisingUsd: 4_000_000, domain: "tallybook.example" });
      const marcus = await add({ fullName: "Marcus Bell", roles: ["founder"], company: "Tallybook", title: "CEO" }, 37);
      const wrenfield = await startup({ name: "Wrenfield Bio", round: "seed", sector: "Biotech", raisingUsd: 7_000_000, domain: "wrenfieldbio.example", location: "Boston", sourcePersonId: camille });
      const tomas = await add({ fullName: "Tomas Herrera", roles: ["founder"], company: "Wrenfield Bio", title: "CEO", email: "tomas@wrenfieldbio.example", location: "Boston", cadenceDays: 90 }, 96);

      // Portfolio: Larkspur closed five days ago; Okapi is a year in and raising its Series A.
      const larkspur = await startup({ name: "Larkspur Labs", round: "seed", sector: "AI", raisingUsd: 6_000_000, domain: "larkspurlabs.example", location: "New York" });
      const noor = await add({ fullName: "Noor Rahman", roles: ["founder"], company: "Larkspur Labs", title: "CEO", email: "noor@larkspurlabs.example", tags: ["ai", "portfolio"] }, 66);
      const okapi = await startup({ name: "Okapi Systems", round: "series_a", sector: "Robotics", domain: "okapisystems.example", location: "Detroit" });
      const raj = await add({ fullName: "Raj Mehta", roles: ["founder"], company: "Okapi Systems", title: "CEO", email: "raj@okapisystems.example", tags: ["robotics", "portfolio"] });

      // The raise: prospective LPs at different stages, and one who has committed.
      const elena = await add({ fullName: "Elena Rossi", roles: ["prospective_lp"], company: "Calloway Family Office", title: "Managing Director", email: "elena@callowayfo.example", location: "New York", tags: ["family office"] });
      const grace = await add({ fullName: "Grace Okafor", roles: ["prospective_lp"], company: "Whitcombe Endowment", title: "CIO", location: "Chicago", tags: ["endowment"], howWeMet: "Warm intro from Hiro Tanaka" }, 25);
      const daniel = await add({ fullName: "Daniel Abreu", roles: ["prospective_lp"], company: "Ferncliff Partners", title: "Principal", location: "Boston", tags: ["fund of funds"] }, 60);
      const hiro = await add({ fullName: "Hiro Tanaka", roles: ["committed_lp"], company: "Tanaka Family Holdings", title: "Founder", location: "Tokyo", tags: ["family office"] });

      // Talent, a customer for the portfolio, and a recruiter. A service provider comes with no schedule,
      // so Nina's can be suggested from the log.
      const dana = await add({ fullName: "Dana Whitfield", roles: ["operator"], title: "Sales leader", location: "New York", tags: ["sales", "talent"], howWeMet: "Ran sales at a company we backed" });
      const kenji = await add({ fullName: "Kenji Watanabe", roles: ["corporate"], company: "Hollin Industrial", title: "Head of Automation Partnerships", email: "kenji@hollin.example", tags: ["robotics", "customer"] });
      const nina = await add({ fullName: "Nina Brandt", roles: ["service_provider"], company: "Alder & Finch Search", title: "Partner", tags: ["recruiter"] });

      // Six months of conversations: days ago, type, summary. Over the last ten weeks one falls on every day but each
      // seventh back from today, each with someone not seen in the six days either side, so any Monday-to-Sunday week
      // reaches six people whichever day this runs. Keep to that grid for anything more recent than day 70.
      type Talk = [daysAgo: number, type: InteractionType, summary: string, extra?: Partial<Parameters<typeof logInteraction>[0]>];
      const history: [string, Talk[]][] = [
        // Deal flow. Paul sent Petrel Freight two days ago and nothing is logged with Mateo yet. Hana's call is
        // logged but Quillbase still says New. Jonas's promise has no date and is nine days old.
        [hana, [[2, "call", "First call; a database for agent memory"]]],
        [amara, [[3, "meeting", "First meeting; scheduling for outpatient clinics"]]],
        [jonas, [
          [9, "meeting", "First pitch; payroll for hourly teams", {
            notes: "Raising $3M. Strong early retention; the wedge against the incumbents is still thin.",
            followUps: [{ description: "Send feedback on the deck" }],
          }],
        ]],
        [leila, [[16, "meeting", "First meeting; identity for machine accounts"]]],
        // Saltmarsh came from Paul. Its diligence has been quiet since Wen's call, which counts for the company.
        [jules, [
          [18, "meeting", "Diligence kickoff; they opened the data room"],
          [33, "meeting", "Second meeting; pilot results with a utility"],
          [47, "call", "First call after Paul's intro; software for grid storage"],
        ]],
        [wen, [[8, "call", "Technical diligence; walked through the forecasting model"]]],
        [ravi, [
          [6, "meeting", "Presented to the partnership"],
          [34, "meeting", "Site visit; saw the picking arm on a customer line"],
          [48, "meeting", "Second meeting; unit economics per deployment"],
          [65, "call", "First call; picking robots for warehouses"],
        ]],
        [priya, [
          [4, "call", "Walked her through the term sheet"],
          [19, "meeting", "Presented to the partnership"],
          [30, "call", "Customer references; two design partners"],
          [39, "meeting", "Second meeting; product demo and roadmap"],
          [54, "call", "First call; inference costs and where they start"],
          [67, "event", "Met at an AI infrastructure meetup"],
        ]],
        // Tracking: too early two months ago, with a day to check back next week.
        [sofia, [
          [58, "call", "Second call; too early for us, agreed to check back after the pilot"],
          [68, "call", "First call; microgrid controls for campuses"],
        ]],
        // Passed last week, and Marcus has not been told.
        [marcus, [
          [13, "meeting", "Second meeting; pricing and churn"],
          [26, "call", "First call; bookkeeping for contractors"],
          [37, "email", "Cold email with the deck"],
        ]],
        // Lost twelve days ago to a faster fund. The last conversation is older than the ten-week grid below.
        [tomas, [
          [72, "call", "Diligence call; another fund is moving fast"],
          [84, "meeting", "Second meeting; lab automation for small biotechs"],
          [92, "call", "First call after Camille's intro"],
        ]],
        // Portfolio. Larkspur came from Leo and closed five days ago. Raj's promise is three days overdue.
        [noor, [
          [15, "call", "Final terms; signing next week"],
          [29, "call", "Walked her through the term sheet"],
          [43, "meeting", "Diligence session; customer pipeline"],
          [51, "meeting", "Second meeting; met her co-founder"],
          [61, "call", "First call after Leo's intro; evaluation tools for AI teams"],
        ]],
        [raj, [
          [17, "meeting", "Board prep; Series A timing and the sales hire", { followUps: [{ description: "Send three VP Sales candidates", dueAt: at(3, 17) }] }],
          [27, "message", "Sent him a scorecard for the VP Sales search"],
          [45, "message", "Monthly check-in; pilot with Hollin Industrial"],
          [59, "message", "He closed the second warehouse pilot"],
          [73, "message", "Monthly check-in; hiring a head of sales"],
          [101, "meeting", "Site visit to the Okapi workshop"],
          [129, "message", "Monthly check-in; runway and burn"],
          [157, "message", "Monthly check-in; first enterprise pilot signed"],
        ]],
        // Sources. Paul has not heard how Saltmarsh is going, Leo has not been thanked for Larkspur,
        // and Camille has not been told how Wrenfield ended.
        [paul, [
          [40, "call", "Compared notes on two seed rounds he is in"],
          [55, "intro", "Introduced Jules Moreau at Saltmarsh Energy", { introducedPersonId: jules }],
          [83, "call", "What he is seeing in climate and logistics"],
          [111, "meeting", "Coffee; walked through his angel portfolio"],
          [139, "call", "Caught up; two founders he rates"],
          [167, "meeting", "Lunch; agreed to trade deals early"],
        ]],
        [leo, [
          [10, "call", "Deal sync; allocation on Larkspur Labs"],
          [24, "call", "Deal sync; passed on a drone round together"],
          [38, "call", "Deal sync; two AI seeds worth a look"],
          [52, "call", "Deal sync; his read on Larkspur's team"],
          [66, "intro", "Introduced Noor Rahman at Larkspur Labs", { introducedPersonId: noor }],
          [85, "meeting", "Coffee; agreed to share pipeline every other week"],
          [127, "call", "Caught up; first co-investment closed"],
          [162, "meeting", "Lunch; Tern Hill's new fund"],
        ]],
        [camille, [
          [75, "call", "Caught up; who stands out in the spring cohort"],
          [96, "intro", "Introduced Tomas Herrera at Wrenfield Bio", { introducedPersonId: tomas }],
          [143, "meeting", "Judged Northgate's demo day"],
        ]],
        [ingrid, [
          [32, "call", "Compared notes on Saltmarsh Energy's round"],
          [77, "call", "Her view on climate hardware at seed"],
          [121, "meeting", "Coffee; two founders she rates"],
          [168, "call", "Caught up; Kelpline's first close"],
          [213, "meeting", "Met at a seed investor dinner"],
        ]],
        // The raise. Elena has sat at soft commit for weeks. Grace's stage still says intro made, though they have
        // since had a first call. Daniel's promise is due in two days. Hiro is due a portfolio update.
        [elena, [
          [1, "call", "Quick call; her counsel is still reviewing the LPA"],
          [12, "email", "Sent the side letter she asked for"],
          [23, "email", "Sent the draft LPA"],
          [36, "call", "Answered questions on reserves and recycling"],
          [46, "meeting", "Lunch; soft-circled $5M"],
          [57, "call", "Diligence call on portfolio construction"],
          [74, "meeting", "Coffee; walked her through the last fund's returns"],
          [101, "call", "Intro call on the new fund"],
          [150, "meeting", "Breakfast; told her we would be raising"],
        ]],
        [grace, [
          [11, "call", "First call; she asked how we source deals"],
          [25, "email", "Hiro introduced us by email; she replied the same day"],
        ]],
        [daniel, [
          [5, "meeting", "First meeting at his office", {
            notes: "Ferncliff backs four new managers a year. He wants references from founders we passed on, too.",
            followUps: [{ description: "Send the track record and two founder references", dueAt: at(-2, 17) }],
          }],
          [31, "email", "Sent the fund overview"],
          [41, "email", "He asked for our last LP letter"],
          [50, "call", "Intro call; how Ferncliff picks managers"],
          [60, "email", "Cold intro; he asked for the deck"],
        ]],
        [hiro, [
          [53, "email", "Sent the quarterly portfolio update"],
          [95, "email", "Signed the LPA"],
          [137, "call", "Walked through the subscription docs"],
          [172, "meeting", "Dinner; he is in for $10M"],
        ]],
        // The wider network. Dana: every month until two months ago. Nina: steady, every six weeks.
        [dana, [
          [62, "call", "Caught up; she is weighing two VP Sales offers"],
          [91, "meeting", "Coffee; what good enterprise sales looks like at Series A"],
          [118, "call", "She took a reference call for a portfolio sales hire"],
          [147, "meeting", "Lunch; her playbook for a first sales team"],
          [174, "call", "Caught up after she left her last company"],
        ]],
        [kenji, [
          [20, "call", "What Hollin is piloting in warehouse automation"],
          [44, "email", "Sent him Okapi's case study"],
          [69, "meeting", "Met at an industrial automation summit"],
          [110, "call", "Intro call; how Hollin buys from startups"],
          [150, "email", "He asked which robotics companies to watch"],
        ]],
        [nina, [
          [22, "meeting", "Breakfast; the VP Sales market right now"],
          [64, "call", "Shortlist for a portfolio CFO search"],
          [103, "call", "Her read on engineering leaders who are looking"],
          [145, "meeting", "Coffee; how she runs a founder-led search"],
          [184, "call", "Intro call; searches she has run for seed companies"],
        ]],
      ];
      // Logging an intro to a founder credits whoever made it with the deal, so the history goes in before the stages.
      for (const [personId, talks] of history) {
        for (const [daysAgo, type, summary, extra] of talks) await logInteraction({ personId, type, summary, occurredAt: at(daysAgo), ...extra });
      }

      // Each conversation was saved the day it happened: a pace is only measured once the log itself is weeks old.
      const started = at(STARTED, 9).toISOString();
      await db
        .update(schema.interactions)
        .set({ createdAt: sql`greatest(${schema.interactions.occurredAt}, ${started}::timestamptz)` })
        .where(eq(schema.interactions.userId, userId));

      // The pipeline. A stage's clock, and the company's last edit, start the day the stage was set.
      // `before` is the way there: each earlier stage, and how many days ago it was set.
      const deal = async (id: string, stage: DealStage, daysAgo: number, opts: Parameters<typeof setDealStage>[2] = {}, before: [DealStage, number][] = []) => {
        await setDealStage(id, stage, opts);
        const since = at(daysAgo, 17);
        await db.update(schema.companies).set({ dealStageSince: since, updatedAt: since }).where(eq(schema.companies.id, id));
        await db.delete(schema.dealMoves).where(eq(schema.dealMoves.companyId, id));
        await db.insert(schema.dealMoves).values([...before, [stage, daysAgo] as const].map(([to, days]) => ({ userId, companyId: id, stage: to, at: at(days, 17) })));
      };
      await deal(petrel, "new", 2);
      await deal(quillbase, "new", 5);
      await deal(marlow, "met", 3);
      await deal(sundial, "met", 9);
      await deal(corvid, "met", 16);
      await deal(saltmarsh, "diligence", 18, {}, [["new", 55], ["met", 47]]);
      await deal(fennel, "partner_meeting", 6, {}, [["new", 65], ["met", 48], ["diligence", 34]]);
      await deal(halcyon, "term_sheet", 4, {}, [["new", 67], ["met", 54], ["diligence", 39], ["partner_meeting", 19]]);
      await deal(mossgrid, "tracking", 58, { revisitOn: addDays(today, 7) });
      await deal(tallybook, "passed", 7, { passReason: "A crowded market, and no clear wedge yet" });
      await deal(wrenfield, "lost", 12, { passReason: "They took a term sheet elsewhere" });
      await deal(larkspur, "won", 5, {}, [["new", 66], ["met", 61], ["diligence", 51], ["term_sheet", 29]]);
      await deal(okapi, "won", 400);

      // What the portfolio has asked for. Okapi is hiring and raising: nobody has asked Dana yet, and nobody is found for
      // the round. A pilot customer came through Kenji, and a reference through Dana the quarter before.
      type On = [personId: string, state: CandidateState, daysAgo: number, introducedDaysAgo?: number];
      const ask = async (companyId: string, kind: AskKind, title: string, daysAgo: number, on: On[], { detail, doneDaysAgo }: { detail?: string; doneDaysAgo?: number } = {}) => {
        const { id } = await createAsk({ companyId, kind, title, detail });
        for (const [personId, state, since, introduced] of on) {
          const { id: candidateId } = await addCandidate(id, personId);
          await db.update(schema.askCandidates).set({ state, stateSince: at(since, 15), introducedAt: introduced == null ? null : at(introduced, 15) }).where(eq(schema.askCandidates.id, candidateId));
        }
        if (doneDaysAgo != null) await closeAsk(id, "done");
        await db.update(schema.asks).set({ openedAt: at(daysAgo, 15), ...(doneDaysAgo == null ? {} : { closedAt: at(doneDaysAgo, 15) }) }).where(eq(schema.asks.id, id));
      };
      await ask(okapi, "hire", "VP Sales", 17, [[dana, "idea", 3], [nina, "asked", 2]], { detail: "Has built a first enterprise team, and sold to warehouses or factories." });
      await ask(okapi, "investor", "A lead for the Series A", 4, []);
      await ask(okapi, "customer", "A large manufacturer for the second pilot", 73, [[kenji, "helped", 45, 69]], { doneDaysAgo: 45 });
      await ask(okapi, "advice", "A reference call on a head of sales", 125, [[dana, "helped", 118, 120]], { doneDaysAgo: 118 });
      await ask(larkspur, "customer", "Two design partners running AI in production", 5, []);

      // LP pipeline. The stage clock, and the record's last edit, start the day each stage was set.
      const stage = async (id: string, lpStage: LpStage, daysAgo: number, commitmentUsd?: number) => {
        await setLpStage(id, lpStage, commitmentUsd);
        const since = at(daysAgo, 17);
        await db.update(schema.people).set({ lpStageSince: since, updatedAt: since }).where(eq(schema.people.id, id));
      };
      await stage(elena, "soft_commit", 46, 5_000_000);
      await stage(grace, "intro_made", 25);
      await stage(daniel, "first_meeting", 5);
      await stage(hiro, "committed", 95, 10_000_000);

      // A reminder for today leads This week; one a few days out waits on the reminders list.
      await createReminder({ personId: kenji, dueAt: at(0, 9), reason: "Ask whether Okapi's pilot got budget" });
      await createReminder({ personId: noor, dueAt: at(-6, 9), reason: "Send the agenda for Larkspur's first board meeting" });

      const fact = (personId: string | null, text: string) =>
        db.insert(schema.memoryFacts).values({ userId, personId, fact: text, sourceKind: "import", validFrom: at(10) });
      await fact(priya, "Prefers a text to an email; her co-founder handles the financials");
      await fact(raj, "Would rather get a short text than a call");
      await fact(elena, "Her investment committee meets on the first Tuesday of the month");
      await fact(null, "Raising the next fund; first close planned for next quarter");

      // The ramp unlocks one level at a time, so a demo's level is written directly: its "what's new" note counts
      // as read, and "show everything" is off so the level is what shows.
      await db.update(schema.userSettings).set({ level, levelSeen: level, showAllFeatures: false }).where(eq(schema.userSettings.userId, userId));
    });

    console.log(`Seeded ${await count(schema.people)} people and ${await count(schema.companies)} companies for ${userId}, at level ${level}.`);
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
