import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier/flat";
import { moneyStaysString } from "./lint/moneyStaysString.js";
import { tablesInUi } from "./lint/tablesInUi.js";

const house = {
  rules: { "money-stays-string": moneyStaysString, "tables-in-ui": tablesInUi },
};

const toLocaleBans = [
  {
    selector: "MemberExpression[property.name='toLocaleDateString']",
    message:
      "Render dates through formatTenantDate/useTenantDate (web/src/time/tenantTime.ts). The browser's zone is not the tenant's (rule 6).",
  },
  {
    selector: "MemberExpression[property.name='toLocaleTimeString']",
    message:
      "Render times through web/src/time/tenantTime.ts. The browser's zone is not the tenant's (rule 6).",
  },
  {
    selector: "MemberExpression[property.name='toLocaleString']",
    message:
      "Render dates through web/src/time/tenantTime.ts (rule 6) and group numbers through groupThousands (web/src/format/groupThousands.ts). Lint cannot tell the receivers apart.",
  },
];

const intlDateTimeFormatBan = {
  selector:
    "MemberExpression[object.name='Intl'][property.name='DateTimeFormat'], MemberExpression[object.property.name='Intl'][property.name='DateTimeFormat']",
  message:
    "Render dates through formatTenantDate/useTenantDate (web/src/time/tenantTime.ts). The browser's zone is not the tenant's (rule 6).",
};

const intlAliasBan = {
  selector: "VariableDeclarator[init.name='Intl']",
  message:
    "Do not alias or destructure Intl. It reaches DateTimeFormat and NumberFormat around their bans: dates go through web/src/time/tenantTime.ts (rule 6), numbers through groupThousands (web/src/format/groupThousands.ts).",
};

const intlNumberFormatBan = {
  selector:
    "MemberExpression[object.name='Intl'][property.name='NumberFormat'], MemberExpression[object.property.name='Intl'][property.name='NumberFormat']",
  message:
    "Group a displayed number through groupThousands (web/src/format/groupThousands.ts). A comma everywhere, as money does.",
};

const classComponentBan = {
  selector:
    "ClassDeclaration[superClass.name=/^(Pure)?Component$/], ClassDeclaration[superClass.property.name=/^(Pure)?Component$/], ClassExpression[superClass.name=/^(Pure)?Component$/], ClassExpression[superClass.property.name=/^(Pure)?Component$/], ImportDeclaration[importKind!='type'] > ImportSpecifier[importKind!='type'][imported.name=/^(Pure)?Component$/]",
  message: "Function components only. The one exception is src/shell/RouteErrorBoundary.tsx.",
};

// In flat config a later block's options for a rule replace an earlier block's,
// so every block repeats its full list.
const appBans = [
  ...toLocaleBans,
  intlDateTimeFormatBan,
  intlAliasBan,
  intlNumberFormatBan,
  classComponentBan,
];

const namedColours = `
  aliceblue antiquewhite aqua aquamarine azure beige bisque black
  blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse
  chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan
  darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta
  darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
  darkslateblue darkslategray darkslategrey darkturquoise darkviolet
  deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite
  forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green
  greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender
  lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon
  lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue
  lightyellow lime limegreen linen magenta maroon mediumaquamarine
  mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue
  mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream
  mistyrose moccasin navajowhite navy oldlace olive olivedrab orange
  orangered orchid palegoldenrod palegreen paleturquoise palevioletred
  papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red
  rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna
  silver skyblue slateblue slategray slategrey snow springgreen steelblue
  tan teal thistle tomato turquoise violet wheat white whitesmoke yellow
  yellowgreen
`
  .trim()
  .split(/\s+/)
  .join("|");

const hexDigits = "(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})";

const wholeHex = String.raw`/^\s*#${hexDigits}\s*$/`;

const hexToken = String.raw`/(?<!&|url\(\s*["']?)#${hexDigits}(?![\w-])/`;

const colourFunction = String.raw`/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/`;

const slash = String.raw`\x2f`;

const namedColour = String.raw`/(?<![-\w.#${slash}])(?:${namedColours})(?![-\w.])/i`;

const styleKey = String.raw`/^(?:color|fill|stroke|stopColor|floodColor|lightingColor|background\w*|border\w*|outline\w*|boxShadow|textShadow|caretColor|accentColor|textDecorationColor|columnRuleColor)$/`;

const svgColourAttribute = String.raw`/^(?:stop-color|flood-color|lighting-color)$/`;

const colourString = (pattern) =>
  `:matches(Literal[value=${pattern}], TemplateElement[value.raw=${pattern}])`;

const styleValue = `:matches(${[
  `Property[computed=false][key.name=${styleKey}]`,
  `Property[key.value=${styleKey}]`,
  `JSXAttribute[name.name=${styleKey}]`,
  `JSXAttribute[name.name=${svgColourAttribute}]`,
  `AssignmentExpression[left.computed=false][left.property.name=${styleKey}]`,
  `AssignmentExpression[left.property.value=${styleKey}]`,
  `AssignmentExpression[left.name=${styleKey}]`,
  `VariableDeclarator[id.name=${styleKey}]`,
  `AssignmentPattern[left.name=${styleKey}]`,
  `PropertyDefinition[computed=false][key.name=${styleKey}]`,
  `PropertyDefinition[key.value=${styleKey}]`,
  `AccessorProperty[computed=false][key.name=${styleKey}]`,
  `AccessorProperty[key.value=${styleKey}]`,
  `TSEnumMember[id.name=${styleKey}]`,
  `TSEnumMember[id.value=${styleKey}]`,
].join(", ")})`;

const colourRemedy = "Read the token's custom property instead (web/CLAUDE.md, TYRE-27).";

const colourBans = [
  {
    selector: colourString(wholeHex),
    message: `A hex colour outside src/theme/tokens.ts. ${colourRemedy}`,
  },
  {
    selector: colourString(colourFunction),
    message: `A colour function outside src/theme/tokens.ts. ${colourRemedy}`,
  },
  {
    selector: `${styleValue} ${colourString(hexToken)}`,
    message: `A hex colour in a style value. ${colourRemedy}`,
  },
  {
    selector: `${styleValue} ${colourString(namedColour)}`,
    message: `A named colour in a style value. ${colourRemedy}`,
  },
];

const rawAnchorBan = {
  selector: "JSXOpeningElement[name.name='a']",
  message:
    "A raw anchor loads the page again, and without signal the app is gone. Use Link, or Button with a to prop.",
};


const dexieBan = {
  group: ["dexie"],
  allowTypeImports: true,
  message:
    "Only capture/outbox.ts, capture/draft.ts, capture/useOutbox.ts and capture/photoQueue.ts open Dexie (ADR-0022, ADR-0009).",
};

const providerBan = {
  group: ["oidc-client-ts"],
  message:
    "Only src/auth/oidc.ts imports the sign-in library, which holds the only copy of the tokens. Read them through src/api/token.ts (ADR-0016).",
};

const lastDriverBan = {
  group: ["**/token", "**/token.*"],
  importNames: ["rememberSubject"],
  message:
    "Only src/auth/callback.ts writes the last driver, once the sign-in has finished (ADR-0016).",
};

// The import bans above do not see a dynamic import or what comes out of one.
const sessionBans = [
  { selector: "ImportExpression[source.value='oidc-client-ts']", message: providerBan.message },
  {
    selector:
      ":matches(MemberExpression[property.name='rememberSubject'], ObjectPattern > Property[key.name='rememberSubject'])",
    message: lastDriverBan.message,
  },
];

const everywhere = [dexieBan, providerBan, lastDriverBan];

const srcBans = [...colourBans, ...sessionBans];
const screenBans = [...srcBans, rawAnchorBan];

const uiBans = {
  group: [
    "**/api/**",
    "**/auth/**",
    "**/capture/**",
    "**/driver/**",
    "**/dashboard/**",
    "**/fleet/**",
    "**/admin/**",
    "**/settings/**",
    "**/shell/**",
    "**/units/**",
    "**/time/**",
  ],
  allowTypeImports: true,
  message:
    "src/ui/ imports only src/theme/, src/format/ and src/domain/ (ADR-0022). units/ and time/ read the actor, so the caller passes the formatted string.",
};

const pureBans = {
  group: ["react", "**/ui/**"],
  allowTypeImports: true,
  message:
    "src/domain/ and src/format/ are plain functions, tested without React, and import no component (ADR-0022).",
};

const pureLayerBans = {
  ...uiBans,
  group: [...uiBans.group, "**/theme/**"],
  message:
    "src/format/ imports only src/domain/ and src/format/, and src/domain/ imports no other layer (ADR-0022). units/ and time/ are hooks over the actor, so the screen passes the formatted string.",
};

const domainBans = { ...pureLayerBans, group: [...pureLayerBans.group, "**/format/**"] };

const transformBans = {
  group: [
    "react",
    "**/ui/**",
    "**/api/**",
    "**/auth/**",
    "**/units/**",
    "**/time/**",
    "**/theme/**",
    "**/*.data",
    "**/*.data.*",
  ],
  allowTypeImports: true,
  message:
    "A *.view.ts is a transform: plain functions from wire shapes to what a screen shows, tested without React. It imports domain, format and other transforms; units/ and time/ read the actor, so the screen passes the formatted string (ADR-0022).",
};

// These patterns are gitignore globs: no brace expansion, and Metric does not
// match Metric.tsx, so each file needs its own entry and a .* twin.
const managerOnlyUi = [
  "Metric",
  "DataTable",
  "BandChart",
  "ProvenanceBar",
  "Tabs",
  "TabPanel",
  "Timeline",
  "KeyValue",
  "PhotoGallery",
];
const entryForbidden = {
  group: [
    "**/domain/vocabulary",
    "**/domain/vocabulary.*",
    ...managerOnlyUi.flatMap((name) => [`**/ui/${name}`, `**/ui/${name}.*`]),
  ],
  allowTypeImports: true,
  message:
    "The capture entry carries no manager component (TYRE-443, ADR-0009). Load it behind React.lazy in routes.tsx.",
};

const testFiles = ["**/*.test.*", "src/test/**"];

const colourExempt = ["src/theme/tokens.ts", ...testFiles];

const timeBans = appBans.filter((ban) => ban !== intlDateTimeFormatBan);

export default tseslint.config(
  { ignores: ["dist", "node_modules", "coverage"] },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
      reactHooks.configs.flat["recommended-latest"],
      reactRefresh.configs.vite,
      prettier,
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { house },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-restricted-syntax": ["error", ...appBans],
      "house/money-stays-string": "error",
      "no-restricted-imports": "off",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    linterOptions: { noInlineConfig: true },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: colourExempt,
    rules: { "no-restricted-syntax": ["error", ...appBans, ...screenBans] },
  },
  {
    files: ["src/time/**/*.{ts,tsx}"],
    rules: { "no-restricted-syntax": ["error", ...timeBans] },
  },
  {
    files: ["src/time/**/*.{ts,tsx}"],
    ignores: colourExempt,
    rules: { "no-restricted-syntax": ["error", ...timeBans, ...screenBans] },
  },
  {
    files: ["src/shell/RouteErrorBoundary.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...appBans.filter((ban) => ban !== classComponentBan),
        ...screenBans,
      ],
    },
  },
  {
    // The skip link moves within the page.
    files: ["src/ui/AppShell.tsx"],
    rules: { "no-restricted-syntax": ["error", ...appBans, ...srcBans] },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: testFiles,
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { patterns: everywhere }],
    },
  },
  {
    files: ["src/ui/**/*.{ts,tsx}"],
    ignores: ["src/ui/gallery/**", ...testFiles],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { patterns: [...everywhere, uiBans] }],
    },
  },
  {
    files: ["src/format/**/*.{ts,tsx}"],
    ignores: testFiles,
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [...everywhere, pureLayerBans, pureBans, entryForbidden] },
      ],
    },
  },
  {
    files: ["src/domain/**/*.{ts,tsx}"],
    ignores: testFiles,
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [...everywhere, domainBans, pureBans] },
      ],
    },
  },
  {
    files: ["src/{dashboard,fleet,admin,settings}/**/*.{ts,tsx}"],
    ignores: testFiles,
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { patterns: everywhere }],
    },
  },
  {
    files: [
      "src/{capture,driver,shell,auth}/**/*.{ts,tsx}",
      "src/{theme,api,time,units}/**/*.{ts,tsx}",
      "src/App.tsx",
      "src/main.tsx",
      "src/routes.tsx",
    ],
    ignores: ["src/capture/{outbox,draft,useOutbox,photoQueue}.ts", ...testFiles],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [...everywhere, entryForbidden] },
      ],
    },
  },
  {
    files: ["src/capture/{outbox,draft,useOutbox,photoQueue}.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [providerBan, lastDriverBan, entryForbidden] },
      ],
    },
  },
  {
    files: ["src/auth/oidc.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [dexieBan, lastDriverBan, entryForbidden] },
      ],
    },
  },
  {
    files: ["src/auth/callback.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [dexieBan, providerBan, entryForbidden] },
      ],
    },
  },
  {
    files: ["src/**/*.view.ts"],
    ignores: ["src/{capture,driver,shell,auth,theme,api,time,units}/**", ...testFiles],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [...everywhere, transformBans] },
      ],
    },
  },
  {
    files: ["src/{capture,driver,shell,auth,theme,api,time,units}/**/*.view.ts"],
    ignores: testFiles,
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [...everywhere, entryForbidden, transformBans] },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/ui/**", ...testFiles],
    rules: { "house/tables-in-ui": "error" },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/api/**", ...testFiles],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "fetch",
          message: "Only src/api/ calls fetch. A screen reads through a query hook (ADR-0022).",
        },
      ],
    },
  },
  {
    files: [
      "*.{js,ts}",
      "vite.config.ts",
      "playwright.config.ts",
      "e2e/**/*.ts",
      "lint/**/*.{js,ts}",
    ],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
    plugins: { house },
    rules: { "house/money-stays-string": "off" },
  },
);
