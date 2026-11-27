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

A pure function of a contact snapshot, the date, and the owner's unlocked
features. Every rule that applies produces a candidate step with a score; the
highest is *the* next step, the next two are shown as "also". Each step says why.

| # | Step | When | Score | Needs |
|---|------|------|-------|-------|
| 1 | **Keep a promise** (the follow-up's text) | A follow-up is overdue | 100 + days overdue (max 30) | |
| 2 | **Reminder** (its reason) | A reminder is due or overdue | 95 + days overdue (max 30) | |
| 3 | **Send the draft** | A draft to them is waiting | 85 | |
| 4 | **Follow up on an intro** | Someone introduced them in the last 60 days and you haven't been in touch since | 80 + days since (max 14) | |
| 5 | **Move the raise forward** (stage playbook, below) | Prospective LP in an active stage, no touch for 10+ days | 70, +10 if cold | lpPipeline |
| 6 | **First contact** (by role) | Has a cadence, never contacted | 60 | |
| 7 | **Close the intro loop**: thank the introducer, say how it went | They introduced you to someone you've since met, within 60 days, and you haven't talked to the introducer since | 55 | |
| 8 | **Reach out** (by role and stage) | Health is cold / due | 50 + overdue ratio (max +20) / 40 | |
| 9 | **Promise coming up** | A follow-up is due within 7 days | 35 | |
| 10 | **Open promise, no date** | A follow-up has no due date | 30 | |
| 11 | **Next in the raise** | Active-stage LP touched in the last 10 days | 20 | lpPipeline |
| 12 | **Set a cadence** | No cadence | 5 | |
| 13 | **All good**: next touch around a date | Fresh / warm | 0 | |

Data always counts: a promise, reminder, draft or intro exists only because
someone saved it (the owner, the agent or an import), so its rule applies at
any level. Interpretation follows the guided ramp: the LP playbook needs
`lpPipeline`, deal-source wording `dealSources`, and role wording `roles`;
without them the wording is generic ("Reach out", "Reach out for the first
time").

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
| Committed LP | Share a portfolio update | Welcome them and share what's next |
| Prospective LP | Share a fund update (or the stage step) | Introduce yourself and the fund |
| Co-investor | Compare notes on a deal you're looking at | Compare theses over a call |
| Deal source | Ask what they're seeing (light check-in if rated low) | Tell them what you invest in |
| Founder | Ask how it's going and offer one way to help | Learn what they're building |
| Mentor | Send an update and ask for advice | Introduce yourself and ask for 20 minutes |
| Family | Call or make plans | Call |
| Friend | Make plans to catch up | Make plans to catch up |

## 3. Where it shows

- **Person page:** a "Next step" card under the header with the step, the
  reason, a one-tap action (log it, mark the promise done, done/snooze the
  reminder, move the LP to the next stage, set a cadence) and up to two more.
- **This week:** each "Reach out" row shows its next step when it says more than
  "Reach out".
- **Agent:** `get_person` and the brief include the next step, so "what should
  I do about Priya?" gets the same answer by text.

## 4. Acceptance

- **NS-1** An overdue follow-up outranks everything else for that person.
- **NS-2** A prospective LP at First meeting, untouched for 12 days, gets "Send
  the deck and offer data room access" and the reason names the stage.
- **NS-3** Someone introduced 3 days ago and not yet contacted gets "Follow up
  on {introducer}'s intro" ahead of a generic first contact.
- **NS-4** At level 1 the wording is plain (no role wording, no LP playbook),
  while saved promises, reminders, drafts and intros still count.
- **NS-5** Fresh and warm contacts say nothing is needed and when the next
  touch is due.
