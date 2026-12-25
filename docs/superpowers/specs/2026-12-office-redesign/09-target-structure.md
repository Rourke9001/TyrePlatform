# The target structure, with the truck page worked through

*A copy of one file of the Tread review of December 2026, for the runs that build the office redesign (TYRE-517). Its links to pictures and to the review's other files are taken out. The pictures are in the review's report, https://claude.ai/artifact/5uEMhqQaKhvsmpQJ43xjFx, which only the owner can open, and the rest stays on the owner's PC until slice 20 is done. Its questions and decisions are answered by the rulings on TYRE-517, and `docs/implementation-order.md`, The office redesign, says which slice is which ticket.*

Written 22 December 2026 with the `codebase-design` skill. It answers the 44 architecture findings in `04-architecture.md`. Paths are under `web/src/` unless they say otherwise.

Four of the skill's words are used throughout. A **module** is anything with a front and an inside. Its **interface** is everything a caller must know to use it. It is **deep** when a small interface hides a lot. A **seam** is the place where a module's interface sits.

## The answer in short

The office has no missing layer. It has a missing module. Every page decides for itself what to do when a read fails, what a save makes out of date, whether a form is complete, and what to say afterwards. So a fault fixed on one page stays live on the next, and that has happened twice.

**Add one module, `office/`, and move the pages onto it.** It has two parts, and they are used the same way. `Load` is the only way to a page's data. `Save` is the only way to change something. Everything else stays where ADR-0022 put it.

| | Today | Then |
|---|---|---|
| Components that fetch for themselves and decide what a failure means | 22 | 0 |
| Hand-written lists of what a save makes out of date | 25 | 0 |
| Places that say "The server could not be reached" | 15 | 1 |
| Saves with no protection against a double press | 3, and a weak guard on 30 | 0 |
| Final actions that run on the first press | 6 | 0, and the next one cannot be written |
| Requests to open one truck | 18, to 13 addresses | 1 for the first view, and 1 for each thing somebody opens |

## Who owns what

```
 routes.tsx            who may open it, which record           (one gate, one "you cannot open this" page)
    |
 fleet/truck/          what is on the page, and which job is open
    |        \
    |         \--- jobs/takeOff.ts      the rules of one job: what is missing, what is sent, what it says, how to put it right
    |                    |
 truck.view.ts           |              what the page says about the facts        (plain functions, no React)
    |                    |
 office/Load       office/Save          what happens when a read fails, and around every save
    |                    |
 api/*.ts  ----------- api/answerOf.ts  one function for each address, and what an answer means
    |
 the server            every rule about a tyre, in SQL
```

- **A tyre rule** lives in SQL, with a test. The page shows what the server judged. That now covers the five words Urgent, Watch, OK, Not read and No spare for the office, because two of today's faults (F78 and F79) come from the page judging for itself.
- **A form's rules** live in a plain file beside the form, so a test needs no screen.
- **Words** live in `domain/vocabulary.ts`, for the phone and the office alike.
- **`ui/`** stays as it is: no fetching, no rights, no knowledge of tyres. It is the healthiest part of the app.
- **A folder has the name of its menu item**: `today/`, `problems/`, `inspections/`, `tyres/`, `money/`. Whoever reads "the Tyre problems page is wrong" knows where to look. The truck page stays with its list, in `fleet/truck/`. Pages move when they are rebuilt, and nothing moves for its own sake.

## The module

```tsx
<Load of={truck(id)}>{(truck) => <Truck truck={truck} />}</Load>

<Save of={takeOff({ truck, position, tyre, today })} draft={typed} button="Take this tyre off">
  {(faultAt) => <Fields typed={typed} onType={setTyped} faultAt={faultAt} />}
</Save>
```

This is all of it:

```ts
// office/Load.tsx
type Loadable<T> = Omit<UseQueryOptions<T>, "enabled"> & {
  what: string;                       // "this truck". Every sentence about a failed read is built from it
};

function Load<T>(p:
  | { of: Loadable<T>; beside?: undefined; children: (value: T) => ReactNode }
  | { of: Loadable<T>; beside: true; children: (value: T | null) => ReactNode }  // drawn at once, value to follow
): ReactNode;

// office/Save.tsx
type Fault<Draft> = { fault: string; at?: keyof Draft & string };
type Question = { title: string; body: string; action: string; keep: string };
type Undo = {                                              // a step back: nothing to type, so nothing to check
  what: string;                                            // "take that back"
  send: () => Promise<unknown>;
  told: string;                                            // "Nobody is on SBX-H16 now."
  refusals?: Record<string, "server" | ((said: string) => string)>;
};

interface Saveable<Draft, Body, Reply> {
  what: string;                                            // "take this tyre off". The failure sentences are built from it
  check: (draft: Draft) => { body: Body } | Fault<Draft>;  // what to send, or what is missing. Plain, so its tests need no screen
  send: (body: Body) => Promise<Reply>;
  told: (body: Body, reply: Reply) => string;              // "SBX-00412 is off SBX-H01, position 3."
  putRight:                                                // the way back, one of three:
    | string                                               //   in words, when it takes a page of its own
    | { undo: (body: Body, reply: Reply) => Undo }         //   a save of its own, behind "Undo"
    | ((draft: Draft) => Question);                        //   none, so this question is asked first
  refusals?: Record<string, "server" | ((body: Body, said: string) => Fault<Draft>)>;  // the server's "no", by code, and what it said
}

function Save<Draft, Body, Reply>(p: {
  of: Saveable<Draft, Body, Reply>;
  draft: Draft;
  button: string;
  quiet?: true;                                            // not this page's main button
  done?: (body: Body, reply: Reply) => void;               // only on a yes
  children?: (faultAt: (field: keyof Draft & string) => string | undefined) => ReactNode;
}): ReactNode;
```

A page also has to know this about `Load`:

- The value exists only inside it, so a failed read is always drawn. "Nothing here" cannot be said by accident.
- "Not found" and "not allowed" replace what is on screen. Any other failure keeps it, and the typed text, under one notice. A part drawn with `beside` says so in its own place and leaves the rest.
- Another record starts a fresh page, so text typed for one truck cannot be saved to another.
- What is older than one minute is read again when the page opens or the window comes back. After any save, everything is read again. There is no timer.

And this about `Save`:

- It draws the button, the fields, the question and the answer. The page does not see "busy" and cannot draw it wrongly.
- When `putRight` is a question, the first press only opens it, with the fields inside. So a final step cannot run on one press.
- When it is an undo, the line that says what was saved holds "Undo". A press on it sends the second save, with its own words and its own six endings. Both stay in the history. The line and its "Undo" stay until the next save on the page.
- There are six endings, and each has its own words: saved, something missing, refused, no answer, no signal, and a sign-in that could not be confirmed.
- With no signal it sends nothing, then or later. While one is under way, the same job sends nothing more, even when its form was closed and opened again.
- `told` and `done` get what was sent, not what has been typed since. `done` runs only while the form is still there.
- The answer is said at the button. If the button has gone, the nearest `Load` above says it.
- After any answer but a sign-in problem, every office read counts as out of date. The phone's own reads, who you are, the fleet's colours and photos do not.

**Three things stay outside**, on the query library, in their own files: the odometer's "is this right?" check, which is a question and not a save. The long list of a truck's past inspections, which loads page by page. And, until slice 10, the form that moves a tyre, which reads each trailer behind the truck at once (`RotateForm.tsx:80`). The new truck page gets those trailers in its one answer.

## Three designs, and why this one

The skill asks for several different designs before choosing. Three agents each worked from a different starting point, without seeing the others. Their reports are in `evidence/session2/structure/`.

| | A. Smallest front | B. The common page first | C. Built around events |
|---|---|---|---|
| What a page learns | 2 components | 2 hooks, 3 components, 1 helper | 2 makers, 1 hook, 4 components |
| Depth | The deepest. One component owns the read, one the button | A form needs 3 parts that must be put together in the right order | A save has 10 fields to fill in |
| Locality | A form's words and rules sit inside a function in the page | Rules in their own file, words in the page | Everything about a save in one value, outside the page |
| Where the seam is | At `fetch`, which has two adapters today: the browser and the tests' stub. None is added | The same | The same |
| What a save makes out of date | Everything in the office | Everything in the office | What the save says it changes, matched to what each read says it shows |
| Weak spot | A bug in the function reads as "no answer". No fault can be shown at a field. Nothing asks for a question before a final step | `value ?? []` still hides a failed picker, so the first finding can come back | The list of facts is a claim about SQL made in TypeScript. If it is wrong, nothing fails |

**The choice is a mix, and each part has a reason.**

- **A's two components.** They are the smallest thing to learn, and the only shape in which a page cannot get at data without drawing the failure.
- **C's save as a value.** "Ask a driver" is needed on four pages and "mark as fixed" on two. A function inside one page cannot be shared.
- **C's question that cannot be left out.** Six actions run on the first press today because nobody was made to think about it.
- **A's and B's rule that a save marks everything.** C's table is better on paper: the first page is met by 27 of 33 saves and is told about 5. But its lists would go wrong in the same silent way as today's 25 lists. The price is that each save asks again for what is on screen. The new truck page makes that small, because it holds few reads.
- **B's order of landing**, and its list of which of the repo's own tests become waste.

What the three agree on without having seen each other: no new layer at the server's edge, no answer is not a refusal, the guard sits at the press, a form's rules move to a plain function, and the words are made from what was sent.

## The truck page, worked through

This page is the example because it carries the most. Twelve of the 45 office tasks run through it, and none of them met more than 3 of its 10 measures. Today `fleet/unit/UnitDetail.tsx` draws eleven cards and six open forms over 6.7 screens. For a truck with two trailers it sends 18 requests to 13 addresses, and any one of them can fail by itself.

The new page is drawn in `07-prototypes.md` as set Heron's truck page. Four kinds of file make it:

| File | What it holds | What it does not know |
|---|---|---|
| `fleet/truck/TruckPage.tsx`, with a file for each part of the page | Which wheel is picked, which job is open, and where each part stands | How a read fails, or what the server answers to a save |
| `fleet/truck/truck.view.ts` | What the page says about the facts: the word on each wheel, the line above the drawing, the job that is offered next. Plain functions | React, and the network |
| `fleet/truck/jobs/`, one file for each job: change a tyre, take one off, put one on, move, start a trip, end a trip, ask a driver, settle a report | What is missing, what is sent, what is said before and after, and the way back | Which page opened it. So Today, Tyre problems, Inspections and this page can share "ask a driver" |
| `office/Load.tsx` and `office/Save.tsx` | Everything about waiting, failing and answering, for every office page | Trucks |

The first view is one read, `GET /api/vehicles/{id}/now`, in place of 18. A first draft of it took about 130 ms for the 29 wheels of a truck with two trailers, on the copy with two years of data (slice 10 in `10-plan.md`). The story, and the tyres in stock, are read by themselves, so neither can hold up the drawing. So is about when a tyre will have to come off: a full second for a whole truck, and 10 ms for the one tyre whose panel is open.

**It was built and tried, outside the product.** A helper wrote both halves of the module and the hard parts of this page: the first read, the condition of each wheel, taking a tyre off, and ending a trip. It stands on the app's own `ui/` parts and on the server's answers as they are today. The code is in `sketch/` and its 84 tests pass. We also broke 96 of the lines those tests guard, one at a time. One break got through, and it now has a test of its own.

### Reading

```tsx
// fleet/truck/TruckPage.tsx
const truckOf = (id: string): Loadable<Unit> => ({
  what: "this truck",
  queryKey: unitKey(id),
  queryFn: () => fetchUnit(id),
});

export function TruckPage({ id }: { id: string }) {
  return <Load of={truckOf(id)}>{(truck) => <Truck truck={truck} />}</Load>;
}
```

That is all the page says about reading. It does not mention waiting, failing, "not found" or trying again, so it cannot get them wrong.

### Saving

```tsx
function TakeOff({ truck, position, tyre }: { truck: Unit; position: string; tyre: OpenFitment }) {
  const [typed, setTyped] = useState(NOTHING_TYPED);
  const today = useTenantToday();
  const units = useUnitLabels();
  return (
    <Save of={takeOff({ truck, position, tyre, today, units })} draft={typed} button="Take this tyre off">
      {(faultAt) => <TakeOffFields truck={truck} today={today} typed={typed} onType={...} faultAt={faultAt} />}
    </Save>
  );
}
```

```ts
// fleet/truck/jobs/takeOff.ts. No React, so its tests need no screen. Shortened here.
export const takeOff = ({ truck, position, tyre, today, units }: TakeOffFacts): Saveable<TakeOffTyped, Removal, void> => ({
  what: "take this tyre off",

  check(typed) {
    const tread = typed.tread.trim();
    if (typed.reason === "") return { fault: "Choose a reason.", at: "reason" };
    if (tread === "") return { fault: "Enter the tread.", at: "tread" };
    // ... the odometer, and why it is recorded late, in the same way
    return { body: { reason: typed.reason, treadMm: tread /* ... */ } };
  },

  send: (removal) => removeFitment(tyre.fitmentId, removal),
  told: () => `${tyre.displayCode} is off ${truck.fleetNumber}, position ${position}.`,
  putRight: "If that was a mistake, fit it again at the same position.",
  refusals: {
    TY012: (_, said) =>
      said === ALREADY_OFF
        ? { fault: `${tyre.displayCode} is already off this truck.` }
        : { fault: said, at: "day" },
  },
});
```

A job is made from what the page knows. The draft holds what the person typed and nothing else.

### What the person sees

| What happens | What the page does |
|---|---|
| The line drops while somebody types the tread | The page, the figures and the text stay. One notice says that the truck could not be checked and that what is shown may be out of date, with Check again |
| They press with the tread empty | "Enter the tread." stands at the tread, and the cursor goes there. Nothing is sent |
| They press twice | One save |
| They press with no signal | "You have no signal, so nothing was sent. Press again when it is back." It does not go out later |
| The server says yes | "SBX-00412 is off SBX-H01, position 3. If that was a mistake, fit it again at the same position." The place shows empty without another press |
| A colleague took it off a minute ago | "SBX-00412 is already off this truck." The place shows empty |
| The day typed is before the tyre went on | The server's own sentence, at the day |
| The answer gets lost | "No answer came back, so this may already be saved. Check before you press again." |
| They press End trip | A question that names the driver, with two answers: "End the trip" and "Keep the trip open" |
| They open another truck | A fresh page. Nothing typed for the first truck is there |
| Somebody who may only look opens it | The truck, and no button that would refuse them |

Whoever builds the next page does not have to remember any of these.

### How long it is

One form is as long as before: 194 lines today and 196 in the sketch. The module is 559 lines, once, for 46 reads and 33 saves. So the gain is not length. A form's rules can be tested without a screen, and a page cannot leave a failure out.

### What trying it changed

The first version of the interface was wrong in several places, and only running it showed that.

- **A double save was still possible.** A form closed and opened again while its save was under way sent a second one. Now the same job waits for its first answer.
- **One code from the server can stand for several reasons.** `app.remove_tyre` answers TY012 for four of them. By the code alone, a mistyped day said that a tyre still on the truck was off it. A refusal now also gets the server's sentence. Matching a sentence breaks when somebody rewords it, so slice 10 gives each reason its own code.
- **A sign-in that could not be renewed looked like a lost answer.** It has its own ending now: nothing was saved.
- **`done` could run after its form had gone**, and close whatever had been opened since.
- **The query library keeps a save made with no signal and sends it later** (N1), so `Save` does not hand its sends to the library.

### What a page still has to get right

The module cannot see these. Slice 4 puts them in the rules file for office pages, `.claude/rules/web-manager-screens.md`.

*25 Dec 2026, TYRE-513: rule 4 is replaced. Pass `clear` to `Save`, which empties the draft after a yes only when every field of the draft on screen still holds what was sent, compared one level deep, so keep a list such as the readings in state, not built in render. Emptying it in `done` also wiped what was typed while the save ran. `Save` also keeps its two answer lines on the page from the first draw, and closes a question before its answer is written, so the words land in a line already on the page.*

1. Key a form by the thing it acts on, such as the fitting.
2. Give `faultAt` to every field, and open a hidden field when it has a fault.
3. Pass facts as the page draws them, never out of state. `check` refuses a fact that has not arrived yet.
4. Empty the typed text in `done` if the form stays open.
5. Keep a filter outside the `Load` whose question it changes.
6. Never put a `Save` among another `Save`'s fields.
7. Ask `useCan` before drawing a job.
8. Word `told` so that it stays true, because it stays until the next press.

### What the sketch does not show

- It reads today's answers. The one answer for the whole truck, `GET /api/vehicles/{id}/now`, comes with slice 10.
- It has one ordinary job and one final one. Two kinds of form need something more. The form that moves several tyres must mark one row among many, so `at` learns to name a field and a row. "Disposed" and "Rejected" are final for one choice only, so each of those choices gets its own button.
- It has no undo. The need for one came out of testing the prototypes, after the sketch was written. Its `putRight` is words or a question. Slice 4 builds the third form.
- It has no styling. How the page looks is in `07-prototypes.md`.

## What it settles

| Finding | How |
|---|---|
| AR1, a failed refresh wipes the page and the typed text | `Load` keeps both |
| AR5, text for one truck saved to another | `Load` starts a fresh page for another record |
| AR6, a lost answer called a failure | Its own ending, its own words. TYRE-462 then makes a repeat safe, and `send` gets the key as its second argument |
| AR7, "not found" retried for 7 seconds, then blamed on the connection | One retry rule, four kinds of answer |
| AR8, stale first page after a save | Every office read is marked |
| AR9, rules hidden in forms | `check` |
| AR10, AR11, failed reads that look empty, hand-made on each page | `Load` is the only way to the value |
| AR12, a failed sign-in check that says "not allowed" | The gate uses `answerOf` too |
| AR15, final steps on the first press | `putRight` has to be filled in |
| AR16, lost focus | If the button has gone, focus goes to the words. If not, it stays |
| AR17, AR28, AR38, half an answer, codes in the words, no record of what was sent | One place speaks, by code, from the body |
| AR22, pages that fetch for themselves | Lint refuses `useQuery` and `useMutation` in office components |
| AR33, two saves from a double press | The guard sits at the press, and the same job waits for its first answer |
| AR35, AR36, one signal for four moves, a dialog that closes while saving | Each `Save` has its own answer and holds its own dialog |
| N1, a save that waits with no signal and goes out later | It is never sent |

The other findings are not about reading and saving. The plan's coverage table says which slice closes each.

## What is left alone, on purpose

- **No layer between the query library and the pages.** ADR-0022 weighed one and said no. The rules live in the database, so it would hold nothing.
- **No hook that only renames a query.**
- **No front-end home for tyre rules.** The phone keeps its own warnings, because it must judge with no signal.
- **No split of `UnitDetail.tsx` for its length.** It is 183 lines. Its fault is what it shows.
- **Capture is not moved onto this module.** Its outbox already does this job, for a harder case. Slice 11 gives its frame a footer, slice 20 joins its two sending loops, and that is all.
- **No new library.**

## How it lands

One slice at a time, with old and new pages running side by side on the same cache, so each keeps the other fresh.

1. **Slice 3**: `answerOf`, `Load`, one retry rule. All reads but three move. Lint refuses the next one made by hand.
2. **Slice 4**: four of the rules go into today's `useFormMutation` first, so all 31 forms on it have them before one is redrawn: the guard at the press, every read marked out of date, no answer is not a refusal, and no save is held back to be sent later. Then `Save`, folder by folder. `useFormMutation` is deleted with its last caller.
3. **Slices 7 to 10**: each rebuilt page starts on the module, in a folder with its menu name.
4. **Slice 20**: what the new pages no longer use is removed.
