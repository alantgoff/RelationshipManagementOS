# Spec 0007: Built for the VC job

The owner is an investor at Headline. From here on the product has one
purpose: to make that job go better. The job is three loops run over one
network of people:

- **Source.** Find companies early, never drop a founder, decide quickly,
  pass well, and close the loop with whoever sent the deal.
- **Support.** Make portfolio companies better off: the hire, the customer,
  the next round's investors.
- **Raise.** Keep Headline's LPs and prospective LPs warm and moving.

Everything already built stays in service of those loops: schedules and
health, the next-step model (0004), what the log has taught (0005), the
texting assistant (0002), the guided ramp (0003). What is missing is the
thing a VC's work is organised around: **companies**. Today a company is a
word on a person's record. This spec makes it a record of its own, with a deal
that moves, and re-words the product for the job.

It ships in passes. This document specifies pass 1 and names the rest.

| Pass | What the owner gets |
|------|--------------------|
| **1. Companies and deal flow** (this spec) | Companies as records; a deal pipeline with a clock and a "check back on" date; who sent each deal; next steps that come from the deal; a Deals page with notes for the Monday meeting; the whole product worded for a VC |
| 2. Portfolio support (spec 0008) | Portfolio companies with their open asks (a hire, a customer, investors for the next round), who in the network can help, and a record of help given |
| 3. Say it in a sentence (spec 0006, extended) | "Met Jane, CEO of Acme, seed fintech, intro from Paul; check back in March" files the person, the company, the deal, the source and the date |
| 4. Network intelligence | Deal sources ranked by what their intros became; "who do I know at / who can introduce me to"; investor coverage for a portfolio company's next round; LinkedIn import |

## 1. Companies

A `companies` row belongs to one owner: `name` (unique per owner, compared
without case), `domain`, `kind`, `sector`, `round`, `location`, `notes`, the
deal fields in section 2, `archived_at`.

| kind | meaning |
|------|---------|
| `startup` | a company the owner is looking at, or might |
| `portfolio` | a company Headline has invested in |
| `investor` | another fund or angel group |
| `lp` | an institution or family office that invests, or might, in Headline's funds |
| `other` | anywhere else people work |

`round` is one of `pre_seed`, `seed`, `series_a`, `series_b`, `growth`, or
null.

`people.company_id` links a person to a company. `people.company` (text)
stays and always equals the linked company's name, so search, the forms and
the assistant keep working. **Writing a company name anywhere links it:**
`createPerson`, `updatePerson`, import and merge call
`linkCompany(db, userId, name, hintKind)` (`src/server/company-helpers.ts`),
which finds the owner's company of that name or creates it, and write the
company's own spelling back to the person. A new company's kind is taken from
the person (`kindForRoles`): a founder gives `startup`; else an LP role `lp`;
else a co-investor `investor`; otherwise `other`. An existing company's kind
is never changed by linking, **except from Other**: a company typed before
anyone there had a role (the person form asks for a company from level 1,
roles arrive at level 3) is still `other`, and takes the kind a person's roles
imply the next time someone there is created, edited, merged or imported. An
LP stage set from a person's page adds an LP role, and reaches the company
the same way (`kindFromRoles`). In a CSV import a company's kind comes from
every row the import puts there, and from the people those rows merge into,
not from whichever row came first. Clearing the name unlinks. Archiving a
company unlinks nothing and hides it from lists. Undoing an assistant's edit
of a person restores the name and the link together.

**A changed name: rename or move.** A company's deal, who sent it and its
people hang off the company record, so a new name typed on one person must
never quietly make a second company. When the Company on a person's edit form
changes and they already have one (`src/lib/company-name.ts`):

- a name that matches none of the owner's companies makes the form ask
  "Did {Old} change its name, or did {who} move?", with no default, and the
  save waits for the answer;
- a name that matches another of the owner's companies is a move, said in one
  line ("Moves {who} to {name}.");
- a change of case or spacing only is a rename, said in one line.

A rename renames the company record for everyone there and keeps its deal,
source and history. It is refused when another of the owner's companies holds
the name: "You already have a company called {name}." The server renames only
when the save carries `companyChange: "rename"`; without it a changed name is
a move, so nothing renames by accident. The Company box offers the owner's
companies that are not archived. This holds at every level.

Migration: one company per owner and distinct company name already on people
(kind inferred the same way, from any person there), and each person linked.

## 2. The deal

A company of kind `startup` can carry a deal: `deal_stage`,
`deal_stage_since` (set whenever the stage changes, as the LP clock is),
`revisit_on` (a date) and `revisit_set_at` (when that day was last picked),
`source_person_id` (who sent it), `raising_usd`,
`pass_reason`, `pass_told_at` (the founder already knows of the pass; section 3).

| stage | label | meaning |
|-------|-------|---------|
| `new` | New | heard of, not yet spoken to |
| `met` | Met | first conversation had |
| `diligence` | Diligence | doing the work |
| `partner_meeting` | Partner meeting | in front of the partnership |
| `term_sheet` | Term sheet | offer out |
| `won` | Invested | done; the company becomes `portfolio` |
| `passed` | Passed | we said no |
| `lost` | Lost | they went elsewhere |
| `tracking` | Tracking | too early: check back on `revisit_on` |

`setDealStage(companyId, stage, { revisitOn?, passReason? })` and
`advanceDealStage(companyId, from, to)` (stale-safe, like `advanceLpStage`).
Moving to `won` sets kind `portfolio` and notes what the company was
(`kind_before_won`). Moving a `won` deal to another stage within 7 days is a
mistaken tap put right: the company goes back to `startup`, unless it was
portfolio already. Later than that it is a new round in a company the fund
holds, which stays `portfolio` whatever becomes of the round. Moving to `tracking` without a date
sets `revisit_on` 90 days out; leaving `tracking` clears it. `pass_reason` is
kept only on `passed` and `lost`. Setting a stage on a company that is not a
startup makes it one. Logging a first meeting or call with someone at a `new`
company does not move the stage by itself; the next step offers it
(section 3). `clearDeal(companyId)` removes the deal and keeps the company.

**Who sent it.** `source_person_id` is set on the company form or the deal
card. Logging an intro (`type: intro` with an introduced person) to someone at
a startup with no source makes the introducer its source, and gives the
company a deal at `new` if it has none. That deal's clock starts when the intro
was made, not when it was logged, so a call held since then counts. Deleting
the intro on the web later leaves the source and the deal (both can be changed
on the company page); the assistant's undo of an intro it just logged takes
them back.

Whoever sent a deal is never someone at the company itself: a founder who
wrote in is a deal that came in directly, and the box stays empty. The company
form and the deal card refuse such a person in words ("{Name} works at {Co}.
Leave "who sent it" empty for a deal that came to you directly."), an intro
between two people at the same company sources nothing and starts no deal, and
a source who later joins the company is no longer read as its source by the
steps, the Deals page or the notes (the stored link is left alone, and saving
the company form with it unchanged is not refused).

## 3. Next steps from the deal (`src/domain/deal-steps.ts`)

The decision model stays about people: a deal's step belongs to the company's
**lead contact** (its first founder by date added, else its first person). A
company with nobody attached shows on the Deals page with "Add who you're
talking to" and nowhere else. `ContactSnapshot` gains `deal` (for the lead
contact) and `sourced` (deals this person sent). Days are calendar days in the
owner's timezone. "At stage" is days since `deal_stage_since`; "since" is days
since the last conversation with anyone at the company, or "at stage" when
none is logged. Like the LP playbook, deal steps appear once the deal-flow
tools are unlocked (`features.dealFlow`); the data counts at any level.

Three measures, all in calendar days: **at stage** is days since
`deal_stage_since`; **quiet** is days since the later of `deal_stage_since` and
the last conversation with anyone at the company; a conversation is **since
the deal** when its day is no more than 3 days before the day the stage
started (conversations are often logged just before the deal is). `{Co}` is
the company, `{Source}` who sent it, `{Founder}` the lead contact.

A **conversation** is anything logged except a note: a note the owner jots on
a founder never answers a deal's step, and one jotted on a source is not
telling them how it went (a person's own last contact and health still count
notes). The stage is often recorded days after the conversation it is about,
so the rules read the log where the log knows better than the stage clock: a
**recent** meeting or call is one no more than 14 days before the stage was
set, or any time after it. It is measured from the stage, never from today, so
a call does not stop counting as the days pass.

| When | Step (title) | Why | Urgency, score |
|------|--------------|-----|----------------|
| `new`, a recent meeting or call | "Move {Co} to Met" (one tap, `dealStageTo: met`) | "You spoke {ago}, but the deal still says New." | soon, 64 |
| `new`, only email or messages since the deal | "Book a first call with {Co}" | "You reached out {ago}; no call yet." | later, 30; soon, 62 once quiet 7 days; now, 68 once quiet 14 (5 and 10 days when someone sent it) |
| `new`, nothing since the deal, sent by someone | "Take {Source}'s intro to {Co}" | "{Source} sent you {Co} {ago}." | now, 84 |
| `new`, nothing since the deal, no source | "Reach out to {Co}" | "New in your deal flow {ago}; nothing logged yet." (with older contact on file: "…; you were last in touch {ago}.") | soon, 58; now, 66 at stage 7 days |
| `met`, under 7 days since they last spoke | "Send {Co} a follow-up and decide the next step" | "You spoke {ago}." | later, 30 |
| `met`, 7 to 13 days since | "Decide on {Co}: a next meeting, or a clear pass" (the card links to the deal) | "It's been {n} days since you last spoke." | soon, 68 |
| `met`, 14 days or more since | same title | "{n} days since you last spoke: founders remember a slow no." | now, 76 |
| `diligence`, quiet 7 days or more | "Move {Co}'s diligence forward" | "In diligence for {n} days; last conversation {ago}." | soon, 70; now, 77 at stage 21 days |
| `partner_meeting`, quiet 3 days or more | "Give {Co} an answer after the partner meeting" | "At partner meeting for {n} days." | now, 82 |
| `term_sheet`, quiet 2 days or more | "Close {Co}: where is the term sheet?" | "Term sheet out for {n} days." | now, 88 |
| `tracking`, `revisit_on` 1 to 7 days away | "Check back with {Co}" | "You planned to check back on {date}." | soon, 62 |
| `tracking`, `revisit_on` today or past | same title | "You planned to check back on {date}." today; "… on {date}; that was {n} days ago." after | now, 72 |
| `tracking`, a conversation with anyone there since 7 days before `revisit_on`, on a day after the one it was picked | "Decide on {Co}: back in the pipeline, a new day, or a pass" (the card links to the deal) | "You checked back {ago}." | soon, 62 |
| `passed`, at stage 14 days or fewer, no conversation on or after the day of the pass, not marked told | "Tell {Founder} it's a pass, and why" (the card offers "Already told them") | "You passed on {Co} {ago}; nothing logged with them since." | soon, 63 |
| `won`, `lost`, and every case not listed | none (pass 2 gives portfolio its own steps) | | |

`{n} days` in a why is the at-stage count; `{ago}` uses the shared wording
(`ago()`); `{date}` is "Mar 3".

**Met goes by the conversation.** "Since they last spoke" is days since the
latest recent meeting or call with anyone at the company, so a move tapped
today for a call held 8 days ago reads "8 days since you last spoke", and a
second meeting buys another week. With no recent meeting or call logged (the
founder was met long before, or nothing is logged), the stage clock stands in
and the reasons read "At Met since {ago}." and "{n} days at Met". The stage
clock itself is never backdated: the Monday notes and the source loop read the
day of the move.

**A pass the founder already knows.** The pass is often recorded after the
call that gave it. A conversation before the day of the pass is not counted as
telling them (the meeting that led to the pass would silence the step exactly
when it is owed); instead the step offers one tap, "Already told them", which
sets `companies.pass_told_at` (`markPassTold`). It is cleared whenever the
stage changes, so it belongs to that pass.

**A check-back settles.** Once a conversation is logged inside the window (from
7 days before `revisit_on`), the urgent "Check back" becomes the decision it
leads to, at soon, and the company leaves "Waiting on me" until the owner picks
a new day or moves the deal on its card. Only a conversation on a later day
than the one the date was picked (`revisit_set_at`, else the stage clock)
counts: the call that led to the new date is not the next check-back, however
soon that date is. A day picked less than a week ahead is reminded of the day
before, not at once.

A deal step is specific the way a promise is:
it takes the place of a generic reach-out for that person and is at least as
urgent as it was, and the rhythm rules (0005) stand aside while it leads. When
a deal proposes nothing, the person's ordinary rules apply, so a founder you
are tracking is still kept warm by their schedule. The owner's own plan wins
as in 0005: an open reminder or promise for that person dated today or later
silences the `met`, `diligence` and `tracking` steps.

**Closing the loop with the source.** For the person who sent a deal, when
its stage reached `met` or beyond (or `passed`, `lost`, `tracking`) in the last
30 days and no conversation is logged with them since:

| Stage reached | Step for the source | Why | Urgency, score |
|---------------|--------------------|-----|----------------|
| `won` | "Thank {Source}: {Co} became an investment" | "You invested in {Co}, which {Source} sent you." | now, 80 |
| `met` to `term_sheet` | "Tell {Source} how it's going with {Co}" | "{Co}, which they sent you, moved to {Stage} {ago}." | soon, 62 |
| `passed`, `lost` | "Tell {Source} you passed on {Co}, and what you're looking for" (`lost`: "Tell {Source} how {Co} ended") | "{Co}, which they sent you, ended {ago}." | soon, 62 |
| `tracking` | "Tell {Source} it's too early for {Co}, and when you'll look again" | "You parked {Co}, which they sent you, {ago}." | soon, 62 |

"Logged with them since" ignores intros they made (as `close_intro_loop`
does) and notes. With several deals sent, the one that matters most leads: an
investment first, then the most recent move.

These rank and stand in for a generic reach-out exactly as today's
`close_intro_loop` does. New kinds: `deal` and `source_loop`; This week's
membership rule (now, or 60 and over) is unchanged.

**Never folded.** A `deal` or `source_loop` step that is urgent now and scores
80 or more is a must-do in This week's fold (0005 section 3), like a promise:
a term sheet out, an answer owed after the partner meeting, an intro not yet
taken, the thank-you for an investment. An earlier deal's nudge (a decision
owed at Met, a new company not yet reached, a check-back) is sized with the
week like any reach-out, so a busy pipeline still folds; when such a row is
folded, the brief's closing line says how many of the rows that can wait are
deals waiting on the owner, since the Deals page lists them.

**One act, one step.** A deal's step is its company's wording of the first
contact with its lead, and at `new` of the intro to answer, so those do not
show beside it: "first contact" is dropped whenever a deal step is proposed,
and at `new` a pending "Follow up on {Source}'s intro" is dropped too. At `new`
the deal step takes the higher score and urgency of what it replaces (a fresh
intro outranks the table's 84; an unsourced new company ranks as a first
contact, 60); later in a deal the table's own values stand. An LP's intro at
`identified` keeps its own step, because that step moves their stage.

**Waiting on me** on the Deals page uses the lead contact's top step from this
one model, so the page, This week and the assistant always agree: a promise
owed to that founder can be what is waiting. A line names the company first
unless the step's own words already do.

## 4. Pages

- **Deals** (`/deals`): the pipeline as sections in stage order, open stages
  first (New, Met, Diligence, Partner meeting, Term sheet), then Tracking by
  `revisit_on`, then Invested, Passed and Lost collapsed. A row: company,
  round and sector, lead contact, days at stage, the next step. Filter by
  round and sector. "+ New company". At the top, **This week's deal flow**:
  plain text for the Monday meeting, copyable in one tap: companies added in
  the last 7 days (with who sent them), stage moves in the last 7 days, and
  what is waiting on the owner. "Added" is a deal at New whose clock started
  in the last 7 days; "moved" is any other stage whose clock started then;
  "waiting on you" is every open deal whose step is `now`.
- **Company** (`/companies/[id]`, `/companies/new`, edit): name, kind, round,
  sector, domain; the deal card (stage, one-tap move to the next stage, check
  back date, who sent it, raising, pass reason, and as "Next" what the deal
  itself asks, even when the lead contact's own page leads with something
  else); the people there; one
  timeline of every conversation with them; notes. "Who sent it" offers the
  owner's people who are not at the company itself (section 2).
- **Pickers that save on a choice** (deal stage, who sent it, LP stage,
  deal-source quality; `useHeldChoice`): a choice made with the mouse or by
  touch is saved at once. One reached with the keyboard is held, with "Press
  Enter to save" beside the picker, and saved on Enter or when focus leaves.
  Arrowing through a closed picker lands on every option on the way, and
  saving each wrote a check-back date at Tracking, made the company Portfolio
  at Invested and gave an LP the committed role. The picker is never disabled
  while it saves, and keeps focus.
- **One-tap buttons do what they said when pressed** (`usePressed`). Leaving a
  picker saves the choice held there, and the page can catch up between the
  press and the click: "Move to Term sheet" had become "Move to Invested"
  under the pointer, and moved the deal twice.
- **A move that strands a deal says so.** When someone is the only person at a
  company whose deal is still being worked, the person form says the deal
  "stays there, with nobody attached" beside the move, and the assistant says
  it after one.
- **Forms opened before a change elsewhere.** The person form sends the
  company name it opened with. Untouched, it leaves the company as it is now;
  a rename meant for a company the person has since left is refused.
- **Companies** (`/companies`): every company, filter by kind, search. This is
  "who do I know at …".
- **Person**: the company name links to its page and shows the deal stage.
  The person form's company field links or creates.
- **This week**: unchanged in shape. Deal steps appear as each lead contact's
  Next line; the row also names the company.
- **Days and dates**: days since a conversation are whole calendar days in
  the owner's timezone on every page (a person's page, the People list, This
  week, a company's page, Companies and Deals), and a conversation's date is
  printed as the owner's calendar day on both the person's and the company's
  timeline. One call reads the same number of days everywhere.
- **The menu on a phone**: the links wrap onto a second row when they outgrow
  the first. No entry is ever off the edge or reached by swiping; from 640 px
  up the header is one row.
- **The Deals empty state** links to Companies ("Or start a deal with a
  company you already know"), unfiltered, so a company still at Other is
  there to be found.
- **A refusal** shown at the foot of the page stays until the owner dismisses
  it, another refusal replaces it, or the next action succeeds. It does not
  clear on navigation alone.
- **Export** (Settings): JSON, People CSV and Companies CSV
  (`/api/export?format=companies-csv`: name, kind, website, sector, round,
  location, deal stage and its date, check-back date, raising, pass reason,
  who sent it, archived date, notes). The JSON carries a `companies` key with
  every company and its deal, archived ones included. In the CSVs, text a
  spreadsheet would run as a formula is led by an apostrophe, which import
  takes off again. An export without the
  pipeline is not a copy of the owner's work.

## 5. The ramp and the words

The six levels stay, re-worded and re-ordered for the job. Controls follow the
level; data always shows.

| Level | Name | Tagline | Unlocks |
|-------|------|---------|---------|
| 1 | Your network | Add the founders, investors and operators you need to stay close to, and log it when you talk. | (people, schedule, log) |
| 2 | Keep your word | Write down what you promised, and tick it off when it's done. | followUps, reminders |
| 3 | Deal flow | Track the companies you're looking at, from first call to decision. | dealFlow, roles, customCadence, archive |
| 4 | Know them | Jot down the details that make the next conversation better. | details, richLogging, peopleFilters |
| 5 | Portfolio and LPs | Work the raise and the people who send you deals. | lpPipeline, dealSources, intros, import |
| 6 | Your assistant | You've logged plenty by hand. Time for help: an assistant you text. | agent, settings |

`dealFlow` gates the Deals and Companies nav entries, the company form and the
deal controls. The person form asks for a company from level 1 (name,
company, schedule): for an investor a person without their company is half a
record. A company linked that way exists at any level, and no longer counts
toward "Add details for 3 people". Level goals are otherwise unchanged except
level 4, which adds "Add a company to your deal flow" (`deals`, 1).

Roles, re-labelled and extended: Founder, Investor (`co_investor`), Deal
source, Prospective LP, Committed LP, Operator (`operator`, new: executives
and talent), Corporate (`corporate`, new: customers, partners, acquirers),
Advisor (`mentor`), Service provider, Friend, Family, Other. Friend and Family
stay, last in every list. Default schedules: operator 90 days, corporate 90;
the rest as they are.

Every example, placeholder, empty state and level note speaks the job
("Priya Shah, founder at Halcyon", not "a friend"). The demo seed becomes a
VC's book with invented names: founders in each deal stage, two portfolio
companies, co-investors, LPs, sources whose intros went somewhere, and the six
months of history spec 0005 learns from. There is a deal at every stage,
including one lost to another fund, sent by a source who has not yet been
told how it ended.

## 6. The assistant

Read side only in this pass: a person's dossier names their company, its kind
and deal stage; `whats_due`, the brief and the context carry deal and source
steps because they share the model. Moving a deal by text arrives with pass 3.

One tool changes, because the assistant can write a company name:
`update_person` takes `company_change` ("rename" or "move"). When a changed
company name matches none of the owner's companies and the person already has
one, the tool writes nothing and the assistant asks the owner which they
mean, unless their words already say. A difference of case only in a text is
not a rename unless the owner asks for one. Undoing a rename renames the
company back.

## 7. Acceptance

- VC-1 Typing a company on a person creates it once and links both; a second
  person with the same name, any case, joins the same company; renaming the
  company renames it on both.
- VC-2 A founder's company is a startup; an LP's is an LP; the kind can be
  changed.
- VC-3 Each row of the table in section 3, at its boundary days, gives that
  title, why, urgency and score, on the lead contact only.
- VC-4 A deal sent by someone puts that person on This week once it moves,
  until a conversation with them is logged; then it stops.
- VC-5 Moving to Invested makes the company portfolio; moving to Tracking
  without a date sets one 90 days out; a stale one-tap move changes nothing.
- VC-6 The Deals page lists every open deal under its stage, and its Monday
  notes name exactly the companies added and moved in the last seven days.
- VC-7 A company page shows one timeline across everyone there.
- VC-8 One owner can never read, link to or move another owner's company.
- VC-9 At level 1 there is no Deals entry and no deal control; a company
  typed on a person is still saved and shown.
- VC-10 The web and the assistant list the same people, in the same order,
  with the same next steps.
- VC-11 Outside the role picker, no screen at any level says friend or family
  unless the owner chose that role for someone.
- VC-12 An intro logged to someone at a startup with no source names the
  introducer as who sent it, and they are asked to hear how it went once the
  deal moves.
- VC-13 Upgrading keeps every company name already written: each becomes one
  company per owner, with everyone there linked.

## 8. Not in this pass

Portfolio asks and matching; reading companies and deals from a sentence;
moving a deal by text; learned source quality; LinkedIn, calendar and email
connections; sharing with colleagues at Headline (this stays one person's
tool).

Known limits, kept on purpose for now:

- **A person's history follows them.** The company timeline and "last
  conversation with anyone there" read conversations through the person's
  current company, so when someone changes company their past conversations
  move with them. Fixing it means stamping each conversation with the company
  at the time it was logged (`interactions.company_id`), which belongs with
  pass 4 ("who do I know at").
- **The Monday notes cover eight calendar days.** A company added on the
  morning of last Monday's meeting is listed as new again this Monday. Cutting
  at seven would instead drop a company added after last Monday's meeting,
  which was in no earlier notes: a repeat is the better error.
- **Other is not a resting kind for a company with a founder or an LP.** A
  company set back to Other by hand returns to the kind its people's roles
  imply the next time one of them is saved. Other means "nobody there has
  said what it is yet".
- **An intro starts a deal only at a startup.** An intro to someone at a
  company still at Other credits nobody: the app does not yet know it is a
  company to invest in. Ticking Founder on them makes it one.
- **Two companies cannot be merged.** Correcting a misspelt company to one that
  already exists moves the person there; the deal stays on the misspelt one
  until its people and its stage are moved by hand.
- **A role taken back on the web leaves the kind it gave.** Ticking Founder by
  mistake makes a company at Other a startup, and unticking it does not undo
  that (the assistant's undo does). The kind is on the company form.
- **A held keyboard choice is not saved** if the tab is closed before Enter
  or before focus leaves the picker. The hint beside it says so.
