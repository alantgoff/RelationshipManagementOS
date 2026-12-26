# Spec 0005: Learned signals

The app knows one thing about a relationship today: days since last contact
against the schedule the owner typed. This spec makes the owner's own log do
more of the thinking. It adds no page, no table and no LLM call. Every new
sentence quotes something the app holds, every rule has a minimum-data bar, and
with no history the app behaves exactly as spec 0004 describes.

| Id | What the owner gets | Shows from |
|----|--------------------|-----------|
| SIG | Reach-outs ranked and worded by how often the two of them really talk; people who are quietly slipping | any level, once there is history |
| CAP | This week sized to the owner's real week; a long first-day list folded | any level, once there is history (first-day fold: at once) |
| CAD | A schedule suggested from the log, set in one tap | set: any level; change: level 3 (`customCadence`) |
| DUE | Promise dates read from the words; old undated promises come up | level 2 (`followUps`) on the web; always by text |
| LP | A clock on each LP stage; stalled stages and stages the log has outrun | level 5 (`lpPipeline`) |

Days are calendar days in the owner's timezone throughout (spec 0004).

## 1. History (pure, `src/domain/history.ts`)

`learnHistory({ touches, recordEditedAt, lpStageSince }, now, timeZone): Learned`

A *conversation* is an interaction of any type except `note`, dated today or
earlier, within the last 730 days (`HISTORY_LOOKBACK_DAYS`).

1. Contact days: the distinct calendar days with a conversation.
2. Episodes: sort the days; a day at most 2 days after the previous contact day
   joins that episode. A gap is the first day of an episode minus the last day
   of the one before (so every gap is 3 or more).
3. Used gaps: gaps whose later episode began within the last 540 days; the most
   recent 6 of them. Fewer than 4: no rhythm.
4. `M = median(used gaps)`; an even count takes the mean of the middle two, a
   half rounds up. One exported `median` helper serves every module.
5. No rhythm unless all hold:
   - regular: at least `ceil(0.6 n)` of the used gaps lie in `[0.6M, 1.7M]`;
   - not bursty: contact days are at most twice the episodes;
   - deep enough: the first and last contact day in the 540-day window are at
     least 56 days apart.
6. `rhythm = { days: M, gaps: n }`; `contactDays` is the count from step 1.
7. `gapsSinceEdit`: used gaps whose later episode began after the calendar day
   of `recordEditedAt` (`people.cadence_set_at`, or `created_at` when it is
   null: only a real change of schedule moves it. Fixing a name, adding an
   email, a tag, an archive and restore, or logging, do not).
8. `deepSinceStage`: meetings and calls on a day strictly after the day of
   `lpStageSince` (and not after today), as `{ count, lastAt }`; null when
   there are none or the clock is unknown.

`suggestedCadence(R, custom)`: the smallest ladder value at or above `0.8 R`,
or null. Ladder: `[7, 14, 21, 30, 45, 60, 90, 120, 180]` when `custom`, else
the four level-1 presets `[14, 30, 60, 90]`.

Wording (`src/domain/phrases.ts`): `aboutEvery(d)`: under 5 "every few days";
5-9 "about every week"; 10-17 "about every 2 weeks"; 18-24 "about every 3
weeks"; 25-37 "about every month"; 38-52 "about every 6 weeks"; 53-75 "about
every 2 months"; 76-105 "about every 3 months"; 106-150 "about every 4
months"; above "about every 6 months". `everyWords(d)`: 7 "every week", 14
"every 2 weeks", 21 "every 3 weeks", 30 "every month", 45 "every 6 weeks", 60
"every 2 months", 90 "every 3 months", 120 "every 4 months", 180 "every 6
months", else "every N days". `every()` is unchanged.

## 2. The decision model (`src/domain/next-steps.ts`, `learned-steps.ts`, `lp-clock.ts`)

`ContactSnapshot` gains optional `learned`, `lpStageSince` and
`openFollowUps[].madeAt`. With all three absent the output is byte-identical to
spec 0004 (`tests/unit/next-steps.test.ts` passes unedited). `NextStep` gains
`learned` (the reason cites history), `learnedNote` (the one sentence a list
row shows) and `suggestedCadence { days, label }`. New kinds: `slipping`,
`fit_cadence`.

Let `R = learned.rhythm.days`, `C = cadenceDays`, `since` = days since the
last conversation (`learned.lastTalkAt`: the latest touch in the lookback
window that is not a note). Health and the schedule's own steps still go by
last contact of any kind, so a note jotted yesterday keeps someone "fresh" but
is not a beat of the rhythm: they can still be slipping, and the reason then
reads "It's been 50 days since you last talked". A rhythm is **live** when `since <= 4R`, and **trusted** when
`gapsSinceEdit >= 1` with no schedule set, or, against a set schedule, when
most of the gaps the rhythm is read from closed since the edit
(`gapsSinceEdit >= max(2, floor(gaps / 2) + 1)`): a record the owner just
edited is not second-guessed from older history, and a median still made of
older gaps is older history. Every rule below
needs a live rhythm; all but the LP rules are off when a raise step or pending
intro exists (as reach-out is today).

`hasPlan(c)`: an open reminder whose effective date is from today to 30 days
out, or an open promise due in that window. The owner already has a plan; the
app stays quiet (used by slipping and by LP stalls). A reminder further out (a
birthday next summer) is a date, not a plan for this month.

| Rule | When | Step |
|------|------|------|
| Stretched schedule | `C` set, health due or cold, trusted, `R >= 1.5C` | replaces the reach-out: kind `reach_out`, same title rules; `since <= R` score 36 later; `<= 1.5R` 40 soon; beyond `50 + min(round((since/R - 1) * 10), 20)` now; deal-source adjustment as today. Why: "It's been {gap}. You aim for {every(C)}, but you two usually talk {aboutEvery(R)}." |
| Slipping | health fresh, warm or no_cadence; trusted; `R >= 10`; `max(2R, R + 14) <= since <= 3R`; no plan | kind `slipping`, title as reach-out, soon, score `46 + min(round((since/R - 2) * 4), 8)` plus the deal-source adjustment. Why: "It's been {gap}; you two usually talk {aboutEvery(R)}." It replaces "nothing needed" and the calendar-due reach-out. `rank()` treats it exactly like `reach_out` (a promise or thank-you stands in for a generic one); whatever then leads is marked `slipping: true` and carries the learned sentence. |
| Suggested schedule | health no_cadence, `gapsSinceEdit >= 1`, `S = suggestedCadence(R, customCadence)` exists | the `set_cadence` step (score 5) becomes "Keep in touch {everyWords(S)}", why "No schedule set; you two usually talk {aboutEvery(R)}.", `suggestedCadence` |
| Fit the schedule | `customCadence`; `C` set; health due or cold; trusted; `R >= 1.5C`; `S = suggestedCadence(R, true)` exists and `S > C` | kind `fit_cadence`, "Change the schedule to {everyWords(S)}", why "That's closer to how often you two actually talk.", later, score 8, `suggestedCadence`. Only ever loosens; never the top step. |

Stretched, slipping and the two schedule steps set `learned` and
`learnedNote = "You two usually talk {aboutEvery(R)}."`.

**Undated promises age.** An open promise with no date, made 7 to 60 days ago
(`madeAt` is its interaction's date): `open_promise`, soon, score 60, why "You
promised this {n} days ago, with no date set." Otherwise as today (30, later).

**LP stage clock** (`lp-clock.ts`). `STALL_DAYS = { identified: 30,
intro_made: 14, first_meeting: 21, data_room: 30, soft_commit: 21 }`.
`stageDays` = days from `lpStageSince` to today (null when unknown).
`stallLevel`: none below `STALL_DAYS`, stalled from it, stuck from twice it;
none when the owner has a plan. `UNSTICK` titles: identified "Reach out
directly this week, or take them off the list"; intro_made "Offer two times
for a first meeting"; first_meeting "Send the deck and ask directly whether
the fund is a fit"; data_room "Ask what's still open and when they'll decide";
soft_commit "Send subscription docs with a closing date".

Inside the existing raise block, in order:

1. **Catch-up.** Stage identified or intro_made, `deepSinceStage` set, not
   family or friend. In the momentum branch (70) and the recent branch
   (`raise_next`, 20): title becomes the first_meeting play, `nextStage`
   first_meeting, why "You met or spoke {ago}, but the stage still says
   {Stage}." Score and urgency unchanged. The cold and nothing-logged branches
   are untouched.
2. **Stall.** Stalled or stuck and catch-up did not apply. Cold and
   nothing-logged: unchanged. Untouched for `LP_MOMENTUM_DAYS` or health due:
   title `UNSTICK[stage]` (family and friends at identified keep the personal
   pitch), `advance_lp`, score 75 (78 stuck), now for data_room, soft_commit or
   health due, else soon. Touched more recently: title `UNSTICK[stage]`,
   `advance_lp`, soon, score 40 when stalled and 62 when stuck (only a stuck
   stage adds a row to This week). Why: "At {Stage} for at least {n} days; you
   last spoke {ago}." plus today's next-milestone clause. `nextStage` is kept.
3. Otherwise exactly today's behaviour.

The clock for stages set before this shipped is backfilled from `updated_at`,
a lower bound, so every sentence says "at least".

## 3. This week (`thisWeek`, `src/domain/capacity.ts`)

`thisWeek(d, features, now, { fold })` returns `{ rows, steps, later,
laterLabel, note }`. Membership adds rows whose top step is `slipping` or marked `slipping` (`isSlipping`).
Ranking is unchanged. When `fold` is not false (role-filtered views pass
false) the list is split into `rows` (focus) and `later`:

**Capacity.** Weeks run Monday to Sunday. Over the 8 complete weeks before this
one, `p_w` = distinct people with a conversation. Null unless at least 5 weeks
have `p_w >= 1`, the sum is at least 16, and the owner's first log was saved at
least 35 days ago (so a backfilled history is not mistaken for a measured
pace). `typical` = median of the active weeks; `focusSize = max(typical + 1,
3)`; `reachedThisWeek` = distinct people this week.

**Split.** A must-do row has a top step that is urgent now and is a promise,
reminder, draft or intro, or a deal step scoring 80 or more (0007 section 3:
a term sheet out, an answer owed after the partner meeting, an intro not yet
taken, the thank-you for an investment); must-dos are never folded. A new row is one with
nothing logged that is not a must-do. `k = max(mustDo, min(n, 12, max(focusSize -
reachedThisWeek, 2)))`: what is left of the week's pace, capped at 12, so a
busy owner mid-week still sees what their pace allows. Nothing folds when
fewer than 2 rows would wait. Otherwise focus is every must-do plus the
highest-ranked others up to `k`, with new rows taking at most
`max(1, floor(k / 3))` of the places while anyone else wants them; places
nobody else wants go to new rows in ranked order, so a list of new people
(a conference's worth) is sized like any other. Both lists keep ranked order. `laterLabel` = "{n} more can wait". `note`:

- reached below typical: "You usually reach about {typical} people a week.
  Start with these {focus}; {later} more can wait."
- otherwise: "You've reached {reached} people this week, about your usual.
  {focus} still need you; {later} more can wait." ("more than your usual
  {typical}" when reached exceeds typical by more than 1.)
- singulars are exact: "1 person", "Start with this one", "1 still needs you".

**First-day fold.** With no capacity yet and more than 7 new rows: the first 5
new rows stay, the rest fold under `laterLabel` = "{n} people you haven't
logged anything with yet"; `note` is null. Other rows are untouched.

## 4. Schedules and promise dates

`setCadence(id, from, to)` (`src/server/actions/cadence.ts`): owner-scoped;
`to` is 1 to 3650; updates only when the stored schedule still equals `from`
(null included), bumping `updated_at`; returns `{ changed, cadenceDays }`.

`suggestDueDate(text, today)` (`src/domain/due-dates.ts`; the rules and their
guard words are `due-date-rules.ts`; pure, usable in the browser) returns
`{ date, phrase }` or null. It never invents a date and never returns a day
before `today`. A wrong date hides both the promise and the person, so it is
worse than none: most dates in a promise describe something (quarter-end
financials, an email, a meeting), and every guard below reads nothing when in
doubt. `today` is the day of the conversation, not the day of logging.

Spans no rule can read are hidden first (list below). Then the match that
starts earliest wins, the longest at the same place:

1. eod, end of day, close of business: today. "The end of the day" counts only
   directly after by, before, until, till (elsewhere it is a figure of speech).
   today, tonight: today, but weak: unless directly after by, before, until,
   till, due, they are used only when nothing else in the text names a day
   ("great meeting today, send the deck by Friday" is Friday). tomorrow, tmrw:
   +1. (the) day after tomorrow: +2. EOD followed by tomorrow or a weekday
   ("EOD Friday", "end of the day on Thursday", "EOD Friday next week") means
   that day. today, tonight and tomorrow are not read before 's, nor directly
   after a look-back word: from, since, of, about, earlier, not, discussed,
   mentioned, met, spoke, talked, called, emailed, saw.
2. in N (or a, an, one..six) days, weeks, months: +N, +7N, +30N, at most 365.
   The unit must end the word ("in 3 day-care startups" is no delay), and "in"
   must not belong to check, pencil, lock, fit or invested before it. "N weeks
   from today", "from now", "from tomorrow": the same, counted from that day.
3. next week: Friday of next week. this week, end of (the) week, eow: this
   Friday (today from Friday to Sunday).
4. end of (the) month, eom: last day of this month. next month: last day of
   next month. the Nth of next month: that day, none if the month lacks it.
5. next {weekday}, {weekday} (of) next week, next week (on) {weekday}: that day
   in the next Monday-Sunday week.
6. A weekday name (full anywhere; mon, tue, tues, wed, thu, thur, thurs, fri,
   sat, sun only directly after by, on, this, before, until, till): the first
   such day on or after today. Followed by the date it names ("Friday, Jan 15",
   "Mon Jan 4", "Friday 15 January", "Thursday 2/11", "Tuesday the 5th"), the
   date is the day, read by rules 7 and 8; if that date cannot be read, nothing
   is. A weekday alone is skipped:
   - directly after a look-back word (rule 1) or last, past, for, at, with at
     most one of the, our, my, his, her, their, that between ("notes from our
     Tuesday call");
   - before 's, or a dot and a letter ("Monday.com");
   - before call, meeting, dinner, lunch, coffee, session, sync, update, recap,
     numbers ("the Friday call");
   - before a Capitalised word that is not a month ("Sun Valley", "Tuesday
     Capital"). Text all in capitals names nothing.
7. {month} {day} or {day} (of) {month}, month spelled or 3 letters (a full stop
   only after the 3 letters): this year if still to come. Once passed, next
   year's only when that is within 120 days of today ("Jan 15" said in
   December); further off it is a reference to the past or a deadline typed
   late, and gives no date. A year written after it ("Mar 15, 2027") names the
   year: that day is read if it is still to come, however far off, and nothing
   is read if it has passed. A month word
   with no day never matches ("may"). Also:
   - {month} {day} is skipped directly after the, a, an, from, since, of,
     about, dated, last, her, his, their, our, my or 's: it dates a thing ("the
     Sep 30 financials", "her Dec 14 email");
   - and when the number is followed by %, x, a clock time, or days, weeks,
     months, years, hours, copies, people, times ("give June 2 weeks");
   - before may and march, which are also verbs, the day needs an ordinal,
     "of" or a weekday before it ("2nd May", "3 of March", "Friday 3 March";
     not "Fund 3 may close").
8. m/d (US order, a real date, the year as in rule 7) and "the 15th" (the next
   month that has one): only directly after by, on, before, due, until, or
   after a weekday (rule 6). m/d is not read when followed by "of", % or x
   ("2/3 of the LPs"). "The Nth" is not read before close, closing, floor,
   quarter, tranche, round, meeting, call, draft, version, time, half, week,
   month, year, point, anniversary ("the 1st close").

Hidden before reading, because the phrase inside names a real day but not the
one meant: first, second, third, fourth, last {weekday} of or in; {weekday}
after next; the {weekday} after or before; week after (next); N days, weeks,
months from or on {weekday}; {weekday} week; {weekday} or {weekday}; {weekday}
(of) last week; early, earlier, start of, beginning of, not, then this or next
week or month; Black Friday, Cyber Monday, Good Friday, Super Bowl Sunday,
Easter Sunday and Monday. A phrase in rules 2, 4, 6 and 7 that is taken whole
and names no day ("400 days from today", "Friday, Feb 30") is hidden the same
way, so no shorter phrase inside it is read instead.

Known limits. Still read, wrongly: a fraction directly after by, on, due ("cut
the ask by 1/3", "push back on 2/20"); a count after a month that is also a
name when no listed word follows ("ask April 2 questions"); EOD, EOW, EOM as a
label ("his EOD report"); a bare today when it is the only phrase ("the deck we
walked through today", "the Today show"); "any day but Friday". Not read, which
is the safe side: sept, weds, cob, "by 15th", a year in digits ("12/24/2026").

`dueDateHint`: "Due Fri, Dec 25 (from 'Friday')". The year is shown only when
the date is a year or more after the day the words were said (possible only
with a written year); until then the month and day can only mean the next such
day. The assistant words a date it read the same way.

Web: in the log dialog, a promise's date follows its words as they are typed,
with the hint beneath, and empties when they stop naming a day; once the owner
sets or clears the date it is theirs and is left alone. The words are read from
the dialog's own date (the day of the conversation, which defaults to the
owner's local day), and changing that date reads every row again whose date the
owner has not set. A conversation logged late can so give a promise that is
already overdue, which is true. Agent: `log_interaction` fills a missing
`due_on` when a phrase is found (a supplied date always wins), reading from
`occurred_on` when given, and states the date in its result. Its audit summary
records the dates read ("... with 1 follow-up (due 2026-12-21, read from the
words)"); the audited `input` stays the model's call. `add_follow_up` uses the
phrase before its existing one-week default. No tool schema or prompt changes.

Days. A date with no time is stored at noon where the owner is. It reads as
that calendar day all day and is overdue only once the day has ended there:
`getDashboard` sets `overdue` when `localDate(dueAt, tz) < localDate(now, tz)`
and returns `timeZone`; `relativeDue(due, now, timeZone)` counts calendar days
in that zone (with no zone given, the nearest whole day, which is the same for
a date stored at noon).

## 5. Data

Two nullable columns. `people.cadence_set_at`, backfilled `= updated_at`:
written by `createPerson`, and by `updatePerson`, `setCadence`, the import
merge and an undo only when `cadence_days` really changes (decided in SQL
against the stored value). `people.lp_stage_since`, backfilled `= updated_at` where a
stage exists. Writers: `createPerson` (now when a stage is set), `updatePerson`
(reset only when the stage really changes; cleared with it), `setLpStage`
(same; a commitment-only edit keeps the clock), `advanceLpStage` (now when
moved), `mergePeople` (follows whichever record supplied the stage, and its
commitment), the agent's `restore_lp` undo (now when the stage changes).

Loaders (`src/server/queries/history.ts`, owner-scoped, never take a user id):
`learnedFor(base, now, timeZone)` in one query; `ownerCapacity(now, timeZone)`.
Nothing is cached: computing on read keeps the web and the agent identical.

## 6. Surfaces

- **Home.** The header shows `note` when there is one. Folded rows render with
  the same markup inside `<details data-testid="can-wait">` whose summary is
  `laterLabel`. A row shows `learnedNote` as one muted line
  (`data-testid="row-why"`).
- **Person page.** `slipping` acts like reach-out ("Done? Log it"). A step with
  `suggestedCadence` gets a "Use {label}" button, as the top step and on
  "Also" lines, with the edit link kept as "or choose".
- **Agent.** `whats_due`, the brief and the context list the same `rows` in the
  same order, mention how many can wait, and carry `learnedNote`; `get_person`
  prints the same steps as the page. `whats_due` with a role does not fold.

## 7. Acceptance

- LS-1 `learnHistory`: 4 conversations give no rhythm, 5 regular ones do; days
  within 2 merge; gaps [20, 22, 19, 90] give 21; [5, 40, 9, 80] give none;
  notes and future dates are ignored; days follow the owner's timezone.
- LS-2 Stretched, C 30 and R 45: day 35 scores 36 with "It's been 35 days. You
  aim for every month, but you two usually talk about every 6 weeks."; day 50
  scores 40; day 80 is urgent now.
- LS-3 Slipping starts at exactly `max(2R, R + 14)`, stops after `3R`, never
  appears with a plan, a raise step or a pending intro, and puts a person with
  no schedule on This week.
- LS-4 A person with 5 conversations 45 days apart, the last 64 days ago, and
  no schedule shows "Keep in touch every 6 weeks" and "Use every 6 weeks" on
  their page and is not on This week; tapping it sets the schedule.
  `fit_cadence` is never the top step.
- LS-5 Capacity: weeks [4, 5, 3, 6, 4, 0, 5, 4] give typical 4, focus 5; four
  active weeks give none; a must-do is never folded; new rows take at most a
  third of the places; role-filtered views never fold.
- LS-6 With today 2026-12-21: "send deck Friday" 12-25; "next Friday"
  2027-01-01; "next week" 2027-01-01; "end of month" 12-31; "Jan 15"
  2027-01-15; "by 12/24" 12-24; "12/24" none; "deck from Friday's meeting"
  none; "may send the memo" none.
- LS-7 An undated promise 10 days old is on This week; one 3 days old is not.
- LS-8 Every stage writer keeps the clock per section 5; a soft commit stuck
  42 days and touched 5 days ago scores 62; stalled 25 days scores 40; a dated
  reminder silences both; a meeting the day after "Intro made" yields the
  first-meeting step and "Move to First meeting".
- LS-9 For one owner and one clock, the home page, `whats_due`, the brief and
  the agent context name the same people in the same order.
- LS-10 An owner with no history sees spec 0004's output unchanged, except
  that more than 7 never-contacted people fold to 5.
