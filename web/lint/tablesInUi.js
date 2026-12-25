export const tablesInUi = {
  meta: {
    type: "problem",
    docs: { description: "a page draws a list with DataTable, never its own <table>" },
    schema: [],
    messages: {
      table:
        "A <table> outside src/ui/. Draw the list with DataTable (src/ui/DataTable.tsx), which turns into cards on a phone.",
    },
  },
  defaultOptions: [],
  create(context) {
    const report = (node) => context.report({ node, messageId: "table" });
    return {
      JSXOpeningElement(node) {
        if (node.name.type === "JSXIdentifier" && node.name.name === "table") report(node);
      },
      CallExpression(node) {
        const callee = node.callee;
        const name = callee.type === "MemberExpression" ? callee.property : callee;
        if (name.type !== "Identifier" || name.name !== "createElement") return;
        if (node.arguments.some((arg) => arg.type === "Literal" && arg.value === "table"))
          report(node);
      },
    };
  },
};
