import ts from "typescript";

const CONVERTERS = new Set(["Number", "parseFloat", "parseInt"]);
const ARITHMETIC = new Set(["-", "*", "/", "%", "**"]);
const COMPOUND = new Set(["-=", "*=", "/=", "%=", "**="]);
const COMPARISON = new Set(["<", ">", "<=", ">="]);

function isMoney(type) {
  if (type.isUnion()) {
    return type.types.some(isMoney);
  }
  return type.getProperty("__money") !== undefined;
}

function isNumeric(type) {
  if (type.isUnion()) {
    return type.types.some(isNumeric);
  }
  return (type.flags & ts.TypeFlags.NumberLike) !== 0;
}

export const moneyStaysString = {
  meta: {
    type: "problem",
    docs: {
      description:
        "money is the server's decimal string; never convert it, do arithmetic on it, or order by it",
    },
    schema: [],
    messages: {
      money:
        "{{what}} on a Money value. Money stays the server's decimal string (rule 2): format it with formatMoney, and a total is a SQL column, never a client sum.",
      order:
        "{{what}} on a Money value compares text, so R999.00 ranks above R1000.00. Rank money in SQL and relay the order the server sent (rule 2).",
    },
  },
  defaultOptions: [],
  create(context) {
    const services = context.sourceCode.parserServices;
    if (!services?.program || !services.esTreeNodeToTSNodeMap) {
      throw new Error(
        "house/money-stays-string needs type information: enable parserOptions.projectService for this file or turn the rule off for it",
      );
    }
    const checker = services.program.getTypeChecker();
    const typeOf = (node) => checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node));
    const money = (node) => isMoney(typeOf(node));
    const numeric = (node) => isNumeric(typeOf(node));
    const report = (node, messageId, what) => context.report({ node, messageId, data: { what } });
    const refuse = (node, what) => report(node, "money", what);
    return {
      CallExpression(node) {
        const callee = node.callee;
        const name =
          callee.type === "Identifier"
            ? callee.name
            : callee.type === "MemberExpression" &&
                !callee.computed &&
                callee.property.type === "Identifier"
              ? callee.property.name
              : null;
        if (
          name !== null &&
          CONVERTERS.has(name) &&
          node.arguments.length > 0 &&
          money(node.arguments[0])
        ) {
          refuse(node, `${name}()`);
        }
      },
      UnaryExpression(node) {
        if ((node.operator === "+" || node.operator === "-") && money(node.argument)) {
          refuse(node, `unary ${node.operator}`);
        }
      },
      BinaryExpression(node) {
        const arithmetic = ARITHMETIC.has(node.operator) && (money(node.left) || money(node.right));
        const added =
          node.operator === "+" &&
          ((money(node.left) && (money(node.right) || numeric(node.right))) ||
            (money(node.right) && (money(node.left) || numeric(node.left))));
        if (arithmetic || added) {
          refuse(node, `operator ${node.operator}`);
          return;
        }
        if (COMPARISON.has(node.operator) && (money(node.left) || money(node.right))) {
          report(node, "order", `operator ${node.operator}`);
        }
      },
      AssignmentExpression(node) {
        if (COMPOUND.has(node.operator) && (money(node.left) || money(node.right))) {
          refuse(node, `operator ${node.operator}`);
        }
      },
    };
  },
};
