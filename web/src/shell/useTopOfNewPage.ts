import { useEffectEvent, useLayoutEffect } from "react";
import { NavigationType, useLocation, useNavigationType } from "react-router";

import { MENU_CHOICE } from "../ui/menuChoice";

export function useTopOfNewPage(): void {
  const location = useLocation();
  const { key, pathname } = location;
  const fromMenu = location.state === MENU_CHOICE;
  const type = useNavigationType();
  const open = useEffectEvent(() => {
    if (type !== NavigationType.Pop) document.documentElement.scrollTop = 0;
  });
  useLayoutEffect(() => open(), [pathname]);
  useLayoutEffect(() => {
    if (fromMenu) open();
  }, [key, fromMenu]);
}
