import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from "react";
import { Link, type LinkProps } from "react-router";

import { cx } from "./cx";
import { Icon, type IconGlyph } from "./Icon";
import "./Button.css";

interface ButtonLook {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "md" | "lg" | "glove";
  icon?: IconGlyph;
  iconEnd?: IconGlyph;
  block?: boolean;
  className?: string;
  children?: ReactNode;
}

type LookKey = keyof ButtonLook;

export type ButtonAsButton = ButtonLook &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, LookKey> & {
    to?: undefined;
    loading?: boolean;
    ref?: Ref<HTMLButtonElement>;
  };

type ButtonAsLink = ButtonLook & Omit<LinkProps, LookKey>;

export type ButtonProps = ButtonAsButton | ButtonAsLink;

function lookClass({ variant = "secondary", size = "md", block, className }: ButtonLook): string {
  return cx(
    "tr-btn",
    `tr-btn--${variant}`,
    size !== "md" && `tr-btn--${size}`,
    block && "tr-btn--block",
    className,
  );
}

function Content({
  icon,
  iconEnd,
  size,
  loading,
  children,
}: Pick<ButtonLook, "icon" | "iconEnd" | "size" | "children"> & { loading?: boolean }) {
  const iconSize = size === "glove" ? 22 : 20;
  return (
    <>
      {loading ? (
        <span
          className={cx("tr-btn__spinner", !icon && "tr-btn__spinner--added")}
          aria-hidden="true"
        />
      ) : icon ? (
        <Icon icon={icon} size={iconSize} />
      ) : null}
      <span>{children}</span>
      {iconEnd ? <Icon icon={iconEnd} size={iconSize} /> : null}
    </>
  );
}

const LOADING = {
  "aria-disabled": true,
  "aria-busy": true,
  onClick: (event: MouseEvent) => event.preventDefault(),
} as const;

export function Button(props: ButtonProps) {
  if (props.to !== undefined) {
    const { variant, size, icon, iconEnd, block, className, children, ...rest } = props;
    return (
      <Link {...rest} className={lookClass({ variant, size, block, className })}>
        <Content icon={icon} iconEnd={iconEnd} size={size}>
          {children}
        </Content>
      </Link>
    );
  }
  const {
    variant,
    size,
    icon,
    iconEnd,
    block,
    className,
    children,
    loading,
    type = "button",
    ...rest
  } = props;
  return (
    <button
      {...rest}
      type={type}
      className={lookClass({ variant, size, block, className })}
      {...(loading ? LOADING : null)}
    >
      <Content icon={icon} iconEnd={iconEnd} size={size} loading={loading}>
        {children}
      </Content>
    </button>
  );
}
