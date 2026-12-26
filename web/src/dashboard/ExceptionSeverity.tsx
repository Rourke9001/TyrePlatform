import { severityLabel } from "../domain/vocabulary";
import { Badge } from "../ui/Badge";
import { SeverityBadge, type Severity } from "../ui/SeverityBadge";

const TONES: Readonly<Partial<Record<string, Severity>>> = {
  CRITICAL: "critical",
  WARNING: "warning",
  INFO: "info",
};

export function ExceptionSeverity({ code }: { code: string }) {
  const tone = TONES[code];
  return tone === undefined ? (
    <Badge>{severityLabel(code)}</Badge>
  ) : (
    <SeverityBadge severity={tone} label={severityLabel(code)} />
  );
}
