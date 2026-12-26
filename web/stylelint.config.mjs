import { colourMessages } from "./lint/colours.js";
import { breakpoint } from "./src/theme/tokens.ts";

const widths = Object.values(breakpoint).map((width) => `${width}px`);
const loadsUrl = new Set(["image-set", "-webkit-image-set", "image", "src"]);

export default {
  ignoreDisables: true,
  rules: {
    "color-no-hex": [true, { message: colourMessages.hex }],
    "color-named": ["never", { message: colourMessages.named }],
    "function-disallowed-list": [
      [
        /^(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)$/i,
        /^(?:-webkit-)?image-set$/i,
        /^image$/i,
        /^src$/i,
      ],
      {
        message: (name) =>
          loadsUrl.has(name.toLowerCase())
            ? `${name}() can load a data: URL from a bare string, which no rule here reads. Write a plain url() instead (ADR-0019).`
            : colourMessages.colourFunction,
      },
    ],
    "function-url-scheme-disallowed-list": [
      ["data"],
      {
        message:
          "A data: URL, which the production CSP refuses to load (ADR-0019). Put the file under src/ and url() its path.",
      },
    ],
    "media-feature-name-value-allowed-list": [
      { "/width$/i": widths },
      {
        message:
          "A width that `breakpoint` in src/theme/tokens.ts does not name. Use one it names.",
      },
    ],
    "at-rule-disallowed-list": [
      [/^import$/i],
      {
        message:
          "@import in a stylesheet. Import the stylesheet from TS, as every stylesheet in src/ is.",
      },
    ],
  },
};
