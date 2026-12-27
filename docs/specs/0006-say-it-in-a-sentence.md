# Spec 0006: Say it in a sentence

Logging is the price of everything else the app does, and today it is a form.
This spec lets the owner write what happened in ordinary words. The app reads
the sentence by rule (no model), shows its reading back in plain lines beside
the owner's own words, and saves on one confirm, with Undo. The same reader
lets the texting assistant save and answer when no model is configured or
reachable, which is how every dev, demo and fresh install runs.

| Id | What the owner gets | Shows from |
|----|--------------------|-----------|
| BOX | One field, "What happened?", on This week and on each person's page; a preview; Save; Undo | level 1 |
| READ | The reader: who, when, what kind of contact, what was promised and by when, who introduced whom, reminders, tick-offs | n/a (no surface of its own) |
| PLAIN | The assistant saves and answers by rule when no model answers | any level, with a phone connected |
| DEAL | The same sentence records the company, its deal, who sent it and when to check back (section 6) | any level; the hint from level 3 |
| ZONE | The owner's timezone taken from their browser until they choose one | level 1 |

Two rules hold everywhere. **Nothing is invented:** every name, date and word
in a reading comes from the sentence, the owner's own people, or a date phrase
in the sentence. **When unsure, ask or say so:** an unclear reading is never
saved by itself.

## 1. The reader (pure, `src/domain/language/`)

`parseCapture(text, { today, people, open, subjectId? }): CapturePlan`. `today`
is YYYY-MM-DD in the owner's zone; `people` are the owner's unarchived people;
`open` their open follow-ups and reminders; `subjectId` is the person whose
page the box is on. Types are in `types.ts` (the contract; see the file).
Text over 2,000 characters is not read. English only.

**Clauses.** Split on `. ; ! ?` and newlines; split on `, ` / ` and ` /
` then ` / ` also ` only when what follows opens a clause of its own (a promise
cue, "remind me", a name or pronoun followed by a verb, an imperative contact
or action verb). Never split inside quotes or parentheses. "Dana and Marcus"
stays together.

**Clause kinds**, first match wins:

1. *Intro.* "{A} introduced | intro'd | connected me to | with {B} [at | from
   {Co}]", "{A} put me in touch with {B}", "intro from {A} to {B}", "met {B}
   through | via {A}": an interaction of type `intro` on A with `introducedWho`
   B. "I introduced {A} to {B}" is an `intro` on A with the clause as summary
   and no link (the link means "A introduced the owner to B").
2. *Waiting on.* A person or pronoun subject followed by will | 'll | is going
   to | promised to | said (s)he'd | said they'd: a reminder, flavor
   `waiting_on`, reason "Waiting on {name}: {what}", due the clause's date
   (`suggestDueDate`) or today + 7 (`assumedDate`).
3. *Reminder.* "remind me to | about", "reminder:", "follow up with {P}
   {future date}", "check back with {P} in N weeks": flavor `reminder`; no
   date means today + 7 with `assumedDate`.
4. *Promise.* First person with a future cue (I'll, I will, I need to, I owe,
   I promised, need to, todo, to do:), or a clause that opens with an action
   verb in its base form (send, email, call, text, intro, introduce, share,
   follow up, ping, schedule, book, forward, invite, draft, write, connect,
   circle back, check in). The description is the clause without the leading
   cue and without the date phrase, first letter capitalised, pronouns as
   written. Due date: `suggestDueDate(clause, today)` from spec 0005, else
   null. It attaches as a follow-up to the interaction with that person in
   this capture; with none, it is a reminder (flavor `promise`, no date means
   today + 7 with `assumedDate`).
5. *Tick-off.* A clause with a done verb (sent, emailed, shared, forwarded,
   did, done, finished, made, booked, scheduled, signed, paid, intro'd,
   introduced) whose content words cover at least 60% of exactly one open
   item's content words for that person, sharing at least two: `complete` that
   item, and also read the clause as an interaction. A tie proposes nothing.
6. *Fact.* Only with an explicit cue: "remember (that)", "note that", "note:",
   "fyi": the rest of the clause, verbatim, about the person it names.
7. *Interaction* (any other clause that names a person or sits on a person's
   page).

**Kind of contact** from the first type word: call (call, called, phone,
phoned, rang, spoke, talked, zoom, video call, facetime, google meet, hopped
on); meeting (coffee, lunch, dinner, breakfast, brunch, drinks, met, meeting,
sat down, walk, saw, ran into, bumped into, caught up, hung out, visited,
pitch, 1:1, in person); email (email, emailed, replied, wrote, sent,
forwarded); message (text, texted, messaged, dm, whatsapp, slack, signal,
linkedin, pinged, voice note); event (conference, summit, demo day, party,
wedding, panel, happy hour, meetup, offsite, gala). None found: `meeting` with
warning `assumed_type`.

**When it happened** (`when.ts`, `whenHappened(clause, today)`), never after
today: today, tonight, this morning | afternoon | evening: today. yesterday,
last night: -1. day before yesterday: -2. A weekday name (full, or mon tue
tues wed thu thur thurs fri sat sun after on | last | this): the most recent
one on or before today; "last {weekday}": strictly before today. "N days |
weeks | months ago" (digits, a, an, one to twelve, "a couple (of)" = 2, "a
few" = 3): -N, -7N, N calendar months back (clamped to the month's end). "last
week": -7; "last month": one calendar month back; both marked approximate.
{month} {day}, {day} (of) {month}, m/d (US order): the most recent such date on
or before today. An undated clause takes the date of the nearest dated
interaction clause before it, else today. A clause whose words name a day that
has not come ("lunch with Dana next Tuesday", "coffee tomorrow") is a plan,
not a conversation: it becomes a reminder (flavor `reminder`) with warning
`plan_not_past`.

**Summary.** The interaction clause without its date phrase, first letter
capitalised, at most 300 characters cut at a word; when cut, the whole
sentence goes to notes. Two or more people in one interaction clause give one
interaction each, same summary, type and day.

**People** (`names.ts`). Known people match on full name (100), first name +
last initial (90), preferred name (85), first name (80), last name (75), a
small nickname table (70), and one edit away on a word of five letters or more
(60, "typo"); + 15 when "at | from {Co}" matches their company, - 20 when it
names another. One candidate, or a leader by 15 or more, is `known`. A typo
match is never taken silently: `maybe`, offering that person or a new one.
Otherwise `ambiguous`, candidates ordered by most recent contact, nothing
preselected. Names that are everyday words (will, may, mark, grace, june, …;
the list in `lexicon.ts`) count only when capitalised mid-sentence or directly
after with | to | from | called | met | emailed | texted | call | email | text.
An unknown name is 1 to 3 capitalised words in a person slot (after with, to,
from, a contact verb, or as an intro's A or B), never a weekday, month, type
word or the company after "at | from": status `new`, with the company when
given. In all-lowercase text only the intro slot and "with {x}" can yield a new
person, as `maybe`. Pronouns refer to the person the page is about, else the
first person named; with two people named and a pronoun that matters, the ref
is `ambiguous`. No gender is guessed.

**Plan.** `{ people: PersonRef[], items: PlanItem[], leftover: string[],
warnings, confident }`. `leftover` holds clauses nothing was read from.
`confident` means: at least one item; every ref `known`, or `new` with two or
more words in the name; no warnings; no `assumedDate`; no leftover.

`resolvePlan(plan, choices)` applies the owner's answers (a person id or "new"
per ref key, and an edited name for a new person) and returns a
`ConfirmedPlan`, or the keys still missing. `describePlan(plan, today)`
returns the lines every surface shows, in this wording:

| Item | Line |
|------|------|
| interaction | "{Full name}: {summary}. {Type}, {Wed Sep 23} (you said '{phrase}')"; without a date phrase "… {Type}, today" |
| follow-up | "You promised: {description}, due {Fri Sep 25}" or "… , no date" |
| reminder | promise: "You promised {name}: {reason}, due {date}"; reminder: "Reminder about {name}: {reason}, {date}"; waiting on: "Waiting on {name}: {what}. I'll remind you {date}" |
| tick-off | "Tick off: {open item's text}" |
| fact | "Remember about {name}: {fact}" |
| intro | "{A} introduced you to {B}" |
| new person | "New person: {name}[, {company}], in touch every month" |
| ambiguous | "Which {mention}?" with the candidates |
| maybe | "Did you mean {Full name}?" with that person and "Someone new" |
| leftover | "Didn't read: '{clause}'" |
| assumed | "(no date given: I'll use {date})", "(I read this as a meeting)" appended to the line |
| two or more talked to, and a pronoun | "Who do you mean by '{them}'?" with both; the promise joins the conversation with the one picked |
| more about a conversation | its line gains ". Notes: {words}" |
| plan, not past | "That hasn't happened yet, so it's a reminder" appended |

**Questions** (`questions.ts`, `readQuestion(text, people)`). A sentence that
ends in "?" or opens with who | what | when | which | how long | did I | have I
is a question and is never saved. Two are answered by rule: *this week* ("who
needs me", "who's due", "what's due", "who should I reach out to | talk to |
call", "who's going cold", "who am I losing touch with", "who do I owe", "what
did I promise") and *about a person* (any other question naming exactly one
known person). Anything else is `unknown`.

## 2. Saving (`src/agent/capture-plan.ts`)

A confirmed plan is saved through the assistant's own tools, so validation,
owner scoping, the audit trail and undo are the ones that already exist.
`compilePlan(confirmed, today)` returns tool calls in this order:
`create_person` per new person (then `update_person { cadence_days: 30 }` for
one with no role, as the level-1 form does); `update_person { company }` for
someone on file with no company; `log_interaction` per interaction
(with its follow-ups, and `introduced_person_id` only for type `intro`);
`add_follow_up` for a promise with no interaction; `set_reminder` for
reminders and waiting-on; `complete_follow_up` for tick-offs; `remember` for
facts. A new person is referred to as `$p2` until their `create_person`
returns an id. `executePlan(confirmed, { userId, source, turnId?, now, tz })` runs
them through `executeToolCall`; a `web` source first inserts an `agent_turns`
row (provider `web`, model `capture`). It stops at the first call that fails
and returns `{ turnId, done, total, failed }`. What the owner confirmed is what is
saved: the text is never read again at save time.

`undoTurn(userId, turnId)` is extracted from `undoLastTurn`. The texted `undo`
and `why` ignore turns whose provider is `web`; the web's Undo link reverses
exactly its own turn. `ToolContext.sourceMessageId` becomes nullable and gains
`sourceKind` (`message` | `web`), which `remember` records.

## 3. The box (web)

`CaptureBox` sits under the header of This week ("What happened?") and of a
person's page ("What happened with {name}?", no name needed). One text field;
Enter reads it. Server actions in `src/server/actions/capture.ts`:

- `previewCapture(text, subjectId?, answers?)`: owner-scoped; loads `captureIndex()`
  (`src/server/queries/capture.ts`); a question returns `{ kind: "answer",
  lines }` (the same text the assistant would give, ids removed); otherwise
  `{ kind: "plan", plan, lines }`.
- `commitCapture(confirmed)`: validates shape and sizes (ids are uuids, dates
  real, at most 20 items, summary 300, description 500, reason 300, fact 500),
  compiles and executes. Returns `{ turnId, saved, total, failed }`.
- `undoCapture(turnId)`.

The preview lists the lines, each beside the words it came from, with Save and
Cancel. A choice appears only where one is needed (which Priya; a typo; the
name of a new person, editable). Save waits until every choice is made. An
empty reading says "I couldn't read that. Try: Lunch with Maya today", and the
forms stay where they are. After saving: "Saved. Undo"; a partial save says
"Saved {n} of {m}" with the line that failed, and Undo. Save is disabled while
pending.

The ramp: one field, from level 1; no type, date, role or stage control ever
appears in the preview. The hint under the field grows with the level (level
1: "Coffee with Priya yesterday"; level 2 adds "send her the memo by Friday";
level 5 adds "she introduced me to Sam at Halcyon"). Data always shows: a
promise or intro read below its level is saved and appears read-only where
agent-saved data already does.

## 4. The assistant without a model (`src/agent/plain.ts`)

In `runTurn`, when the model could not be reached, no tool ran and the turn did
not time out (a model that answered with nothing usable keeps today's reply), `answerWithoutModel(text, toolCtx)` runs before the apology.
It returns null (keeping today's reply) for a message with an attachment or
over 1,500 characters. A question: *this week* runs `whats_due`, *about a
person* runs `get_person`, and the reply is that text with bracketed ids
removed; an unknown question replies "I can't reach my model right now, and
that's not a question I can answer by rule. Try 'who needs me?' or ask about
one person by name. Nothing was saved." Otherwise it parses; a `confident`
plan is saved and the reply is "Saved: " + the plan's lines joined with "; " +
". Text undo if I got it wrong." A plan that is not confident saves nothing
and says why, by its first blocker: an ambiguous name lists the candidates
("I know two Priyas: Priya Shah (Halcyon) and Priya Nair. Text it again with
the last name."); a `maybe` or one-word new person asks for the full name;
anything else: "I couldn't read that reliably without my model, so nothing
was saved. Try: 'call with Dana today, send her the memo Friday'." It keeps no
state between messages. `undo` and `why` work on what it saved. `agent_turns`
records model `rules`; the model's error stays on the row.

## 5. Timezone (ZONE)

`user_settings.timezone_chosen` (boolean, default false; backfilled true where
the timezone is not `UTC`). `updateSettings` sets it. `adoptTimezone(tz)`
stores a valid IANA zone only while it is false. A client component in the
layout calls it once per browser session with
`Intl.DateTimeFormat().resolvedOptions().timeZone` when the owner has not
chosen. Until then "yesterday", "today" and every calendar day in specs 0004
and 0005 were counted in UTC for an owner who never opened Settings (level 6).

The Timezone box in Settings follows the zone on file: when the browser's
zone is taken while Settings is open, the box shows it, unless the owner has
already typed over it. Saving Settings is still what marks the zone as
chosen. An empty timezone is refused with "Enter a timezone, like
America/New_York".

## 6. Companies and deals

Pass 3 of spec 0007. The same field, reader and Undo also take the company, its
deal and who sent it. The rules of 0007 sections 1 and 2 decide what a deal may
do; this section only says which words mean which of them.

**The examples this pass is built to.** Today is Saturday, December 26, 2026.
Paul Osei is known. Halcyon, Petrel Freight (at Met), Quillbase, Corvid Security
and Marlow Health (seed, raising $5,000,000) are startups with open deals.

| # | The owner writes | What is saved |
|---|------------------|---------------|
| 1 | "Met Jane Kim, CEO of Acme, seed fintech, intro from Paul; check back in March" | New person Jane Kim, CEO, founder. New company Acme: startup, seed, fintech. Paul Osei introduced Jane and sent Acme. Meeting with Jane today. Acme at Tracking, check back Mon Mar 1 |
| 2 | "Call with Ravi Menon, founder of Tidewell, raising $3M seed. Send him the memo Friday" | New person Ravi Menon, founder. New company Tidewell: startup, seed, raising $3,000,000. Call today, with the promise "Send him the memo", due Fri Jan 1. Tidewell at Met |
| 3 | "Passed on Halcyon because the market is too small" | Halcyon at Passed; reason "the market is too small" |
| 4 | "Moving Petrel Freight to diligence" | Petrel Freight from Met to Diligence |
| 5 | "Too early for Quillbase, check back in 3 months" | Quillbase at Tracking, check back Fri Mar 26 |
| 6 | "We invested in Corvid Security" | Corvid Security at Invested, now a portfolio company |
| 7 | "Marlow Health is raising a $12M Series A" | Marlow Health: Series A (was Seed), raising $12,000,000 (was $5,000,000) |
| 8 | "Lunch with Maya Lind from Benchmark" | New person Maya Lind. New company Benchmark, kind Other, no deal. Lunch today |
| 9 | "Might pass on Halcyon", "Sequoia passed on Halcyon" | Nothing: shown under "Didn't read" |

**Which company** (`companies.ts`). The owner's companies match on name without
case or spacing. One edit away on a word of five letters or more is `maybe`,
never taken silently. A company whose name is an everyday word (Ramp, Front)
counts only when capitalised or in a company slot. An unknown company is 1 to 3
capitalised words in a slot: after "at | from | of" beside a person or a title,
the object of a stage phrase ("passed on {Co}"), or the subject of "is raising".
In all-lowercase text only known companies are read. An archived company is
named, never written to: "{Co} is archived. Restore it first."

**A company where a person is expected** ("Call with Halcyon") means the one
unarchived person there. With several, the preview asks which. With none, the
clause goes to leftover with "Who at {Co}?".

**What the words say about it.**

- *Title.* "{P}, {title} of | at {Co}" and "{Co}'s {title}" give a new person
  that title. "founder", "co-founder" and "cofounder" add the founder role; so
  does CEO or CTO when the sentence has a deal cue. "investor at" adds the
  investor role. No other role is guessed.
- *Round.* pre-seed, seed, series A, series B; series C and later, and growth,
  are `growth`. Never from "seed investor", "seed fund" or the like.
- *Raising.* "raising $3M | 3m | 750k", "$3M seed". A valuation ("at $20M post")
  is not what they are raising; it stays in the summary.
- *Sector.* A word from a short list in `lexicon.ts` (fintech, climate,
  healthcare, …) or a sector the owner already uses, in the owner's spelling
  when they have one. It fills an empty sector and never replaces one.
- *Kind.* 0007's `kindForRoles`, or `startup` when there is a deal cue.

A **deal cue** is a round, raising, a stage phrase, "too early" or "check back".
Only a deal cue, or an intro under 0007's own rule, starts a deal: lunch with
someone at a bank does not.

A round or amount that differs from the one on file replaces it, and the preview
shows both. A known person's employer is never changed: when the sentence puts
them somewhere else, the line says "{P} is at {Co} on file; I left that alone."
One with no company is linked.

**Moving the deal.** First person, or the company as subject, stated as done or
being done:

| Stage | Phrases |
|-------|---------|
| `met` | a meeting or call in the same sentence that starts the deal |
| `diligence` | "moving {Co} to diligence", "started diligence on {Co}", "in diligence with" |
| `partner_meeting` | "taking {Co} to partner meeting \| the partners \| IC" |
| `term_sheet` | "sent {Co} a term sheet", "term sheet out to {Co}" |
| `won` | "we \| I invested in {Co}", "{Co} signed our term sheet" |
| `passed` | "passed on {Co}", "passing on {Co}", "we're passing on"; the reason follows "because", "since", ":", a comma or a dash |
| `lost` | "lost {Co} to {X}", "{Co} went with {X}"; the reason is those words |
| `tracking` | "too early for {Co}", "tracking {Co}", "parking {Co}", or a check-back as below |

Nothing is read when the phrase is negated, a question, conditional or unsure
(might, may, thinking about, if, probably), still to come ("will pass Friday" is
a promise), about someone else ("Sequoia passed on"), or "pass {Co} on to". An
existing deal at New is not moved by a logged meeting: the next step offers that
(0007 section 2). A stage the deal already has is not saved again.
Several companies in one phrase ("passed on {Co} and {Co}") move together, and
"move {Co} to {stage}" reads like "moving". A phrase that names no company ("too
early") means the one being talked about, never the introducer's own, and never
one already invested in.

**Check back.** "Check back", "circle back" or "look again" with a day 30 or more
days out puts a deal at Tracking with that `revisit_on`, when the deal is new in
this sentence or at New, Met or Tracking. Sooner than that, or for a deal in
diligence or beyond, it is a reminder on the person, so an active deal is never
parked by a stray phrase. "Too early", "tracking" and "parking" always track.
For a check-back only, a month alone means its first day ("in March" is March 1,
the next one to come); a promise keeps 0005's reading. No day at all means 0007's
90 days, marked `assumedDate`.

**Who sent it.** "intro from {A}", "via {A}" and "{A} sent me {Co}" credit A. With
a person at the company in the sentence it is an intro, which sets the source as
logging one does today, and "Met {B} … intro from {A}" also logs the meeting with
B. With no person there, only the source is set. A source already on file is
never replaced ("Paul Osei already sent you {Co}; I left that alone"), and
someone at the company itself is never its source.

**The plan.** `CapturePlan` and `ConfirmedPlan` gain `companies: CompanyRef[]`
(`c1`, `c2`, …, the same statuses as people), and `PlanItem` gains `company`
(fields to write, each with the value it replaces) and `deal` (stage, `from`,
`revisitOn`, `passReason`, source). The two rules at the top of this spec hold for
them. `confident` also needs every company `known` or `new`, and nothing left
alone.

| Item | Line |
|------|------|
| someone at a company | "Who at {Co}?" with everyone there |
| near match | "Did you mean {Co}?" with that company and "No, {name} is new"; the answer reads the sentence again |
| left alone | "{P} is at {Co} on file; I left that alone." |
| new company | "New company: {Co}. {Kind}[, {round}][, {sector}][, raising {amount}]" |
| changed company | "{Co}: {Series A} (was {Seed})" |
| deal, started | "{Co}: in your deal flow at {Stage}" |
| deal, moved | "{Co}: {Stage}, was {Stage}"; Tracking adds ", check back {Mon Mar 1}"; Passed and Lost add ". Reason: {words}" |
| source | "{A} sent you {Co}" |

**Saving.** Two assistant tools, `save_company` and `set_deal_stage`, wrap the
actions in `src/server/actions/companies.ts`, live in `src/agent/company-tools.ts`,
and are also offered to the model: this is 0007's "moving a deal by text".
`compilePlan` puts `save_company` first, then people, then conversations (an intro
credits its sender), then `set_deal_stage`, then the rest. `set_deal_stage` carries
the stage the preview showed and refuses if the deal has moved since.

Undo removes a company this turn created only while nobody else is linked to it
and nothing on it has changed. On one that existed it puts back each field, the
stage and the stage's clock, only where they still hold what was saved.

**Surfaces.** No new control. The field's hint at level 3 is "Met Jane Kim, CEO of
Acme, raising a seed". Below level 3 a deal in a sentence is still saved and shows
read-only, as 0003 has it.

## 7. Acceptance

- SS-1 "Coffee with Dana yesterday, send her the memo by Friday" (one Dana)
  previews one meeting dated yesterday and one promise due Friday; Save writes
  one interaction with one follow-up; Undo removes both.
- SS-2 Two people share the first name: the preview asks which, nothing is
  preselected, Save waits; over text nothing is saved and both are named.
- SS-3 An unknown two-word name becomes a new person in touch every month,
  created before the interaction that names them; one tap of Undo removes the
  person and the interaction.
- SS-4 "{A} introduced me to {B} at {Co}" links the intro; B's next step is
  the existing "follow up on the intro" step.
- SS-5 "sent {P} the memo" with one matching open promise ticks it off and
  logs the email; with two equally matching, it ticks nothing.
- SS-6 "Dana said she'll send the link Monday" is a waiting-on reminder for
  Monday, never a promise of the owner's. "Will send the deck" names no
  person, even when someone called Will exists.
- SS-7 A day that has not come is a reminder, flagged, never a conversation.
- SS-8 Nothing invented: over the test corpus, every summary, description,
  reason and fact is made of the sentence's own words (case and the date
  phrase aside), every person is the owner's or named in the sentence, every
  date comes from a phrase in it or is today or today + 7.
- SS-9 With no model, a confident sentence texted in is saved and the reply
  lists what was saved with its dates; `undo` reverses it; an unclear one
  saves nothing and says why. With a working model the rules path never runs.
- SS-10 A texted `undo` never reverses a web capture, and the web's Undo
  reverses only its own.
- SS-11 An owner can never preview, save or undo against another owner's
  people, open items or turns.
- SS-12 An owner who has not chosen a timezone gets the browser's on their
  first page; one who has keeps theirs. "Yesterday" typed at 9 pm in New York
  is yesterday in New York.
- SS-13 Level 1 gains exactly one field and no other control.
- SS-14 Each example in section 6 previews and saves exactly what its row says,
  in the browser; one Undo puts everything back, the stage clock included.
- SS-15 Over the test corpus, a hedge, negation, question, plan or someone else's
  decision never moves a deal, and a sentence with no deal cue and no intro never
  starts one.
- SS-16 "Check back" 29 days out is a reminder and 30 days out is Tracking; for a
  deal in diligence or beyond it is always a reminder.
- SS-17 A source, a sector or a person's employer already on file is never
  replaced; a replaced round or amount shows its old value before saving.
- SS-18 A deal that moved between preview and Save is not moved again, and the
  owner is told.
- SS-19 Another owner's company is never matched, shown, written or undone.
- SS-20 With no model, a texted example 3 moves the deal, says so, and `undo`
  reverses it.

## 8. Not in this pass

Questions beyond the two above and People search by sentence; birthdays and
other dates read from notes; a model re-reading what the rules could not;
profile changes read from a sentence ("Marcus joined Northwind"); languages
other than English and day/month order; portfolio asks from a sentence (spec
0008); a field on the company or Deals page; LP stages; renaming a company; the
founder having been told of a pass.
