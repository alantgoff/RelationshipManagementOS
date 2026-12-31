# Spec 0010: The app on your own Mac

The whole product runs on the owner's computer: the database, the pages and
the assistant. The only thing that leaves is what the assistant sends to the
model provider the owner chose, and nothing leaves when that model runs on the
same computer. Two parts: an assistant inside the app, and one app to
double-click. iMessage (spec 0002) stays an optional extra for a hosted copy.

## 1. The assistant in the app

**One conversation.** The app is one more channel for the agent of spec 0002
(`src/channels/app.ts`, provider `app`): same tools, commands, undo, drafts,
summary and per-owner lock. What was said by text shows in the app too. A
reply goes back the way the message came: a run answers only its own channel's
messages.

**Assistant page** (`/assistant`). The conversation, a box to write in, and
under each draft: Copy, I sent it, Skip. Sending returns at once; the answer is
worked out after the response and the page asks for it every second, so leaving
the page loses nothing. What was left waiting when the app closed is picked up
as soon as the page is open again. A message sent again because its response
got lost is taken in once. On the owner's own computer every message
gets its full time, so a slow model there is waited for. Such a model usually
answers one request at a time: calls to it wait their turn, and a summary being
written makes way for what the owner says next.

**Without a model** the page still works: it saves what it can read for certain
and answers two questions by rule (spec 0006 section 4), and offers to connect
a model.

**Connecting a model** (on the page, and in Settings). Pick a provider, paste a
key, pick from the models that key can use (or type a name, when the provider
lists none), Connect. Nothing is saved until the model has used a tool and gone
on from its result. Any provider with an OpenAI-style API works,
including one on this computer (Ollama, LM Studio), which needs no key. The key
is encrypted (`model_settings`) and never sent back to the page. A saved model
is used instead of the `LLM_*` environment, never together with it, and a
redirect is refused, so records go only where the owner said.

This is offered only on the owner's own computer. A hosted copy takes its model
from the environment: letting a signed-in visitor name an address for the
server to call would let them reach what the server can reach.

**Any provider.** Current models refuse settings older ones need. The gateway
drops `temperature`, sends `max_completion_tokens` for `max_tokens`, or turns
thinking off where a model can't think and use tools, when it is refused, and
remembers it. A model's own reasoning goes back to it with the tools it called,
which some insist on, and to no other provider; it never costs the model its
tools, as the oldest is let go first. A saved model gets extra room in the
output limit, because models that think count it against that limit.

**Morning brief.** On the owner's computer it is written into the conversation
at the brief time on weekdays, and the Mac app shows a notification. If the
computer was asleep, it comes when it wakes, up to noon. Pause, stop, quiet
hours and once a day hold as before.

**The ramp** (spec 0003). Assistant joins the menu at level 6, or as soon as a
model is connected. Before that, a question the "What happened?" box cannot
answer offers to ask the assistant, and the Mac app's menu always has it.

Acceptance:
- LA-1 Tell it "Coffee with Priya today, send her the deck Friday" in the app:
  the conversation is logged, the promise saved, the reply shows, undo works.
- LA-2 With no model connected, LA-1 works by rule and the page says how to
  connect one.
- LA-3 A wrong key, unknown model, unreachable address or a model without tools
  each says which it is, and nothing is saved.
- LA-4 The key is never in a page, a response, an export or a log.
- LA-5 A text by phone is answered by phone and a message in the app in the
  app, even when they overlap.
- LA-6 A draft marked sent in the app is logged once, as by text.
- LA-7 The brief is written once a day at most, and not when stopped or paused.
- LA-8 On a hosted copy, saving a model is refused.

## 2. One app to double-click

`desktop/` is a small Electron shell. It carries its own Postgres and runs the
built Next app; nothing else needs installing to run it. It is built on the
owner's Mac (`npm run mac:install`), so it needs no Apple developer account.

**Starting.** One instance. Start Postgres on a private socket (no network
port), create the database the first time, back up then migrate when there are
new migrations, start the app on `127.0.0.1`, open the window. A start that
fails says what failed and where the log is.

**Closed to everything but its own window.** Each launch makes a secret; the
window sends it with every request and the app refuses any request without it
(`RMOS_APP_SECRET`, checked in `src/proxy.ts`). Pages get no access to Node.
Links to other sites open in the browser.

**The owner's files** are in `~/Library/Application Support/RelationshipOS`,
readable only by them: `data/` (Postgres), `key` (encrypts messages and the
model key), `backups/`, `logs/`. Installing, updating and uninstalling never
touch them.

**Backups.** One a day while the app is open, and before every migration; the
last 30 of each kind are kept. A backup is one compressed file holding every row
and the key, so it restores on another Mac, and anyone who gets it can read it.
Menu: Back Up Now, Restore from Backup (takes a backup first), Show Backups.
Records too damaged to back up or to open can still be restored over: they are
moved into a "set aside" folder, never deleted. A restore replaces all of the
records and their key or none of them, also when the computer stops halfway.

**Staying open.** Closing the window leaves the app in the Dock so the brief
still comes; Quit stops everything. Open at Login is in the menu.

**Moving in.** If the earlier Homebrew install (`com.relationshipos.server`) is
there, installing copies its records into the new app once, stops it, and
leaves its database as it was.

Acceptance:
- LA-9 First launch on an empty folder reaches This week with no Postgres,
  Node or Homebrew on the path.
- LA-10 Quit and reopen: everything is still there and no process is left
  behind. The same after the app is killed.
- LA-11 A request to the app's port without the secret gets 403.
- LA-12 Back up, change records, restore: the records are as they were,
  encrypted messages included.
- LA-13 A backup from an older version restores and is brought up to date.
- LA-14 `npm run mac:install` on a Mac produces an app that opens.
