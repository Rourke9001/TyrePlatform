# The sketch of Load and Save: what it showed

Written by the helper agent that built the sketch, for the Tread review of December 2026 (TYRE-517). Kept word for word, but for the paths. Run the commands from the repo's root.

After this report the change it recommends was made: the take-off job is now a function of the page's facts, and the draft holds only what was typed. The 83 tests pass on that form. The counts of lines below are from before it.

**The interface works for this page, with two type changes and one fix to the double-press guard.** The sketch compiles, all 83 tests pass, and web's React lint rules find nothing. I broke what each test guards (90 breaks, all put back) and saw every one fail, one of them in the type check.

It is in `sketch/`. It is evidence and not product code: no gate runs it, and slices 3 and 4 rebuild it under `web/src/office/`.

## 1. What differs from the document

**Types**
- `Load`'s first form needs `beside?: undefined`. As written, `value` has no type and pages do not compile (TS7006).
- A `refusals` function also gets the server's sentence: `(body, said) => Fault<Draft>`. `app.remove_tyre` uses TY012 for four reasons. By code alone, a mistyped day says a tyre still on the truck is off it. Matching sentences is fragile, so the lasting fix is one code per reason.

**Behaviour**
- "A second press does nothing" was false for a form closed and opened again mid-save: two saves went out. The same job now waits for the first answer. Jobs are matched by `what`, so a second tyre's form waits a moment too.
- `done` runs only while its form is still there. Otherwise a late yes closes whatever was opened since.
- There is a sixth ending, a sign-in problem. A 500 `internal` also reads "may already be saved", because the server can send it after the save landed.
- With `beside`, "not found" and "not allowed" keep the children, with the words next to them. `null` means "not yet" or "failed".
- "After one minute" means when the page next opens or the window returns. There is no timer.

**I would change one more thing:** make the job from the page's facts on each draw, `of={takeOff(facts)}`, so the draft holds only what was typed. The page is not built that way, but the `Save` tests pass with a new job object on every draw.

**Other forms will hit these (not built)**
- `at` cannot name a row, so `RotateForm` cannot mark one tread. Also allowing `` `${field}.${string}` `` type-checks.
- `putRight` is fixed per job, but status "Disposed" and retread "Rejected" are final for one choice only. Each needs its own button.

## 2. Commands

```
node web/node_modules/vitest/vitest.mjs run --config docs/superpowers/specs/2026-12-office-redesign/sketch/vitest.config.mts

 Test Files  4 passed (4)
      Tests  83 passed (83)
   Start at  00:16:38
   Duration  6.78s (transform 805ms, setup 1.12s, import 1.54s, tests 10.58s, environment 3.99s)
```

```
node web/node_modules/typescript/bin/tsc -p docs/superpowers/specs/2026-12-office-redesign/sketch/tsconfig.json
```

The type check prints nothing and exits 0.

## 3. Lines, without blanks and comments

| | Today | Sketch |
|---|---|---|
| Rules and form | 161, `RemoveForm.tsx` | 86, `takeOff.ts` |
| On the page | 33, `PositionPanel.tsx` (13 shared with fitting) | 89, `TruckPage.tsx` |
| **Page writer's total** | **194** | **175** |
| Shared by every form | 72 | 515, the module (`Save` 310, `Load` 163) |

One job is hardly shorter. The gain is rules tested without a screen, and failures a page cannot leave out.

## 4. What a page still has to get right

*25 Dec 2026, TYRE-513: the first point below is replaced by `Save`'s `clear`, which empties the draft only when its fields still hold what was sent (`09-target-structure.md`, What a page still has to get right).*

- Clear the draft in `done` if the form stays, or a second press sends it again.
- Never keep facts in state. `check` must refuse a fact that is still `null`, and cover everything `required` did.
- Give `faultAt` to every field, and open a hidden field when it has a fault. That is also how a page reacts to a refusal.
- Key the form by the thing it acts on.
- Keep a filter outside the `Load` whose key it changes.
- Never put a `Save` among another `Save`'s fields.
- Check rights with `useCan`.
- Word `told` so it stays true, because it stays until the next press.
- When the form goes, the answer appears at the top of the nearest `Load`. Here that is the top of the page, and focus moves there.

## 5. Surprises

**Library**
- `useMutation` keeps an offline save and sends it later, so `Save` does not use it.
- `invalidateQueries` leaves a first load running, and its old answer then counts as fresh. `resetQueries` goes first.
- A failed first load forgets its error when asked again, so "Try again" would vanish.

**Repo**
- **Needs the owner:** marking every office read breaks FR-DSH-013, where Refresh is the dashboard's only refetch. `staleTime: "static"` exempts a read, but then Refresh must call `refetch()`.
- A failed sign-in renewal looks like a lost answer. `Save` asks for the sign-in first. `client.ts` should tell them apart.
- `Button.css` has no look for `aria-disabled`, and `OccurredOnFields` cannot show a fault.
- `RotateForm.tsx:80` reads several trucks at once. `Load` takes one read, and this is not listed as staying outside.
- `main.tsx` needs the retry rule and the gate needs `answerOf`. Both import `answerOf.ts` directly.

## 6. Tests B missed (all must change)

```text
final step on one press  TripPanel:166,438  RigList:101,131  ReceiptList:143,168,189,306,320
                         TyreList:237,262,288,882,909  RetreadQueue:231,308,420  UnitStatusForm:79,116
                         e2e/trips:95  e2e/rigs:132  e2e/tyres:57,79  e2e/fitments:452
words inside the panel   e2e/fitments:119,244,319,472
fault as an alert        PositionPanel:147,166,188,254,555,578,999,1030
button off until filled  RigForm:162  CostForm:47,117  UnitStatusForm:131  DispatchForm:104
                         TransferForm:211,316,464  TripPanel:207,266,368,388
                         ReceiveTyre:489,570  ReportedDifferences:171,243
old busy label           TransferForm:177,238,269,439  TyreList:1122
failed read              ReceiveTyre:767,862  TripPanel:346,388  Dashboard:254,306,319  VehicleList:182
```

`web/lint/refusal.test.ts` reads only `speakable` lists, so it stops checking codes that move to `refusals`. Keep what `TransferForm:238` checks: it is the double save above.
