import { Children, Fragment, type ReactNode } from "react";

export function AndList({ children }: { children: ReactNode }) {
  const items = Children.toArray(children);
  return items.map((item, i) => (
    <Fragment key={i}>
      {i > 0 && (i === items.length - 1 ? " and " : ", ")}
      {item}
    </Fragment>
  ));
}
