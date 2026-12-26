package testdb

import (
	"flag"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

type stopped struct{ how, message string }

type recorder struct{ testing.TB }

func (recorder) Helper() {}

func (recorder) Skipf(format string, args ...any) {
	panic(stopped{"skipped", fmt.Sprintf(format, args...)})
}

func (recorder) Fatalf(format string, args ...any) {
	panic(stopped{"failed", fmt.Sprintf(format, args...)})
}

func TestAnUnsetURLFailsUnlessShortWasAskedFor(t *testing.T) {
	was := flag.Lookup("test.short").Value.String()
	t.Cleanup(func() { require.NoError(t, flag.Set("test.short", was)) })

	for name, read := range map[string]func(testing.TB) string{
		"TEST_DATABASE_URL":       App,
		"TEST_ADMIN_DATABASE_URL": Admin,
		"TEST_JOB_DATABASE_URL":   Job,
	} {
		for short, how := range map[string]string{"false": "failed", "true": "skipped"} {
			t.Run(name+" "+how, func(t *testing.T) {
				require.NoError(t, flag.Set("test.short", short))
				t.Setenv(name, "")
				defer func() {
					end, ok := recover().(stopped)
					require.True(t, ok)
					require.Equal(t, how, end.how)
					require.Contains(t, end.message, name)
				}()
				read(recorder{t})
			})
		}
		t.Run(name+" set", func(t *testing.T) {
			t.Setenv(name, "postgres://somewhere")
			require.Equal(t, "postgres://somewhere", read(recorder{t}))
		})
	}
}
