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

// An actor's role may be sent or put in an error, never read to decide.
func actorRoleReads(t *testing.T, name string, src any) []string {
	t.Helper()
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, name, src, parser.SkipObjectResolution)
	require.NoError(t, err)

	actors := map[string]bool{}
	ast.Inspect(file, func(n ast.Node) bool {
		if f, ok := n.(*ast.Field); ok && strings.TrimPrefix(types.ExprString(f.Type), "*") == "auth.Actor" {
			for _, id := range f.Names {
				actors[id.Name] = true
			}
		}
		return true
	})

	var found []string
	ast.PreorderStack(file, nil, func(n ast.Node, stack []ast.Node) bool {
		sel, ok := n.(*ast.SelectorExpr)
		if !ok || sel.Sel.Name != "Role" {
			return true
		}
		if id, ok := sel.X.(*ast.Ident); !ok || !actors[id.Name] {
			return true
		}
		if !sentOrReported(stack) {
			found = append(found, fset.Position(sel.Pos()).String())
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
