import { useReadAt } from "../time/tenantTime";
import { useLastShownAt } from "../time/useLastShownAt";
import { Banner } from "../ui/Banner";
import { LeavingButton } from "../ui/LeavingButton";
import { useLowWindow, usePhone } from "../ui/useMediaQuery";
import { usePage, type Trouble } from "./page";
import { inHand, inHandShortly, type TroubleInHand } from "./words";

const LOUDEST_FIRST: readonly TroubleInHand[] = ["not renewed", "no signal", "no answer", "failed"];

export interface OldDataProps {
  troubles: readonly Trouble[];
  still: boolean;
  asking: boolean | undefined;
  onAsk: () => void;
}

export function OldData({ troubles, still, asking, onAsk }: OldDataProps) {
  const { atTop } = usePage();
  const readAt = useReadAt();
  const lastShownAt = useLastShownAt();
  const narrow = usePhone();
  const low = useLowWindow();
  const tight = low && narrow && !atTop;
  const loudest = LOUDEST_FIRST.find((kind) => troubles.some((trouble) => trouble.kind === kind))!;

  const settings = troubles.flatMap(({ kind, says }) => (kind === loudest && says ? [says] : []));
  const times = troubles.map((trouble) => trouble.readAt);
  const at = readAt(Math.min(...times), Math.max(...times, lastShownAt));
  const { lead, rest } = tight
    ? inHandShortly(loudest, at, still)
    : inHand([...new Set(troubles.map((trouble) => trouble.what))], loudest, at, {
        still,
        says: [...new Set(settings)].join(" "),
      });
  return (
    <Banner
      tone="warning"
      className={tight ? "office-notice__short" : undefined}
      title={lead}
      action={
        loudest === "no signal" ? null : (
          <LeavingButton size={atTop ? "glove" : "md"} loading={asking} onClick={onAsk}>
            Check again
          </LeavingButton>
        )
      }
      actionBelow={narrow && !tight}
    >
      {rest}
    </Banner>
  );
}
