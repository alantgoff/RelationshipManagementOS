# Spec 0003: Guided ramp

## 1. Problem

The owner, on first use: "The beginning is too overwhelming, so many things you
can do and buttons… There needs to be a slow ramp of abilities. Like in Game
Dev Tycoon, as you grow you get more abilities and specificity; in the
beginning it is a few actions and a few levers."

## 2. Model

- Six levels, one habit each, stored per owner (`user_settings.level`). A level
  never goes down.
- A level becomes unlockable when its goals are met, counted from the owner's
  own data (the agent's writes count). It unlocks only when the owner presses
  **Unlock**, so a data-rich account still steps up one level at a time, with
  one "what's new" note each (`level_seen`).
- **Controls follow the level; data always shows.** A role, LP stage, note or
  promise saved by the agent or an import appears read-only before its tools
  unlock. A waiting draft's next step shows at any level.
- **Escape hatches:** "Show everything" on the progress card and in a footer on
  every page (`show_all_features`), reversible in Settings; "Stop tracking" on
  the edit page from day one; Settings stays reachable once a phone is
  connected, so the agent can be paused or disconnected.
- Gating is presentation only; the server accepts every action at any level.

The level map was chosen by a three-way design panel (calm first week,
fund fit, progression loop) and a judge; see `src/domain/progression.ts`.

| Level | Name | Unlocks | Goals to reach it |
|---|---|---|---|
| 1 | Stay in touch | Add someone (name + "how often"), log a conversation (type, date, summary), This week, the next step in plain words | |
| 2 | Keep your word | Promises on a logged conversation; reminders | 3 people with a schedule; a conversation with 3 of them |
| 3 | Who's who | Roles (and suggested schedules), custom cadence in days, archive and the archived list | 2 promises or reminders; 1 ticked off; conversations on 2 different days |
| 4 | Know them | Contact details, company, notes and labels; notes and more types when logging; People search, filters and sort | 3 people with a role; 8 people; conversations on 3 days |
| 5 | Your fund | LP stage, commitment and the LP board; deal-source quality; intros; CSV import | 3 people with details; 10 conversations; conversations on 4 days |
| 6 | Your assistant | The iMessage agent's settings; Settings (timezone, per-role schedules, export) | An LP stage, a deal-source rating or an intro; 15 conversations; conversations on 5 days |

"Days" are distinct dates of logged conversations in the owner's timezone;
backdated conversations count. Each goal on the progress card links to where
to do it; the unlock note recaps the owner's numbers.

## 3. Acceptance

- **GR-1** A new owner sees This week and People only, and a one-field-plus-
  schedule form for a new person.
- **GR-2** Meeting level 2's goals shows "Unlock Keep your word"; pressing it
  shows the note once and adds promises and reminders, and nothing else.
- **GR-3** A data-rich account climbs one level per press.
- **GR-4** "Show everything" turns every feature on and hides the ramp; Settings
  turns it back.
- **GR-5** Data saved before its tools unlock is shown read-only.
