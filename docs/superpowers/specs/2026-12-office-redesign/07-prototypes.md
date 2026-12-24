# Phase 5: the prototypes, how they scored, and which to build

*A copy of one file of the Tread review of December 2026, for the runs that build the office redesign (TYRE-517). Its links to pictures and to the review's other files are taken out. The pictures are in the review's report, https://claude.ai/artifact/5uEMhqQaKhvsmpQJ43xjFx, which only the owner can open, and the rest stays on the owner's PC until slice 20 is done. Its questions and decisions are answered by the rulings on TYRE-517, and `docs/implementation-order.md`, The office redesign, says which slice is which ticket.*

Written 22 to 24 December 2026. The prototypes are throwaway. They live in `prototypes/`, outside the product, and nothing in `web/`, `api/` or `db/` was changed.

**Build set Heron, with one page from set Wren: its list for Inspections.** On the 14 office tasks that were drawn again, today's app meets 36 of 138 measures, which is 26%. Wren meets 123 of 140 (88%) and Heron 105 (75%).

That is the set with the lower score, so the reason comes first. Each set had judges of its own. One pair was stricter about a menu item that both sets have, and about plain words. Marked by one rule for both, the gap of 18 shrinks to 8, and seven of those 8 are two phrases on Heron's first page. No person has tried either set. Heron is ahead on steps: all 14 tasks take 25 in it, against 29 in Wren and 63 today. The design review puts it higher too. Wren is ahead on how little a page holds that the task could do without, and in the accessibility check. Three fresh agents did the same jobs in both sets, and between them they preferred Heron on 20 of 21 questions, most of them without being very sure. [The whole case](#which-direction-for-each-page), with what speaks against it, is further down.

These scores come from language models. They say which pages are worth showing to people, and they do not say that people will cope. The test with real people is ready.

## What was built

Five pages, each in two directions, in Daylight and in Night shift.

| Page | The task it was chosen for | Score today |
|---|---|---|
| Today, the controller's first page | The landing page you asked for | Overview, critique 20 of 40 |
| Tyre problems | CTL-1, find and act on the most urgent tyre | 5 of 10 |
| Inspections | CTL-4, see who is late | 0 of 9 |
| Asking a driver for an inspection | CTL-3 | 0 of 10 |
| The truck page | The vehicle page you asked for. CTL-2, CTL-5, CTL-6, TEC-2, ADM-7 | 0 to 3 of 10 |

CTL-1, CTL-4 and CTL-3 are the three worst role and task pairs from session 1. Both directions open into the same second-level pages (tyres, one tyre, money, reports, spares, settings), which were built once so that nothing that moved leads to an empty page. They are scored only where one of the 14 tasks leads there.

**Set Wren: one list, one panel.** Everything that needs a person is a row. Pressing it opens what is needed beside the list, and the list stays.

**Set Heron: the truck, and the week.** The truck with its trailers is the unit of work. Inspections are a week you plan, the first page is a short briefing, and the truck page is its drawing.

The names mean nothing. They were picked so that nobody who scored a page could tell which one was preferred.

Both sets have the same first question for each role, the same words, the longest wait first, a driver to phone with a number, a problem that opens without losing the list, at most one blue button on a page, and the same second-level pages. This is where they differ:

| | Set Wren | Set Heron |
|---|---|---|
| First page | One list of the 12 trucks that need something. The picked one stands open beside it, with all it needs | Cards beside each other: the trucks that need work, the trucks that are late with each driver and number, and what drivers told |
| Tyre problems | One row for each problem, 10 to a page, with ticks for several at once | One truck at a time. Its problems are sorted by what has to be done, and its drawing stands beside them |
| Inspections | A list, the latest first, with who to phone and what the driver was asked | A week: one row for each truck, one column for each day |
| Truck page | The truck alone, and beside it the wheel or the form that is open. Inspections, old tyres and details are tabs | The truck with its trailers on one drawing, the facts beside it, and one story by date |
| A form | In the panel, where the facts were | In a side panel over the page |
| Knowing who is late | One press | None |
| A burst tyre off and a new one on | 10 steps | 8 |
| Six worn tyres of one truck | One form after the other, each from its own wheel | One after the other in one go. The day, the odometer and the place stay, and each tyre is saved by itself |

**Three things the build needs are not drawn.** A problem that was marked as fixed and is found again (N6). The server's own sentence for each refusal, because a prototype has no server and so knows only one. And the driver's photographs, because the test fleet has none.

## Before and after

The same 14 tasks, in today's app and on the new pages. A step is a press or a choice, on the shortest way that works. The score is how many of the ten measures the pages on that way meet.

| Task | Who | Steps today | Steps, Heron | Steps, Wren | Score today | Heron | Wren |
|---|---|---|---|---|---|---|---|
| Act on the most urgent tyre | Controller | 3 | 1 | 1 | 5 of 10 | **7 of 10** | 9 of 10 |
| Find out who is late, and who to phone | Controller | 6 | 0 | 1 | 0 of 9 | **7 of 10** | 9 of 10 |
| Ask a driver to inspect | Controller | 6 | 2 | 2 | 0 of 10 | **7 of 10** | 9 of 10 |
| Start a trip | Controller | 5 | 3 | 3 | 3 of 10 | **7 of 10** | 9 of 10 |
| Swap a burst tyre and log it | Controller | 13 | 8 | 10 | 2 of 10 | **7 of 10** | 8 of 10 |
| Find an inspection and take it out | Controller | 10 | 5 | 5 | 0 of 10 | **7 of 10** | 8 of 10 |
| Put right what a driver reported | Controller | 2 | 2 | 2 | 3 of 10 | **7 of 10** | 9 of 10 |
| Act on the most urgent tyre in one depot | Depot manager | 4 | 1 | 1 | 3 of 10 | **8 of 10** | 9 of 10 |
| See which tyres need work | Technician | 3 | 1 | 1 | 4 of 10 | **8 of 10** | 10 of 10 |
| Read how much tread a tyre has | Technician | 3 | 1 | 2 | 3 of 10 | **8 of 10** | 8 of 10 |
| Read what a driver wrote | Technician | 4 | 0 | 0 | 1 of 10 | **9 of 10** | 9 of 10 |
| See the money at risk and the total | Organisation admin | 1 | 0 | 0 | 4 of 9 | **8 of 10** | 9 of 10 |
| See if problems get dealt with | Organisation admin | 2 | 0 | 0 | 3 of 10 | **8 of 10** | 8 of 10 |
| See the money at risk, truck by truck | Fleet manager | 1 | 1 | 1 | 5 of 10 | **7 of 10** | 9 of 10 |
| **All 14** |  | 63 | 25 | 29 | 36 of 138 | **105 of 140** | 123 of 140 |

Taking the Inspections page from Wren changes none of these figures. That page is on the way of none of the 14 tasks in Heron, because the late trucks stand on its first page.

Today's 6 steps for "who is late" find one truck. Finding all five can mean opening 62 pages, because no page names them.

**The pictures, side by side.** Each is the first view of a desk screen, 1440 by 900, in Daylight. The same folders hold Night shift, a 1280 screen, a phone and the whole page.

| Page | Today | The new page | The other set |
|---|---|---|---|
| The controller's first page | Overview | Heron | Wren |
| Tyre problems | Exceptions | Heron | Wren |
| One problem | One exception | Heron | Wren |
| Inspections, and who is late | Units, the nearest page there is | Wren | Heron |
| Trucks and trailers | Units | Heron | Wren |
| One truck | One horse | Heron | Wren |
| One trailer | One trailer | Heron | Wren |
| One inspection | One inspection | Heron | Wren |
| The organisation admin's first page | Overview | Heron | Wren |
| The depot manager's first page | Overview | Heron | Wren |
| The technician's first page | Overview | Heron | Wren |

## What still misses its target, and why

Seven of the ten measures are met on all 14 tasks. On each task all three new readers pressed the right thing. No task takes more than one step too many. The next step is in the first view, there is one main button, and no page is taller than two screens. On the way of a task no serious fault was found, and no failure of WCAG 2.2 AA. Three measures still miss:

| Measure | Tasks that meet it in today's app | On the new pages | Can it be met? |
|---|---|---|---|
| Less than a fifth of the page is of no use to the task | 1 of 14 | 0 of 14 | No, and I would not try |
| The menu holds nothing that this role uses less than once a month | 0 of 14 | 6 of 14 | Yes, once a fleet manager has a sign-in of their own |
| No code, no jargon and no figure without its meaning | 0 of 14 | 1 of 14 | Yes, in the build. The new words are below |

**Less than a fifth of the page not needed.** The measure takes the worst page on the way and asks how much of it this one task could do without. The controller's first page answers three questions, and the truck page serves nine jobs. Whichever one you came for, most of the page is there for the others. On average a task could do without 82% of the page. Today that is 83%, so on this measure the new pages are no better. On five tasks it is 100%, because a form opens over the page and everything behind it then counts as not needed.

Only a page for each task would meet the target, and then people have more pages to find their way through. The driver's phone is built that way, and even there 2 of 7 tasks meet it. What the new pages do instead is stay short. The tallest one on the way of a task is 1.4 screens on average, against 9.9 today, and the next step is always in the first view.

**The menu.** Eight tasks miss it because of one item, Reports. Heron's judges said that a controller opens it less than once a month. Three people share the controller's sign-in for now (your decision 3), and two of them, the fleet manager and the stock person, do come for the reports. The agent who marked the menu once for both sets counted it as used, because the tyres that wear down soon are listed there. So it stays.

**Plain words.** The judges marked eleven phrases. Marked by one rule for both sets, the first six count and the other five do not. All eleven get new words, because each cost somebody a second look.

| The words | Where | In the build | Slice |
|---|---|---|---|
| "Never inspected, none of its 11 tyres is known" | The first page | "On the road and never inspected, so nobody knows how its tyres are" | 7 |
| "Ask all 18 drivers" | The first page | "Ask for 18 trucks, up to Tue 29 Dec" | 9 |
| "Where one was wrong, that one is large" | One inspection | "The lowest tread and the pressure of each tyre. A figure that is too low is larger" | 9 |
| "3 problems to watch change as well" | Before an inspection is taken out | Each problem by name, and whether it closes or comes | 9 |
| "25.0 mm, Not read yet" | The drawing of a truck | "25.0 mm when it was fitted" | 10 |
| "Filled in for you: today, mark not known" | The form for a change of tyres | "Filled in for you: the day, today". How the tyre is mounted has a line of its own, "Not known" | 10 |
| "Twins differ" | The drawing of a truck | One mark between the two tyres, "8.0 mm apart" | 10 |
| "94% of the pressures measured were right" | The first page | It moves to Reports, where the wanted pressure stands beside it | 7 |
| "is in 333 tyres that are off" | The admin's first page | "is in 333 tyres that came off a truck" | 7 |
| "9.0 mm", without saying that it is the lowest of three | The technician's list | "Lowest 9.0 mm", and all three when the tyre is open | 8 |
| "Tyres with no value yet, 41" above "Casings with no value yet, 35" | Money | Each with its reason beside it | 15 |

**On a smaller screen.** The target is set for 1440 by 900. At 1280 by 720, the smallest screen the office is built for, five steps on four tasks lie below the edge. Two of them are what a driver told the office, on the first page. One is the button that takes an inspection out. One is the tyre that goes on, in the form for a change of tyres. And one is a truck on the technician's page. Slices 7, 8 and 10 each ask for the first view at that size. The button that takes an inspection out stays where it is, because it is a rare step.

**What the last round still found.** The judges rated none of these as serious. The design review put two of them first: the tyres that a depot is short of, and the inspection that cannot be counted again. Each has a place, so that nobody has to find it twice.

| What it is | Where it goes |
|---|---|
| A trip starts with one press although tyres are urgent | Slice 10 names them before the press. Whether to refuse is question 8 in 11-open-decisions.md |
| The page says that a depot has 4 tyres of the 6 a truck needs, promises the same 4 to a second truck, and offers no way on | Slice 10 counts for all urgent trucks of the depot and names a depot that has enough |
| "33 found, 9 gone" opens all 29 closed problems | Slices 7 and 8 open the list of just those seven days |
| The box for the admin speaks of 10 problems, and its form starts with 37 | Slice 7. It starts with the 10 |
| An inspection is proposed for Friday 25 December | The app knows no holidays. A question for BAC |
| SBX-H15 was asked, did not do it, and is on the road. The page offers nothing | Its driver has the request already, so the next step is a phone call. Slice 9 names who to phone |
| Nothing says whether a driver has seen a request | Not planned. Nothing records it today, and it is worth a ticket if BAC says that drivers miss requests |
| Closing a problem, and taking an inspection out, have no "Undo" | Both are final on the server, and the page says so before the press. After taking an inspection out it offers to ask again (slices 8 and 9) |
| A technician who types the code of a tyre reads that nothing has that number | Slice 13. The truth is that they may not open it |
| Starting a trip that ends the driver's other trip has no "Undo" | Slice 10 says so before the press |

Smaller ones, for whoever builds the page. Escape does not leave "Move to another wheel". On the form that starts a trip, "Take it off now" saves at once, and Cancel then says "You have not saved this yet". An odometer that is refused gives another truck's figure as its example. Two links to trailers are 21 px high. On a phone the open tab has no name for a screen reader. At 320 px with wide letter spacing, "Say who you told" runs 10 px past the edge.

## Which direction for each page

**Build set Heron, and take Inspections from set Wren.**

| Page | Build | Why |
|---|---|---|
| The controller's first page | Heron | Three boxes answer the three questions of the morning without a press: which trucks need work, who is late, and what drivers said. Each late truck has a driver and a number beside it. This was the closest call. One of the three agents who compared the sets preferred Wren's single list |
| Tyre problems | Heron | It goes truck by truck, which is how the work is done. One press shows which tyres to change, which to pump up, who has what, and where they are. All three preferred it, and were 4 out of 5 sure |
| Inspections | **Wren** | What is left to do here is to ask the drivers nobody has asked. Wren's list shows them and ends on a named day. Heron's week is mostly empty boxes. All three found the list better for this, and the design review gave it 31 of 40 against 28. Who is late already stands on Heron's first page, and because of that the three still put Heron ahead on the question as a whole |
| Asking for an inspection | Both | For one truck, Wren's button: it names the driver and the day, and one press asks. For all of them, Heron's panel: it sorts the drivers by day, and says who is left out and why |
| One truck, and one trailer | Heron | The truck and its trailers stand on one drawing. Beside it are its problems, inspection, trip and odometer, and under it what happened, by date. Wren draws the truck alone, and each trailer is one page further. All three preferred Heron, and were 4 out of 5 sure |
| The list of trucks and trailers | Heron | The design review gave it 32 of 40 against 29. The three did not compare this page |
| The organisation admin's first page | Heron | Both answers stand in the headings: nobody is dealing with 37 of the 39 urgent problems, and R47,100.00 could be lost. One form gives the work out by depot. All three preferred it |
| The depot manager's first page | Heron | It is the controller's page for one depot |
| The technician's first page | Heron | Every tyre that needs work, with its wheel and its reading, and nothing to press first. In Wren each truck has to be opened. All three preferred it |

### Why not the set with the higher score

By the method you asked for, Wren wins, 123 to 105. Here is each way of comparing them, side by side:

| | Today's app | Set Wren | Set Heron |
|---|---|---|---|
| Measures met, by the method | 36 of 138 | **123 of 140** | 105 of 140 |
| The same, with the menu and the words marked once for both sets | not done | **125 of 140** | 117 of 140 |
| Steps, all 14 tasks together | 63 | 29 | **25** |
| Share of a page that the task could do without, on average | 83% | **66%** | 82% |
| Design review, average of ten pages, of 40 | 19.2 | 28.6 | **30.4** |
| Accessibility and build check, average of ten pages, of 20 | 16.0 | **19.6** | 18.3 |
| Preferred by three agents who did the same jobs in both, on seven questions each | not done | 1 of 21 | **20 of 21** |

Look at where the 18 points come from. Eight are one menu item, Reports, which both sets have. Heron's judges called it rare and Wren's judges called it used. Two more are words that one pair counted and the other let pass. That leaves eight. Seven of them are two phrases on Heron's first page, "none of its 11 tyres is known" and "Ask all 18 drivers", and both have new words in the plan. Nobody has scored the page with the new words. By my own arithmetic it would be 124 against 125.

In both sets every cold read was right, and no route has a serious fault or fails the accessibility check. The ten measures do not ask which of two such pages is better to work in, so three fresh agents did the same jobs in both and chose. Each of them wrote that Heron thinks in whole trucks with their trailers, the way a fleet office works, and that what Wren does better can be added to it. Two of them added that the other way round is harder. That decided it for me.

**What speaks against it**

- Wren meets more measures, by either way of counting.
- The 20 of 21 is weaker than it looks. Six of those 20 answers were 4 out of 5 sure, ten were 3 and four were 2. Three of the 20 are about who is late, where this plan builds Wren's page. And the three agents are one kind of model, so they may well share one taste.
- Wren has one pattern on every page, a list with a panel beside it. Learn one page and you know them all. In Heron some forms slide over the page, some questions come in a box in the middle, and a truck is a page of its own.
- Less of a Wren page is about something else, 66% against 82%.
- Wren came out cleaner in the accessibility check. Neither set fails on the way of any task.
- That a fleet office works truck by truck is what the agents and I believe. Nobody at BAC has said so yet. The test script now asks.
- Heron asks the server for one answer more, the list of trucks that have problems (slice 8). The order of the slices and the dates are the same for both.
- I leaned towards Heron before the last round was scored. No agent that scored or compared the sets was told, and you should know it.

If you would rather have Wren on every page, that is question 9 in 11-open-decisions.md. You can change your mind until slice 7, the first one that builds a page. Before that only the drawings in Tread follow the choice (slice 1).

### What the build changes on the drawings

The build does not copy the drawings as they are. The number says how many of the three who compared the sets asked for a change. "Review" means that the design review did.

| Page | What changes | Slice |
|---|---|---|
| The controller's first page | After "I'll deal with SBX-H16" the page stays where it is, as in Wren. In the drawing it jumps to Tyre problems (3) | 7 |
| | What drivers told you stands above the late trucks, so that a complaint about brakes is in the first view of a small screen (2, review) | 7 |
| | A truck that stands in both boxes says so (3) | 7 |
| | "Good to know" keeps two of its six lines (1, review) | 7 |
| | It says when the depot has too few tyres for a truck, before anybody takes the work on (2) | 10 |
| Tyre problems | A search that finds a truck, a trailer or a tyre (3) | 8 |
| | The new pressure of each tyre when it is marked as fixed (3) | 8 |
| | A line on top with how many problems nobody has, and how many have waited too long (3) | 8 |
| | What the driver wrote stands above the truck's problems (3) | 8 |
| | The first tyre to work on is in the first view of a small screen (3, review) | 8 |
| | A button for several tyres names what it leaves out, such as the two that Chantal Steyn has (2) | 8 |
| | What is marked as fixed has a tab with its number (2) | 8 |
| | Tyres and problems are counted apart, "3 problems on 2 tyres" (2) | 8 |
| | Several trucks can be given to one person in one save (3). This one can wait | 8 |
| Inspections | "20 of 29 tyres measured". Heron says "All 20", and nobody sees that trailer SBX-T04 was left out (3) | 9 |
| | The list, and the button that asks for all, name their last day (3) | 9 |
| | What came in can be narrowed to those with a note, those that are not complete, and those that no longer count (2) | 9 |
| | The late ones and the others each get a heading, and a row that cannot be ticked says why (review) | 9 |
| Asking a driver | One press on a button that names the driver and the day, with "Someone else, or another day" beside it (3) | 9 |
| | After that, the next truck and "Take the request back" in the same place (3) | 9 |
| One truck | "Change this tyre" in place of "Take it off", with one line that says when to use it (3) | 10 |
| | Typing part of a tyre's code, in place of a list of 35 (3, review) | 10 |
| | "I'll deal with this tyre" and "Give it to someone" at the tyre itself (3, review) | 10 |
| | The form says beside its button how many answers are missing (3, review) | 10 |
| | What happened stands higher up and opens with the last month (3) | 10 |
| | The day the tyres were measured, above the drawing (2). About when a tyre will have to come off (2). "Start a trip" beside the truck's number (2) | 10 |
| | Two tyres that do not match are marked once, between them, with the gap (review) | 10 |
| Organisation admin | The form starts with the 10 problems that the box beside it speaks of (3) | 7, 8 |
| | What could be lost on each truck (3) | 15 |
| Technician | One list in one order, the trucks that are not on a trip first, and the same order on Tyre problems (3) | 12 |
| | Where each truck is, how many tyres it needs and how many the depot has (3) | 12 |
| | "21 urgent problems on 19 tyres", in the heading and in the menu (3) | 12 |

**One wording for each act.** Where the two sets had different words, these stay: "Give it to someone", "Change this tyre", "Stop counting these readings", "did the last inspection", and "position 3" before the name of the axle. Both sets say in places that a driver "usually drives" a truck. The app does not know that, so the build does not say it (slice 5).

### Suggestions that are not in the plan

The design reviews of the two sets hold 210 points. Most are small and went into the slices or into the third round. These sounded good, and I left them out:

| Suggestion | Why not |
|---|---|
| Put the worst tyre first, and not the longest wait | Every tyre on that list is past the fleet's own limit. The agreement counts the 48 hours from the day a problem was found |
| A button on every row of the first page | Eight equal buttons take away the one that says where to start. A press on the row opens that truck, with its button |
| One sheet for all the tyre changes of a visit | One refusal would then hold up all of them. Slice 10 goes from one tyre to the next and keeps the day and the odometer |
| Only the driver's wheel numbers, everywhere | You ruled that the driver keeps their own (U145). The office shows both |
| "Undo" after a problem is closed, or after an inspection is taken out | The server treats both as final, so that history cannot be rewritten. The page says so before the press |
| Colour for two tyres that do not match | Neither tyre has to be bad (rule S2-1) |
| Hold a truck that stands as "In the workshop" | The server lets it go today. It is part of question 8 |
| Change a trailer's truck on the trailer's own page | It comes with slice 18, on the truck |

## Where everything went

The build takes the column of set Heron, and set Wren's for everything on Inspections.
<!-- WHERE -->
63 things from today's pages, each looked up in both sets by a script that opens the new page and reads its words (`prototypes/tools/where-check.mjs`). Every one was found where the table says.

**From today's first page**

| What | Set Wren | Set Heron |
|---|---|---|
| Money at risk on running tyres | Today | the same |
| What that sum rests on: invoice, audit, not valued | Reports, Money | the same |
| Money at risk on spares | Reports, Money | the same |
| What all tyres are worth, tread and casing apart | Reports, Money | the same |
| How many tyres are not valued | Reports, Money | the same |
| Open problems, urgent and to watch | Tyre problems | the same |
| Running tyres and spares below the removal threshold | Reports, Money | the same |
| Trucks and trailers never inspected | Inspections | the same |
| Trucks and trailers with no inspection planned | Not drawn. The prototype gives every truck a weekly plan. Slice 6 sends which ones have none, and slice 9 names them on Inspections | the same |
| Late inspections | Inspections | the same |
| Trucks and trailers not seen for long | Inspections | Trucks and trailers |
| What drivers reported that differs from the record | Truck page | Today |
| How often pressures were right, by band and period | Reports, Pressures | the same |
| Tread left, by band | Reports, Tread left | the same |
| Tyres due off in the next 30 days | Reports, To take off soon | the same |
| Tyres that wear unevenly | Reports, Uneven wear | the same |
| Every spare with its tread and when it was read | Reports, Money, See all spares | the same |
| Filter by depot | Today | the same |
| Filter by operating group | Trucks and trailers | the same |
| The period of the pressure figures | Reports, Pressures | the same |
| When the figures were read, and Refresh | Today | the same |
| First-day set-up progress | Today | the same |

**From today's truck page**

| What | Set Wren | Set Heron |
|---|---|---|
| The drawing with the tyre codes | Truck page, Tyre code | the same |
| Registration | Truck page, Details | Truck page |
| Axle layout | Truck page, Details | Truck page |
| Why the axle layout is locked | Not drawn. The build keeps today's sentence in the form that changes the details | the same |
| Home depot, operating group | Truck page, Details | Truck page, Change details |
| Description, body type, unit descriptor, tags | Body type stands with the kind of truck. Description, unit descriptor and tags are empty on all 62 vehicles of the test fleet and are not drawn. The build keeps them behind the button that changes the details | the same |
| Status, and changing it | Truck page, Details | Truck page, Change details |
| Tyres on record of tyres expected, said when one is missing | Truck page, as soon as one is missing | the same |
| What it pulls | Truck page | the same |
| Who drives it now and since when | Truck page | the same |
| Start a trip | Truck page | the same |
| End a trip | Truck page | the same |
| Odometer readings over time | Truck page, Details | Truck page |
| Add an odometer reading | Truck page, Details | Truck page |
| Rotate | Truck page, the tyre pressed | the same |
| Schedule an inspection | Truck page | the same |
| Open inspections | Truck page | the same |
| Every inspection, newest first | Truck page, Inspections | the same |
| Tyres that were on it before | Truck page, Taken off | Truck page, Tyre changes |
| Fit a tyre, take one off | Truck page, the tyre pressed | the same |
| A void inspection | That inspection | the same |
| The driver's note about the truck | That inspection | the same |
| The driver's photographs | Not drawn, because the test fleet has no photographs. The build keeps the photo shelf on the inspection's page (slice 9) | the same |

**From today's exceptions**

| What | Set Wren | Set Heron |
|---|---|---|
| Filter by severity | Tyre problems | the same |
| Filter by rule | Tyre problems | Tyre problems, Filter |
| Assigned to me | Tyre problems | the same |
| Closed ones, with how each ended and when | Tyre problems, Closed | the same |
| What happened to a problem so far | The problem, open | the same |

**From the other pages**

| Today's page | What | Set Wren | Set Heron |
|---|---|---|---|
| Units | The list of trucks and trailers, with search | Trucks and trailers | the same |
| Rigs | What pulls what | Trucks and trailers | the same |
| Rigs | Take a trailer off a truck, or put one behind it | Truck page, Details | Truck page, Change trailers |
| Fitments | Which tyre is on which wheel, for every truck | Tyres, On trucks | the same |
| Fitments | Since when a tyre is on its wheel | Truck page, the tyre pressed | the same |
| Tyres | Tyres in stock | Tyres | the same |
| Receipts | Deliveries waiting for a price | Tyres, Deliveries | the same |
| Receive tyres | Receive a delivery | Tyres | the same |
| Retreads | Tyres at the retreader | Tyres, At the retreader | the same |
| Fleet settings | The fleet's rules | People and settings, behind your name, Fleet rules | the same |
| Add a user | Give somebody access | People and settings, behind your name | the same |
| Add a unit | Add a truck or trailer | Trucks and trailers | the same |
| My inspections | Inspections an office person has to do | Not in the menu until BAC says that office people inspect. The driver's own page still works (NV8). The test script asks BAC: "Do you ever check a truck's tyres yourself?" | the same |
<!-- /WHERE -->

## What the redesign asks of the server

These are the answers that the recommended pages need. Set Wren would need the same ones, except the list of trucks that have problems. Each one is in a slice of the plan, with its shape. Nothing here changes who may see what: every new answer is narrowed to the person's fleet and depots, as today's are.

| What the page needs | What the server gives today | Slice |
|---|---|---|
| Which trucks are late, by how much, who to phone, and when each is next due | A number. Finding the five by hand took 62 requests | 6 |
| The trucks that need somebody, the longest waiting first, in one answer | 276 single problems, in order of truck number | 7 |
| Who read a driver's note and passed it on | Nowhere to write it down | 7 |
| The readings behind a problem, for both tyres of a pair | One sentence, and a link to an older inspection | 8 |
| The trucks that have problems, with how many, since when and who has them. A search finds a truck, a trailer or a tyre | 276 single problems at once, in order of truck number, and no search | 8 |
| Closed problems, 25 at a time, and those of the last seven days | All of them at once | 8 |
| Nine problems on one truck taken, given or marked fixed in one save, each with a note of its own | One at a time. "Acknowledge" leaves the problem with nobody | 8 |
| Every driver that nobody has asked yet, asked in one save | One truck at a time | 9 |
| What drivers sent in, newest first, for all trucks | One truck at a time | 9 |
| A weekly schedule that somebody can change, and a request that can be taken back | The database has both. No page and no route reaches them | 9 |
| A tyre off and another on in one save | Two saves, with the odometer typed twice | 10 |
| One tyre moved to an empty wheel in one save | Three saves: off, back to stock, on | 10 |
| A tyre that is moved keeps its problem | The problem closes, though the tyre is as worn as it was (N4) | 8 |
| A problem that was marked as fixed and is found again comes back | It stays "fixed", with new figures, and nobody is told (N6). The prototypes do not show this case, because the test fleet has none | 7, 8 |
| A worn tyre that was taken off by mistake and put back is on the list again | It stays off every list until the next inspection (N8) | 8 |
| "Undo" after a trailer was taken off because a driver reported it | The server has both steps. No route joins them | 7 |
| "Undo" after a change of tyres | Four saves, and the history never says that it was a mistake. TYRE-214 covers it, and you closed that until after the pilot | After the pilot |
| The tyres in stock that fit this wheel, with their tread | The whole register, 439 KB, and no tread for a tyre in stock | 10 |
| About when one tyre will have to come off | A list for the whole fleet, as far ahead as the fleet has set. It takes a second | 10 |
| The money at risk on each truck | Each tyre one by one, and a total for the fleet. The app never adds up money itself, so the server has to | 15 |

The second-level pages need more: which truck a fitted tyre is on, a list of people, the rules the settings page leaves out. Those are in slices 12 to 17.

**Six things in the prototypes go further than the first build.**

- Both sets offer "Undo" and "Take this change back" after a change of tyres. The first build says before the press that a change cannot be taken back.
- Both open a driver's report again when somebody undoes the answer to it. The server keeps one answer for each report, for good, so in the build it stays answered. If the trailer is still not there, the next inspection says so.
- Both name a truck's usual driver in places. The app knows who has a truck out now and who inspected it last, and the build says that.
- Heron has a form that puts all tyres of a new truck in at once. That needs a ticket of its own, and I would wait and see (`10-plan.md`, "Left out on purpose").
- Heron's form for giving work to somebody has a field for a few words to them. The server keeps no such words, so the build leaves the field out.
- Both show a depot manager and a technician the tyres of every trailer behind their trucks. The server shows a trailer only to the depot it belongs to, and the build keeps that. Such a trailer then has its number on the drawing and nothing else. Whether that fits BAC is a question for slice 12.

**Already there, and only never shown.** Every figure in the new problem sentences, such as "3.0 mm left, take off at 4.0 mm". How many days a tyre has been at the retreader. The depot a tyre goes back to, which the page never asks for.

## Where it leaves Tread

Both sets are drawn with Tread's own parts, colours and type, in both themes. Of the 99 rules that session 1 marked keep, 80 hold as they are written. The other 19 get new words, because testing broke them. Ten of those that hold are left out by one prototype or the other, and still have to be built. `08-tread-rules.md` has the wording of every rule, and sections 11 and 12 are about these. The ones you will notice:

| On the new pages | Tread today | Why it changes | Rule |
|---|---|---|---|
| A problem opens in its truck, with the list of trucks beside it. The address changes with it and can be shared | It opens in a sheet over the list | The list stays in view, so nobody loses their place. Your decision 5 | CM3 |
| An urgent row has a red icon and red words | A filled red badge | Eleven filled badges under each other were louder than the one blue button | CM17, CM21, PR1 |
| Two tyres that do not match say "Twins differ", without a colour. The build marks the pair once, between the two, with the gap: "8.0 mm apart" | Both are amber | Neither of them has to be bad. In the test fleet 173 of 273 problems are such pairs | S2-1 |
| Readings are three figures with their names | Three boxes | Boxes look like fields to type in | CM9 |
| The blue button is the next step for what is open | "Remove the tyre", also on a healthy tyre | It pushed people towards taking good tyres off | PR4 |
| A step that cannot be undone is asked where its form stands | Always in a dialog | A dialog hides the list and the drawing that the choice is checked against | CM2, CM18 |
| A menu of three to six items, no headings, "39 urgent" and "5 late" | Groups with headings, and bare numbers | The judges counted a bare 39 and 5 as figures that nobody explains | NV2, NV16 |
| The line that says it is saved names what changed, and holds "Undo" where the server can take it back | No rule | About ten places print a plain line today, and nothing can be taken back | OF11, S2-3 |
| A figure that looks wrong is asked about once | No rule | Today's forms take 412,000 km for a truck that was at 232,500 km | S2-4 |
| The first page leads with the work, and the money is one line on it | It leads with the money | Question 2 in `11-open-decisions.md` | OV1, OV6 |
| The truck and its trailers stand on one drawing, and what happened to them is one list by date | The truck, with tabs for inspections, history and details | What happened to a truck is one story. In three tabs the reader has to put it together, and all three agents who compared the sets said so | VE1, VE3 |

**Parts that Tread does not have, and both sets had to make:** a list with a real link in each row, so that a screen reader hears it (N2). Pages of a list, a search box, and headings that sort. A panel that asks before it throws away what was typed. A field for a tread or an odometer, with the last figure one press away. The question about an odd figure. A day picked by its name. They go into `web/src/ui/` first, in slices 4, 8 and 10, and every page uses them from there.

## How the scores were made

The ten measures and their targets are session 1's, from `02-scorecard.md`, unchanged. The figures for today's screens are session 1's too, except the cold reads, which were done again.

**Cold reads.** A reader who had never seen the app got one picture of the first view, with no address bar, and one sentence saying who they are and what they want. They named the one thing they would press, how sure they were, and what they expected next. Three readers for each question. The right answers were written down before anyone read, in `evidence/session2/scoring/key-rules.md`, and the readers were never told whether they were right.

- Session 1's readers answered about today's screens only. To compare fairly, **twelve new readers answered the same questions on today's screens**, with the same words and the same model as the readers of the new pages.
- They were right 3 times out of 3 on 23 of the 27 questions that have a right place to press today. Session 1's readers managed 21.
- **Three readers are not a steady measure.** On one unchanged picture, one group was right once and the next group three times. A single question that moves by one reader proves nothing. The total over 36 questions means more.
- The folder of pictures had a neutral name. A first attempt gave the review away in its path, and was thrown out.

**Judged measures.** Two agents who had not designed the pages, and were not told there was a preference, scored each one apart. A third settled each difference and wrote down why. A fourth tried to lower or raise every fault rated serious.

**Measured ones.** Page height, filled buttons and what is in the first view come from a script in installed Chrome (`prototypes/tools/shoot-set.mjs`). It finds the blocks of a page by its structure and not by class names, because the two sets name things differently.

**What the scores are not.** The readers and the judges are language models. They read faster than people, they do not get tired, and they know a great many websites. A page they fail is very likely to fail people. A page they pass may still fail people. `06-bac-test-script.md` is the test that counts, and it takes 30 minutes a person.

**What changed before anybody scored a page.** On 23 December I checked the plan against the server's own functions, and both sets turned out to promise things that the server refuses. A page that promises too much would have scored too well, so both were corrected first.

- No trip starts while an inspection is due or late (your ruling U148). Both sets had let SBX-H05 leave, nine days late. The job "start a trip" now uses SBX-H04, which may leave, and the late truck's page says why it may not.
- A problem cannot be given to a technician (U264).
- A trip takes every trailer that is on record behind the truck. It can only add a free one.
- A tyre that goes on needs its tread and how it is mounted. One that comes off needs its tread.
- "Outer, centre, inner" is written only where the side of the tyre is known.

An agent that had designed neither set then compared every save in both sets with the function that would receive it (`evidence/session2/rules-check.md`).

**Three rounds.** Both sets were scored, improved, scored again, improved, and scored once more. Every round had new readers, new judges and new reviewers, with the same questions, rules and prompts, word for word. The agents that improved a set got the faults found in that set, and did not hear how the other one did. I knew both. In the third round I made some of the repairs myself: the parts that both sets share, and what Heron's accessibility check had found after its agent was done. A fault in a shared part was put right in both. Before the third round was scored I already leaned towards Heron on most pages. None of the agents that scored or compared the sets was told.

| Measures met | Set Wren | Set Heron |
|---|---|---|
| Today's app, the same 14 tasks | 36 of 138 | 36 of 138 |
| First round | 86 of 140 | 93 of 140 |
| Second round | 107 | 101 |
| Third round | **123** | **105** |
| Third round, the menu and the words marked once for both sets | 125 | 117 |

**The two pairs of judges were not equally strict, and that is what the last row is for.** Each set had its own two judges. In the third round the controller's menu was the same in both sets, word for word. Wren's judges said a controller uses all six items. Heron's judges called Reports rare, which cost that set 8 points. Plain words went the same way. "To watch" was counted in Wren and let pass in Heron, and "Twins differ" the other way round. So one more agent listed such words in both sets, and another decided by one rule for both what counts. Neither knew the scores. The gap shrank from 18 points to 8.

I kept the method's own result in the scorecard, because it is the method you asked for and the lower figure for both sets. The figures marked alike are only used to compare the two sets with each other. Nobody marked the first two rounds alike, so read the columns there from top to bottom and not across.

**Side by side.** Session 1's method has no step that compares two designs. At the end three more agents did that. Each did the same jobs in both sets on seven pages, and said which one is better for it, how sure they were, and what the better one should take from the other. They were told nothing about who made what or how either had scored.

**Which models.** The readers were Sonnet 5.6 on medium effort. The judges and reviewers were Opus 5.6. In the first two rounds they ran on this chat's own level, the highest, because I had not set one. You pointed that out on 23 December. From then on each got a level by name, which was high for the third round. So a point or two between the rounds can come from that.

**Were the two judges of a set really apart?** They worked alone, and no record of one names the other. In the third round Wren's two judges named the same parts of a page as not needed on 17 of 27 pages, and were one part apart on 10 more. They gave the same mark 243 times out of 290, and counted the same steps on all 14 tasks. Heron's agreed on 10 of 26 pages and were one part apart on 12 more, gave the same mark 238 times out of 290, and counted the same steps on all 14. A third agent settled each difference and wrote down why.

**A harder accessibility check than today's pages got.** Session 1 did not try two rules on the office's pages: that a page survives the reader's own text spacing (WCAG 1.4.12), and that a press can still be called off before the mouse button is let go (2.5.2). The new pages were tried on both. In the first round 17 of 55 pages failed on these two and on nothing else, 14 of them in Heron. The tables use the checks that today's pages got. In the third round no page on the way of any task fails either rule, so both ways of counting give the same figure.

**Slips found on the way.**

- The script that takes the pictures moved every page to its top first. In Heron, an address that names one problem opens at that problem. The script now takes what a person sees on arrival. This came out before anybody scored.
- The first table took session 1's cold reads for today's app, although new readers had read those pages since. With the new reads today's app has 36 passes, and with the old ones 33.
- In the second round Heron's accessibility checker opened every form in a very low window, and Wren's did not. I measured both. Wren's own panels pass, and a form that both sets share fails. So Wren counts 107 there and not 108.
- In the third round each fault that one set's checker found was looked for in the other set as well.
- Heron's third scoring was begun twice. My longer wording had pushed the drivers' reports out of the first view. I found it before anybody had written a mark, put it right and started afresh. Wren's page for the organisation admin had the same kind of slip. There the judges found it, and it costs that set one point.

## What was invented

The data is Sandbox Fleet's own, read from the review copy of the database, and its totals match the app's. No other fleet's row is in it. These things were changed or added, because the test data does not hold what the pages need:

- **The clock stands still** at 16:00 on Tuesday 22 December 2026.
- **Names.** Sandbox has a handful of test users. Each truck was given one usual driver, and 15 more drivers were invented. The office people are Naledi Smit and Chantal Steyn (controllers), Thandi Mokoena (organisation admin), Riaan Pillay (depot manager) and Bongani Adams (technician).
- **When each problem began.** The test data raised nearly all on one day. Each now begins at the first reading in a row that shows it, and none before 24 November.
- **Late inspections.** On five late trucks and their trailers, the past was moved so that the last inspection falls one week before the due date. SBX-H01 moved back by one day.
- **Every reading belongs to an inspection.** In the first round 162 of the 3,844 past readings stood on a day on which nobody had inspected that truck. In the second round each one comes from the inspection that took it. Trucks with a worn tyre have their older inspections two weeks apart.
- **Tread that wears.** Past readings of worn tyres fall step by step, where the test data jumped. Ten worn tyres had gone on only weeks before their last reading, which no road can do. They now went on on 10 October 2025, and the tyre before each came off that day.
- **One driver's note**, on SBX-H01: "Brakes pull to the left when I stop. Worse when the trailers are empty."
- **Phone numbers,** in the second round: 099 555 01 and two more digits. The app keeps none today (question 7 in `11-open-decisions.md`).
- **Work in progress.** Three problems are with Chantal Steyn, one of them marked fixed, and one is with Naledi Smit.
- **Closed problems.** The test data raised every problem on one day, so none had ended. The first two rounds showed three closed ones. For the third, 29 were worked out from Sandbox's own inspections and tyre changes since 24 November, the way the server would have closed them: 14 worn tyres that came off, and 15 low pressures that the next inspection found put right. Two of those low pressures are made up, on SBX-T12 and SBX-H13. The later pressures are real.
- **Three older pressures.** Three tyres that are very low now were very low at the inspection before as well. That older pressure was put right, so that every urgent problem of a truck begins with its newest inspection.
- **Renamed.** HORSE is SBX-H21, LINK6 is SBX-T41, and the SBVOL tyre codes became SBX codes, so that no test name shows.
- **A next due date** for every truck, one week after its last inspection. The server knows this and does not send it.
- **A trailer's depot** is its truck's. In the test data 21 of the 40 trailers behind a truck belong to another depot. That is why a depot manager's money at risk is R19,387.50 on the new page and R12,975.00 in today's app.

Most of the 273 problems are pairs of tyres that differ, 173 of them, because the test data wears tyres at random. In the acceptance set, which holds readings that somebody took, it is 1 of 19. A real list will be shorter. Today's app shows 276 for the same fleet: three of its problems about pairs name a tyre that was already replaced (N3 in `evidence/session2/spot-check.md`), so the prototypes leave those three out.
