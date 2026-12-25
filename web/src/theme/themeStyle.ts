import { themeCss } from "./tokens";

const STYLE_ID = "tread-tokens";

export function installThemeStyle(doc: Document = document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = themeCss();
  doc.head.append(style);
}
