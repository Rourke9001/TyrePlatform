# One way to read (TYRE-531)

The approved design is `2026-12-office-redesign/09-target-structure.md`, and the ticket with its four comments has the definition of done. This page says only what those leave open, and where this work differs from them. It is deleted at the hand-over.

## Why, and for whom

Controllers and depot managers work on one page for minutes at a time, often on a weak line. Today a failed refresh takes the page and the typed words away, "not found" is blamed on the connection after 7 seconds, and a failed list looks like an empty one. After this, a page keeps what it has, says how old it is, and says what to do.

## What a person sees when a read does not work

`{thing}` is the phrase that the page gives, such as "this truck" or "the drivers". `office/Load.tsx` makes every sentence. A read that stays outside `Load` borrows its sentences, and asks `useFailure` whether it has failed. It never works that out from the query library's fields.

| State | Nothing in hand | Something in hand |
|---|---|---|
| Loading | "Loading {thing}..." in words, where the thing will stand | Nothing |
| No signal | "You have no signal. We will load {thing} when it is back." It fills in by itself. The app says so only after a request has failed, because a browser can be wrong about it. For the same reason, while the browser says that there is no signal, the app asks its own server every ten seconds, and at once when the window comes back. Any answer counts as signal | Once the data was due to be read again: "You have no signal. What you see was read at 13:52." No button |
| No answer | "We could not load {thing}. The server could not be reached. Check your connection, then try again." Try again | "We could not check {thing}. The server could not be reached. What you see was read at 13:52." Check again |
| Failed (any other answer) | "We could not load {thing}. Something went wrong on our side." Try again | "We could not check {thing}. What you see was read at 13:52." Check again |
| Sign-in could not be renewed | "We could not confirm your sign-in, so we could not load {thing}." Try again, which asks for a new sign-in and then for the thing. Nothing reloads, so typed words stay | The same with "check", and the time |
| A setting with no value (TY005) | "We could not load {thing}." and then the server's own sentence, which names the setting. Try again | The same with "check", and the time |
| Signed out | The shell's own line says it and has "Sign in". `Load` adds "We could not load {thing}." with no button | The data stays. The shell's line is enough |
| Refused (403) | "You are not allowed to see {thing}. Ask a controller if you need it." | Replaces what is there |
| Missing (404, or an address that cannot be one): one truck, tyre, inspection or exception | "We could not find {thing}. It may have been removed, or it may be outside your depots." and a way to its list | Replaces what is there |
| 404 or 400 on any other read | Failed | Failed |

1. **One notice for one page**, however its reads stand to each other. It names each read once: three names, then "and 9 more". The time is the oldest of them. One button asks all of them again, and also a read whose old value was taken away. The sentence stands unchanged until all that were asked have answered. If they differ, the sign-in is said first, then no signal, then no answer, then failed.
2. **The notice about data in hand stands at the foot of the window**, in view from anywhere on a long page, and nothing moves to make room for it. If it would cover the field that has the focus, that field scrolls clear of it. A phone's keyboard lies over it until the keyboard closes. In a low window the top bar scrolls away with the page and the notice stays. Where the window is narrow as well, as at 300% zoom, the notice is short: "Not checked. Read at 13:52." and "Check again". On `/my` it stands at the top of the page as today, because "Continue" has the foot and nobody types there. This differs from the sketch, which has it at the top of every page.
3. **What could not be loaded at all is said where it would stand,** with its button, and not in the notice as well. On a page about one record it is the page's `h1`. Elsewhere the page keeps its own heading, and the sentence is no heading.
4. **The button is busy while it asks,** and the sentence stays until the answer. If it fails again, that is said. If it works, the person goes on where they were, unless they have moved the focus: to the dialog when they are in one, else to the part or the form in a row where the button stood (its first field, or the nearest heading above it). After the notice at the foot, or a page that failed whole, it goes to the page's heading. So every page heading can take the focus.
5. **An open question or panel is left alone.** A failed check of data in hand changes nothing in it, and is said at the foot of the window when it closes. The server decides about the answer. A question has no read of its own. What it tells was read with the page, and stays as it was when the question opened. If it was not known then, the question says so, and the page says what could not be loaded, with its button. Nothing in a question that the person can press or type in moves while it is open.
6. **After "Clear them" or "Clear it"** the focus goes to the page's heading as well, because the button is gone.
7. **An open question, its typed words and the form around it stay** through a failed refresh of any read. A refused or missing answer takes away only the part whose own read it was.
8. **A part of a page** (`beside`) says "loading", "no signal" or "could not load" in its own place at once. A list that fills a box is such a part. An empty box is never the only sign. When the whole page or list hangs on a read, only that says it. Otherwise each part that uses the read says it in its own place, because on the truck page one sentence would stand far out of sight of the other empty boxes. One press asks for all of them. `Load` decides who speaks, so a page cannot make a failure silent. The line in which a part speaks is on the page, empty, before it has anything to say, so that a screen reader reads it out. When its words come, the field that has the focus never leaves the window. What stands below them can still move, on Rigs and the truck page above all: TYRE-514 ends that.
9. **The first try that gets no answer is said at once,** after its 10 seconds, with "Try again". The later tries go on behind it, and the thing appears by itself when one works. Today a person looks at grey rows for 48 seconds.
10. The time is the tenant's: "at 13:52", or "at 13:52 on 28 Dec 2026" when it is not from today. It is the time of the server's answer. Changing kept data by hand does not make it younger. The day comes by itself when the tenant's day changes.

`Load` may give its body a second value: when the data was read, whether it is being asked now, whether there is nothing to show because it failed, and the words to say while it loads, so that a box can say them itself. It never gives the reason for a failure, so no page can decide about one. A read may say that its old value must not be drawn after a failure.

## Reads that need a rule of their own

- **The colours on the truck page** use that. If the read fails, the whole drawing has no colours and says that they could not be checked. While it is under way they stay: the page already matches a colour to the tyre on the wheel.
- **Due inspections before a trip.** Start trip is held only while nothing was ever read, and the page says why. On an old answer it is open: the server decides, and refuses a trip that may not start. Adding a trailer asks a new question. End trip is never held by them. If they are not known when it is pressed, its question says that the truck may have an inspection to do and that we have not been able to check. The chosen driver and the added trailers stay.
- **Reported differences** (comment 14766). One of the two reads fails, a 404 included: the reports that did load stay, and a line says that the others could not be checked. Both fail: the section says so and does not go away. While loading it says nothing, because it is nearly always empty.
- **The price in Receive tyres.** "No list price" is an answer and not a failure. Receive waits only while a price is being asked, and after a failure until a price is typed, as today.
- **How old is too old.** The first page, problems, money at risk and spares: one minute. They are asked again when the page opens or the window comes back, and are tried once. Their pages always say when they were read, beside Refresh (FR-DSH-013). Every other read keeps today's rule, which asks each time, because saves do not yet mark every read out of date. TYRE-514 does that, and then the minute becomes the rule for all.
- **What was read is kept for an hour,** as the rule of the whole app, so that Back lands on the exact row (comment 14888). Photos, a driver's inspections and a driver's trip say their own 5 minutes, as today. When `/api/me` names another person than before, everything that was read for the first is thrown away, and so it is when another tab signs in as somebody else, or when the role or the depots change. So a second tab cannot show it.
- **The truck's edit form** holds only what was typed. A field that nobody touched follows the newest read, so that a save never puts back an older value or removes a colleague's tag. A field typed in and put back as it was counts as not touched. A save sends what differs from what the field showed when typing began, and words typed while it runs stay. It also sends what each of those fields showed. If somebody else has changed one of them since, the server saves nothing. The line below Save changes names each such field and what stands there now, the field says it too, and the next press replaces it knowingly. A field that already holds what was sent is no change, so a repeat after a lost answer works. Tags are merged: what one person adds or takes off takes nothing from the other. A truck's home depot is a depot or a store (the owner, 30 December, comment 14898). Another kind, or a depot or an operating group that has closed, is never saved as a new choice. A truck that already stands at one shows it by its name, and keeps it until somebody chooses another. A page from before the update, which does not say what its fields showed, saves nothing and says that the app is being updated.
- **Every answer to Save changes stands in one line below the button,** which is on the page before it has words, whatever else the form shows. A word at a field is added to it and never takes its place. The focus goes to the first such field, or stays at the button, for a person who still waits. It never moves under somebody who types or has gone on.
- **What somebody has chosen in a box stays there by its name when it leaves the list,** with "(no longer listed)" after it. It is sent, and the server refuses it in words, so no choice is dropped in silence. Schedule an inspection and Receive tyres do the same.
- **A filter stands outside the `Load` whose question it changes.** What it shows from the answer, such as the list of rules or a count, is a small part of its own.
- **The phone's keypad without the fleet's tread step** is final at once.
- **On `/my`, while the person's account is not there,** the tenant's zone is not known. The page then uses no day at all, and never UTC's: a row shows the truck and "overdue", and no date. "Nothing due." is the server's own answer and holds no day, so it stands without the account. Only while an inspection waits on the phone does it need the zone, and until then its place is kept empty. The place stays when the zone shows that a truck of the trip is due again, so that nothing below it moves. If the account has failed and a date, that line or an inspection may be missing for it, the page says so below the lists, with Try again, where it moves nothing. The page still moves when the trip answers after the inspections, as it did before this work. TYRE-566 ends that with one read.

## Who you are, and what you may open

- **`/api/me` gives the person's name and role, and only decides what the app draws.** The server checks the person and the role again on every request, so nothing opens when it fails.
- **When `/api/me` fails,** each page that asks for a right says it as for any read, and the thing is "your account": "We could not load your account. The server could not be reached. Check your connection, then try again.", with Try again. Never "permission", and no longer an empty page. The ticket has "We could not check who you are": the owner read that idea as a fault in who may do what (29 December), and it is none.
- **On `/`** it has a second button, "My inspections", because the installed app opens there, and `/my` shows an inspection that is open on the phone. A phone remembers that its last person starts on `/my`, as it remembers the tenant, and then goes there at once without waiting for `/api/me`: no press, and no 7 seconds of an empty page. It is forgotten with the sign-in, and only decides which page is drawn. The button is for a phone or a PC that does not know yet. An office person is no longer sent to the driver's page without a word. `/my` itself asks for no right and keeps working.
- **One page that says no,** for all 17 routes that ask for a right, capture included. The title is the page's own name. Then: "Your role cannot open this page. Ask a controller if you need it.", and one button back: "Back to the first page", or "My inspections" for a driver. A controller may open every one of the 17 today. It says nothing about what is on the page.
- **An address that leads nowhere** gets the same page: "Page not found", "This address leads nowhere. It may be an old link.", and the same button.
- **A page that was never opened before** has its code still to fetch. Without signal it says so and offers Try again. The app loads itself again only when the server has just answered, because the browser's own error page would stand in its place otherwise. The browser's word about the signal is not enough. A fetch that gets no answer in 10 seconds says "This page could not be shown.", with Try again. The page appears by itself when its code comes after that. Try again asks a second time beside the first request. If the first one comes, the page opens. If the second one comes, the app loads itself again and opens the page from it. So one press gets out of a request that hangs, and no press throws away one that is only slow. The page's name stands as its heading and in the tab at once, and the menu marks it. If the code takes longer than a second, the page also says "Loading." Once the code of one page has failed, no other page is drawn without its styles. Today the old page stands there under the new address, for ever. The app loads itself again only for a page that is still on screen, never under somebody who has gone on to another form.
- **The first download of the app, before any of it runs.** When a start-up file fails or never answers, "Loading." stays on a white page for ever. A phone that changes network at that moment does this. After 10 seconds the page says under it: "Tyre Track is taking long to load. Check your connection, then try again.", with a button. The words are true for a slow line too, and go as soon as the app's own script runs. From then on the app has its own limits and words, and a reload in the middle of a sign-in would cost the person a new code. A style rule in the page does it, with no script, and the app's own stylesheet may not hold it back. The app draws only when its styles are there, in every browser.

## Empty

`EmptyState` has no default look. The caller must say which of the three it is, so a new page cannot forget it. The design has a fourth, "not found": `Load` says that itself, with the way to the list.

| Kind | Look | Holds |
|---|---|---|
| Nothing to do | tick | nothing more |
| Nothing matches | search icon | the filters that are on, by name, and "Clear them" ("Clear it" for one) |
| Nothing added yet | the thing's icon | the first step as a button, for a role that may take it |

- Every empty list in the office gets one of the three, also where a plain sentence stands today. A depot from a link and the status "Closed" are filters too. The status "All" hides nothing.
- With "Critical" and "Assigned to me" on and no match: "Nothing matches", "Critical and Assigned to me may be hiding the rest.", "Clear them". The page cannot know that there is a rest, so it does not claim it. Slice 8 counts them.
- **A new fleet never gets the tick** over problems, money at risk or spares. Their answers do not say whether the fleet is new. So when such a list is empty with no filter on, the page also reads `/api/onboarding-progress`, which exists. No tyre fitted yet: "Nothing added yet". Until that answer is there, nothing is claimed.

## Out

Saving, any new look, plain names (slice 5), how many a filter hides (slice 8), one read for the whole truck (slice 10), and keeping a typed search in the address, so that Back after a search finds it again. Capture keeps its own reads and words, because it must work with no signal, but it never says "Loading" for ever: a read that waits for signal says "Find signal and try again" in capture's own words, and goes on by itself when the signal is back. Its private `answerOf` and the sign-in gate's `failureOf` ask the shared one what an answer is.

## Choices

- **`Load` as designed, and not a hook.** A hook hands a page the error, and each page then decides again.
- **`what` for each read stands beside its address and key,** once. "This truck" stays as the ticket has it. The other phrases use today's names until slice 5. The plan has the list.
- **Lint keeps the door shut.** `useQuery`, `useQueries` and `useInfiniteQuery` are refused everywhere in `web/src` but in a named list of files, and so is reading a read's last failed try, but in `useFailure`. Of the three rules of comment 14812, the old kit and `@radix-ui` are gone, and the sign-in library and Dexie are already refused everywhere. The rule on `apiGet` and its test with a made-up folder are left.
- **The driver's first page** moves if `npm run bundle:check` passes with today's ceilings. 641 bytes of CSS are left. If it does not fit, that page keeps its lines and shares `answerOf` only, as the ticket says.
- **Photos stay outside `Load`,** beside the three that the ticket names. The plan tried them on it: one photo that fails then hides every photo that loaded. The owner was told on 29 December.
- **ADR-0022** says today that every read is asked again after a minute. Until TYRE-514 that is four. The ADR says what is true when each lands.

## How we know it works

Every line of the ticket's definition of done and of its four comments, every case that the earlier tickets of this run left for it, and:

- each row of the first table, for a whole page and a part, tested once in `Load`'s own tests, and that an open question does not change;
- the ten cases that the review of TYRE-518 left (no signal, a failed refresh behind an open question, a list that fills a box), each with a test on the page where it was found, but for the line inside a question, which rule 5 now answers another way;
- for every office page: its read fails, is missing, is refused, and fails on a refresh with words typed. Seen in the browser, in both themes, at 1440, 1280 and 390;
- a controller goes to a truck from a list, waits, presses Back, and the same row is where it was;
- a driver with a weak signal or none, on `/`, on `/my` and in capture: the steps before and after are counted, and no way is longer;
- the built app: a start-up file that fails, a network that changes during the first load, and a page whose code never comes, each seen under the real content policy;
- each lint rule refuses one planted case of each form and lets one valid sample through;
- the size table of the driver's download, with the import behind each rise.
