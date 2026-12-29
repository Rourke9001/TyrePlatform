import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier/flat";
import { colourMessages, namedColours } from "./lint/colours.js";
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

const documentObject =
  ":matches([object.name='document'], [object.property.name='document'], [object.property.value='document'])";
const titleProperty = ":matches([computed=false][property.name='title'], [property.value='title'])";
const documentTitle = `MemberExpression${documentObject}${titleProperty}`;

const pageTitleBan = {
  selector: [
    `AssignmentExpression > ${documentTitle}.left`,
    `:matches(ArrayPattern, AssignmentPattern, RestElement) > ${documentTitle}`,
    `ObjectPattern > Property > ${documentTitle}.value`,
    `CallExpression[callee.object.name='Object'][callee.property.name='assign'][arguments.0.name='document']`,
  ].join(", "),
  message:
    "Only src/shell/Page.tsx writes the page's title. Name the page in routes.tsx, or the record through useRecordTitle.",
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

const hexDigits = "(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})";

const wholeHex = String.raw`/^\s*#${hexDigits}\s*$/`;

const hexToken = String.raw`/(?<!&|url\(\s*["']?)#${hexDigits}(?![\w-])/`;

const colourFunction = String.raw`/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/`;

const slash = String.raw`\x2f`;

const namedColour = String.raw`/(?<![-\w.#${slash}])(?:${namedColours.join("|")})(?![-\w.])/i`;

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

const colourBans = [
  {
    selector: colourString(wholeHex),
    message: colourMessages.hex,
  },
  {
    selector: colourString(colourFunction),
    message: colourMessages.colourFunction,
  },
  {
    selector: `${styleValue} ${colourString(hexToken)}`,
    message: colourMessages.hexInStyle,
  },
  {
    selector: `${styleValue} ${colourString(namedColour)}`,
    message: colourMessages.namedInStyle,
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

const readBan = {
  group: ["@tanstack/*"],
  importNames: [
    "useQuery",
    "useQueries",
    "useInfiniteQuery",
    "useSuspenseQuery",
    "useSuspenseQueries",
    "useSuspenseInfiniteQuery",
    "QueryObserver",
    "QueriesObserver",
    "InfiniteQueryObserver",
  ],
  message:
    "A page reads through Load (src/office/Load.tsx) with a read from src/office/reads.ts. Load says what did not load and keeps what the page has (ADR-0022).",
};

const callBan = {
  group: ["**/api/client", "**/api/client.*"],
  importNames: ["apiGet", "apiGetBlob", "apiPatch", "apiPost", "apiPostAs", "apiPutBytesAs"],
  message:
    "Put the call in src/api/ beside the others. A page reads it through Load (src/office/Load.tsx, ADR-0022).",
};

// The import bans above do not see a dynamic import or what comes out of one.
const dynamicBans = [
  { selector: "ImportExpression[source.value='oidc-client-ts']", message: providerBan.message },
  {
    selector: String.raw`ImportExpression[source.value=/^@tanstack\x2f/]`,
    message: readBan.message,
  },
  {
    selector: String.raw`ImportExpression[source.value=/\x2fapi\x2fclient(\.\w+)?$/]`,
    message: callBan.message,
  },
  {
    selector:
      ":matches(MemberExpression[property.name='rememberSubject'], ObjectPattern > Property[key.name='rememberSubject'])",
    message: lastDriverBan.message,
  },
];

const everywhere = [dexieBan, providerBan, lastDriverBan, readBan, callBan];

const importBans = (layer = [], allowed = []) => ({
  "@typescript-eslint/no-restricted-imports": [
    "error",
    { patterns: [...everywhere.filter((ban) => !allowed.includes(ban)), ...layer] },
  ],
});

const triesBan = {
  selector:
    ":matches(MemberExpression[property.name='failureReason'], ObjectPattern > Property[key.name='failureReason'])",
  message:
    "Ask useFailure (src/api/useFailure.ts) whether a read has failed. The last try alone does not say whether another one comes, and the signal can change without a redraw.",
};

const srcBans = [...colourBans, ...dynamicBans, pageTitleBan, triesBan];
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
    "**/office/**",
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
      "max-params": ["error", 5],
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
    files: ["src/shell/Page.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...appBans,
        ...screenBans.filter((ban) => ban !== pageTitleBan),
      ],
    },
  },
  {
    files: ["src/api/useFailure.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...appBans,
        ...screenBans.filter((ban) => ban !== triesBan),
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
    rules: importBans(),
  },
  {
    files: ["src/ui/**/*.{ts,tsx}"],
    ignores: ["src/ui/gallery/**", ...testFiles],
    rules: importBans([uiBans]),
  },
  {
    files: ["src/format/**/*.{ts,tsx}"],
    ignores: testFiles,
    rules: importBans([pureLayerBans, pureBans, entryForbidden]),
  },
  {
    files: ["src/domain/**/*.{ts,tsx}"],
    ignores: testFiles,
    rules: importBans([domainBans, pureBans]),
  },
  {
    files: [
      "src/{capture,driver,office,shell,auth}/**/*.{ts,tsx}",
      "src/{theme,time,units}/**/*.{ts,tsx}",
      "src/App.tsx",
      "src/main.tsx",
      "src/routes.tsx",
    ],
    ignores: testFiles,
    rules: importBans([entryForbidden]),
  },
  {
    files: ["src/**/*.view.ts"],
    ignores: ["src/{capture,driver,office,shell,auth,theme,api,time,units}/**", ...testFiles],
    rules: importBans([transformBans]),
  },
  {
    files: ["src/{capture,driver,office,shell,auth,theme,api,time,units}/**/*.view.ts"],
    ignores: testFiles,
    rules: importBans([entryForbidden, transformBans]),
  },
  {
    files: ["src/api/**/*.{ts,tsx}"],
    ignores: ["**/*.view.ts", ...testFiles],
    rules: importBans([entryForbidden], [callBan]),
  },
  {
    files: ["src/capture/{draft,useOutbox,photoQueue}.ts"],
    rules: importBans([entryForbidden], [dexieBan]),
  },
  {
    files: ["src/capture/outbox.ts"],
    rules: importBans([entryForbidden], [dexieBan, callBan]),
  },
  {
    files: ["src/auth/oidc.ts"],
    rules: importBans([entryForbidden], [providerBan]),
  },
  {
    files: ["src/auth/callback.ts"],
    rules: importBans([entryForbidden], [lastDriverBan]),
  },
  {
    files: ["src/auth/me.ts"],
    rules: importBans([entryForbidden], [callBan]),
  },
  {
    files: ["src/capture/captureContext.ts", "src/driver/driver.data.ts"],
    rules: importBans([entryForbidden], [readBan, callBan]),
  },
  {
    files: [
      "src/office/Load.tsx",
      "src/capture/useRigComposition.ts",
      "src/auth/ActorProvider.tsx",
      "src/theme/ThemeProvider.tsx",
    ],
    rules: importBans([entryForbidden], [readBan]),
  },
  {
    files: ["src/fleet/unit/{inspections.data.ts,RotateForm.tsx}", "src/fleet/photos.data.ts"],
    rules: importBans([], [readBan]),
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
          message:
            "Only src/api/ calls fetch. A page reads through Load (src/office/Load.tsx, ADR-0022).",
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
