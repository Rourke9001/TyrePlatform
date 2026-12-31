import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { useInnermostTrap } from "../ui/focusTrap";
import { useScrollPadding } from "../ui/useScrollPadding";
import { OldData, type OldDataProps } from "./OldData";
import { PageContext, pageStore, usePage } from "./page";
import { useAsked } from "./useAsked";
import "./office.css";

function AtFoot({ children }: { children: ReactNode }) {
  const foot = useRef<HTMLDivElement>(null);
  useScrollPadding(foot, "bottom");
  return (
    <div ref={foot} className="office-notice tr-foot">
      <div className="office-notice__line">{children}</div>
    </div>
  );
}

function useHeld<T>(value: T, held: boolean): T {
  const [last, setLast] = useState(() => value);
  if (!held && last !== value) setLast(() => value);
  return held ? last : value;
}

function Notice() {
  const { store, atTop } = usePage();
  const inQuestion = useInnermostTrap() !== null;
  const troubles = useHeld(useSyncExternalStore(store.subscribe, store.troubles), inQuestion);
  const presses = useHeld(useSyncExternalStore(store.subscribe, store.presses), inQuestion);
  const old = [...troubles].filter(([, { oldStands }]) => oldStands);
  const { said, press, ask } = useAsked<Pick<OldDataProps, "troubles" | "still">>(
    old.length === 0
      ? null
      : {
          troubles: old.map(([, trouble]) => trouble),
          still: old.every(([read]) => presses.get(read)?.still),
        },
  );
  const line =
    said === null ? null : (
      <OldData
        {...said}
        asking={press?.asking}
        onAsk={() => ask(() => store.ask([...troubles.keys()]))}
      />
    );
  return line === null || atTop ? line : <AtFoot>{line}</AtFoot>;
}

export function PageReads({ atTop = false, children }: { atTop?: boolean; children: ReactNode }) {
  const client = useQueryClient();
  const [store] = useState(() => pageStore(client));
  const page = useMemo(() => ({ store, atTop }), [store, atTop]);
  return (
    <PageContext value={page}>
      {atTop ? <Notice /> : null}
      {children}
      {atTop ? null : <Notice />}
    </PageContext>
  );
}
