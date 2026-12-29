import type { HTMLAttributes, ReactNode } from "react";

import { AndList } from "./AndList";
import { cx } from "./cx";
import { Icon, type IconGlyph } from "./Icon";
import { CheckIcon } from "./icons/Check";
import { SearchIcon } from "./icons/Search";
import { LeavingButton } from "./LeavingButton";
import "./EmptyState.css";

interface OwnWords {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  hiding?: never;
  onClear?: never;
}

type Kind =
  | ({ kind: "nothing to do"; icon?: never } & OwnWords)
  | ({ kind: "nothing yet"; icon: IconGlyph } & OwnWords)
  | {
      kind: "nothing matches";
      hiding: readonly string[];
      onClear: () => void;
      icon?: never;
      title?: never;
      children?: never;
      action?: never;
    };

export type EmptyStateProps = Omit<HTMLAttributes<HTMLDivElement>, "title" | "children"> &
  Kind & { headingLevel?: 2 | 3 | 4 };

export function EmptyState({
  kind,
  icon,
  title,
  children,
  action,
  hiding,
  onClear,
  headingLevel = 3,
  className,
  ...rest
}: EmptyStateProps) {
  const Heading = `h${headingLevel}` as const;
  const shown =
    kind === "nothing matches"
      ? {
          icon: SearchIcon,
          title: "Nothing matches",
          body: (
            <>
              <AndList>{hiding}</AndList> may be hiding the rest.
            </>
          ),
          action: (
            <LeavingButton leadsTo="page" onClick={onClear}>
              {hiding.length === 1 ? "Clear it" : "Clear them"}
            </LeavingButton>
          ),
        }
      : { icon: kind === "nothing yet" ? icon : CheckIcon, title, body: children, action };
  return (
    <div {...rest} className={cx("tr-empty", className)}>
      <span className="tr-empty__icon" aria-hidden="true">
        <Icon icon={shown.icon} size={28} />
      </span>
      <Heading className="tr-empty__title">{shown.title}</Heading>
      {shown.body ? <div className="tr-empty__body">{shown.body}</div> : null}
      {shown.action ? <div className="tr-empty__action">{shown.action}</div> : null}
    </div>
  );
}
