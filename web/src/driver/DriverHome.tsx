import { useEffect, useRef, useState } from "react";

import { stampSubject } from "../api/token";
import { useActor } from "../auth/actorContext";
import { resumeCapturePath } from "../capture/draft";
import { readHeldDraft, type HeldDraft } from "../capture/outbox";
import { mayCarry } from "../capture/sendRules";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { ListRow } from "../ui/ListRow";
import { useScrollPadding } from "../ui/useScrollPadding";
import { formatTenantDayLong, tenantHour } from "../time/tenantTime";
import { useMyTasks, useMyTrip } from "./driver.data";
import { greeting, homeView, openOnPhone } from "./driver.view";
import { InstallHint } from "./InstallHint";
import { TaskLink, TaskLinks } from "./TaskLink";
import "./driver.css";

function useHeldDraft(): HeldDraft | null | "reading" {
  const [held, setHeld] = useState<HeldDraft | null | "reading">("reading");
  useEffect(() => {
    let live = true;
    readHeldDraft().then(
      (draft) => {
        if (live) setHeld(draft);
      },
      () => {
        if (live) setHeld(null);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return held;
}

function useLastShownAt(): number {
  const [lastShownAt, setLastShownAt] = useState(() => Date.now());
  useEffect(() => {
    const shown = () => {
      if (document.visibilityState === "visible") setLastShownAt(Date.now());
    };
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("focus", shown);
    return () => {
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener("focus", shown);
    };
  }, []);
  return lastShownAt;
}

export function DriverHome() {
  const tasks = useMyTasks();
  const trip = useMyTrip();
  const held = useHeldDraft();
  const actor = useActor();
  const heading = useRef<HTMLHeadingElement>(null);
  const lastShownAt = useLastShownAt();
  const zone = actor?.timezone ?? "UTC";
  const view = homeView(tasks.data, trip.data);
  const reading = held === "reading";
  const carry = !reading && held !== null && mayCarry(held, stampSubject()) ? held : null;
  const open = carry === null ? null : openOnPhone(carry);
  const foot = useRef<HTMLDivElement>(null);
  useScrollPadding(foot, "bottom", open !== null);

  return (
    <section className="tr-stack driver-home" aria-labelledby="today-heading">
      <div>
        <p className="driver-home__eyebrow">{formatTenantDayLong(lastShownAt, zone)}</p>
        <h1 id="today-heading" ref={heading} tabIndex={-1} className="driver-home__title">
          {greeting(tenantHour(lastShownAt, zone), actor?.displayName)}
        </h1>
      </div>
      {(tasks.isPending || (tasks.isLoadingError && trip.isPending) || reading) && (
        <p className="driver-home__note">Loading…</p>
      )}
      {tasks.isLoadingError && (
        <p role="alert" className="driver-home__alert">
          Could not load your inspections.
        </p>
      )}
      {trip.isLoadingError && (
        <p role="alert" className="driver-home__alert">
          Could not load your trip.
        </p>
      )}
      {tasks.isRefetchError && (
        <p role="status" className="driver-home__notice">
          Could not refresh your inspections. This list may be out of date.
        </p>
      )}
      {trip.isRefetchError && (
        <p role="status" className="driver-home__notice">
          Could not refresh your trip. It may be out of date.
        </p>
      )}

      {open && (
        <Card title="Open on this phone" padding="none">
          <ul className="tr-list driver-home__list">
            {open.rows.map((r) => (
              <li key={r.key}>
                <ListRow title={r.fleetNumber} meta={r.read} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {!reading && view.ungrouped && (
        <div className="driver-home__rows">
          <TaskLinks tasks={view.ungrouped} />
        </div>
      )}

      {!reading && view.trip && (
        <Card title="Your trip" padding="none">
          <ul className="tr-list driver-home__list">
            {view.trip.map((u) => {
              if (u.due.length === 0) {
                return (
                  <li key={u.vehicleId}>
                    <ListRow>{u.fleetNumber}</ListRow>
                  </li>
                );
              }
              return u.due.map((t) => (
                <li key={t.id}>
                  <TaskLink task={t} />
                </li>
              ));
            })}
          </ul>
          {view.nothingDue && <p className="driver-home__empty">Nothing due.</p>}
        </Card>
      )}

      {!reading && view.nominated.length > 0 && (
        <Card title="Nominated inspections" padding="none">
          <TaskLinks tasks={view.nominated} />
        </Card>
      )}

      {!reading && view.notOnTrip && <p className="driver-home__note">You are not on a trip.</p>}

      {!tasks.isPending && !trip.isPending && !reading && <InstallHint focusAfter={heading} />}

      {carry && open && (
        <div ref={foot} className="driver-home__foot tr-foot">
          <Button to={resumeCapturePath(carry)} variant="primary" size="glove" block>
            {open.continueLabel}
          </Button>
        </div>
      )}
    </section>
  );
}
