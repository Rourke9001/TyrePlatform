import type { Locator } from "@playwright/test";

export interface Walk {
  names: string[];
  moved: string[];
}

export function walkWhatStands(within: Locator): Promise<Walk> {
  return within.evaluate(async (root) => {
    const stands = (el: Element | null): boolean =>
      el !== null &&
      (["sticky", "fixed"].includes(getComputedStyle(el).position) || stands(el.parentElement));
    const drawn = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const controls = Array.from(
      root.querySelectorAll<HTMLElement>(
        ":is(a[href], button, input, select, textarea):not(:disabled)",
      ),
    ).filter((el) => stands(el) && el.checkVisibility({ visibilityProperty: true }));
    const nameOf = (el: HTMLElement) => el.getAttribute("aria-label") ?? el.innerText.trim();
    const page = document.documentElement;
    const start = window.scrollY;
    const moved: string[] = [];
    for (const control of [...controls, ...controls.toReversed()]) {
      let height: number;
      // A late answer changes the page's height, and the browser then moves the page to keep its place.
      do {
        control.blur();
        window.scrollTo(0, start);
        height = page.scrollHeight;
        control.focus();
        await drawn();
      } while (page.scrollHeight !== height);
      if (window.scrollY !== start) moved.push(`${nameOf(control)}: ${window.scrollY - start}`);
      control.blur();
      window.scrollTo(0, start);
    }
    return { names: controls.map(nameOf), moved };
  });
}
