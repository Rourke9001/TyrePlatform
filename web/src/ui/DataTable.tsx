import {
  useId,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { cx } from "./cx";
import { usePhone } from "./useMediaQuery";
import { Icon } from "./Icon";
import { ChevronRightIcon } from "./icons/ChevronRight";
import "./DataTable.css";

export interface Column<T> {
  key: string;
  header: string;
  align?: "left" | "right";
  mono?: boolean;
  footnote?: boolean;
  nowrap?: boolean;
  width?: string;
  render: (row: T) => ReactNode;
}

export interface DataTableProps<T> extends HTMLAttributes<HTMLDivElement> {
  caption: string;
  captionVisible?: boolean;
  columns: Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  rowHeaderKey?: string;
  onRowClick?: (row: T) => void;
  selectedKey?: string;
  rowTone?: (row: T) => "critical" | undefined;
  empty?: ReactNode;
  loading?: boolean;
  cardHeadingLevel?: 2 | 3 | 4;
}

const scrollRegion = (label: string) => ({ role: "region", "aria-label": label, tabIndex: 0 });

export function TableScroll({
  label,
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { label: string }) {
  return <div {...scrollRegion(label)} {...rest} className={cx("tr-table-wrap", className)} />;
}

const SKELETON_ROWS = [0, 1, 2, 3];

const CONTROL = "a, button, input, select, textarea, label, summary, [role='button'], [tabindex]";

function startedInNestedControl(
  event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
): boolean {
  if (!(event.target instanceof Element)) return false;
  const control = event.target.closest(CONTROL);
  return (
    control !== null && control !== event.currentTarget && event.currentTarget.contains(control)
  );
}

function cellData<T>(column: Column<T>) {
  return {
    "data-align": column.align,
    "data-mono": column.mono ? "true" : undefined,
    "data-footnote": column.footnote ? "true" : undefined,
    "data-nowrap": column.nowrap ? "true" : undefined,
  };
}

export function DataTable<T>({
  caption,
  captionVisible = false,
  columns,
  rows,
  rowKey,
  rowHeaderKey,
  onRowClick,
  selectedKey,
  rowTone,
  empty,
  loading,
  cardHeadingLevel = 3,
  className,
  ...rest
}: DataTableProps<T>) {
  const phone = usePhone();
  const captionId = useId();
  const status =
    loading === undefined ? null : (
      <p role="status" className="tr-vh">
        {loading ? `Loading ${caption}` : ""}
      </p>
    );
  const frame = (body: ReactNode, scrolls = false) => (
    <div
      {...(scrolls ? scrollRegion(caption) : {})}
      className={cx("tr-table-wrap", className)}
      {...rest}
    >
      {status}
      {body}
    </div>
  );

  if (!loading && rows.length === 0 && empty !== undefined) return frame(empty);

  if (phone) {
    const Heading = `h${cardHeadingLevel}` as const;
    const first = columns.at(0);
    const others = columns.slice(1);
    return frame(
      <>
        {captionVisible ? (
          <p id={captionId} className="tr-tcards__caption">
            {caption}
          </p>
        ) : null}
        {/* WebKit drops list semantics under list-style: none, so the role is
            restated. */}
        <ul
          className="tr-tcards"
          role="list"
          aria-label={captionVisible ? undefined : caption}
          aria-labelledby={captionVisible ? captionId : undefined}
          aria-busy={loading === true ? true : undefined}
        >
          {loading
            ? SKELETON_ROWS.map((i) => (
                <li key={i} className="tr-tcards__card">
                  <div className="tr-tcards__title">
                    <span className="tr-table__skeleton" />
                  </div>
                  <span className="tr-table__skeleton" />
                </li>
              ))
            : rows.map((row, i) => {
                const key = rowKey(row);
                const titleId = `${captionId}-${i}`;
                return (
                  <li
                    key={key}
                    className="tr-tcards__card"
                    data-tone={rowTone?.(row)}
                    aria-current={selectedKey === key ? "true" : undefined}
                  >
                    {first ? (
                      <>
                        <Heading className="tr-tcards__title" id={titleId}>
                          {first.render(row)}
                        </Heading>
                        {onRowClick ? (
                          <button
                            type="button"
                            className="tr-tcards__hit"
                            aria-labelledby={titleId}
                            onClick={() => onRowClick(row)}
                          />
                        ) : null}
                      </>
                    ) : null}
                    <dl className="tr-tcards__list">
                      {others.map((c) => (
                        <div key={c.key} className="tr-tcards__item">
                          <dt>{c.header}</dt>
                          <dd {...cellData(c)}>{c.render(row)}</dd>
                        </div>
                      ))}
                    </dl>
                    {onRowClick ? (
                      <Icon icon={ChevronRightIcon} size={18} className="tr-tcards__chev" />
                    ) : null}
                  </li>
                );
              })}
        </ul>
      </>,
    );
  }

  const openOnKey = (row: T) => (event: KeyboardEvent<HTMLTableRowElement>) => {
    if ((event.key !== "Enter" && event.key !== " ") || startedInNestedControl(event)) return;
    event.preventDefault();
    onRowClick?.(row);
  };
  const openOnClick = (row: T) => (event: MouseEvent<HTMLTableRowElement>) => {
    if (!startedInNestedControl(event)) onRowClick?.(row);
  };
  return frame(
    <table className="tr-table" aria-busy={loading === true ? true : undefined}>
      <caption className={captionVisible ? undefined : "tr-vh"}>{caption}</caption>
      <thead>
        <tr>
          {columns.map((c) => (
            <th
              key={c.key}
              scope="col"
              data-align={c.align}
              style={c.width ? { width: c.width } : undefined}
            >
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {loading
          ? SKELETON_ROWS.map((i) => (
              <tr key={i}>
                {columns.map((c) => (
                  <td key={c.key} {...cellData(c)}>
                    <span className="tr-table__skeleton" />
                  </td>
                ))}
              </tr>
            ))
          : rows.map((row) => {
              const key = rowKey(row);
              return (
                <tr
                  key={key}
                  data-clickable={onRowClick ? "true" : undefined}
                  data-tone={rowTone?.(row)}
                  aria-current={selectedKey === key ? "true" : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  onClick={onRowClick ? openOnClick(row) : undefined}
                  onKeyDown={onRowClick ? openOnKey(row) : undefined}
                >
                  {columns.map((c, i) => {
                    const Cell = c.key === rowHeaderKey ? "th" : "td";
                    return (
                      <Cell key={c.key} scope={Cell === "th" ? "row" : undefined} {...cellData(c)}>
                        {c.render(row)}
                        {onRowClick && i === columns.length - 1 ? (
                          <Icon icon={ChevronRightIcon} size={18} className="tr-table__chev" />
                        ) : null}
                      </Cell>
                    );
                  })}
                </tr>
              );
            })}
      </tbody>
    </table>,
    onRowClick === undefined,
  );
}
