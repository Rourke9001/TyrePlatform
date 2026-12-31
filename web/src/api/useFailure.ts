import { saidAtOnce } from "./answerOf";
import { useSignal } from "./useSignal";

interface Tried<E> {
  error: E | null;
  failureReason: E | null;
}

export function useFailures<E>(reads: readonly Tried<E>[]): (E | null)[] {
  const signal = useSignal();
  return reads.map(({ error, failureReason }) =>
    saidAtOnce(failureReason, signal) ? failureReason : error,
  );
}

export const useFailure = <E>(read: Tried<E>): E | null => useFailures([read])[0];
