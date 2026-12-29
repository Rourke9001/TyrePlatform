import { matchQuery, useIsFetching, useQueryClient, type QueryKey } from "@tanstack/react-query";

import { Load, type Loadable } from "../office/Load";
import { useReadAt } from "../time/tenantTime";
import { useLastShownAt } from "../time/useLastShownAt";
import { Button } from "../ui/Button";
import { RefreshIcon } from "../ui/icons/Refresh";

export function Refresh<T, Q = T>({
  of,
  keys = [of.queryKey],
}: {
  of: Loadable<T, Q>;
  keys?: readonly QueryKey[];
}) {
  const client = useQueryClient();
  const lastShownAt = useLastShownAt();
  const at = useReadAt();
  const refreshing =
    useIsFetching({
      predicate: (query) => keys.some((queryKey) => matchQuery({ queryKey }, query)),
    }) > 0;
  const refresh = () => {
    for (const queryKey of keys) void client.invalidateQueries({ queryKey });
  };
  return (
    <div className="list-refresh">
      <Load of={of} beside quietWhileLoading>
        {(_, { readAt }) =>
          readAt === null ? null : (
            <p className="list-refresh__read">Read {at(readAt, Math.max(readAt, lastShownAt))}</p>
          )
        }
      </Load>
      <Button variant="secondary" icon={RefreshIcon} loading={refreshing} onClick={refresh}>
        {refreshing ? "Refreshing" : "Refresh"}
      </Button>
      <span role="status" className="tr-vh">
        {refreshing ? "Refreshing" : ""}
      </span>
    </div>
  );
}
