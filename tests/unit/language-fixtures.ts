import { parseCapture } from "@/domain/language/capture";
import { describePlan } from "@/domain/language/describe";
import type { CaptureInput, KnownCompany, KnownPerson, OpenItem } from "@/domain/language/types";

/** The owner's network the reader's tests read against (spec 0006). Today is Saturday, December 26, 2026. */

export const TODAY = "2026-12-26";

const person = (id: string, fullName: string, company: string | null = null, companyId: string | null = null): KnownPerson => ({ id, fullName, preferredName: null, company, companyId, lastInteractionAt: null });
const company = (id: string, name: string, over: Partial<KnownCompany> = {}): KnownCompany => ({ id, name, kind: "startup", round: null, sector: null, raisingUsd: null, dealStage: "met", revisitOn: null, source: null, archived: false, ...over });

export const PEOPLE: KnownPerson[] = [
  person("paul", "Paul Osei"),
  person("dana", "Dana Ruiz", "Halcyon", "hal"),
  { ...person("priya1", "Priya Shah", "Halcyon", "hal"), lastInteractionAt: new Date("2026-12-01") },
  person("priya2", "Priya Nair"),
  person("will", "Will Chen"),
  person("marcus", "Marcus Webb", "Northwind", "nw"),
  person("sam", "Sam Ito", "CalFund", "cal"),
];
export const COMPANIES: KnownCompany[] = [
  company("hal", "Halcyon", { sector: "AI" }),
  company("pet", "Petrel Freight"),
  company("qb", "Quillbase", { dealStage: "new" }),
  company("cor", "Corvid Security", { dealStage: "term_sheet" }),
  company("mar", "Marlow Health", { round: "seed", raisingUsd: 5_000_000, source: { id: "dana", name: "Dana Ruiz" } }),
  company("nw", "Northwind", { kind: "portfolio", dealStage: "won" }),
  company("cal", "CalFund", { kind: "lp", dealStage: null }),
  company("ramp", "Ramp", { dealStage: "diligence" }),
  company("old", "Oldstone", { archived: true }),
];
export const MEMO: OpenItem = { table: "follow_up", id: "f1", personId: "dana", text: "Send her the memo", dueOn: null };

export const read = (text: string, over: Partial<CaptureInput> = {}) => parseCapture(text, { today: TODAY, people: PEOPLE, companies: COMPANIES, open: [], ...over });
/** What the owner is shown, as text. */
export const lines = (text: string, over: Partial<CaptureInput> = {}) => describePlan(read(text, over), TODAY, text).map((l) => l.text);
export const deals = (text: string, over: Partial<CaptureInput> = {}) => read(text, over).items.filter((i) => i.kind === "deal");

/** Sentences an owner might write, plain and awkward. */
export const CORPUS = [
  "Met Jane Kim, CEO of Acme, seed fintech, intro from Paul; check back in March",
  "Call with Ravi Menon, founder of Tidewell, raising $3M seed. Send him the memo Friday",
  "Passed on Halcyon because the market is too small",
  "Moving Petrel Freight to diligence",
  "Too early for Quillbase, check back in 3 months",
  "We invested in Corvid Security",
  "Marlow Health is raising a $12M Series A",
  "Lunch with Maya Lind from Benchmark",
  "Met Dana at Nobu last night. She loved the deck. Talked about hiring.",
  "Lunch with Dana and Marcus on Tuesday, I'll send them the deck",
  "Intro'd Marcus to Dana today",
  "Jane Kim from Acme will send the data room Monday",
  "Had dinner with Dana three weeks ago; owe her an intro to Marcus",
  "I'll pass on Halcyon Friday",
  "Met Quillbas today",
  "Call with Halcyon today",
  "Met Jane Kim, founder of Acme (seed, fintech). Great energy. Remind me to call her Tuesday.",
  "Passed on Halcyon. Told Dana today.",
  "Passed on Petrel Freight: team is thin, market is slow",
  "Caught up with Dana at Petrel Freight yesterday",
  "Just got off a call with Dana Ruiz. They're raising a $5M series B.",
  "Moving Petrel Freight to diligence, and send Dana the model by Tuesday",
  "Dana emailed me about Petrel Freight",
  "Emailed Dana re: Q1 numbers",
  "Paul Osei sent me Marlow Health",
  "Paul sent me Quillbase yesterday",
  "Met Tom Reed, partner at Benchmark, they do seed fintech",
  "call with jane kim yesterday",
  "met dana today",
  "Met with Sarah Lopez and Tom Reed from Benchmark yesterday",
  "Text from Dana today: raising next month",
  "Pitch from Ravi Menon, co-founder and CEO of Tidewell. They're raising $750k pre-seed. Too early, look again in June.",
  "Lunch with Paul Osei; he sent me Acme, a fintech startup raising $2.5M",
  "Dana said she'll send the link Monday",
  "Lunch with Dana next Tuesday",
  "Sent Dana the memo",
  "Log the call with Dana",
];

/** Nothing here says the owner has moved a deal. */
export const NOT_MOVES = [
  "Might pass on Halcyon",
  "We may pass on Halcyon",
  "Probably passing on Halcyon",
  "Thinking about passing on Halcyon",
  "If the numbers slip we pass on Halcyon",
  "Didn't pass on Halcyon",
  "We haven't invested in Halcyon",
  "Not moving Halcyon to diligence",
  "Sequoia passed on Halcyon",
  "Sequoia invested in Halcyon",
  "Dana passed on Halcyon",
  "Did we pass on Halcyon?",
  "Is Halcyon in diligence?",
  "Will pass on Halcyon Friday",
  "I'll pass on Halcyon Friday",
  "Pass Halcyon on to Marcus",
  "Should we invest in Halcyon?",
  "Want to move Halcyon to diligence",
];
