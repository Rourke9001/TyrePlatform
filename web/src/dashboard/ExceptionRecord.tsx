import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";

import { ApiError } from "../api/apiError";
import type { ExceptionRecord as RecordBody } from "../api/exceptions";
import type { RefusalWording } from "../api/refusal";
import { absenceLabel, exceptionStateLabel, photoNotReceivedLabel } from "../domain/vocabulary";
import { RefusalAlert } from "../fleet/RefusalAlert";
import { useRecordTitle } from "../shell/pageTitle";
import { useTenantInstant } from "../time/tenantTime";
import { Badge } from "../ui/Badge";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { EmptyState } from "../ui/EmptyState";
import { AlertIcon } from "../ui/icons/Alert";
import { PageHeader } from "../ui/PageHeader";
import { PhotoShelf } from "../fleet/PhotoShelf";
import { AssignControl } from "./AssignControl";
import { ExceptionNoteDialog } from "./ExceptionNoteDialog";
import { useExceptionMove, useExceptionRecord } from "./exceptionRecord.data";
import {
  can,
  closureText,
  recordHeading,
  recordMeasureLine,
  recordSubject,
  timelineRows,
} from "./exceptionRecord.view";
import { ExceptionSeverity } from "./ExceptionSeverity";
import "./analytics.css";

const WORDING: RefusalWording = {
  speakable: ["TY030", "TY031", "TY012", "not_found"],
  forbidden: "Only a controller, depot manager or org admin can act on an exception.",
  fallback: "That did not go through. Check your connection and try again.",
};

const BACK = { label: "Exceptions", to: "/exceptions" };

export default function ExceptionRecord({ exceptionId }: { exceptionId: string }) {
  const read = useExceptionRecord(exceptionId);
  const gone = read.error instanceof ApiError && read.error.status === 404;
  useRecordTitle(!gone && read.data !== undefined ? recordHeading(read.data) : null);

  if (read.isPending) return <p className="clock-note">Loading…</p>;

  if (gone) {
    return (
      <div className="analytics-page">
        <PageHeader title="Exception" back={BACK} />
        <EmptyState
          kind="nothing yet"
          icon={AlertIcon}
          headingLevel={2}
          title="No such exception in this fleet."
          action={<Link to="/exceptions">Back to exceptions</Link>}
        />
      </div>
    );
  }

  if (read.data === undefined) {
    return (
      <div className="analytics-page">
        <PageHeader title="Exception" back={BACK} />
        <Banner
          tone="critical"
          title="The exception did not load."
          action={
            <Button variant="primary" onClick={() => void read.refetch()}>
              Retry
            </Button>
          }
        />
      </div>
    );
  }

  return <RecordBodyView record={read.data} />;
}

type Opened = "action" | "close" | "assign" | null;
type Moved = "acknowledge" | "action" | "close" | "assign";

const SAID: Record<Moved, string> = {
  acknowledge: "Acknowledged.",
  action: "Marked actioned.",
  close: "Closed.",
  assign: "Assignment saved.",
};

function RecordBodyView({ record }: { record: RecordBody }) {
  const formatInstant = useTenantInstant();
  const [opened, setOpened] = useState<Opened>(null);
  const [said, setSaid] = useState("");
  const last = useRef<Moved>("acknowledge");
  const moved = useRef(false);
  const sentFrom = useRef<{ state: string; assigneeId: string | null } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const move = useExceptionMove(record.exception.id, () => {
    moved.current = true;
    setSaid(SAID[last.current]);
    setOpened(null);
  });
  const e = record.exception;
  const send = (which: Moved) => {
    last.current = which;
    sentFrom.current = { state: e.state, assigneeId: e.assigneeId };
    setSaid("");
  };
  useEffect(() => {
    if (!moved.current || opened !== null) return;
    const from = sentFrom.current;
    if (from !== null && from.state === e.state && from.assigneeId === e.assigneeId) return;
    moved.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, [opened, e.state, e.assigneeId]);
  const ask = (which: "action" | "close") => {
    move[which].reset();
    setOpened(which);
  };
  const keep = () => {
    setOpened(null);
  };
  const closure = closureText(record, formatInstant);
  const photos = record.photos.map((p) => ({
    id: p.id,
    caption: `Position ${p.positionCode}`,
    meta: formatInstant(p.inspectionAt),
  }));
  const owed = record.photoOwed;

  return (
    <div className="analytics-page">
      <PageHeader
        title={recordHeading(record)}
        back={BACK}
        headingRef={heading}
        description={recordSubject(record)}
        actions={
          <>
            <ExceptionSeverity code={e.severity} />
            <Badge>{exceptionStateLabel(e.state)}</Badge>
          </>
        }
      />
      <Card>
        <p className="record-line">{recordMeasureLine(record, formatInstant)}</p>
        {e.open ? (
          <p className="record-line">
            {`Assigned to ${e.assigneeName ?? absenceLabel("unassigned")}`}{" "}
            {can(record, "assign") && record.assignees !== null && opened !== "assign" ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setOpened("assign");
                }}
              >
                Change
              </Button>
            ) : null}
          </p>
        ) : null}
        {opened === "assign" && record.assignees !== null ? (
          <AssignControl
            assignees={record.assignees}
            current={e.assigneeId}
            currentName={e.assigneeName}
            pending={move.assign.isPending}
            onChoose={(userId) => {
              send("assign");
              move.assign.submit(userId);
            }}
          />
        ) : null}
        {closure === null ? null : (
          <p className="record-line">
            {closure.link === undefined ? (
              closure.text
            ) : (
              <Link to={closure.link}>{closure.text}</Link>
            )}
          </p>
        )}
        <div className="record-actions">
          {can(record, "acknowledge") ? (
            <Button
              variant="primary"
              disabled={move.acknowledge.isPending}
              onClick={() => {
                send("acknowledge");
                move.acknowledge.submit();
              }}
            >
              Acknowledge
            </Button>
          ) : null}
          {can(record, "action") ? (
            <Button
              ref={actionButton}
              onClick={() => {
                ask("action");
              }}
            >
              Mark actioned
            </Button>
          ) : null}
          {can(record, "close") ? (
            <Button
              ref={closeButton}
              onClick={() => {
                ask("close");
              }}
            >
              Close
            </Button>
          ) : null}
        </div>
        <p className="record-said" role="status">
          {said}
        </p>
        <RefusalAlert error={move.acknowledge.error} wording={WORDING} />
        <RefusalAlert error={move.assign.error} wording={WORDING} />
      </Card>
      {opened === "action" && (
        <ExceptionNoteDialog
          asks="action"
          exception={e}
          busy={move.action.isPending}
          error={move.action.error}
          wording={WORDING}
          onClose={keep}
          onSubmit={(note) => {
            send("action");
            move.action.submit(note);
          }}
          returnTo={actionButton}
        />
      )}
      {opened === "close" && (
        <ExceptionNoteDialog
          asks="close"
          exception={e}
          busy={move.close.isPending}
          error={move.close.error}
          wording={WORDING}
          onClose={keep}
          onSubmit={(note) => {
            send("close");
            move.close.submit(note ?? "");
          }}
          returnTo={closeButton}
        />
      )}
      {(photos.length > 0 || owed.length > 0) && (
        <Card title="Photographs">
          {owed.map((code) => (
            <p key={code} className="record-line">
              {photoNotReceivedLabel(e.positionCode2 === null ? null : code)}
            </p>
          ))}
          {photos.length > 0 && <PhotoShelf photos={photos} />}
        </Card>
      )}
      <Card title="Timeline">
        <ol className="record-timeline" aria-label="Timeline">
          {timelineRows(record, formatInstant).map((t) => (
            <li key={t.key}>
              <span className="record-when">{t.at}</span>
              <span className="record-who">{t.who}</span>
              <span>{t.link === undefined ? t.what : <Link to={t.link}>{t.what}</Link>}</span>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
