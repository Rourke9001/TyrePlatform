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

// The server's own refusals, each shown as it reads: TY030 (a move the
// state does not allow, or a closed record), TY031 (an assignee who cannot
// take it), TY012 and not_found (gone, or outside the actor's depots).
const WORDING: RefusalWording = {
  speakable: ["TY030", "TY031", "TY012", "not_found"],
  forbidden: "Only a controller, depot manager or org admin can act on an exception.",
  fallback: "That did not go through. Check your connection and try again.",
};

const BACK = { label: "Exceptions", to: "/exceptions" };

// One exception record (TYRE-243 D9): what it is and where, its moves for a
// holder of ManageExceptions, how it closed, and its timeline.
export default function ExceptionRecord({ exceptionId }: { exceptionId: string }) {
  const read = useExceptionRecord(exceptionId);
  // A 404 answers the same next time, so it stands over a copy in hand.
  const gone = read.error instanceof ApiError && read.error.status === 404;
  useRecordTitle(!gone && read.data !== undefined ? recordHeading(read.data) : null);

  if (read.isPending) return <p className="clock-note">Loading…</p>;

  if (gone) {
    return (
      <div className="analytics-page">
        <PageHeader title="Exception" back={BACK} />
        <EmptyState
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

// NFR-USE-010: what the status line says once the server accepts a move.
const SAID: Record<Moved, string> = {
  acknowledge: "Acknowledged.",
  action: "Marked actioned.",
  close: "Closed.",
  assign: "Assignment saved.",
};

function RecordBodyView({ record }: { record: RecordBody }) {
  const formatInstant = useTenantInstant();
  const [opened, setOpened] = useState<Opened>(null);
  // Each opening is a fresh dialog, so a note or a refusal from the last
  // one is not carried into the next.
  const [openings, setOpenings] = useState(0);
  const [said, setSaid] = useState("");
  const last = useRef<Moved>("acknowledge");
  const moved = useRef(false);
  // The record as it stood when the move was sent.
  const sentFrom = useRef<{ state: string; assigneeId: string | null } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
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
  // WCAG 2.4.3: a move removes the button it was made from, or the one a
  // dialog hands focus back to, when the record reloads after the move
  // lands. Focus left on nothing then goes to the heading.
  useEffect(() => {
    if (!moved.current || opened !== null) return;
    const from = sentFrom.current;
    if (from !== null && from.state === e.state && from.assigneeId === e.assigneeId) return;
    moved.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, [opened, e.state, e.assigneeId]);
  const open = (which: Opened) => {
    setOpenings((n) => n + 1);
    setOpened(which);
  };
  const closure = closureText(record, formatInstant);
  // TYRE-152 (spec D8, Lead's call 3): each photograph named by its position
  // and dated by its inspection, the raising one or a later one that saw it.
  const photos = (record.photos ?? []).map((p) => ({
    id: p.id,
    caption: `Position ${p.positionCode}`,
    meta: formatInstant(p.inspectionAt),
  }));
  // TYRE-448 (spec D2): an asked-for photograph not yet arrived, judged on
  // the inspection the record was last seen on.
  const owed = record.photoOwed ?? [];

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
                  open("assign");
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
              onClick={() => {
                open("action");
              }}
            >
              Mark actioned
            </Button>
          ) : null}
          {can(record, "close") ? (
            <Button
              onClick={() => {
                open("close");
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
      <ExceptionNoteDialog
        key={`action-${String(openings)}`}
        open={opened === "action"}
        title="Mark this exception actioned?"
        confirm="Mark actioned"
        required={false}
        pending={move.action.isPending}
        error={move.action.error}
        wording={WORDING}
        onClose={() => {
          setOpened(null);
        }}
        onSubmit={(note) => {
          send("action");
          move.action.submit(note);
        }}
      />
      <ExceptionNoteDialog
        key={`close-${String(openings)}`}
        open={opened === "close"}
        title="Close this exception?"
        confirm="Close exception"
        required
        pending={move.close.isPending}
        error={move.close.error}
        wording={WORDING}
        onClose={() => {
          setOpened(null);
        }}
        onSubmit={(note) => {
          send("close");
          move.close.submit(note ?? "");
        }}
      />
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
