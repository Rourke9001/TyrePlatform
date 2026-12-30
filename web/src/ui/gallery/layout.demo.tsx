import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { AndList } from "../AndList";
import { AppShell, type NavGroup } from "../AppShell";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import { DriverShell } from "../DriverShell";
import { Field } from "../Field";
import { ListRow } from "../ListRow";
import { PageHeader } from "../PageHeader";
import { Sheet } from "../Sheet";
import { TabPanel } from "../TabPanel";
import { Tabs } from "../Tabs";
import { TextArea } from "../TextArea";
import { Whole } from "../Whole";
import { Routed } from "./routed";

const frame: CSSProperties = {
  position: "relative",
  height: 420,
  overflow: "auto",
  contain: "layout",
  border: "1px solid var(--line)",
  borderRadius: "var(--radius-md)",
};

const label: CSSProperties = { margin: 0, fontWeight: 700 };

const nav: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { label: "Dashboard", to: "/" },
      { label: "Exceptions", to: "/exceptions", count: 7, critical: true },
    ],
  },
  { label: "Development", items: [{ label: "Design gallery", to: "/dev/design" }] },
];

function TabsSample() {
  const id = useId();
  const [value, setValue] = useState("tyres");
  const items = [
    { value: "tyres", label: "Tyres", count: 6 },
    { value: "inspections", label: "Inspections", count: 14 },
    { value: "events", label: "Events", count: 2, critical: true },
  ].map((t) => ({ ...t, id: `${id}-tab-${t.value}`, panelId: `${id}-panel-${t.value}` }));
  return (
    <div>
      <Tabs label="Sample vehicle" items={items} value={value} onChange={setValue} />
      {items.map((t) => (
        <TabPanel key={t.value} id={t.panelId} labelledBy={t.id} active={t.value === value}>
          <p>{t.label} for TRK-01 would list here.</p>
        </TabPanel>
      ))}
    </div>
  );
}

function OverlaySamples() {
  const [sheet, setSheet] = useState<"bottom" | "right" | null>(null);
  return (
    <div style={frame}>
      <div className="tr-cluster" style={{ padding: "var(--space-4)" }}>
        <button type="button" onClick={() => setSheet("bottom")}>
          Open the bottom sheet
        </button>
        <button type="button" onClick={() => setSheet("right")}>
          Open the side sheet
        </button>
      </div>
      <Sheet
        contained
        open={sheet !== null}
        side={sheet ?? "bottom"}
        onClose={() => setSheet(null)}
        eyebrow="TRK-01 · position 3"
        title="Tyre T-104"
        description="Fitted 12 Oct 2026, read today."
        footer={
          <button type="button" onClick={() => setSheet(null)}>
            Done
          </button>
        }
      >
        <p>Tab stays inside the sheet; Escape closes it and focus goes back.</p>
      </Sheet>
    </div>
  );
}

interface Question {
  opens: string;
  title: ReactNode;
  lines: ReactNode[];
  field?: string;
  action: string;
  keep: string;
  tone?: "danger";
  refused?: string;
}

const questions: Question[] = [
  {
    opens: "End trip",
    title: (
      <>
        End the trip of <Whole>TRK-01</Whole>?
      </>
    ),
    lines: [
      <>
        <AndList>
          <Whole>TRL-01</Whole>
          <Whole>TRL-02</Whole>
        </AndList>{" "}
        stay coupled to it.
      </>,
      <>
        The truck cannot start another trip until the inspection of <Whole>TRL-02</Whole> is done.
      </>,
    ],
    action: "End trip",
    keep: "Keep it going",
  },
  {
    opens: "Log a rejected casing",
    title: (
      <>
        Scrap <Whole>T-104</Whole>?
      </>
    ),
    lines: [
      <>
        Came back on <Whole>25 Dec 2026</Whole>, report{" "}
        <Whole>RPT-7731-CASING-4-OF-9-BLOEMFONTEIN-SHOP-2</Whole>.
      </>,
      "It leaves the fleet. Its history stays.",
    ],
    action: "Reject and scrap",
    keep: "Keep it at the retreader",
    tone: "danger",
  },
  {
    opens: "End rig, refused",
    title: (
      <>
        End the rig of <Whole>TRK-01</Whole>?
      </>
    ),
    lines: [
      <>
        <Whole>TRL-01</Whole> is uncoupled.
      </>,
      <>
        If <Whole>TRK-01</Whole> is on a trip, it goes on without <Whole>TRL-01</Whole>.
      </>,
    ],
    action: "End rig",
    keep: "Keep it coupled",
    refused: "This rig ended on 20 Dec 2026 14:30.",
  },
  {
    opens: "Close a problem",
    title: (
      <>
        Close the exception on tyre <Whole>T-104</Whole>?
      </>
    ),
    lines: [
      <>
        <Whole>TRK-01</Whole> position 3: Tread below the threshold.
      </>,
    ],
    field: "What was done",
    action: "Close exception",
    keep: "Keep it open",
  },
];

const ANSWER_MS = 1200;

function QuestionSample({ question }: { question: Question }) {
  const { opens, title, lines, field, action, keep, tone, refused } = question;
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<"asking" | "busy" | "refused">("asking");
  useEffect(() => {
    if (phase !== "busy") return;
    const answer = setTimeout(() => {
      setPhase(refused === undefined ? "asking" : "refused");
      setOpen(refused !== undefined);
    }, ANSWER_MS);
    return () => clearTimeout(answer);
  }, [phase, refused]);
  return (
    <>
      <Button
        ref={opener}
        onClick={() => {
          setPhase("asking");
          setOpen(true);
        }}
      >
        {opens}
      </Button>
      <ConfirmDialog
        open={open}
        title={title}
        action={action}
        keep={keep}
        tone={tone}
        cannotBeUndone
        field={
          field !== undefined && (
            <Field label={field}>
              <TextArea />
            </Field>
          )
        }
        busy={phase === "busy"}
        refusal={phase === "refused" ? <p role="alert">{refused}</p> : null}
        onConfirm={() => setPhase("busy")}
        onClose={() => setOpen(false)}
        returnTo={opener}
      >
        {lines.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </ConfirmDialog>
    </>
  );
}

export function LayoutSamples() {
  return (
    <Routed>
      <div className="tr-stack">
        <PageHeader
          eyebrow="Fleet"
          title="Exceptions"
          description="What needs a person, judged at each unit's latest inspection."
          back={{ label: "Dashboard", to: "/" }}
          actions={<button type="button">Refresh</button>}
        />
        <TabsSample />
        <p style={label}>Sheet, docked: no scrim, no trap, the rig stays reachable</p>
        <Sheet
          modal={false}
          open
          title="Position 3"
          ariaLabel="Sample position 3"
          description="TRK-01 · steer"
          onClose={() => undefined}
          footer={<button type="button">Next position</button>}
        >
          <p>The keypad and tread cells sit here.</p>
        </Sheet>
        <p style={label}>Sheets, modal</p>
        <OverlaySamples />
        <p style={label}>Questions before an act that cannot be undone</p>
        <div style={{ ...frame, height: 520 }}>
          <div className="tr-cluster" style={{ padding: "var(--space-4)" }}>
            {questions.map((q) => (
              <QuestionSample key={q.opens} question={q} />
            ))}
          </div>
        </div>
        <p style={label}>Manager shell</p>
        <div style={frame}>
          <AppShell
            nav={nav}
            brand={<strong>Sandbox Fleet</strong>}
            actor="Sandbox Manager · Controller"
            signOut={<button type="button">Sign out</button>}
            devBar={<p>Dev bar</p>}
          >
            <PageHeader title="Dashboard" />
            <p>The page sits here.</p>
          </AppShell>
        </div>
        <p style={label}>Driver shell</p>
        <div style={frame}>
          <DriverShell
            brand={<strong>SF</strong>}
            barTitle="Sandbox Fleet"
            actor="Sandbox Driver · Driver"
            signOut={<button type="button">Sign out</button>}
            outbox={
              <p style={{ margin: 0, padding: "var(--space-2) var(--space-4)" }}>
                Nothing waiting to send
              </p>
            }
            title="My inspections"
            footer={<button type="button">Start inspection</button>}
          >
            <ul className="tr-list">
              <li>
                <ListRow to="/dev/design">TRK-01, due 27 Oct</ListRow>
              </li>
              <li>
                <ListRow>TRL-02</ListRow>
              </li>
            </ul>
          </DriverShell>
        </div>
      </div>
    </Routed>
  );
}
