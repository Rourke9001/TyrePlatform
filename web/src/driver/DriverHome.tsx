import { useRef, useState, type ReactNode } from "react";

import { stampSubject } from "../api/token";
import { useSignal } from "../api/useSignal";
import { account } from "../auth/account";
import { useActor } from "../auth/actorContext";
import { resumeCapturePath } from "../capture/draft";
import type { HeldDraft } from "../capture/outbox";
import { mayCarry } from "../capture/sendRules";
import { useHeldDraft } from "../capture/useHeldDraft";
import { useOutbox, waitingToSend } from "../capture/useOutbox";
import { Load, type Reading } from "../office/Load";
import { loading } from "../office/words";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { ListRow } from "../ui/ListRow";
import { useScrollPadding } from "../ui/useScrollPadding";
import { formatTenantDayLong, tenantHour } from "../time/tenantTime";
import { useLastShownAt } from "../time/useLastShownAt";
import { myTripQuery, useTasksToDo, type MyTask, type MyTrip } from "./driver.data";
import { greeting, homeView, openOnPhone } from "./driver.view";
import { InstallHint } from "./InstallHint";
import { TaskLink, TaskLinks } from "./TaskLink";
import "./driver.css";

const answered = (inHand: unknown, { asking }: Reading, signal: boolean) =>
  inHand !== null || (signal && !asking);

interface TodayProps {
  tasks: readonly MyTask[] | null;
  trip: MyTrip | null;
  held: HeldDraft | null | "reading";
  hint: ReactNode;
}

function Today({ tasks, trip, held, hint }: TodayProps) {
  const dayIsKnown = useActor() !== null;
  const waits = waitingToSend(useOutbox()).length > 0;
  const view = homeView(tasks ?? undefined, trip ?? undefined);
  const theDayDecides = view.nothingDue && waits && !dayIsKnown;
  const [lineIsKept, setLineIsKept] = useState(false);
  if (theDayDecides && !lineIsKept) setLineIsKept(true);
  const missesItsDay = tasks !== null && (tasks.length > 0 || waits);
  const reading = held === "reading";
  const carry = !reading && held !== null && mayCarry(held, stampSubject()) ? held : null;
  const open = carry === null ? null : openOnPhone(carry);
  const foot = useRef<HTMLDivElement>(null);
  useScrollPadding(foot, "bottom", open !== null);

  if (reading) {
    return tasks === null && trip === null ? null : (
      <p className="driver-home__note">{loading("what is open on this phone")}</p>
    );
  }
  return (
    <>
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

      {view.ungrouped && (
        <div className="driver-home__rows">
          <TaskLinks tasks={view.ungrouped} />
        </div>
      )}

      {view.trip && (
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
          {(view.nothingDue || lineIsKept) && (
            <p className="driver-home__empty">
              {view.nothingDue && !theDayDecides ? "Nothing due." : "\u00a0"}
            </p>
          )}
        </Card>
      )}

      {view.nominated.length > 0 && (
        <Card title="Nominated inspections" padding="none">
          <TaskLinks tasks={view.nominated} />
        </Card>
      )}

      {view.notOnTrip && <p className="driver-home__note">You are not on a trip.</p>}

      {hint}

      {carry && open && (
        <div ref={foot} className="driver-home__foot tr-foot">
          <Button to={resumeCapturePath(carry)} variant="primary" size="glove" block>
            {open.continueLabel}
          </Button>
        </div>
      )}

      {missesItsDay && !dayIsKnown && (
        <Load of={account()} beside quietWhileLoading>
          {() => null}
        </Load>
      )}
    </>
  );
}

export function DriverHome() {
  const toDo = useTasksToDo();
  const held = useHeldDraft();
  const actor = useActor();
  const signal = useSignal();
  const heading = useRef<HTMLHeadingElement>(null);
  const lastShownAt = useLastShownAt();

  return (
    <section className="tr-stack driver-home" aria-labelledby="today-heading">
      <div>
        <p className="driver-home__eyebrow">
          {actor === null ? "\u00a0" : formatTenantDayLong(lastShownAt, actor.timezone)}
        </p>
        <h1 id="today-heading" ref={heading} tabIndex={-1} className="driver-home__title">
          {actor === null
            ? "My inspections"
            : greeting(tenantHour(lastShownAt, actor.timezone), actor.displayName)}
        </h1>
      </div>
      <Load of={myTripQuery()} beside>
        {(trip, ofTrip) => (
          <Load of={toDo} beside>
            {(tasks, ofTasks) => (
              <Today
                tasks={tasks}
                trip={trip}
                held={held}
                hint={
                  answered(trip, ofTrip, signal) &&
                  answered(tasks, ofTasks, signal) && <InstallHint focusAfter={heading} />
                }
              />
            )}
          </Load>
        )}
      </Load>
    </section>
  );
}
