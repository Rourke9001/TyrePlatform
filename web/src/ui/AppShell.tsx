import { useId, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { NavLink } from "react-router";

import { formatCount } from "../format/numbers";
import { breakpoint } from "../theme/tokens";
import { cx } from "./cx";
import { focusRegion } from "./focusRegion";
import { useFocusTrap } from "./focusTrap";
import { useMediaQuery } from "./useMediaQuery";
import { useScrollPadding } from "./useScrollPadding";
import { Icon } from "./Icon";
import { MenuIcon } from "./icons/Menu";
import "./AppShell.css";

const DRAWER_QUERY = `(max-width: ${breakpoint.drawer}px)`;

interface NavItem {
  label: string;
  to: string;
  icon?: ReactNode;
  count?: number;
  critical?: boolean;
  end?: boolean;
}

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

export interface AppShellProps extends HTMLAttributes<HTMLDivElement> {
  nav: NavGroup[];
  brand?: ReactNode;
  scope?: ReactNode;
  actor?: string;
  signOut?: ReactNode;
  topbar?: ReactNode;
  status?: ReactNode;
  signIn?: ReactNode;
  devBar?: ReactNode;
  menuLabel?: string;
  children?: ReactNode;
}

export function AppShell({
  nav,
  brand,
  scope,
  actor,
  signOut,
  topbar,
  status,
  signIn,
  devBar,
  menuLabel = "Menu",
  className,
  children,
  ...rest
}: AppShellProps) {
  const [open, setOpen] = useState(false);
  const bar = useRef<HTMLElement>(null);
  useScrollPadding(bar, "top");
  const menu = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const drawerId = useId();
  const main = useRef<HTMLElement>(null);
  const mainId = useId();
  const groupId = useId();
  const groups = nav.filter((g) => g.items.length > 0);
  const narrow = useMediaQuery(DRAWER_QUERY);
  if (open && !narrow) setOpen(false);
  useFocusTrap(drawer, open && narrow, () => setOpen(false), menu);

  return (
    <div className={cx("tr-shell", className)} data-open={open ? "true" : undefined} {...rest}>
      <header ref={bar} className="tr-shell__top">
        <a
          className="tr-shell__skip"
          href={`#${mainId}`}
          onClick={(event) => {
            event.preventDefault();
            if (main.current) focusRegion(main.current);
          }}
        >
          Skip to the page
        </a>
        {groups.length > 0 ? (
          <button
            ref={menu}
            type="button"
            className="tr-shell__menu"
            aria-label={menuLabel}
            aria-expanded={open}
            aria-controls={drawerId}
            onClick={() => setOpen((was) => !was)}
          >
            <Icon icon={MenuIcon} size={24} />
          </button>
        ) : null}
        {brand || scope ? (
          <div className="tr-shell__org">
            {brand}
            {scope ? <span className="tr-shell__scope">{scope}</span> : null}
          </div>
        ) : null}
        <span className="tr-shell__spacer" />
        {topbar ? <div className="tr-shell__tools">{topbar}</div> : null}
        {actor ? <p className="tr-shell__actor">{actor}</p> : null}
        {signOut}
      </header>
      {status}
      {signIn}
      <div className={cx("tr-shell__frame", groups.length === 0 && "tr-shell__frame--bare")}>
        {groups.length > 0 ? (
          <>
            {open ? <div className="tr-shell__scrim" onClick={() => setOpen(false)} /> : null}
            <div ref={drawer} className="tr-shell__side" id={drawerId} tabIndex={-1}>
              <nav aria-label="Main" className="tr-shell__nav">
                {groups.map((group, gi) => {
                  const labelId = `${groupId}-${gi}`;
                  return (
                    <div key={group.label ?? gi} className="tr-shell__group">
                      {group.label ? (
                        <p id={labelId} className="tr-shell__group-label">
                          {group.label}
                        </p>
                      ) : null}
                      <ul
                        className="tr-shell__items"
                        aria-labelledby={group.label ? labelId : undefined}
                      >
                        {group.items.map((item) => (
                          <li key={item.to}>
                            <NavLink
                              className="tr-nav"
                              to={item.to}
                              end={item.end ?? true}
                              onClick={() => setOpen(false)}
                            >
                              {item.icon ? (
                                <span className="tr-nav__icon" aria-hidden="true">
                                  {item.icon}
                                </span>
                              ) : null}
                              {item.label}
                              {item.count !== undefined ? (
                                <>
                                  {" "}
                                  <span
                                    className={cx(
                                      "tr-nav__count",
                                      item.critical && item.count > 0 && "tr-nav__count--critical",
                                    )}
                                  >
                                    {formatCount(item.count)}
                                  </span>
                                </>
                              ) : null}
                            </NavLink>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </nav>
            </div>
          </>
        ) : null}
        <div className="tr-shell__main">
          <main ref={main} id={mainId} className="tr-shell__content">
            {children}
          </main>
          {devBar}
        </div>
      </div>
    </div>
  );
}
