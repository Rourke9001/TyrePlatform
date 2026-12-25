# Tread: the new rules, written out

*A copy of one file of the Tread review of December 2026, for the runs that build the office redesign (TYRE-517). Its links to pictures and to the review's other files are taken out. The pictures are in the review's report, https://claude.ai/artifact/5uEMhqQaKhvsmpQJ43xjFx, which only the owner can open, and the rest stays on the owner's PC until slice 20 is done. Its questions and decisions are answered by the rulings on TYRE-517, and `docs/implementation-order.md`, The office redesign, says which slice is which ticket.*

Written 22 December 2026, sections 11 and 12 on 24 December. Session 1 marked every one of Tread's rules keep, change, missing or remove (03-tread.md). This file writes the wording for the 36 to change, the 28 that are missing and the 3 to remove. Five more rules came out of testing the prototypes. They carry the mark NEW and ids that begin with S2.

Of the 99 marked keep, 80 stay as they are. The other 19 were followed at first and then broken for a reason that testing showed. Section 11 gives their new wording. One of the 80, TK4, was marked change until session 2: it asked for a plain zero in money, and none of the app's six font files has one.

The owner approved these rules on 24 December 2026. Where two sources differ, the first of these wins: an answer of the owner's, this file, the ticket, the drawing. For a colour, a size or a font, `web/src/theme/tokens.ts` wins.

**Reading a row.** "Say" is the text to put into Tread. "Because" is the fault it stops. Ids are session 1's, so each can be traced back.

## 1. How to build an office page

| Id | Mark | Say | Because |
|---|---|---|---|
| OF1 | MISSING | **A page answers one question.** At 1280 by 720 the answer and the next step are in view without scrolling. What follows runs in the order this person needs it. Aim for about two screens. What is used less goes behind a tab or a link. | The truck page is 6.7 views tall and holds nine jobs. The first page is 5.9 |
| OF3 | MISSING | **Show the page early.** Take screenshots at 1440 and 1280, with data, with none and with too much, and put both themes in the pull request. Draw a page first only where no page built on these rules (slice 7 or later) has the pattern. | Tread draws 5 of 17 office pages, and the other 12 went their own way |
| OF4 | MISSING | **A figure the requirements ask for has a home. It need not be the first page.** On the first page it gets one line, its number and a link. The full list or chart is on its own page. | Five required panels had no home, so the old stack stayed. One table of 60 spares is 54% of the first page |
| OF16 | MISSING | **What to leave off.** A column earns its place by helping somebody choose a row. The rest goes on the thing's own page. Decide from the job, not from how the test data looks. The columns are the same for every fleet. | "Retreads" is 0 on all 960 tyre rows. "Sidewall code" is empty on 925 |
| PR1 | CHANGE | **Quiet when fine, loud when not, and only one thing may be loud.** In a list only urgent rows are red: a red icon and red words, and no filled badge. "Watch" is a small icon and a plain word. On the picture of a truck only Urgent is a solid tile. Watch is pale, and the tile says what is wrong, "Too low" or "Getting low", and not only how bad it is. A part with nothing to report is one line. | 40 red badges drown among 236 amber ones. A truck with nothing urgent showed ten amber tiles, and 23.0 mm marked "Watch" explains nothing (F35) |
| S2-1 | NEW | **Colour is about the tyre itself.** Two tyres that do not match get no colour for it, on the drawing or in a list. The drawing marks the pair once, between the two, with the gap: "8.0 mm apart". A press on either tyre gives both treads. A tyre that is marked as fixed has no colour until somebody reads it again. | Neither tyre of a pair has to be bad. In the test fleet 173 of 273 problems are such pairs. They turned good tyres amber. Without the colour, "Twins differ" on both tyres still filled the drawing |
| S2-2 | NEW | **A view colours what it shows.** In the view of treads the colour comes from the tread, in the view of pressures from the pressure. | An amber tyre stood above a pressure that was fine, and nothing said why |
| CM8 | CHANGE | **A card groups one topic that is read or done as a whole.** Not a list, not the only thing on a page, never inside another card. | The truck page is eleven cards |

## 2. Lists

| Id | Mark | Say | Because |
|---|---|---|---|
| OF5 | MISSING | **A list fits at 1280 with no sideways scroll, seven columns or so.** First the name of the thing, then how it is doing, then who has it or what to do. What does not fit goes to the panel or the thing's own page. | Tyres has 15 columns and hides the money and the buttons off the right edge |
| OF6 | MISSING | **A list says how it is ordered**, in words beside its count: "39 urgent, longest waiting first". Where people look things up another way, that heading sorts, and shows that it does. | No heading sorts on any page |
| OF7 | MISSING | **A long list is paged**, with the count of all rows and the rows that matter most first. The shared list part sets the size of a page. The server does the paging where a list grows with tyres or with time. | 960 tyres make 240 screens |
| OF8 | MISSING | **A list somebody has to look through has a search box** that works while you type and finds the number painted on the truck or tyre. The shared list part decides when it shows. A few filters, each in plain words with its count. Filters live in the address, so a filtered list can be shared. "Clear" shows as soon as one is on. | Fitments has 580 rows and no way to find one |
| OF17 | MISSING | **On a desk every row is about the same height**, which the shared list part sets, and dates and numbers never wrap. Under 640 px a row becomes a card. | Rows grow from 69 to 135 px as the screen gets smaller |
| CM3 | CHANGE | **A row opens beside its list.** The list stays, the address changes, and the address works when it is shared. The panel has "next". On Tyre problems the list is of trucks, and a problem opens in its truck. Below 1024 px the panel becomes a page with a way back. A long history, such as a tyre's, keeps its own page. | Decision 5. Today every problem means leaving the list and coming back |
| CM4 | CHANGE | **At most one button in a row**, the next step for that row, in the last column, in the secondary look. Never a field. | The ban on every button is out of date: a transfer starts from its register row, and row forms open in dialogs. And Tread gives no limit |
| ND1 | MISSING | **Trucks and trailers:** number, how it is doing in one word, what is wrong, who has it, depot, last inspection. | The list says how many tyres are fitted and nothing about their state |

## 3. Forms and buttons

| Id | Mark | Say | Because |
|---|---|---|---|
| OF2 | MISSING | **A form opens when somebody asks for it.** Up to three fields: a dialog. Four to ten: a panel at the side, with what it is about still in view. Something new, such as a delivery: its own page. | Five homes for a form today. The truck page keeps up to 25 fields open |
| OF9 | MISSING | **One column, in the order people know the facts.** Ask only what the save needs, and group a long form under headings. Fill in what the system knows and say where it came from. A figure that somebody has to measure starts empty, with the last one and its day beside the field. Never choose for somebody. The button names the result, Cancel stands beside it. An error stands at its field, and the first one gets the focus. What was typed survives a save that did not work. | "Add a unit" starts with an axle layout already picked that nobody chose |
| PR4 | CHANGE | **The main button is the next step for this thing in its present state**, as the server says it. Never a removal. If two steps are equal, neither is main. | Tread makes "Remove the tyre" the main button even on a healthy tyre |
| CL1 | CHANGE | **The main button is Tread's blue for every fleet.** The fleet's colour stays on the frame: the logo, the menu mark and the phone's bar. | The pilot fleet's own colour is red (`#E2202A` in the seed data). Its "Start trip" would look like a danger button and like an urgent tyre |
| CM10 | CHANGE | **A dialog is for a short confirm, or for up to three fields about one row.** It names the truck, tyre or person. It cannot be closed while it saves. | The owner moved row forms into dialogs on 12 December 2026 and the note does not allow it |
| CM26 | MISSING | **Dates:** "Today" and "Yesterday" as buttons, then the browser's own date box for the rest. Once picked, the day is written in words: "Friday 25 December". | No rule, so every form uses a bare date box |
| RC2 | CHANGE | **Never promise a code before the save.** Say "You get 12 new codes when you save". | Two people receiving at once could be promised the same codes |
| VE2 | MISSING | **The truck page's forms** follow OF2: start a trip, ask for an inspection, take a tyre off and fit one open at the side. Change details, status and distance are behind one "Change" button each. | Tread never drew them |

## 4. When something happens

| Id | Mark | Say | Because |
|---|---|---|---|
| OF11 | MISSING | **Saved.** One line with a tick, that says what changed by name: "Lucky Sithole is asked to inspect SBX-H16." It has one place: the foot of the menu, or the foot of the window where there is no menu. It is in view from anywhere on a long page, and nothing moves to make room for it. An open form says it in the form. The page shows the new state at once. The line is read aloud, and stays until the next action. | About ten places print a plain line, sometimes out of sight. At the top of the page it covered a part of the title in one of the two sets |
| OF10 | MISSING | **Not saved.** The same place, in the critical look: what was not saved, why in one sentence, what to do. Everything typed is still there. | On the truck page a refusal looks exactly like a success |
| S2-3 | NEW | **Undo.** Where the server can take a step back, the line that says it is saved holds "Undo". That is a save of its own, and both steps stay in the history. Where nothing can take it back, the form says so before the press. | Today a request sent to the wrong driver, or a tyre marked as fixed by mistake, cannot be taken back at all |
| S2-4 | NEW | **A figure that looks wrong is asked about once, beside its field.** "It was 6.0 mm on 14 December. Is 11.0 mm right?" with "Yes, save it" and the field to correct. Where the server has a hard limit, such as the odometer's daily distance, the page says so beside the field and offers no way round it. | The tyre forms take 412,000 km for a truck that was at 232,500 km, and say nothing (F71) |
| OF12 | MISSING | **Could not be read.** If the page has figures, they stay, with "Figures from 15:31" and "Refresh". If it has none: "This page could not be read" and "Try again". If the thing does not exist, say that, and offer the search. | A failed refresh wipes the page. A missing truck is blamed on the connection |
| OF13 | MISSING | **Not for your role.** The title names the page, one sentence says your role cannot open it and who to ask, one button leads back. Nothing about what is on it. | A blank page on three routes |
| CM7 | CHANGE | **Four kinds of empty.** Nothing to do: a tick. Nothing matches: the search icon and "Clear". Nothing added yet: the first step as a button. Not found: no tick, and the search. | A brand new fleet gets a tick over "No open exceptions" |

## 5. Roles and widths

| Id | Mark | Say | Because |
|---|---|---|---|
| OF14 | MISSING | **Each role's first page answers that role's one question**, and the question is written in Tread. A part a role may not see is not drawn and not mentioned. | A technician's first page leads with the word "Hidden" |
| VE4 | CHANGE | **Money shows only to those who may see it**, and always with how it was worked out. | Tread draws it for everybody |
| NV8 | MISSING | **Office people who inspect** start from the truck's page and get the driver's own screens. Until the pilot fleet says they do, the way in is not shown. | "My inspections" is in every menu and empty for all of them |
| OF15 | MISSING | **1280 is the floor, 1440 the design width.** As space runs out the panel narrows first, then the least needed column goes, then the panel becomes a page. Above 1440 the content stays 1360 wide. Every page has the same width. | Four page widths in the build, so the right edge jumps |
| ND3 | CHANGE | **On a phone an office page must work, not shine.** One column, no sideways scroll, the panel is a page. The phone's own screens are the driver's. | Tread spent its only other width on a phone view nobody asked for |
| SZ1 | CHANGE | **44 px is Tread's own floor for a control on a desk.** The driver's screens use 56. Say so, and do not credit NFR-USE-004, which gives no number. | The source is misquoted |

## 6. The menu

| Id | Mark | Say | Because |
|---|---|---|---|
| NV1 | MISSING | **"Inspections" is in the menu**: every truck by late, due and nobody asked, and what came in. Its number is the late ones. | "Who is late?" has no answer today |
| NV6 | MISSING | **"People"**: name, role, depot, when they last signed in, and "Stop access". For the organisation admin. | Nobody can see who has access |
| NV7 | MISSING | **Deliveries live under Tyres**, with the ones waiting for a price first. The word is "Delivery", not "Receipt". | Six of nine readers read "Receipts" as something else |
| NV12 | CHANGE | **One door per thing.** Tyres at the retreader are a tab in Tyres. | Tread gives the same tyres three doors |
| NV13 | MISSING | **Fleet rules** are a page in Settings. While they can only be read, the page says who can change them. | It does not say it cannot be edited |
| CM25 | CHANGE | **Name and role stand at the top right.** Settings and Sign out are behind the name. | Tread's drawing cuts a 14-letter name to "Than..." |
| OV4 | CHANGE | **Filters by depot and by operating group.** A period belongs to the report it changes. A fleet with one depot sees no depot filter. | The requirements ask for all three, and Tread allowed one |
| OV5 | CHANGE | **A short list on the first page always says how many there are in all, and links to them.** | Tread's drawing shows 3 of 6 late trucks and no way to the rest |

## 7. Words

| Id | Mark | Say | Because |
|---|---|---|---|
| WD1 | CHANGE | **Five words for how a tyre is doing: Urgent, Watch, OK, Not read, No spare.** The same tests give the same word to the driver and the office. They also take the place of Critical, Warning and Info (WD12). | "At limit" is false for a soft tyre. There are three sets of words today. Decision 7 |
| WD4 | MISSING | **One name for one thing.** Truck or trailer, not unit. Tyre problem, not exception. Trip, not rig. "Take off at 4.0 mm", not removal threshold. Money at risk, not value at risk. Delivery, not receipt. Inspection, everywhere. The list lives in one file. The few words that the phone shares stand in a small file of their own, because of its download limit. | "Exceptions" was not understood by 9 of 9 readers, "Units" by 7, "Rigs" by 8 |
| S2-5 | NEW | **A figure says what it is a figure of.** "26 worn tyres could lose casings worth R47,100.00 if they stay on", not "At risk R47,100.00". "All 29 tyres measured", not "29 of 29 read". | In the first round, words and figures that nobody explained were the one fault the judges found in all 14 jobs |
| PR6 | CHANGE | **The office shows its own number and the driver's when they differ:** "Position 2 (12 on the driver's phone)". | The driver says 13 and the office sees 3. ADR-0020 keeps the driver's number |
| PR13 | CHANGE | **How sure a figure is stands beside it, always:** measured, what you paid, the price given when the tyre was put into this app, the price list's estimate, no value yet. One sentence is enough while every row has the same basis. As soon as one differs, it stands beside the row. How it was worked out may fold away. | As written, the rule would also hide the first, which NFR-PRO-001 forbids |
| WD6 | CHANGE | **Sentence case everywhere, small labels too.** Nothing is typed or styled in capitals. "None" is a word, never a dash. | Tread's own small label prints FLEET and LEFT |
| WD7 | CHANGE | **"4.0 mm" in the office, "4mm" on the phone**. | Tread shows one form for both |
| WD8 | CHANGE | **Where a tyre is:** On trucks. In stock. Taken off, needs a decision. At the retreader. At a breakdown supplier. Scrapped. Sold. Lost. | The list is the app's own, `tyreStateLabel` in `web/src/domain/vocabulary.ts`. Some names are plainer here, which the owner has since approved |
| EX4 | CHANGE | **A problem closes when an inspection shows it is gone, or when a person closes it with a reason.** The page says which. A tyre closed by hand keeps the colour of its last reading. | The stored record already closes that way (decision 25) |

## 8. The truck and the tyre

| Id | Mark | Say | Because |
|---|---|---|---|
| VE5 | CHANGE | **Who has the truck, and since when, stands beside the drawing, in the first view. "Start a trip" and "End a trip" stand beside the truck's number. Their form never stands above the drawing.** | At 1280 by 720 a form above it pushes the picture out of view. Decision 23 |
| CM9 | CHANGE | **Readings to look at are three small figures with their names, no boxes:** "Outer 5.0, centre 4.0, inner 2.0 mm". The lowest is bold only when they differ. The boxed form is for typing. | 11 tyres take 2.6 screens |
| ND2 | MISSING | **A tyre's page starts with where it is, what is left and how fast it wears.** The history follows as one line a month, and each opens to the readings behind it. Fittings always show. | 54 entries over 6.7 screens, with the one fitting at the bottom |
| TR3 | CHANGE | **Tyres:** code, where it is, tread, what it is waiting for, one button. Everything else is on the tyre's own page. | Six columns had no room for codes to mark, history and transfer |
| TR4 | CHANGE | **A tyre's value shows how it was reached. Its page can be read as of a date.** | NFR-PRO-001 and FR-TYR-042 were there before Tread |

## 9. Type, colour and other tokens

| Id | Mark | Say | Because |
|---|---|---|---|
| TK1 | CHANGE | **The scale says what the parts do:** card title 20 px, table text 15 px in the word face. No size is typed by hand. | Tread's parts do not use Tread's scale. About 30 sizes are typed in |
| TK2 | CHANGE | **Eight colours take the values in the code**. | Tread still shows the old ones |
| TK3 | CHANGE | **13 px is the smallest text.** Tread's own 11 and 12 px sizes go up to it. | Tread breaks its own floor, so every office page has 12 px text |
| TK6 | MISSING | **Motion, breakpoints and page width become tokens:** 120 and 200 ms, 640 and 1024 px, 1360 px. | They live only in the text |
| CL2 | CHANGE | **Tread left: any band that starts below the fleet's own limit takes the critical colour.** The limit is written in words under the chart. No line is drawn. | The worst band is the faintest bar today |
| CL3 | CHANGE | **How sure a sum is gets a pattern and its name, not a shade.** | In Night shift the shades flip and the rule reads backwards |
| CL5 | CHANGE | **A fleet's colour is checked against the page as well as against its text.** If it is too close, the logo tile gets a thin line round it. | A navy fleet colour is 1.1 to 1 on a Night shift card |

## 10. The driver's screens

The driver's flow is the part that works. These rows only correct what Tread says about it, plus one main button.

| Id | Mark | Say | Because |
|---|---|---|---|
| DR3 | CHANGE | **Today's main button is the inspection that is due:** "Start SBX-H01". When one is half done it says "Carry on". | The most common start of a driver's day has no main button |
| DR10 | CHANGE | **A photo is asked for at or below the fleet's limit, or at the spread the fleet has set, and only where the fleet wants photos**. | Tread names a fixed 4 mm |
| DR12 | CHANGE | **Sign in lasts up to 24 hours** (TYRE-373). | Tread says once per phone |
| DR1 | REMOVE | Take out "Any other vehicle is one search away". | A driver sees only their own trucks (ADR-0006), and Today has no search (ADR-0020) |
| DR2 | REMOVE | Take out Outer, Centre and Inner **on the phone only**. The cells are 1, 2, 3. The office keeps the names. | ADR-0020: a driver reads numbered boxes |
| DR9 | REMOVE | Take out the decimal key. A half key stays for a fleet that reads in 0.5 mm. | ADR-0020: the phone has no decimal key |

## 11. Rules marked keep that testing changed after all

The prototypes started from Tread's own parts and followed every rule marked keep. A check of all 99 against the finished pages found 49 that at least one page does not follow. These 19 are the ones where the rule has to give way.

| Id | Say | Because |
|---|---|---|
| PR7 | **A tile shows its number and one figure, the one that matters.** For a soft tyre that is its pressure, for every other tyre its tread. One that is worn and soft shows both. A tile with a colour also has an icon. The other views show the tread, the pressure or the code of every tyre. | As written, a soft tyre is a red tile that shows a healthy tread |
| TK5 | **Figures in a table stand in the word face, with figures of one width.** The number face is for codes, and for what somebody types. | In the number face "3.0 mm of 4.0 mm" comes out with wide gaps. The word face lines up as well: with `tabular-nums` each of its ten digits is equally wide |
| SZ2 | **`Card` and `Sheet` set their own padding.** Do not override it. | With 24 all round, the last of the eight trucks on one first page ends at 907 px and no longer at 891, below a first view of 900 |
| CM2, CM18 | **Nothing that cannot be undone happens on the first press.** It is asked in a dialog, or in the panel where its form is already open. The question names the thing and says that it cannot be undone. The button names the result, and red stands only there. | A dialog over an open form hides the list and the drawing that the choice is checked against. IR-UI-009 asks for a confirmation that names the thing, and this gives it |
| CM15 | **Readings over time stand in a small table, the latest first. A Timeline is for events:** what happened to a truck, a tyre or a problem. | In readings it is the falling figure that counts, and a table puts the figures under each other |
| CM17, CM21 | **In a list, Urgent is a red icon and red words, and a count stands in words beside it:** "9 urgent tyres". The filled badge is for the one tyre a page is about. | Eleven filled badges under each other were louder than the one blue button |
| CM22 | **One banner at a time, with one exception.** A page that shows old figures goes on saying so while it reports a save. | Both are true at once, and either one alone would mislead |
| CM23 | **The line under a title gives the answer, or says how things stand:** "Nobody is dealing with 7 of these 8 trucks. Longest wait first." A page whose title says enough has none. | What a page is for is read once. How things stand is read every day |
| CM27 | **Numbers stand right, under each other. No coloured edge.** | Tabs split the list into urgent and to watch, so every row of the urgent list would have the edge |
| NV2 | **A number in the menu says what it counts:** "39 urgent", "5 late". Red for urgent work, grey for the rest. | In both sets the judges counted the bare 39 and 5 as figures that nobody explains |
| NV5 | **Adding something is a button on the page that lists it.** "Add a driver" also stands behind the name at the top right. | Half of the readers looked for it there |
| NV16 | **A menu of six items or fewer has no headings.** | The new menus have three to six items. Today's has twelve |
| WD9 | **A button starts with a verb, or it is the sentence the person would say:** "I'll deal with SBX-H16", "It came back". The count stands in it where it helps. | "Mark actioned" and "Close" both start with a verb, and three of three readers could not tell them apart |
| OV1, OV6 | **The first page of a controller and of a depot manager leads with the work.** Money at risk is one line on it, with what it is a figure of and a link. An organisation admin has the money in the first view. The page about money leads with it and shows how it was valued. | People open it to find the day's work. The owner said yes to this on 24 December 2026 |
| VE1, VE3 | **The truck and its trailers stand on one drawing. What happened to them is one list by date, with a choice of what to show, and no tabs. The facts about the truck stand beside the drawing until somebody presses a wheel.** | In tabs, what happened to a truck has to be put together from several places. All three agents who compared the two sets said so. And today the right half of the page is empty until a wheel is pressed |


**CW15 stays, in plainer words.** The split bar that shows how a sum was priced is on the money page, under both sums, and says "Tyres at what you paid", "Tyres at the price list, an estimate", "Tyres with no value yet", "Casings priced when they were put into this app" and "Casings at the retreader's figure". The four names in the code, Actual, Estimated, Audit and Unvalued, never reach a reader.

## 12. Rules that stand, though a prototype leaves them out

The build follows these. The prototypes leave them out because a part of the kit cannot do it yet, or because a prototype has no server behind it.

| Id | The rule | Why the prototype leaves it out | What the build needs first |
|---|---|---|---|
| PR10 | Say what to do when something fails | A prototype has no server behind it, so it knows one refusal | Slice 4 gives each refusal its own sentence |
| CM5 | One table part for every list | The part cannot hold a real link in a row, so a screen reader hears nothing (N2), and no heading sorts | Slice 8 for the link, slice 10 for sorting |
| CM6 | The head of a long list stays in view | Set Wren leaves it out, because its lists show 10 to 25 rows | Nothing. The part can do it |
| CM13, CM14 | `KeyValue` for facts, `ListRow` for rows | Neither has a place for a button, and `ListRow` cuts a long title | Slice 4 |
| CM24 | The unit stands inside the field | In set Wren a button, "Use 5.0", stands where the unit would be | Slice 4: room for both |
| CW5 | `ChoiceChips` for a choice of a few | The tick on the chosen one pushes the next one along, so the form moves under the pointer | Slice 4 |
| CW11 | `Metric` for a lead figure | The admin's three sums are drawn by hand, with a sentence under each. The part has a place for one | Nothing. Slice 7 uses the part |
| EX3 | A search box on the problem list, and a count on every tab | Set Heron, the one to build, has no search on that page and no count on one tab | Slice 8 |
| TR1 | A filter by tyre size | All tyres in stock in the test fleet have one size, so the filter would hold one choice | It shows as soon as a fleet has two |

Eleven more of the 49 only look broken. Another row of this file has already changed ten of them: PR2 by OF1, ND5 by OF2, PR14 by S2-1, PR16 by CL1, NV9 by WD4, WD12 by WD1, VE6 by VE5, TR5 by CM22, RC1 by OF9 and ND4 by PR13. The eleventh, PR3, holds: the second filled button stands on the dimmed page behind an open dialog, where nobody can press it. Nine were slips in the prototypes and are put right: PR11, TK4, SZ3, CM12, CW15, NV3, WD13, OV3 and EX2.

## What these rules touch outside Tread

| Rule | Also needs |
|---|---|
| WD1, WD4 | The phone's condition words change with the office's, from one shared word file. FR-INS-036 holds no words, so the SRS stays as it is |
| EX4 | FR-INS-030b sends a driver's note to a workshop queue that does not exist. It gains an amendment, and the phone's line "Goes to the workshop, not the tyre office" changes with it |
| S2-3 | The server learns three steps back: a note that is no longer passed on (slice 7), a problem that is no longer marked as fixed (slice 8, with an SRS row for FR-EXC-007 and Appendix C.3), and a request with nobody on it (slice 9). Two more need nothing new in the database: a trailer that came off after a driver's report (slice 7) and a trip started by mistake (slice 10). **A change of tyres has no way back** until TYRE-214 is reopened after the pilot, so its form says so before the press (slice 10) |
| CL1 | The fleet's colour leaves the main button, as ADR-0020 says. The list in `web/src/theme/brandConfinement.test.ts` changes with TYRE-528 |
| WD8 | Two plainer names |
| CM3 | Replaces the decision that a problem opens on its own page, with its photos there. A tyre's history keeps its own page |
| OF7 | TYRE-358 grows to cover tyres and fittings |
| NV1 | A new read on the server: trucks with their next due date and who was asked |
| OF13 | D7, which kept two pages blank, is withdrawn |
| OV4 | TYRE-366 for the operating group |
