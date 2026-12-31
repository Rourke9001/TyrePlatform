import { Fragment } from "react";

import type { DiagramSide } from "../domain/side";
import "./TreadText.css";

export interface TreadTextProps {
  treadsMm: readonly number[];
  governingIndex: number | null;
  side?: DiagramSide;
  underTreadTitle?: boolean;
}

const FROM_THE_OUTSIDE = ["Outer", "centre", "inner"];

export function TreadText({
  treadsMm,
  governingIndex,
  side,
  underTreadTitle = false,
}: TreadTextProps) {
  const lowestMm = governingIndex === null ? null : treadsMm[governingIndex];
  const differ = treadsMm.some((mm) => mm !== lowestMm);
  const inOrder = side === "right" ? [...treadsMm].reverse() : treadsMm;
  const numbered = side === undefined && treadsMm.length > 1;
  return (
    <span className="tr-tread-text">
      {inOrder.map((mm, i) => {
        const name = numbered ? `${i + 1}: ` : side === undefined ? "" : `${FROM_THE_OUTSIDE[i]} `;
        const figure = `${name}${mm.toFixed(1)}`;
        const lowest = differ && mm === lowestMm;
        const last = i === inOrder.length - 1;
        return (
          <Fragment key={i}>
            {i > 0 && " "}
            <span className="tr-tread-text__figure">
              {numbered && i === 0 && !underTreadTitle && "Tread "}
              {numbered && <span className="tr-vh">Reading </span>}
              {lowest ? <strong>{figure}</strong> : figure}
              {last && " mm"}
              {lowest && <span className="tr-vh"> lowest</span>}
              {!last && ","}
            </span>
          </Fragment>
        );
      })}
    </span>
  );
}
