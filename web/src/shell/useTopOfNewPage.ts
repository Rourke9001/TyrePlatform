import { useEffectEvent, useLayoutEffect } from "react";
import { NavigationType, useLocation, useNavigationType } from "react-router";

export function useTopOfNewPage(): void {
  const { pathname } = useLocation();
  const type = useNavigationType();
  const open = useEffectEvent(() => {
    if (type !== NavigationType.Pop) document.documentElement.scrollTop = 0;
  });
  useLayoutEffect(() => open(), [pathname]);
}
