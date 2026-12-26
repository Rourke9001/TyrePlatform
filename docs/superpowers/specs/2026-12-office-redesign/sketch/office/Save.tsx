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
  what: string;
  check: (draft: Draft) => { body: Body } | Fault<Draft>;
  send: (body: Body) => Promise<Reply>;
  told: (body: Body, reply: Reply) => string;
  putRight: string | ((draft: Draft) => Question);
  refusals?: Record<
    string,
    "server" | ((body: Body, said: string) => Fault<Draft>)
  >;
}

interface SaveProps<Draft, Body, Reply> {
  of: Saveable<Draft, Body, Reply>;
  draft: Draft;
  button: string;
  quiet?: true;
  done?: (body: Body, reply: Reply) => void;
  clear?: () => void;
  children?: (
    faultAt: (field: keyof Draft & string) => string | undefined,
  ) => ReactNode;
}

interface Ending {
  words: string;
  good?: true;
  at?: string;
  away?: string;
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

  const underWay = useRef<Promise<unknown> | null>(null);
  const gone = useRef(false);
  const pressedFrom = useRef<Element | null>(null);
  const onScreen = useRef(draft);
  const sentFrom = useRef<Draft | null>(null);
  const drawn = useRef<Ending | null>(null);
  const settling = useRef<Ending | null>(null);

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
    if (!navigator.onLine) {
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
    void redrawn.then(() =>
      setTimeout(() => {
        if (settling.current === end) settling.current = null;
      }),
    );
    if (yes !== undefined && asking) {
      setAsking(false);
      await new Promise((later) =>
        requestAnimationFrame(() => setTimeout(later)),
      );
      if (gone.current) return;
    }
    setEnding(end);
    if (yes === undefined) return;
    setAsking(false);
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
  const said = ending === null || ending.at !== undefined ? null : ending;
  const lines = (shown: boolean) => (
    <>
      <p role="status">{shown && said?.good ? said.words : null}</p>
      <p role="alert">{shown && said && !said.good ? said.words : null}</p>
    </>
  );
  const look = quiet ? "secondary" : "primary";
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
  asked: boolean;
}

async function attempt<Draft, Body, Reply>(
  of: Saveable<Draft, Body, Reply>,
  body: Body,
  button: string,
): Promise<Attempt<Reply>> {
  const signIn = { ending: awayAs(button, NO_SIGN_IN), asked: false };
  try {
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
  void client.resetQueries({
    predicate: (query) => office(query) && query.state.data === undefined,
  });
  return client.invalidateQueries({ predicate: office });
}

function orElse<T>(run: () => T, otherwise: T): T {
  try {
    return run();
  } catch (error) {
    console.error(error);
    return otherwise;
  }
}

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
