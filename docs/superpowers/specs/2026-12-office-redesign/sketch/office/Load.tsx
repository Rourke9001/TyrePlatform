import { hashKey, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import {
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { Banner } from "@web/ui/Banner";
import { Button } from "@web/ui/Button";
import { Skeleton } from "@web/ui/Skeleton";
import { answerOf } from "./answerOf";
import { PageContext, type Page, type Said, type Trouble } from "./page";

const MINUTE = 60_000;

export type Loadable<T> = Omit<UseQueryOptions<T>, "enabled"> & {
  // "this truck". Every sentence about a failed read is built from it.
  what: string;
};

type LoadProps<T> =
  // `beside?: undefined` is what lets TypeScript tell the two apart. Without it
  // `value` has no type in either form.
  | { of: Loadable<T>; beside?: undefined; children: (value: T) => ReactNode }
  | { of: Loadable<T>; beside: true; children: (value: T | null) => ReactNode };

export function Load<T>(props: LoadProps<T>) {
  const above = useContext(PageContext);
  const record = hashKey(props.of.queryKey);
  const here = useRef(false);
  const voice = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [troubles, setTroubles] = useState<ReadonlyMap<string, Trouble>>(
    new Map(),
  );

  // Words about one record do not stand over the next one.
  const [drawn, setDrawn] = useState(record);
  if (drawn !== record) {
    setDrawn(record);
    setSaid(null);
  }

  useLayoutEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  // The button that was pressed took the focus with it when it went.
  useLayoutEffect(() => {
    if (said !== null && nothingHasFocus()) voice.current?.focus();
  }, [said]);

  const page = useMemo<Page>(
    () => ({
      depth: above === null ? 0 : above.depth + 1,
      say(next) {
        if (here.current) setSaid(next);
        if (!here.current || next === null) above?.say(next);
      },
      report:
        above?.report ??
        ((id, trouble) => {
          setTroubles((before) => {
            const after = new Map(before);
            if (trouble === null) after.delete(id);
            else after.set(id, trouble);
            return after;
          });
        }),
    }),
    [above],
  );

  return (
    <PageContext value={page}>
      {above === null ? <Notice troubles={troubles} /> : null}
      {/* No role: an empty status line would be found by every test, and by
          every screen reader, that looks for the one with words in it. */}
      <div ref={voice} tabIndex={-1} aria-live={said?.heard ? "off" : "polite"}>
        {said === null ? null : (
          <Banner
            role={undefined}
            tone={said.good ? "success" : "critical"}
            title={said.words}
          />
        )}
      </div>
      <Read key={record} page={page} {...props} />
    </PageContext>
  );
}

// Keyed by the record, so nothing typed for one is still there for the next.
function Read<T>({ page, ...props }: LoadProps<T> & { page: Page }) {
  const { what, ...asked } = props.of;
  const { depth, report } = page;
  const id = useId();
  const read = useQuery({ staleTime: MINUTE, ...asked });

  // The library forgets a failure with no older answer behind it as soon as it
  // asks again. Held, or "Try again" would go from under the finger on it.
  const [held, setHeld] = useState<Error | null>(null);
  if (read.data !== undefined) {
    if (held !== null) setHeld(null);
  } else if (read.error !== null && read.error !== held) {
    setHeld(read.error);
  }

  const error = read.error ?? held;
  const answer = error === null ? null : answerOf(error);
  const barred = answer === "missing" || answer === "refused";
  const value = barred ? undefined : read.data;

  const troubled = answer !== null && !barred;
  const shown = value !== undefined;
  const signedOut = answer === "signed out";
  const again = read.refetch;
  useLayoutEffect(() => {
    if (!troubled) return;
    report(id, { what, depth, shown, signedOut, again });
    return () => report(id, null);
  }, [troubled, report, id, what, depth, shown, signedOut, again]);

  // The outermost Load's own trouble is said by the notice above it.
  const words = barred || depth > 0 ? wordsFor(what, answer) : null;

  if (props.beside) {
    return (
      <>
        {shown || words === null ? null : <p>{words}</p>}
        {props.children(value ?? null)}
      </>
    );
  }
  if (value !== undefined) return <>{props.children(value)}</>;
  if (words !== null) {
    return depth === 0 ? (
      <Banner tone="critical" title={words} />
    ) : (
      <p>{words}</p>
    );
  }
  if (troubled) return null;
  if (read.fetchStatus === "paused") {
    return <p>{`You have no signal. We will load ${what} when it is back.`}</p>;
  }
  return <Skeleton label={`Loading ${what}`} />;
}

function wordsFor(
  what: string,
  answer: ReturnType<typeof answerOf> | null,
): string | null {
  switch (answer) {
    case null:
      return null;
    case "missing":
      return `We could not find ${what}. It may have been removed, or it may be outside your depots.`;
    case "refused":
      return `You do not have permission to see ${what}.`;
    default:
      return `We could not load ${what}.`;
  }
}

const inWords = new Intl.ListFormat("en-ZA");

// One notice for every read on the page that did not work, not one each.
function Notice({ troubles }: { troubles: ReadonlyMap<string, Trouble> }) {
  const [asking, setAsking] = useState(false);
  if (troubles.size === 0) return null;

  const all = [...troubles.values()].sort((a, b) => a.depth - b.depth);
  const names = inWords.format(all.map((trouble) => trouble.what));
  const shown = all.some((trouble) => trouble.shown);
  const title = all.some((trouble) => trouble.signedOut)
    ? `We could not confirm your sign-in, so we could not ${shown ? "check" : "load"} ${names}.`
    : `We could not ${shown ? "check" : "load"} ${names}.`;

  async function again() {
    if (asking) return;
    setAsking(true);
    await Promise.all(all.map((trouble) => trouble.again()));
    setAsking(false);
  }

  return (
    <Banner
      tone={shown ? "warning" : "critical"}
      title={title}
      action={
        // aria-disabled, not disabled, so the keyboard keeps its place.
        <Button
          aria-disabled={asking || undefined}
          onClick={() => void again()}
        >
          {shown ? "Check again" : "Try again"}
        </Button>
      }
    >
      {shown ? "What you see may be out of date." : null}
    </Banner>
  );
}

function nothingHasFocus(): boolean {
  return (
    document.activeElement === null || document.activeElement === document.body
  );
}
