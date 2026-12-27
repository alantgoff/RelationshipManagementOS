# Spec 0004: Next step with each contact

## 1. Problem

Health says *that* someone needs attention, not *what to do*. For a fund manager
the right move depends on who the person is and where things stand: an overdue
promise beats a casual check-in; an LP at "First meeting" needs the deck, not a
"hi"; a fresh intro goes stale in days. The owner wants one clear next step per
contact, with the reason, that gets more specific as the app grows with them
(spec 0003: level 1 uses cadence and recency only; promises and reminders join
at level 2, role wording at 3, the LP playbook, deal-source wording and intros
at 5).

## 2. The decision model

A pure function of a contact snapshot, the moment, the owner's timezone and
unlocked features. Every rule that applies produces a candidate step with a
score; the highest is *the* next step, the next two are shown as "also". Each
step says why. **Days are calendar days in the owner's timezone** (a promise
due yesterday is overdue this morning, not after a 24-hour window).

| # | Step | When | Score | Needs |
|---|------|------|-------|-------|
| 1 | **Keep a promise** (the follow-up's text) | Due before today / due today | 100 + days late (max 30) / 97 | |
| 2 | **Reminder** (its reason) | Due today or earlier | 95 + days late (max 4): always below an overdue promise | |
| 3 | **Follow up on an intro** ("Reply to X's intro and book a first meeting" for an Identified LP; "…and own the delay" after 21 days) | Introduced within 60 days, no touch since 3 days before the intro | 92 down to 82 as it ages | |
| 4 | **Send the draft(s)** | A draft to them is waiting | 85 | |
| 5 | **Move the raise forward** (stage playbook) | LP (prospective or re-upping) in an active stage: cold → "Re-engage: share a fund update and ask if it's still a fit" (80, now); due or 10+ days → playbook (70; now if due, else soon); nothing logged → playbook (60, soon) | 60–80 | lpPipeline |
| 6 | **Promise due tomorrow** / within 7 days | | 65 / 45 | |
| 7 | **First contact** (by role; "Get in touch" when plain) | Has a cadence, nothing logged | 60 | |
| 8 | **Close the intro loop**: thank the introducer, say how it went | Met their introducee within 60 days of now (intro within 120), and no non-intro touch with the introducer since | 55 | |
| 9 | **Reach out** (by role and stage) | Cold / due / due today by the calendar | 50 + overdue ratio (max +20) / 40 / 38; deal sources +5 high, −10 low | |
| 10 | **Open promise, no date** | | 30 | |
| 11 | **Next in the raise** | Active-stage LP touched in the last 10 days | 20 | lpPipeline |
| 12 | **Set a cadence** | No cadence | 5 | |
| 13 | **All good**: next touch around a date | Fresh / warm, not due today | 0 | |

Ranking rules on top of the scores:
- An overdue promise always leads (NS-1): reminders are capped below it.
- A specific reason to get in touch (a promise, closing an intro loop) stands
  in for a generic "Reach out" and is at least as urgent; a thank-you leads a
  cold introducer.
- One raise step per LP; "nothing needed" only stands alone; the same action
  never appears twice (when a promise says the same as another step, it keeps
  its "Mark done").
- "Due today by the calendar" counts calendar days from the last touch, so a
  next-touch date never shifts with daylight saving.

Data always counts: a promise, reminder, draft or intro exists only because
someone saved it (the owner, the agent or an import), so its rule applies at
any level. Interpretation follows the guided ramp: the LP playbook needs
`lpPipeline`, deal-source wording `dealSources`, and role wording `roles`;
without them the wording is plain ("Reach out", "Get in touch"). Nothing logged
isn't "never met": family, friends and mentors are never told to introduce
themselves, and family or friends in the raise get "Tell them about the fund"
instead of "Find a warm intro" or "Introduce yourself and the fund".

### LP stage playbook

| Stage | Next step | Aiming for |
|---|---|---|
| Identified | Find a warm intro, or reach out directly | Intro made |
| Intro made | Book a first meeting | First meeting |
| First meeting | Send the deck and offer data room access | Data room |
| Data room | Answer diligence questions and ask where they land | Soft commit |
| Soft commit | Send subscription docs and confirm the amount | Committed |
| Committed | Share a portfolio update | |
| Passed | Send a light update and ask who else might be a fit | |

### Wording by role (reach out, first contact)

The most fund-relevant role wins: committed LP, prospective LP, co-investor,
deal source, founder, mentor, family, friend, then the rest.

| Role | Reach out | First contact |
|---|---|---|
| Committed LP | Share a portfolio update | Share a portfolio update |
| Prospective LP | Share a fund update (or the stage step) | Introduce yourself and the fund (family and friends: tell them about the fund) |
| Co-investor | Compare notes on a deal you're looking at | Compare theses over a call |
| Deal source | Ask what they're seeing (light check-in if rated low) | Tell them what you invest in |
| Founder | Ask how it's going and offer one way to help | Learn what they're building |
| Mentor | Send an update and ask for advice | Send an update and ask for advice |
| Family | Call or make plans | Call or make plans |
| Friend | Make plans to catch up | Make plans to catch up |

## 3. Where it shows

- **Person page:** a "Next step" card under the header with the step, the
  reason, a one-tap action (log it, mark the promise done, done/snooze the
  reminder, move the LP to the next stage, set a cadence) and up to two more.
- **This week:** lists everyone due or cold by their cadence plus anyone whose
  next step is urgent (score 60+ or "now": an overdue promise, a fresh intro,
  an LP gone quiet), ordered by the next step's score; each row shows its next
  step when it says more than "Reach out". The agent's `whats_due`, morning
  brief and context list the same people in the same order.
- **Agent:** `get_person` and the brief include the next step, so "what should
  I do about Priya?" gets the same answer by text.

## 4. Acceptance

- **NS-1** An overdue follow-up outranks everything else for that person.
- **NS-2** A prospective LP at First meeting, untouched for 12 days, gets "Send
  the deck and offer data room access" and the reason names the stage; one
  untouched for 200 days is re-engaged instead.
- **NS-3** Someone introduced 3 days ago and not yet contacted gets "Follow up
  on {introducer}'s intro" ahead of a generic first contact.
- **NS-4** At level 1 the wording is plain (no role wording, no LP playbook),
  while saved promises, reminders, drafts and intros still count.
- **NS-5** Fresh and warm contacts say nothing is needed and when the next
  touch is due.
