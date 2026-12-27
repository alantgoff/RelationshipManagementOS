# Spec 0009: Intelligence

One tab that shows the whole network at once: as a graph of people, companies
and deals, and as tables you can search, sort and filter. Modelled on the
Intelligence tab in Rogo. The other pages say what to do next; this one is for
looking something up and seeing how it all connects. Nothing here needs a
model, and nothing here writes: every name opens the page where it is edited.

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
centres it, dims what it is not linked to, and opens a panel with its facts and
its links by name, each of which can be chosen in turn. Labels never overlap:
the best connected win.

## 2. The tables

People, Companies and Deals, each with search over every column, sort by any
column (unknown always last), filters, a choice of columns (remembered in this
browser), and pages of 25, 50 or 100. People and Companies start with the most
recently updated, Deals in pipeline order.

## 3. The ramp

It arrives with the deal-flow tools (level 3), like Companies and Deals. LP and
deal-source columns wait for their own level.

## 4. Acceptance

- IN-1 Each link in section 1 appears for its data and for nothing else;
  another owner's records and archived records never do.
- IN-2 The slider shows exactly what had appeared by that day.
- IN-3 Hiding a kind hides its nodes and their links.
- IN-4 Search, sort, filter, columns and paging work on every table.
- IN-5 Choosing a node lists its links, and each opens the next.
- IN-6 Below level 3 there is no Intelligence entry, and the page says when it
  arrives.
- IN-7 The page works on a phone without scrolling sideways.

## 5. Not in this pass

Rogo's Memory tab, pins, chat on a row, bulk edits and custom columns. Editing
in the table or the graph.
