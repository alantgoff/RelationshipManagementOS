# Spec 0009: Intelligence

One tab that shows the whole network at once: as a graph of people, companies
and deals, and as tables you can search, sort and filter. Modelled on the
Intelligence tab in Rogo. The other pages say what to do next; this one is for
looking something up and seeing how it all connects. Nothing here needs a
model, and nothing here writes: every record links to the page where it is edited.

## 1. The graph

Three kinds of node, archived records left out: a **person**, a **company**,
and a **deal** (a company that has a deal stage, linked to its company).

| Link | From, to | Read from |
|------|----------|-----------|
| works at | person, company | the person's company |
| deal | deal, company | the company's deal |
| sent | person, deal | who sent it; never someone who works there (spec 0007) |
| introduced | person, person | a logged intro: the first introduced the second to the owner |
| you introduced | person, person | a logged intro that was the owner's own (spec 0008) |
| you introduced | person, company | someone on an ask who was introduced or helped |

Two records joined twice the same way are one link, from the earlier day.

**The day something appears** drives the time slider. A person: the day they
were added, or their first conversation if that is earlier. A company: the day
it was added, its deal's stage was set, or its first person appeared, whichever
is earliest. A deal: the day it was set to New while it is still New;
afterwards the app no longer knows the day it began, so it appears with its
company. A link: its own date when it has one, and never before both its ends.
Days are the owner's calendar days; a day ahead of today counts as today.

Positions are computed on the server and do not depend on the day, so nothing
moves while time plays. The same network always gets the same picture.

**Controls.** Drag to pan; wheel, pinch or the buttons to zoom; fit. The legend
counts each kind on the day shown and hides or shows it. The slider and Play
move through time. Search lists matches and dims the rest. Choosing a node
centres it, dims what it is not linked to, and opens its panel (section 3). Labels never overlap:
the best connected win.

## 2. The tables

People, Companies and Deals, each with search over every column, sort by any
column (unknown always last), filters, a choice of columns (remembered in this
browser), and pages of 25, 50 or 100. People and Companies start with the most
recently updated, Deals in pipeline order.

A row's name opens its panel (section 3).

## 3. The panel

A person, company or deal opens beside the graph or the table, over the right of
the window (all of it on a phone). It is read when opened, and shows how things
stand today whatever day the graph is on. Escape closes it.

- **At the top**, only what is known: a deal's stage and clock, what it needs
  from you and why, what it is raising, who sent it, the lead contact; a
  company's kind, sector and website; a person's health, schedule, roles, LP
  stage and contact details.
- **Profile**: the owner's notes, what a company needs (its open asks), how you
  met someone and what the assistant knows about them, and every link in the
  graph by name. Choosing one opens it in the same panel.
- **Activity**, newest first: every conversation with its notes and promises,
  intros, the stages the deal went through, asks taken on and closed. A deal and
  its company share one history.
- **People** (a company or a deal): who you know there and when you last spoke.

**Stage history.** `companies` holds only a deal's current stage, so every
change of stage also adds a row to `deal_moves` (company, stage, since when; no
stage when the deal is taken out), in the same transaction. Saving the same
stage again adds nothing, and undoing the assistant's move takes its row out.
The history starts with the stage each deal was at when this arrived: earlier
moves were never kept. The JSON export carries it.

## 4. The ramp

It arrives with the deal-flow tools (level 3), like Companies and Deals. LP and
deal-source columns wait for their own level.

## 5. Acceptance

- IN-1 Each link in section 1 appears for its data and for nothing else;
  another owner's records and archived records never do.
- IN-2 The slider shows exactly what had appeared by that day.
- IN-3 Hiding a kind hides its nodes and their links.
- IN-4 Search, sort, filter, columns and paging work on every table.
- IN-5 A node or a row opens its panel, and each link in it opens the next.
- IN-6 Below level 3 there is no Intelligence entry, and the page says when it
  arrives.
- IN-7 The page works on a phone without scrolling sideways.
- IN-8 The panel shows only the owner's records; its activity holds each thing in
  section 3, newest first.
- IN-9 Every way a deal's stage changes adds one move, and an undo leaves none.

## 6. Not in this pass

Rogo's Memory tab, Files (the app keeps none), pins, chat on a row, bulk edits and custom columns. Editing
in the table or the graph.
