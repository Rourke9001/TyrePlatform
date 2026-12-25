import {
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import {
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { ApiError } from "@web/api/apiError";
import { sender } from "@web/api/token";
import { Button } from "@web/ui/Button";
import { Dialog } from "@web/ui/Dialog";
import { answerOf, mayBeSaved } from "./answerOf";
import { PageContext } from "./page";

export interface Fault<Draft> {
  fault: string;
  at?: keyof Draft & string;
}
export interface Question {
  title: string;
  body: string;
  action: string;
  keep: string;
}

export interface Saveable<Draft, Body, Reply> {
  // "take this tyre off". The failure sentences are built from it.
  what: string;
  // What to send, or what is missing. Plain, so its tests need no screen.
  check: (draft: Draft) => { body: Body } | Fault<Draft>;
  send: (body: Body) => Promise<Reply>;
  told: (body: Body, reply: Reply) => string;
  // The way back. Or, when there is none, the question asked first.
  putRight: string | ((draft: Draft) => Question);
  // The server's "no", by code. `said` is its own sentence, because one code
  // can stand for several reasons (TY012, TY014).
  refusals?: Record<
    string,
    "server" | ((body: Body, said: string) => Fault<Draft>)
  >;
}

interface SaveProps<Draft, Body, Reply> {
  of: Saveable<Draft, Body, Reply>;
  draft: Draft;
  button: string;
  // Not this page's main button.
  quiet?: true;
  // Only on a yes, and only while this Save is still on the page.
  done?: (body: Body, reply: Reply) => void;
  // Empties the form after a yes, but only if every field of the draft on
  // screen still holds what was sent: what was typed while it saved is kept.
  clear?: () => void;
  children?: (
    faultAt: (field: keyof Draft & string) => string | undefined,
  ) => ReactNode;
}

// How a press ended: saved, something missing, refused, no answer, no signal, or
// a sign-in problem.
interface Ending {
  words: string;
  good?: true;
  at?: string;
  // The words when the button is not beside them to say what "this" is.
  away?: string;
  // It may be saved, so closing the question does not take the words away.
  unsure?: true;
}

export function Save<Draft, Body, Reply>({
  of,
  draft,
  button,
  quiet,
  done,
  clear,
  children,
}: SaveProps<Draft, Body, Reply>) {
  const client = useQueryClient();
  const page = useContext(PageContext);
  const formId = useId();
  const root = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState<Ending | null>(null);

  // A ref, because a second press in the same tick comes before React has
  // drawn the first (AR33).
  const underWay = useRef<Promise<unknown> | null>(null);
  const gone = useRef(false);
  const pressedFrom = useRef<Element | null>(null);
  const onScreen = useRef(draft);
  const sentFrom = useRef<Draft | null>(null);
  const drawn = useRef<Ending | null>(null);
  // The ending whose own re-reads may still take this form off the page.
  const settling = useRef<Ending | null>(null);

  // After the draw, so a render React throws away leaves no draft behind.
  useLayoutEffect(() => {
    onScreen.current = draft;
  });

  useLayoutEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      const last = settling.current;
      if (last !== null) page?.say(asSaid(last, drawn.current === last));
    };
  }, [page]);

  // A send outlives its form. The same form opened again waits for that answer
  // too, or one move could be written twice (rule 3).
  const { what } = of;
  useLayoutEffect(() => {
    let here = true;
    const before = adrift.get(client)?.get(what);
    if (before !== undefined) {
      underWay.current = before;
      setBusy(true);
      void before.then(() => {
        if (!here) return;
        underWay.current = null;
        setBusy(false);
      });
    }
    return () => {
      here = false;
      if (underWay.current !== null) setAdrift(client, what, underWay.current);
    };
  }, [client, what]);

  // A fault goes to its field, and the focus with it, unless the person has
  // moved on since the press. A field that does not show it leaves it to the
  // button, so no fault is silent.
  useLayoutEffect(() => {
    drawn.current = ending;
    if (ending?.at === undefined) return;
    const field = root.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"]',
    );
    if (!field) {
      setEnding({ ...ending, at: undefined });
      return;
    }
    const now = document.activeElement;
    if (now === pressedFrom.current || now === document.body) field.focus();
  }, [ending]);

  function press() {
    if (underWay.current !== null) return;
    pressedFrom.current = document.activeElement;
    page?.say(null);
    const checked = of.check(draft);
    if ("fault" in checked) {
      setEnding({ words: checked.fault, at: checked.at });
      return;
    }
    // Never handed to the library: it would hold the save and send it by
    // itself when the signal came back, after the person had moved on (N1).
    if (!navigator.onLine) {
      // The same words again change nothing a screen reader hears, so the
      // line is empty for a frame first.
      setEnding(null);
      requestAnimationFrame(() => {
        if (!gone.current) setEnding({ words: NO_SIGNAL });
      });
      return;
    }
    setBusy(true);
    setEnding(null);
    sentFrom.current = draft;
    underWay.current = deliver(checked.body);
  }

  async function deliver(body: Body) {
    const { ending: end, yes, asked } = await attempt(of, body, button);
    underWay.current = null;
    setBusy(false);
    const redrawn = asked ? markOffice(client) : Promise.resolve();
    if (gone.current) {
      page?.say(asSaid(end, false));
      return;
    }
    settling.current = end;
    // One turn later, because the library tells React about a new answer in a
    // timer of its own.
    void redrawn.then(() =>
      setTimeout(() => {
        if (settling.current === end) settling.current = null;
      }),
    );
    if (yes !== undefined && asking) {
      // The question closes and is drawn first, and its words come a frame
      // later, so they land in a line already back on the page. If the form
      // leaves meanwhile, its own clean-up passes the words to the page.
      setAsking(false);
      await new Promise((later) =>
        requestAnimationFrame(() => setTimeout(later)),
      );
      if (gone.current) return;
    }
    setEnding(end);
    if (yes === undefined) return;
    setAsking(false);
    // The save landed, and a fault in the page's own code does not undo it.
    orElse(() => done?.(body, yes.reply), undefined);
    if (
      sentFrom.current !== null &&
      sameFields(onScreen.current, sentFrom.current)
    ) {
      orElse(() => clear?.(), undefined);
    }
  }

  function open() {
    if (underWay.current !== null) return;
    page?.say(null);
    setEnding((last) => (last?.unsure ? last : null));
    setAsking(true);
  }

  function close() {
    if (underWay.current !== null) return;
    setEnding((last) => (last?.unsure ? last : null));
    setAsking(false);
  }

  const form = (send: ReactNode) => (
    // noValidate, or the browser's own bubble speaks before `check` does.
    <form
      id={formId}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        press();
      }}
    >
      {children?.((field) => (ending?.at === field ? ending.words : undefined))}
      {send}
    </form>
  );
  // Both lines are on the page from the first draw, empty until they have
  // words, because a region that arrives with its words may not be read out.
  const said = ending === null || ending.at !== undefined ? null : ending;
  const lines = (shown: boolean) => (
    <>
      <p role="status">{shown && said?.good ? said.words : null}</p>
      <p role="alert">{shown && said && !said.good ? said.words : null}</p>
    </>
  );
  const look = quiet ? "secondary" : "primary";
  // aria-disabled, not disabled, so the keyboard keeps its place.
  const waiting = busy
    ? ({ "aria-disabled": true, "aria-busy": true } as const)
    : {};

  if (typeof of.putRight === "string") {
    return (
      <div ref={root}>
        {form(
          <Button type="submit" variant={look} {...waiting}>
            {busy ? "Saving…" : button}
          </Button>,
        )}
        {lines(true)}
      </div>
    );
  }

  const question = asking ? of.putRight(draft) : null;
  return (
    <div ref={root}>
      <Button variant={look} onClick={open} {...waiting}>
        {busy && question === null ? "Saving…" : button}
      </Button>
      {/* Hidden while the question has its own lines. */}
      <div aria-hidden={question !== null || undefined}>
        {lines(question === null)}
      </div>
      {question === null ? null : (
        <Dialog
          open
          onClose={close}
          title={question.title}
          description={question.body}
          actions={
            <>
              <Button onClick={close} aria-disabled={busy || undefined}>
                {question.keep}
              </Button>
              <Button type="submit" form={formId} variant="danger" {...waiting}>
                {busy ? "Saving…" : question.action}
              </Button>
            </>
          }
        >
          {form(null)}
          {lines(true)}
        </Dialog>
      )}
    </div>
  );
}

const NO_SIGNAL =
  "You have no signal, so nothing was sent. Press again when it is back.";
const NO_SIGN_IN = "We could not confirm your sign-in, so nothing was saved.";
const NO_ANSWER =
  "No answer came back, so this may already be saved. Check before you press again.";

interface Attempt<Reply> {
  ending: Ending;
  yes?: { reply: Reply };
  // The server was asked, so what the office shows may be out of date.
  asked: boolean;
}

// Never rejects: whatever happens, the person is told something.
async function attempt<Draft, Body, Reply>(
  of: Saveable<Draft, Body, Reply>,
  body: Body,
  button: string,
): Promise<Attempt<Reply>> {
  const signIn = { ending: awayAs(button, NO_SIGN_IN), asked: false };
  try {
    // client.ts asks for this again. Asked for here first, because once it
    // fails in there nobody can tell that nothing was sent.
    await sender();
  } catch {
    return signIn;
  }
  let reply: Reply;
  try {
    reply = await of.send(body);
  } catch (error) {
    if (answerOf(error) === "signed out") return signIn;
    return { ending: noFrom(of, body, button, error), asked: true };
  }
  const told = orElse(() => of.told(body, reply), "Saved.");
  const words =
    typeof of.putRight === "string" ? `${told} ${of.putRight}` : told;
  return { ending: { words, good: true }, yes: { reply }, asked: true };
}

function noFrom<Draft, Body, Reply>(
  of: Saveable<Draft, Body, Reply>,
  body: Body,
  button: string,
  error: unknown,
): Ending {
  const failed = {
    words: `The server could not ${of.what}. Nothing was changed.`,
  };
  if (error instanceof ApiError && error.code !== null) {
    const { refusals = {} } = of;
    if (Object.hasOwn(refusals, error.code)) {
      const refusal = refusals[error.code];
      if (refusal === "server") return { words: error.message };
      return orElse(() => {
        const { fault, at } = refusal(body, error.message);
        return { words: fault, at };
      }, failed);
    }
  }
  if (mayBeSaved(error)) return { ...awayAs(button, NO_ANSWER), unsure: true };
  if (answerOf(error) === "refused")
    return { words: `You do not have permission to ${of.what}.` };
  return failed;
}

// Sends whose form has gone, by job. Kept with the client, so it outlives the
// page and each test starts with none.
const adrift = new WeakMap<QueryClient, Map<string, Promise<unknown>>>();

function setAdrift(client: QueryClient, what: string, sent: Promise<unknown>) {
  const jobs = adrift.get(client) ?? new Map<string, Promise<unknown>>();
  adrift.set(client, jobs);
  const all = Promise.all([jobs.get(what), sent]);
  jobs.set(what, all);
  void all.then(() => {
    if (jobs.get(what) === all) jobs.delete(what);
  });
}

// The first word of each read that no save in the office changes: the phone's
// own, who you are, the fleet's colours, and photographs.
const KEPT: ReadonlySet<unknown> = new Set([
  "capture-context",
  "my-tasks",
  "my-trip",
  "me",
  "branding",
  "photo",
]);

function markOffice(client: QueryClient): Promise<void> {
  const office = (query: Query) => !KEPT.has(query.queryKey[0]);
  // A read still on its first load left before the save, and the library would
  // let its answer land as up to date. It starts again.
  void client.resetQueries({
    predicate: (query) => office(query) && query.state.data === undefined,
  });
  return client.invalidateQueries({ predicate: office });
}

// A fault in a function the job or the page wrote must not cost the person the
// server's answer.
function orElse<T>(run: () => T, otherwise: T): T {
  try {
    return run();
  } catch (error) {
    console.error(error);
    return otherwise;
  }
}

// A page may build a new draft object with the same fields, so the fields
// are compared, not the object.
function sameFields<Draft>(now: Draft, sent: Draft): boolean {
  if (Object.is(now, sent)) return true;
  if (
    typeof now !== "object" ||
    typeof sent !== "object" ||
    now === null ||
    sent === null
  )
    return false;
  const keys = Object.keys(now);
  return (
    keys.length === Object.keys(sent).length &&
    keys.every((key) =>
      Object.is(
        (now as Record<string, unknown>)[key],
        (sent as Record<string, unknown>)[key],
      ),
    )
  );
}

function awayAs(button: string, words: string): Ending {
  return {
    words,
    away: `${button}: ${words.charAt(0).toLowerCase()}${words.slice(1)}`,
  };
}

function asSaid(ending: Ending, heard: boolean) {
  return {
    words: ending.away ?? ending.words,
    good: ending.good === true,
    heard,
  };
}
