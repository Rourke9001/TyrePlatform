# The scorecard: how today's screens score, and how to score them again

*From the Tread review of December 2026, for the runs that build the office redesign (TYRE-517). It holds the scores and the method. The list of faults behind them, the pictures and the review's scripts stay on the owner's PC until slice 20 is done, and each ticket repeats the faults it fixes.*

Build `a2db8789`, Sandbox Fleet, 22 December 2026. **These scores are proxies.** Agents did the scoring. They cannot measure how a person feels, how long they take, or what they know from years on the job. A test with real people is the real check.

- **The office meets 135 of 431 measures (31%). The driver flow meets 48 of 70 (69%).** Both were scored by the same rules, fixed before anyone looked.
- **No office row meets every target** (0 of 45). On the phone 1 of 7 does: making sure the inspection was sent.
- **6 tasks have no route in the app, and 18 more office rows have only part of one.**
- `07-prototypes.md` compares the new pages with 14 of these office tasks. It uses newer cold reads for today's screens, so its figure for them is a little higher than the rows here.

**To score a page you built,** take its task's rows below as the "before" and follow The method.

## Results by measure

How many role and task rows met each target.

| # | Measure | Target | Office | Driver |
|---|---|---|---|---|
| 1 | Cold read | 3 of 3 | 17 of 26 | 6 of 7 |
| 2 | Extra steps | 1 or fewer | 24 of 45 | 6 of 7 |
| 3 | Next action in the first view | yes | 29 of 45 | 5 of 7 |
| 4 | Primary buttons | 1 | 30 of 45 | 7 of 7 |
| 5 | Page height | 2 screens or less | 6 of 45 | 6 of 7 |
| 6 | Not needed for the task | under 20% | 5 of 45 | 2 of 7 |
| 7 | Menu | none unused | 0 of 45 | 7 of 7 |
| 8 | Jargon | 0 | 2 of 45 | 5 of 7 |
| 9 | Heuristics at 3 or 4 | none | 5 of 45 | 1 of 7 |
| 10 | WCAG 2.2 AA | pass | 17 of 45 | 3 of 7 |

## Results by role

| Role | Measures met | Tasks scored | Of these, only a partial route | No route at all |
|---|---|---|---|---|
| Controller | 21 of 89 (24%) | 9 | CTL-3, CTL-4 | none |
| Depot manager | 16 of 75 (21%) | 8 | DM-4, DM-5, DM-6, DM-7, DM-8 | none |
| Technician | 11 of 39 (28%) | 4 | TEC-3, TEC-4 | none |
| Organisation admin | 25 of 58 (43%) | 6 | ADM-2, ADM-3, ADM-5, ADM-6 | ADM-4, ADM-8 |
| Fleet manager, signed in as Controller | 22 of 56 (39%) | 6 | FM-3, FM-6 | FM-7 |
| Asset controller, signed in as Controller | 28 of 85 (33%) | 9 | AC-3 (scrap or sell), AC-3 (return to stock) | none |
| Director, on the controller's screens | 12 of 29 (41%) | 3 | EXE-5 | EXE-3, EXE-4 |
| Driver (the control) | 48 of 70 (69%) | 7 | none | DRV-6 |

## Every role and task

A figure in **bold** misses the target. Column numbers are the ten measures. "Extra steps" shows the extra, then today's steps and the fewest possible. "Not needed" shows the whole page, then the first view. For the heuristics, h1 to h10 are Nielsen's ten in the usual order.

### Controller

| Task | Met | 1 Cold | 2 Steps | 3 First view | 4 Buttons | 5 Tallest page | 6 Not needed | 7 Menu | 8 Jargon | 9 Heuristics | 10 WCAG |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **CTL-1** Act on an exception | 4 of 10 | **1/3, 3/3, 3/3** | +0 (3 for 3) | yes | ok | **27.75** | 0% (0%) | **2 never, 4 rare** | **7** | **02-exceptions h6,7** | **fails: 02-exceptions** |
| **CTL-2** Start and end a trip | 3 of 10 | 3/3, 3/3, 3/3 | +1 (5 for 4) | yes | **5 on 05-unit-horse** | **6.7** | **96% (66%)** | **2 never, 4 rare** | **7** | **05-unit-horse h5,8,9** | **fails: 04-units** |
| **CTL-3** Get inspections scheduled (partial route) | 0 of 10 | **0/3** | **+3 (6 for 3)** | **no: 05-unit-horse** | **5 on 05-unit-horse** | **6.7** | **92% (100%)** | **2 never, 4 rare** | **7** | **05-unit-horse h5,8,9** | **fails: 04-units** |
| **CTL-4** Find late inspections and chase the driver (partial route) | 0 of 9 | not scored | **+4 (6 for 2)** | **no: 01-overview, 04-units, 05-unit-horse** | **5 on 05-unit-horse** | **6.7** | **93% (100%)** | **2 never, 4 rare** | **25** | **01-overview h6,8; 05-unit-horse h5,8,9** | **fails: 04-units** |
| **CTL-5** Read an inspection, and void a wrong one | 0 of 10 | **3/3, 0/3, 3/3** | **+5 (10 for 5)** | **no: 05-unit-horse** | **5 on 05-unit-horse** | **6.7** | **81% (100%)** | **2 never, 4 rare** | **11** | **05-unit-horse h5,8,9; 07-inspection h8** | **fails: 04-units, 07-inspection** |
| **CTL-6** Swap a tyre and log it | 2 of 10 | 3/3, 3/3, 3/3 | **+4 (13 for 9)** | yes | **5 on 05-unit-horse** | **6.7** | **89% (34%)** | **2 never, 4 rare** | **10** | **05-unit-horse h5,8,9** | **fails: 04-units** |
| **CTL-7a** Receive tyres and price them: receive | 3 of 10 | **1/3, 3/3** | +1 (8 for 7) | yes | ok | **240.26** | **100% (100%)** | **2 never, 4 rare** | **8** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **CTL-7b** Receive tyres and price them: price later | 6 of 10 | 3/3, 3/3 | +0 (4 for 4) | yes | **0 on 10-receipts** | 1.61 | 0% (0%) | **2 never, 4 rare** | **1** | **10-receipts h3,5,8** | none found |
| **CTL-8** Settle what drivers reported about rigs and tyres | 3 of 10 | 3/3, 3/3 | +0 (2 for 2) | yes | **2 on 13-rigs** | **3.02** | **81% (40%)** | **2 never, 4 rare** | **2** | **13-rigs h1,5** | **fails: 13-rigs** |

### Depot manager

| Task | Met | 1 Cold | 2 Steps | 3 First view | 4 Buttons | 5 Tallest page | 6 Not needed | 7 Menu | 8 Jargon | 9 Heuristics | 10 WCAG |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **DM-1** Act on the depot's open exceptions | 2 of 10 | **2/3** | +1 (4 for 3) | **no: 01-overview** | ok | **4.87** | **87% (100%)** | **5 never, 2 rare** | **18** | **01-overview h6,8; 02-exceptions h6,7** | **fails: 02-exceptions** |
| **DM-2** Swap a worn or damaged tyre and log it | 1 of 9 | not scored | **+3 (11 for 8)** | yes | **5 on 05-unit-horse** | **6.45** | **91% (31%)** | **5 never, 2 rare** | **6** | **05-unit-horse h5,8,9** | **fails: 04-units** |
| **DM-3** Start and end a trip for a depot truck | 3 of 10 | 3/3 | +1 (4 for 3) | yes | **5 on 05-unit-horse** | **6.45** | **94% (69%)** | **5 never, 2 rare** | **3** | **05-unit-horse h5,8,9** | **fails: 04-units** |
| **DM-4** Get a due or overdue inspection done (partial route) | 0 of 9 | not scored | **+10 (13 for 3)** | **no: 01-overview, 05-unit-horse** | **5 on 05-unit-horse** | **6.45** | **92% (100%)** | **5 never, 2 rare** | **17** | **01-overview h6,8; 05-unit-horse h5,8,9** | **fails: 04-units** |
| **DM-5** Capture an inspection when the driver did not (partial route) | 0 of 9 | not scored | **+6 (8 for 2)** | **no: 05-unit-horse** | **5 on 05-unit-horse** | **6.45** | **93% (100%)** | **5 never, 2 rare** | **3** | **05-unit-horse h5,8,9; 19-my-inspections h9** | **fails: 04-units** |
| **DM-6** See depot stock and move a tyre between depots (partial route) | 3 of 10 | 3/3 | **+4 (7 for 3)** | yes | ok | **240.26** | **99% (90%)** | **5 never, 2 rare** | **5** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **DM-7** Report the depot's value and condition (partial route) | 2 of 9 | not scored | **+2 (3 for 1)** | **no: 15-value-at-risk** | ok | **3.17** | **31% (14%)** | **5 never, 2 rare** | **14** | **01-overview h6,8** | none found |
| **DM-8** Add a unit or a driver (partial route) | 5 of 9 | not scored | +0 (7 for 7) | yes | ok | 1 | 0% (0%) | **5 never, 2 rare** | **1** | **17-add-unit h3,5,9; 18-add-user h1** | **fails: 17-add-unit** |

### Technician

| Task | Met | 1 Cold | 2 Steps | 3 First view | 4 Buttons | 5 Tallest page | 6 Not needed | 7 Menu | 8 Jargon | 9 Heuristics | 10 WCAG |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **TEC-1** See which tyres in the depot need work | 3 of 10 | **3/3, 2/3** | +1 (3 for 2) | yes | ok | **21.88** | **91% (100%)** | **2 never, 0 rare** | **19** | **01-overview h6,8; 02-exceptions h6,7** | **fails: 02-exceptions** |
| **TEC-2** Open a truck and see tread, pressure and tyre code at each wheel | 3 of 10 | 3/3, 3/3 | **+2 (3 for 1)** | yes | ok | **4.01** | **85% (30%)** | **2 never, 0 rare** | **4** | **05-unit-horse h5,8,9** | **fails: 04-units** |
| **TEC-3** Look up one tyre by the code on its sidewall (partial route) | 4 of 9 | not scored | **+15 (16 for 1)** | **no: 14-fitments** | ok | **31.8** | **24% (0%)** | **2 never, 0 rare** | 0 | none | none found |
| **TEC-4** Read what a driver wrote about the vehicle (partial route) | 1 of 10 | **3/3, 0/3** | **+3 (4 for 1)** | **no: 05-unit-horse** | ok | **4.01** | **91% (100%)** | **2 never, 0 rare** | **4** | **05-unit-horse h5,8,9; 07-inspection h8** | **fails: 04-units, 07-inspection** |

### Organisation admin

| Task | Met | 1 Cold | 2 Steps | 3 First view | 4 Buttons | 5 Tallest page | 6 Not needed | 7 Menu | 8 Jargon | 9 Heuristics | 10 WCAG |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **ADM-1** See what the tyres are worth and what is at risk | 4 of 9 | not scored | +0 (1 for 1) | yes | ok | **5.87** | **89% (0%)** | **6 never, 1 rare** | **14** | **01-overview h6,8** | none found |
| **ADM-2** Check that critical exceptions get dealt with (partial route) | 3 of 10 | 3/3 | +1 (2 for 1) | **no: 01-overview, 02-exceptions** | ok | **27.75** | **92% (100%)** | **6 never, 1 rare** | **15** | **01-overview h6,8; 02-exceptions h6,7** | **fails: 02-exceptions** |
| **ADM-3** Add a person with the right role and depot (partial route) | 8 of 10 | 3/3 | +0 (5 for 5) | yes | ok | 1 | 0% (0%) | **6 never, 1 rare** | 0 | **18-add-user h1** | none found |
| **ADM-5** Set the rules: thresholds, target pressures, exception rules, who is told (partial route) | 5 of 10 | 3/3 | +0 (1 for 1) | **no: 16-fleet-settings** | ok | **2.13** | **88% (73%)** | **6 never, 1 rare** | **4** | none | none found |
| **ADM-6** Keep prices and casing estimates current (partial route) | 4 of 9 | not scored | +1 (2 for 1) | **no: 16-fleet-settings** | ok | **2.13** | **91% (100%)** | **6 never, 1 rare** | **4** | none | none found |
| **ADM-7** Add a unit with its layout and depot | 1 of 10 | 3/3 | **+6 (12 for 6)** | **no: 05-unit-horse** | **5 on 05-unit-horse** | **6.7** | **85% (100%)** | **6 never, 1 rare** | **4** | **17-add-unit h3,5,9; 05-unit-horse h5,8,9** | **fails: 04-units** |

**No route:** ADM-4 Stop the access of someone who left. There is no screen for people yet (TYRE-377). ADM-8 Set up depots and stores. No screen for depots or stores. The engineer sets them up when the fleet starts.

### Fleet manager, signed in as Controller

| Task | Met | 1 Cold | 2 Steps | 3 First view | 4 Buttons | 5 Tallest page | 6 Not needed | 7 Menu | 8 Jargon | 9 Heuristics | 10 WCAG |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **FM-1** See the money at risk | 5 of 10 | 3/3 | +0 (1 for 1) | yes | ok | **5.87** | **95% (54%)** | **7 never, 2 rare** | **14** | **01-overview h6,8** | none found |
| **FM-2** See which tyres are below the removal threshold | 4 of 9 | not scored | +0 (1 for 1) | yes | ok | **5.87** | **91% (54%)** | **7 never, 2 rare** | **14** | **01-overview h6,8** | none found |
| **FM-3** Plan next month's replacements (partial route) | 2 of 9 | not scored | **+2 (2 for 0)** | **no: 01-overview** | ok | **5.87** | **97% (100%)** | **7 never, 2 rare** | **13** | **01-overview h6,8** | none found |
| **FM-4** Log tyres back from the retreader | 6 of 10 | 3/3, 3/3 | +0 (9 for 9) | yes | **0 on 12-retreads** | 1.71 | **47% (38%)** | **7 never, 2 rare** | **2** | none | none found |
| **FM-5** Log a sale or a scrapping | 2 of 9 | not scored | **+3 (8 for 5)** | yes | ok | **240.26** | **100% (85%)** | **7 never, 2 rare** | **4** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **FM-6** Say what the tyres are worth, and share it (partial route) | 3 of 9 | not scored | +0 (0 for 0) | **no: 01-overview** | ok | **5.87** | **94% (54%)** | **7 never, 2 rare** | **13** | **01-overview h6,8** | none found |

**No route:** FM-7 See what is costing too much. No screen shows what costs too much. Cost per kilometre is outside the agreed pilot scope.

### Asset controller, signed in as Controller

| Task | Met | 1 Cold | 2 Steps | 3 First view | 4 Buttons | 5 Tallest page | 6 Not needed | 7 Menu | 8 Jargon | 9 Heuristics | 10 WCAG |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **AC-1** Receive new tyres | 3 of 9 | not scored | +1 (8 for 7) | yes | ok | **240.26** | **100% (100%)** | **8 never, 1 rare** | **6** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **AC-2** Put a price on a receipt when the invoice comes | 5 of 9 | not scored | +0 (4 for 4) | yes | **0 on 10-receipts** | 1.61 | 0% (0%) | **8 never, 1 rare** | **1** | **10-receipts h3,5,8** | none found |
| **AC-3** Decide what happens to tyres that came off: return to stock (partial route) | 2 of 10 | **0/3** | **+3 (6 for 3)** | yes | ok | **240.26** | **100% (85%)** | **8 never, 1 rare** | **4** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **AC-3** Decide what happens to tyres that came off: scrap or sell (partial route) | 2 of 10 | **0/3** | **+3 (8 for 5)** | yes | ok | **240.26** | **100% (85%)** | **8 never, 1 rare** | **4** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **AC-4** Send tyres to the retreader | 2 of 9 | not scored | **+3 (8 for 5)** | yes | ok | **240.26** | **100% (85%)** | **8 never, 1 rare** | **4** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **AC-5** Log them back | 5 of 9 | not scored | +0 (9 for 9) | yes | **0 on 12-retreads** | 1.71 | **47% (38%)** | **8 never, 1 rare** | **2** | none | none found |
| **AC-6** Move a tyre between depots | 2 of 9 | not scored | **+4 (8 for 4)** | yes | ok | **240.26** | **100% (85%)** | **8 never, 1 rare** | **4** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **AC-7** Find a tyre and read its history | 3 of 10 | 3/3 | **+3 (5 for 2)** | yes | ok | **240.26** | **100% (85%)** | **8 never, 1 rare** | **7** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |
| **AC-8** Record that a code is marked on the sidewall | 4 of 10 | 3/3 | +0 (3 for 3) | yes | ok | **240.26** | **97% (100%)** | **8 never, 1 rare** | **4** | **08-tyres h3,5,6,7,8** | **fails: 08-tyres** |

### Director, on the controller's screens

| Task | Met | 1 Cold | 2 Steps | 3 First view | 4 Buttons | 5 Tallest page | 6 Not needed | 7 Menu | 8 Jargon | 9 Heuristics | 10 WCAG |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **EXE-1** Read the value at risk | 5 of 10 | 3/3 | +0 (1 for 1) | yes | ok | **5.87** | **95% (54%)** | **11 never, 0 rare** | **14** | **01-overview h6,8** | none found |
| **EXE-2** Read what the estate is worth, and how much of that is estimated | 5 of 10 | 3/3 | +0 (0 for 0) | yes | ok | **5.87** | **94% (54%)** | **11 never, 0 rare** | **13** | **01-overview h6,8** | none found |
| **EXE-5** See what must be replaced soon, for the budget (partial route) | 2 of 9 | not scored | **+2 (2 for 0)** | **no: 01-overview** | ok | **5.87** | **97% (100%)** | **11 never, 0 rare** | **13** | **01-overview h6,8** | none found |

**No route:** EXE-3 Value the estate at a past date, such as year end. No screen can value the tyres at a past date. The server can already answer it. EXE-4 Take the figures out as a PDF or spreadsheet. No PDF, spreadsheet, print or export control anywhere in the app.

### Driver (the control)

| Task | Met | 1 Cold | 2 Steps | 3 First view | 4 Buttons | 5 Tallest page | 6 Not needed | 7 Menu | 8 Jargon | 9 Heuristics | 10 WCAG |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **DRV-1** See what is due on my truck | 9 of 10 | 3/3 | +0 (0 for 0) | yes | ok | 1 | 0% (0%) | 0 never, 0 rare | 0 | **d1-home h9** | none found |
| **DRV-2** Read every tyre and send it | 2 of 10 | **0/3, 0/3, 3/3, 3/3, 0/3** | **+7 (126 for 119)** | **no: d2-start, d3-walkaround, d8-review** | ok | **2.19** | **27% (19%)** | 0 never, 0 rare | **1** | **d1-home h9; d2-start h3; d3-walkaround h7; d4-d6 position sheet h1,5; d8-review h5** | **fails: d2-start, d3-walkaround, d4-d6 position sheet** |
| **DRV-3** Make sure it was sent | 10 of 10 | 3/3 | +0 (0 for 0) | yes | ok | 1 | 0% (0%) | 0 never, 0 rare | 0 | none | none found |
| **DRV-4** Report damage or add a photograph | 7 of 10 | 3/3 | +1 (3 for 2) | yes | ok | 1 | **24% (28%)** | 0 never, 0 rare | 0 | **d4-d6 position sheet h1,5** | **fails: d4-d6 position sheet** |
| **DRV-5** Say the tyre on the wheel is not the one on record | 7 of 10 | 3/3 | +0 (1 for 1) | yes | ok | 1 | **78% (78%)** | 0 never, 0 rare | 0 | **d4-d6 position sheet h1,5** | **fails: d4-d6 position sheet** |
| **DRV-7** Say what else is wrong with the truck | 6 of 10 | 3/3 | +1 (2 for 1) | **no: d8-review** | ok | 1.38 | **76% (99%)** | 0 never, 0 rare | **1** | **d8-review h5** | none found |
| **DRV-8** Take off a trailer that is not coupled | 7 of 10 | 3/3 | +0 (1 for 1) | yes | ok | 1.6 | **58% (39%)** | 0 never, 0 rare | 0 | **d2-start h3** | **fails: d2-start** |

**No route:** DRV-6 Log a tyre changed on the road. No screen lets a driver log a tyre changed on the road (TYRE-441).

## Every screen

**Two scales run in opposite directions.** impeccable's scores are out of 40 and 20, and high is good. Nielsen severity runs from 0 to 4, and high is bad. Heights are in screens: 900 px at 1440 wide, 720 px at 1280 and 844 px at 390.

| Screen | impeccable critique, of 40 | impeccable audit, of 20 | Severity 3 or 4 | Height at 1440, 1280, 390 | WCAG failures found |
|---|---|---|---|---|---|
| 02-exceptions | 19 | 14 | h6 (3), h7 (3) | 27.75, 48.52, 92.82 | 4.1.3 (filter result changes not announced; read from code) |
| 03-exception-record | 21 | 19 | none | 1, 1, 1.12 | no failure found |
| 07-inspection | 19 | 13 | h8 (3) | 2.64, 3.34, 5.61 | 1.4.4 and 1.4.10: tread values cut off at 1280 and 390 wide |
| 04-units | 23 | 18 | none | 5.02, 6.27, 5.45 | 4.1.3 (search count and No matches not announced; read from code) |
| 05-unit-horse | 17 | 16 | h5 (3), h8 (3), h9 (3) | 6.7, 8.38, 12.39 | no failure found |
| 06-unit-trailer | 17 | 16 | h8 (3), h9 (3) | 5.75, 7.82, 11.34 | no failure found |
| 01-overview | 20 | 16 | h6 (3), h8 (3) | 5.87, 8.24, 21.75 | no failure found |
| 15-value-at-risk | 21 | 18 | none | 2.03, 4, 9.1 | no failure found |
| 16-fleet-settings | 23 | 19 | none | 2.13, 2.67, 2.78 | no failure found |
| d1-home | 25 | 20 | h9 (3) | 1 at 390 | no failure found |
| d2-start | 24 | 18 | h3 (3) | 1.6 at 390 | 4.1.3 (the odometer warning is silent and Start goes grey with no spoken reason) |
| d3-walkaround | 25 | 17 | h7 (3) | 2.19 at 390 | 1.3.1 (the tread shown on a finished tile is not in its name or anywhere else in the tree) |
| d4-d6 position sheet | 25 | 12 | h1 (3), h5 (3) | 1 at 390 | 1.3.1 (typed tread and pressure are hidden from a screen reader), 2.4.3 (Close drops focus and Tab leaves the page, then restarts at the top), 1.4.4 and 1.4.10 (at 640x400 and 320x256 the readings and warnings are squeezed into a 24 px strip) |
| d8-review | 24 | 19 | h5 (3) | 1.38 at 390 | no failure found |
| d9-done | 30 | 19 | none | 1 at 390 | no failure found |
| 13-rigs | 18 | 16 | h1 (3), h5 (3) | 3.02, 3.78, 8.79 | 3.3.4: one click ends a rig, with no confirm, review or undo |
| 14-fitments | 21 | 15 | none | 31.8, 39.74, 50.44 | no failure found |
| 17-add-unit | 18 | 15 | h3 (3), h5 (3), h9 (3) | 1, 1, 1 | 3.3.1 and 3.3.3 for a depot manager: the error names homeDepotId, a field not on the page |
| 18-add-user | 21 | 18 | h1 (3) | 1, 1, 1 | no failure found |
| 19-my-inspections | 25 | 20 | h9 (3) | 1, 1, 1 | no failure found |
| 08-tyres | 14 | 9 | h3 (3), h5 (3), h6 (3), h7 (3), h8 (3) | 240.26, 300.32, 256.48 | 3.3.2 (unlabelled date and select in row forms), 2.4.6 (same names on every row), 4.1.3 (from code) |
| 09-receive-tyres | 26 | 19 | none | 1, 1.2, 1.54 | no failure found |
| 10-receipts | 19 | 15 | h3 (3), h5 (3), h8 (3) | 1.61, 2.01, 1.76 | no failure found |
| 11-tyre-history | 19 | 19 | none | 6.7, 8.37, 8.7 | no failure found |
| 12-retreads | 17 | 15 | none | 1.71, 2.14, 3.69 | no failure found (2.4.3 and 4.1.3 at risk) |

## The method

Fixed on 22 December 2026, before anything was scored.

### What is scored

One row per **role x task x screen on the shortest route to that task**. The tasks and their ids are the ones in the tables above. The driver flow is scored by the same rules, as the control.

Conditions: build `a2db8789`, Sandbox Fleet with 62 units, 960 tyres and about 280 exceptions, 1440 x 900 light for the office, 390 x 844 light for the driver. The dark theme and the 1280 and 390 office widths are checked separately, for breakage only.

### The measures

| # | Measure | Exactly how | Target | Why it is counted so |
|---|---|---|---|---|
| 1 | Cold read | A fresh agent gets one picture (the first view, no scrolling, no address bar, no code) and one sentence: who they are and what they want. It names the one thing it would click and how sure it is. Three readers per role. They are never told whether they were right. The accepted answers are written down before the readers start. The score is how many of three were right. | 3 of 3 | "Right" also needs the reader to say what they expect to see next, so a lucky click does not count. |
| 2 | Extra steps | Steps on today's best route, minus the shortest possible. One step is one click, one pick, one typed field or one page-length of scrolling needed to reach the control. The shortest possible counts: get to the thing (1), pick it (1), each fact the rules need typed or picked (1 each), confirm (1). | No more than 1 | Scrolling now counts. Without it the unit page scores well although its forms are three pages down. |
| 3 | Next action in the first view | The control for this task's next step is fully inside the first 900 px (844 on the phone). | Yes | |
| 4 | Primary buttons | Count of filled primary buttons on the whole page. | 1, or 0 on a page that is only for reading | A page nobody acts on should not need a button. If the task ends in an action and the page has 0, it fails. |
| 5 | Page height | Page height / 900. | 2 or less | "Long lists excepted" only when the list can be narrowed or paged, and the first view holds the rows this role came for. Otherwise a 240-screen page would pass. |
| 6 | Content this role does not need for this task | Every block on the page is marked needed, or not needed, for the task. The score is the height of the unneeded blocks / the height of all blocks. Also reported for the first view alone. Labels that separate measured from estimated figures always count as needed. | Under 20% | A page that serves many tasks (Overview, unit page) can only meet it if the other tasks are folded away, so the first-view figure is given beside it. |
| 7 | Menu items rarely or never used | Menu items that serve none of this role's tasks, or only tasks done less than monthly. | 0 | A rare but real task may stay reachable in the menu's last group. Counted as "rare" and "never", never must be 0. |
| 8 | Internal codes, jargon, unexplained numbers | Rule codes, system words and figures with no unit or meaning beside them. Tyre codes, fleet numbers, mm, kPa and rand are the users' own words and do not count. Counted once per kind, not per row. | 0 | Counted per kind so a long table does not drown the score. |
| 9 | Nielsen's ten heuristics | Severity 0 none, 1 cosmetic, 2 minor, 3 major, 4 disaster. One agent rates, a second tries to lower or raise each 3 and 4 from the screen. | Nothing at 3 or 4 | **This is severity. impeccable's own score runs the other way (4 = excellent) and is reported in its own column.** |
| 10 | WCAG 2.2 AA | Scripted: contrast, target size, field labels, names, headings, landmarks, focus ring, focus hidden, reflow at 320 px. Judged: errors, consistent help, status messages, use of colour, dragging, redundant entry. | Pass | No scripted check such as axe was used, so a pass here means "no failure found by these checks". |

### The menu items behind measure 7

The scores count today's menu. For a new menu, count again from the tasks above. These are the tasks done less than monthly: DM-8, ADM-4, ADM-5, ADM-6, ADM-8, EXE-3 and DRV-6. How often each task is done is mostly an assumption, because nobody at the pilot fleet has been asked.

| Role | Never | Rare |
|---|---|---|
| Controller | Fitments, My inspections | Retreads, Fleet settings, Add a unit, Add a user |
| Depot manager | Receipts, Rigs, Fitments, Retreads, Fleet settings | Add a unit, Add a user |
| Technician | Rigs, Fitments | none |
| Organisation admin | Tyres, Receipts, Rigs, Fitments, Retreads, My inspections | Fleet settings |
| Fleet manager | Receipts, Rigs, Fitments, My inspections, Fleet settings, Add a unit, Add a user | Exceptions, Units |
| Asset controller | Dashboard, Exceptions, Units, Rigs, Fitments, My inspections, Add a unit, Add a user | Fleet settings |
| Director | all but Dashboard | none |
| Driver | none | none |

### How a row passes

A task passes when every measure meets its target on every screen of its route. The **task score** is measures met / measures scored, across its screens. The three worst role and task pairs are ranked by: how costly a mistake is, then how often the task is done, then measures failed.

### Two agents on every judged number

Measures 2, 3, 6, 7, 8 and 9 are scored by one agent and redone by another who has not seen the first score. If they differ, the picture is checked again and the reason is written down. Measures 4, 5 and the scripted half of 10 come from the tools and can be rerun.

### How to repeat it

The review's own scripts are not in this repo. These steps need only the app and a browser.

1. Run `make db-reset`, then `make db-volume` for the Sandbox Fleet trucks, `make api-run`, and `npm run dev` in `web/`. Open the app in the role of the task. The review also added a second depot, people, trips, tasks and stock by hand, so a count or a long page can come out lower than here. Run `make db-reset` when you are done.
2. For each screen on the task's route, take one picture of the first view and one of the whole page, at the sizes above. Take them again in the dark theme and at 1280 and 390 wide, and look only for what breaks.
3. In the browser, read the height of the page and count the filled main buttons. Mark each block of the page as needed or not needed for the task, and add up the heights. Run the checks of measure 10.
4. Write down the accepted answers. Then give three fresh agents the picture of the first view and the one sentence of measure 1.
5. Have two agents score the judged measures apart, and a third settle where they differ. Fill in one row, in the shape of the tables above.

### What changed after the first scoring

- **Measures 2, 3, 6, 7 and 8 were scored twice, blind.** The two scorers differed on 47 points. A third agent settled each one from the pictures and the live page.
- **155 serious issues went to a second agent:** 124 were reproduced, 29 with a correction, and 2 were thrown out. Seventeen severity marks changed.
- **Five cold reads were redone** with new readers. One picture showed an exception that was already acknowledged, which was the review's mistake. Two readers had mixed up two trucks.
- **The exception record has one main button** when the exception is new. The script counted none, because its picture showed an acknowledged one. The tables use one. On a horse's unit page they show five main buttons, and one of those is grey until a status is picked.
- **A depot manager's unit page** was scored on a truck in their own depot. A technician's unit page has no button to press, and is not marked down for it.
- **The driver flow was checked for WCAG after the office,** by the same rules, and a second agent then tried to disprove each failure and held the office to the same reading. Four driver failures were dropped as too strict or unproven. Lost focus counts on both sides only where the Tab key restarts in the wrong place.
- **Steps for CTL-4 are for one truck.** Finding all five late ones can mean opening 62.
- **"Yes" for the next action can be generous.** On the unit page the trip's driver box is in view, but the Start trip button is not.

### What these scores do not cover

- The platform admin, who was not part of the review.
- Real phones, gloves, sun, a real screen reader, and real browser zoom.
- Speed, except where a page was slow enough to notice.
