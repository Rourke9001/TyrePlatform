import {
  hashKey,
  useQuery,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { answerOf, unreached, unsetSetting, type Answer } from "../api/answerOf";
import { useFailure } from "../api/useFailure";
import { useSignal } from "../api/useSignal";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { focusBack } from "../ui/focusBack";
import { LeavingButton } from "../ui/LeavingButton";
import { InQuestion } from "../ui/question";
import { usePage, type LoadAround, type Press } from "./page";
import { backTo, loading, nothingInHand, type Trouble, type TroubleInHand } from "./words";
import "./office.css";

interface Named {
  what: string;
  list?: { label: string; to: string };
  oldIsWrong?: true;
}

export type Loadable<T, Q = T> = Omit<UseQueryOptions<Q, Error, T>, "enabled" | "queryFn"> &
  Named & { queryFn: () => Promise<Q> };

type Asked<T> = Pick<
  UseQueryResult<T>,
  | "data"
  | "dataUpdatedAt"
  | "error"
  | "errorUpdateCount"
  | "failureCount"
  | "failureReason"
  | "fetchStatus"
  | "isFetching"
>;

export interface Reading<At = number | null> {
  readAt: At;
  asking: boolean;
  failed: boolean;
  loading: string | null;
}

type Body<T> = { quietWhileLoading?: true } & (
  | { beside?: undefined; children: (value: T, reading: Reading<number>) => ReactNode }
  | { beside: true; children: (value: T | null, reading: Reading) => ReactNode }
);

const LoadsAround = createContext<readonly LoadAround[]>([]);

export function Load<T, Q = T>({ of, ...body }: { of: Loadable<T, Q> } & Body<T>) {
  const { what, list, oldIsWrong, ...asked } = of;
  const read = useQuery(asked);
  const { queryKey } = of;
  return (
    <Shown
      key={body.beside ? "part" : hashKey(queryKey)}
      of={{ what, list, oldIsWrong, queryKey }}
      read={read}
      {...body}
    />
  );
}

function troubleOf<A extends Answer | null>(
  answer: A,
  barred: boolean,
  noSignal: boolean,
): A | Trouble {
  if (barred) return answer;
  if (noSignal) return "no signal";
  return answer === "missing" ? "failed" : answer;
}

function toCheck(trouble: Trouble | null): TroubleInHand | null {
  return trouble === null ||
    trouble === "signed out" ||
    trouble === "missing" ||
    trouble === "refused"
    ? null
    : trouble;
}

interface Failure {
  hash: string;
  dataUpdatedAt: number;
  error: Error;
}

function useLastFailure(
  hash: string,
  read: Asked<unknown>,
  press: Press | undefined,
  signal: boolean,
): Error | null {
  const { dataUpdatedAt } = read;
  const error = useFailure(read);
  const [last, setLast] = useState<Failure | null>(null);
  const sameRead = last?.hash === hash && last.dataUpdatedAt === dataUpdatedAt;
  if (error !== null) {
    const waitsForSignal = !signal && unreached(error);
    if (!waitsForSignal && (!sameRead || last.error !== error)) {
      setLast({ hash, dataUpdatedAt, error });
    }
    return error;
  }
  const unanswered =
    press?.asking === true ||
    read.failureCount > 0 ||
    (read.data === undefined && read.errorUpdateCount > 0);
  return sameRead && unanswered ? last.error : null;
}

interface SentenceProps {
  of: Named;
  trouble: Trouble | null;
  says: string | null;
  press: Press | undefined;
  part: boolean;
  heading: boolean;
  glove: boolean;
  onAsk?: () => void;
}

function Sentence({ of, trouble, says, press, part, heading, glove, onAsk }: SentenceProps) {
  const { what, list, oldIsWrong } = of;
  const leadId = useId();
  if (trouble === null) return part && <Banner role="status" title={null} />;
  const { lead, rest, button } = nothingInHand(what, trouble, {
    verb: oldIsWrong ? "check" : "load",
    still: press?.still,
    says,
  });
  const size = glove ? "glove" : "md";
  const wayBack = trouble === "missing" || trouble === "refused" ? list : undefined;
  return (
    <Banner
      role={part ? "status" : "alert"}
      tone={trouble === "no signal" ? "warning" : "critical"}
      title={
        heading ? (
          <h1 id={leadId} className="office-heading" tabIndex={-1}>
            {lead}
          </h1>
        ) : (
          <span id={leadId}>{lead}</span>
        )
      }
      action={
        button && onAsk ? (
          <LeavingButton
            size={size}
            aria-describedby={leadId}
            loading={press?.asking}
            onClick={onAsk}
          >
            Try again
          </LeavingButton>
        ) : wayBack !== undefined ? (
          <Button size={size} to={wayBack.to}>
            {backTo(wayBack.label)}
          </Button>
        ) : null
      }
      actionBelow
    >
      {rest}
    </Banner>
  );
}

export function CouldNotLoad({
  what,
  failure,
  press,
  onAsk,
}: {
  what: string;
  failure: Error | null;
  press: Press | undefined;
  onAsk?: () => void;
}) {
  const { atTop } = usePage();
  const noSignal = !useSignal() && unreached(failure);
  const answer = failure === null ? null : answerOf(failure);
  return (
    <Sentence
      of={{ what }}
      trouble={troubleOf(answer, answer === "refused", noSignal)}
      says={unsetSetting(failure)}
      press={press}
      part
      heading={false}
      glove={atTop}
      onAsk={onAsk}
    />
  );
}

export function Shown<T>({
  of,
  read,
  ...body
}: { of: Named & { queryKey: QueryKey }; read: Asked<T> } & Body<T>) {
  if (useContext(InQuestion)) throw new Error("Read it before the question opens");
  const { store, atTop } = usePage();
  const { enter, report } = store;
  const { what, list, oldIsWrong } = of;
  const id = useId();
  const hash = hashKey(of.queryKey);
  const inside = useContext(LoadsAround);
  const whole = !body.beside;
  const around = useMemo(() => [...inside, { id, whole }], [inside, id, whole]);
  const part = !whole || inside.some((load) => load.whole);
  useLayoutEffect(() => enter(id, { read: hash, whole, inside }), [enter, id, hash, whole, inside]);
  const speaks = useSyncExternalStore(store.subscribe, () => store.speaks(id));
  const press = useSyncExternalStore(store.subscribe, () => store.presses().get(hash));
  const signal = useSignal();

  const failure = useLastFailure(hash, read, press, signal);
  const answer = failure === null ? null : answerOf(failure);
  const barred = answer === "refused" || (answer === "missing" && list !== undefined);
  const inHand = barred || (oldIsWrong && failure !== null) ? undefined : read.data;
  const trouble = troubleOf(answer, barred, !signal && unreached(failure));
  const says = unsetSetting(failure);

  const kind = read.data === undefined ? null : toCheck(trouble);
  const { dataUpdatedAt, isFetching: asking } = read;
  const oldStands = inHand !== undefined;
  const failed = !oldStands && trouble !== null;
  const waits = oldStands || failed ? null : loading(what);
  useLayoutEffect(() => {
    if (kind === null) return;
    return report(id, { what, kind, says, readAt: dataUpdatedAt, oldStands });
  }, [report, id, hash, what, kind, says, dataUpdatedAt, oldStands]);

  const takenAway = barred && read.data !== undefined;
  useLayoutEffect(() => {
    if (takenAway) focusBack();
  }, [takenAway]);

  return (
    <LoadsAround value={around}>
      {speaks && (
        <Sentence
          of={of}
          trouble={oldStands ? null : trouble}
          says={says}
          press={press}
          part={part}
          heading={whole && list !== undefined}
          glove={atTop}
          onAsk={() => void store.ask([hash])}
        />
      )}
      {speaks && waits !== null && !body.quietWhileLoading && (
        <p className="office-loading">{waits}</p>
      )}
      {body.beside
        ? body.children(inHand ?? null, {
            readAt: inHand === undefined ? null : dataUpdatedAt,
            asking,
            failed,
            loading: waits,
          })
        : inHand !== undefined
          ? body.children(inHand, { readAt: dataUpdatedAt, asking, failed, loading: null })
          : null}
    </LoadsAround>
  );
}
