# Spec 0008: Portfolio support

Pass 2 of spec 0007. An investor's second loop: for each company you back (or
want to), know what it needs now, find who in your network can help, ask
them, make the intro, and hear how it went. Helping before you invest is also
how deals are won, so an ask can sit on any startup, not only the portfolio.

Nothing here needs a model. It builds on companies and deals (0007 pass 1),
the next-step model (0004) and the ramp (0003).

## 1. Asks

An `asks` row is one thing a company needs: `company_id`, `kind`, `title`
("VP Sales", "Intro to a design partner in logistics", "Series A leads"),
`detail`, `status` (`open`, `done`, `dropped`), `opened_at`, `closed_at`.

| kind | meaning | who usually helps |
|------|---------|-------------------|
| `hire` | a role to fill | operators |
| `customer` | a customer, partner or pilot | corporates |
| `investor` | investors for the next round | investors |
| `advice` | someone who has done it | advisors, operators, other founders |
| `other` | anything else | anyone |

An `ask_candidates` row links a person to an ask: `state`, `state_since`,
`note`; one row per ask and person.

| state | meaning |
|-------|---------|
| `idea` | you thought of them |
| `asked` | you asked whether they are open to it (the double opt-in) |
| `introduced` | the intro is made |
| `helped` | it led somewhere |
| `no_fit` | they declined, or it went nowhere |

Actions (owner-scoped, `src/server/actions/asks.ts`): `createAsk`,
`updateAsk`, `closeAsk(id, "done" | "dropped")`, `reopenAsk`,
`addCandidate(askId, personId, note?)`, `setCandidateState(candidateId, from,
to)` (stale-safe: moves only while the state is still `from`),
`removeCandidate` (only while they are still an idea: once asked or introduced
they are part of the record). Closing an ask leaves its candidates as a record.

**An intro logged is an intro made.** Logging an intro between a candidate
and anyone at the ask's company (either direction) moves that candidate to
`introduced`. The assistant says so when it logs one, and its undo puts them
back where they stood.

**Whose intro it was.** An intro logged between someone on an ask (at any state)
and that ask's company is the owner's own, kept as `interactions.by_owner`.
Neither person introduced the other to the owner, so it gives no "Follow up on
{Person}'s intro", owes nobody thanks, counts in nobody's intros given or
received, and never records who sent a deal. Any other linked intro still means
the first person introduced the second to the owner.

**Merging two people** keeps who was put forward: when both were on the same
ask, the state furthest along stands. **Export**: the JSON carries `asks`, each
with its candidates.

## 2. Who might help (`src/domain/matching.ts`, pure)

`suggestCandidates(ask, company, people)` returns up to five people with a
one-line reason, best first. It reads only what the owner has written:

- **Pool.** Not archived, not at the asking company, not already a candidate.
- **Fit.** +3 for the role that usually helps (table above); for `investor`
  asks, +2 more when the person's company is an investor.
- **Words.** The ask's title and detail, lower-cased, without common words,
  plural endings dropped, are matched against the person's title and tags
  (+3 a word), their company's name and sector (+2), and their notes and
  how-we-met (+1). At most +9 from words.
- **Sector.** +2 when the person's company sector equals the asking
  company's.
- **Warmth.** +1 fresh or warm; -1 cold or never contacted: a cold contact is
  a weaker intro.
- A person needs a score of 3 or more, and a role, a fund or a word that fits:
  the same sector and a warm relationship are not a reason by themselves. Ties: most recent contact first.

The reason names what matched: "Operator · VP Sales at Northwind · tagged
sales". The section is headed "People who might help", never "matches": it is
a starting list, and the owner adds anyone they like.

## 3. Next steps (`src/domain/ask-steps.ts`, pure)

Steps are carried by people, like deal steps, and appear with the portfolio
tools (`features.portfolio`). Days are calendar days in the owner's timezone,
counted from `opened_at` or `state_since`. `{Co}` is the company, `{Founder}`
its lead contact, `{Ask}` the ask's title.

| On | When | Step | Why | Urgency, score |
|----|------|------|-----|----------------|
| the lead contact | open ask, no candidate beyond `no_fit`, 3 to 13 days old | "Find someone for {Co}: {Ask}" | "You took this on {ago}; nobody suggested yet." | soon, 57 |
| the lead contact | the same, 14 days or more | same title | "You took this on {ago} and haven't suggested anyone." | now, 67 |
| the candidate | `idea` for 2 days or more | "Ask {Person} if they're open to meeting {Co}" | "For {Co}: {Ask}." | soon, 61 |
| the candidate | `asked` 5 days or more, nothing logged with them since | "Hear back from {Person} about {Co}" | "You asked {ago}." | soon, 61 |
| the lead contact | a candidate `introduced` 14 days or more, ask still open, nothing logged with the lead contact since | "Ask {Founder} how it went with {Person}" | "You introduced them {ago}." | soon, 62 |

Kind `ask`. One step per person from asks: the highest score, then the oldest.
They rank as deal steps do: specific reasons that take the place of a generic
reach-out. The owner's own plan (0005 `hasPlan`) silences them for that
person. While a pass is still to be told (0007), that company's asks give its
lead contact no step: the founder hears the pass first.

A portfolio founder's ordinary reach-out is worded for the job: "Ask what
{Co} needs this month" (first contact: "Ask what {Co} needs first").

## 4. Pages

- **Portfolio** (`/portfolio`): every portfolio company as a card: founders
  with their health and last conversation (with no founder on file, the lead
  contact), open asks with their candidates and states, "+ Ask". Above the
  cards, two lines the owner can act on: "Founders you haven't spoken to in 45
  days" (names, linked, longest first, those never spoken to leading; a note
  is not a conversation), and **Help given** for this quarter and last. The
  last is the record an investor is asked for and never has.
- **Help given** counts on the owner's calendar: *intros made*, by the day an
  intro was made, whatever came of it; *asks answered*, by the day they were
  closed as done; *people helped*, those marked Helped, once each. Every
  company counts, a startup not yet backed or one since archived included.
- **Company page**: an Asks section on startups and portfolio companies, above
  the deal once that is behind it (from the day after it closes, unless a new
  round is being worked). Each
  ask shows its candidates with a one-tap move to the next state ("Asked
  them", "Intro made", "They helped"), "No fit", and one step back for a tap
  by mistake; "People who might help" with "Add" beside each; and a picker for
  anyone else the owner knows. Closed asks collapse. On one closed as done,
  whose intro did it can still be marked.
- **Person page**: "Helping with": the asks they are on, open ones first. A
  step to ask someone is one tap ("Asked them"); a step to find someone opens
  the company's asks. A stale tap moves nothing and says where they are.
- **This week**: a row about an ask names the company: "at Okapi" for its
  founder, "for Okapi" for someone who might help.
- **Deals**: a deal row shows how many asks are open for the company.

## 5. The ramp

`portfolio` unlocks at level 5 ("Portfolio and LPs"), whose tagline becomes
"Help the companies you back, work the raise, and keep close to the people
who send you deals." To keep every level at four features or fewer, `import`
moves to level 4. Level 6's first goal becomes "Set an LP stage, rate a deal
source, log an intro or take on an ask" (an ask counts toward `fundSignals`).

## 6. The assistant

Read side only: a company's open asks, with who is on each or who might help,
appear in the dossier of its people, and a person's dossier says what they are
helping with; ask steps flow through `whats_due`, the brief and the context with
the rest. Taking on an ask by text arrives with the sentence reader (pass 3).

## 7. Acceptance

- PS-1 An ask is created, edited, closed and reopened on a startup or a
  portfolio company; another owner can never read or change it.
- PS-2 Each row of section 3, at its boundary days, gives that step on that
  person and nowhere else; a plan silences it; without the portfolio tools no
  ask step appears.
- PS-3 `suggestCandidates` ranks by the rules in section 2 with exact scores,
  never suggests someone at the company, an existing candidate or an archived
  person, and returns nobody rather than a weak guess.
- PS-4 A stale one-tap state move or "Remove" changes nothing, and a double tap
  is one tap.
- PS-5 Logging an intro between a candidate and the company moves them to
  introduced; the founder is asked how it went 14 days later, and not after a
  conversation with them is logged.
- PS-6 Help given counts exactly the intros made and asks closed in each
  quarter, in the owner's timezone.
- PS-7 The Portfolio page lists each portfolio company with its open asks;
  the founders-not-spoken-to line names exactly those 45 days or more quiet.
- PS-8 The web and the assistant give the same people the same ask steps.
- PS-9 Below level 5 there is no Portfolio entry and no ask control; asks
  already saved still show on the company page.

## 8. Not in this pass

Matching by a model; asks by text or from a sentence; sharing asks with
colleagues or with the founder; reading a company's needs from its updates;
talent or customer databases beyond the owner's own network.

## 9. Known faults, to fix next

Found in review and reproduced, not yet fixed:

- **Matching.** Seniority words ("head", "VP"), "partner" and filler words count
  as a match, so the wrong people are offered. "Series A" and "Series B" match
  as the same word, shown clipped as "sery". Plurals such as "warehouses" and
  "databases" never match their singular. Someone never contacted and on no
  schedule escapes the penalty for a stranger.
- **Help given.** One intro counts twice when the person is on two asks at the
  company.
- **No fit.** On someone introduced, the only way back is "Back to idea", which
  loses the day of the intro; on a closed ask there is no way back. An intro
  logged for someone at `no_fit` is ignored.
- **Wording.** "Haven't suggested anyone" also shows when everyone suggested
  declined. After someone says yes, no step says to make the intro. Someone who
  joins the asking company is still asked if they're open to meeting it.
- **Undo.** Undoing an intro after its candidate moved on leaves it counted
  without saying so.

Found in review, not checked a second time:

- **Portfolio page.** "You've spoken to all of them" shows when no founder is on
  file, and "Add the founder" does not tick Founder. "See who might help" opens
  the top of the asks, not the ask tapped.
- **No signal.** A tap while offline replaces the page with the browser's own
  and loses a half-written ask.
- **Phone.** The notice after a stale tap can be off screen. A name of about 40
  characters makes the company page scroll sideways.
