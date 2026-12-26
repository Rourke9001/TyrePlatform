import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "./cx";
import "./TabPanel.css";

export interface TabPanelProps extends HTMLAttributes<HTMLDivElement> {
  id: string;
  labelledBy: string;
  active: boolean;
  children?: ReactNode;
}

export function TabPanel({ id, labelledBy, active, className, children, ...rest }: TabPanelProps) {
  return (
    <div
      role="tabpanel"
      id={id}
      aria-labelledby={labelledBy}
      hidden={!active}
      tabIndex={0}
      className={cx("tr-tabpanel", className)}
      {...rest}
    >
      {children}
    </div>
  );
}
