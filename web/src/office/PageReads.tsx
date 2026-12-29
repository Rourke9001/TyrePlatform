import { useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { useReadAt } from "../time/tenantTime";
import { Banner } from "../ui/Banner";
import { cx } from "../ui/cx";
import { useInnermostTrap } from "../ui/focusTrap";
import { LeavingButton } from "../ui/LeavingButton";
import { makeRoomForNotice } from "../ui/roomForNotice";
import { useLowWindow, usePhone } from "../ui/useMediaQuery";
import { useScrollPadding } from "../ui/useScrollPadding";
import { PageContext, pageStore, usePage, type Trouble } from "./page";
import { inHand, type TroubleInHand } from "./words";
import "./office.css";

const LOUDEST_FIRST: readonly TroubleInHand[] = ["not renewed", "no signal", "no answer", "failed"];

function Line({ troubles }: { troubles: ReadonlyMap<string, Trouble> }) {
  const { store, atTop } = usePage();
  const presses = useSyncExternalStore(store.subscribe, store.presses);
  const readAt = useReadAt();
  const narrow = usePhone();
  const reads = [...troubles.keys()];
  const pressed = reads.map((read) => presses.get(read));
  const all = [...troubles.values()];
  const loudest = LOUDEST_FIRST.find((kind) => all.some((trouble) => trouble.kind === kind))!;
  const settings = all.flatMap(({ kind, says }) => (kind === loudest && says ? [says] : []));
  const { lead, rest } = inHand(
    [...new Set(all.map((trouble) => trouble.what))],
    loudest,
    readAt(
      Math.min(...all.map((trouble) => trouble.readAt)),
      Math.max(...all.map((trouble) => trouble.seenAt)),
    ),
    { still: pressed.every((press) => press?.still), says: [...new Set(settings)].join(" ") },
  );
  return (
    <Banner
      tone="warning"
      title={lead}
      action={
        loudest === "no signal" ? null : (
          <LeavingButton
            size={atTop ? "glove" : "md"}
            loading={pressed.some((press) => press?.asking)}
            onClick={() => store.ask(reads)}
          >
            Check again
          </LeavingButton>
        )
      }
      actionBelow={narrow}
    >
      {rest}
    </Banner>
  );
}

function AtFoot({ children }: { children: ReactNode }) {
  const foot = useRef<HTMLDivElement>(null);
  const inPage = useLowWindow();
  useScrollPadding(foot, "bottom", !inPage);
  useEffect(() => {
    const notice = foot.current;
    if (notice === null) return;
    let last: { field: Element; top: number } | null = null;
    const uncover = () => {
      const field = document.activeElement;
      if (field === null || field === document.body || notice.contains(field)) return;
      const at = field.getBoundingClientRect();
      const stoodAt = last?.field === field ? last.top - window.scrollY : at.top;
      last = { field, top: at.top + window.scrollY };
      const clear = Math.min(notice.getBoundingClientRect().top, window.innerHeight);
      if (at.bottom > clear && stoodAt < window.innerHeight) {
        field.scrollIntoView({ block: "nearest" });
      }
    };
    uncover();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(uncover);
    observer.observe(notice);
    if (notice.parentElement !== null) observer.observe(notice.parentElement);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={foot} className={cx("office-notice tr-foot", inPage && "office-notice--in-page")}>
      <div className="office-notice__line">{children}</div>
    </div>
  );
}

function InDialog({ children }: { children: ReactNode }) {
  const [stood, setStood] = useState(false);
  if (children !== null && !stood) setStood(true);
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (children === null || place.current === null) return;
    place.current.style.minHeight = `${place.current.offsetHeight}px`;
  }, [children]);
  useLayoutEffect(() => {
    const slot = place.current?.parentElement;
    if (!stood || !slot) return;
    const makeRoom = () => makeRoomForNotice(slot);
    makeRoom();
    window.addEventListener("resize", makeRoom);
    return () => window.removeEventListener("resize", makeRoom);
  }, [stood]);
  return stood ? <div ref={place}>{children}</div> : null;
}

function Notice() {
  const { store, atTop } = usePage();
  const troubles = useSyncExternalStore(store.subscribe, store.troubles);
  const dialog = useInnermostTrap()?.querySelector(".tr-dialog__notice") ?? null;
  const line = troubles.size === 0 ? null : <Line troubles={troubles} />;
  if (dialog !== null) return createPortal(<InDialog>{line}</InDialog>, dialog);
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
