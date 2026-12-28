import { useRef, type HTMLAttributes, type ReactNode } from "react";
import { Link } from "react-router";

import { cx } from "./cx";
import { Icon } from "./Icon";
import { ChevronLeftIcon } from "./icons/ChevronLeft";
import { useScrollPadding } from "./useScrollPadding";
import "./DriverShell.css";

interface DriverNavItem {
  readonly to: string;
  readonly label: string;
}

export interface DriverShellProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  brand?: ReactNode;
  barTitle?: ReactNode;
  barSubtitle?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  actor?: string;
  signOut?: ReactNode;
  nav?: readonly DriverNavItem[];
  sync?: ReactNode;
  outbox?: ReactNode;
  signIn?: ReactNode;
  devBar?: ReactNode;
  eyebrow?: ReactNode;
  title?: ReactNode;
  lede?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}

export function DriverShell({
  brand,
  barTitle,
  barSubtitle,
  onBack,
  backLabel = "Back",
  actor,
  signOut,
  nav,
  sync,
  outbox,
  signIn,
  devBar,
  eyebrow,
  title,
  lede,
  footer,
  className,
  children,
  ...rest
}: DriverShellProps) {
  const bar = useRef<HTMLElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  useScrollPadding(bar, "top");
  useScrollPadding(foot, "bottom", Boolean(footer));
  return (
    <div className={cx("tr-driver", className)} {...rest}>
      <header ref={bar} className="tr-driver__bar tr-focus-halo">
        {onBack ? (
          <button type="button" className="tr-driver__back" aria-label={backLabel} onClick={onBack}>
            <Icon icon={ChevronLeftIcon} size={24} />
          </button>
        ) : (
          brand
        )}
        <div className="tr-driver__bar-title">
          {barTitle ? <span className="tr-driver__bar-name">{barTitle}</span> : null}
          {barSubtitle ? <span className="tr-driver__bar-sub">{barSubtitle}</span> : null}
          {actor ? <p className="tr-driver__actor">{actor}</p> : null}
        </div>
        {sync}
        {signOut}
      </header>
      {nav && nav.length > 0 ? (
        <nav aria-label="Main" className="tr-driver__nav">
          {nav.map((item) => (
            <Link key={item.to} to={item.to} className="tr-driver__nav-link">
              {item.label}
            </Link>
          ))}
        </nav>
      ) : null}
      {outbox}
      {signIn}
      <main className="tr-driver__main">
        {title ? (
          <div className="tr-driver__head">
            {eyebrow ? <span className="tr-driver__eyebrow">{eyebrow}</span> : null}
            <h1 className="tr-driver__title">{title}</h1>
            {lede ? <p className="tr-driver__lede">{lede}</p> : null}
          </div>
        ) : null}
        <div className="tr-driver__body tr-stack">{children}</div>
      </main>
      {devBar}
      {footer ? (
        <div ref={foot} className="tr-driver__foot tr-foot">
          {footer}
        </div>
      ) : null}
    </div>
  );
}
