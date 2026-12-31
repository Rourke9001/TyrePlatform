import { useState, type ComponentType } from "react";

import { readAnew } from "../api/readAnew";
import { PageOnItsWay } from "./PageOnItsWay";

const linksInHead = () =>
  Array.from(
    document.querySelectorAll<HTMLLinkElement>("link[rel=modulepreload], link[rel=stylesheet]"),
  );

const sheets: Promise<void>[] = [];

// WebKit draws nothing new while a stylesheet that applies to the screen is on its way.
function arrival(sheet: HTMLLinkElement): Promise<void> {
  sheet.media = "print";
  return new Promise((resolve, reject) => {
    const apply = () => {
      sheet.media = "all";
      resolve();
    };
    sheet.addEventListener("load", apply, { once: true });
    sheet.addEventListener("error", () => reject(new Error(`${sheet.href} did not load`)), {
      once: true,
    });
  });
}

export function pageCode<Props extends object>(
  code: () => Promise<ComponentType<Props>>,
  reload = () => window.location.reload(),
) {
  let came: ComponentType<Props> | null = null;
  let asked: Promise<void> | null = null;
  let files: string[] = [];

  function ask(): Promise<void> {
    if (asked !== null) return asked;
    const before = new Set(linksInHead());
    const coming = code();
    const links = linksInHead().filter((link) => !before.has(link));
    files = links.map((link) => link.href);
    sheets.push(...links.filter((link) => link.rel === "stylesheet").map(arrival));
    asked = Promise.all([coming, ...sheets]).then(([page]) => {
      came = page;
    });
    return asked;
  }

  return function PageCode(props: Props) {
    const [Page, setPage] = useState(() => came);
    if (Page !== null) return <Page {...props} />;
    return (
      <PageOnItsWay
        code={() => ask().then(() => setPage(() => came))}
        askBeside={() => Promise.all([window.location.href, ...files].map(readAnew))}
        reload={reload}
      />
    );
  };
}
