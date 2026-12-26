package httpapi

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// A user's role in a request or an answer is data. An actor's role may be sent or
// put in an error, never read to decide.
var typesWithARoleOfTheirOwn = map[string]bool{"createUserRequest": true, "userJSON": true}

func actorRoleReads(t *testing.T, name string, src any) []string {
	t.Helper()
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, name, src, parser.SkipObjectResolution)
	require.NoError(t, err)

	var found []string
	for _, decl := range file.Decls {
		for _, pos := range roleReadsIn(decl) {
			found = append(found, fset.Position(pos).String())
		}
	}
	return found
}

func roleReadsIn(decl ast.Decl) []token.Pos {
	users, others := map[string]bool{}, map[string]bool{}
	declare := func(names []*ast.Ident, typ ast.Expr) {
		if typ == nil {
			return
		}
		kind := others
		if typesWithARoleOfTheirOwn[strings.TrimPrefix(types.ExprString(typ), "*")] {
			kind = users
		}
		for _, id := range names {
			kind[id.Name] = true
		}
	}
	ast.Inspect(decl, func(n ast.Node) bool {
		switch d := n.(type) {
		case *ast.Field:
			declare(d.Names, d.Type)
		case *ast.ValueSpec:
			declare(d.Names, d.Type)
		}
		return true
	})
	var found []token.Pos
	ast.PreorderStack(decl, nil, func(n ast.Node, stack []ast.Node) bool {
		sel, ok := n.(*ast.SelectorExpr)
		if !ok || sel.Sel.Name != "Role" {
			return true
		}
		if id, ok := sel.X.(*ast.Ident); ok && (id.Name == "auth" || users[id.Name] && !others[id.Name]) {
			return true
		}
		if !sentOrReported(stack) {
			found = append(found, sel.Pos())
		}
		return true
	})
	return found
}

func sentOrReported(stack []ast.Node) bool {
	call, ok := stack[len(stack)-1].(*ast.CallExpr)
	if !ok {
		return false
	}
	switch types.ExprString(call.Fun) {
	case "fmt.Errorf":
		return true
	case "string":
		_, field := stack[len(stack)-2].(*ast.KeyValueExpr)
		return field
	default:
		return false
	}
}

func TestNoHandlerDecidesByTheActorsRole(t *testing.T) {
	entries, err := os.ReadDir(".")
	require.NoError(t, err)
	for _, e := range entries {
		if name := e.Name(); strings.HasSuffix(name, ".go") && !strings.HasSuffix(name, "_test.go") {
			require.Empty(t, actorRoleReads(t, name, nil), "ask requireCapability or a.Can, never the role")
		}
	}
}

func TestActorRoleReadsAreFoundInEveryForm(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		refused    bool
	}{
		{"a comparison", `if a.Role == auth.RoleController { return nil }`, true},
		{"a comparison as text", `if string(a.Role) != "DRIVER" { return nil }`, true},
		{"a switch", `switch a.Role { case auth.RoleDriver: return nil }`, true},
		{"a case", `switch { case a.Role == auth.RoleDriver: return nil }`, true},
		{"a table of roles", `if allowed[a.Role] { return nil }`, true},
		{"a role kept for later", `role := a.Role; _ = role`, true},
		{"a role handed to a function", `if auth.Holds(a.Role, auth.ViewFleet) { return nil }`, true},
		{"an actor kept in a variable", `var actor auth.Actor; actor = a; if actor.Role == auth.RoleController { return nil }`, true},
		{"an actor copied", `actor := a; if actor.Role == auth.RoleController { return nil }`, true},
		{"an actor inside a value", `if job.actor.Role == auth.RoleController { return nil }`, true},
		{"the role in an error", `return fmt.Errorf("%s may not", a.Role)`, false},
		{"the role in a response", `body = meJSON{Role: string(a.Role)}`, false},
		{"the role a request asks for", `if b.Role == string(auth.RoleDriver) { return nil }`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := "package httpapi\nfunc f(a auth.Actor, b createUserRequest) error {\n" + tc.body + "\nreturn nil\n}\n"
			require.Equal(t, tc.refused, len(actorRoleReads(t, "planted.go", src)) > 0)
		})
	}
}
