package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/reqlog"
	"tyreplatform/api/internal/store"
)

func TestWriteErrorEnvelope(t *testing.T) {
	rec := httptest.NewRecorder()

	writeError(context.Background(), rec, http.StatusConflict, "TY003", "a unit in this submit was already inspected within 6 hours")

	require.Equal(t, http.StatusConflict, rec.Code)
	require.Equal(t, "application/json", rec.Header().Get("Content-Type"))

	var body struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body), rec.Body.String())
	require.Equal(t, "TY003", body.Code)
	require.Equal(t, "a unit in this submit was already inspected within 6 hours", body.Message)
}

func TestWriteStatusKeepsContentTypeAcrossTheStatus(t *testing.T) {
	rec := httptest.NewRecorder()

	writeStatus(context.Background(), rec, http.StatusCreated, map[string]string{"id": "x"})

	require.Equal(t, http.StatusCreated, rec.Code)
	require.Equal(t, "application/json", rec.Header().Get("Content-Type"))
	require.JSONEq(t, `{"id":"x"}`, rec.Body.String())
}

func TestRefusalForPgError(t *testing.T) {
	const fkMessage = `insert or update on table "reading" violates foreign key constraint "reading_tyre_id_fkey"`

	tests := []struct {
		name     string
		sqlErr   *pgconn.PgError
		want     refusal
		isClient bool
	}{
		{
			name:   "TY003 forwards its own message, which carries the tenant's window",
			sqlErr: &pgconn.PgError{Code: "TY003", Message: "a unit in this submit was already inspected within 6 hours"},
			want: refusal{
				status:  http.StatusConflict,
				code:    "TY003",
				message: "a unit in this submit was already inspected within 6 hours",
			},
			isClient: true,
		},
		{
			name:     "TY007 forwards, and is the code the Go scope check answers with too",
			sqlErr:   &pgconn.PgError{Code: "TY007", Message: "vehicle not visible"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY007", message: "vehicle not visible"},
			isClient: true,
		},
		{
			name:     "TY029 forwards as 422 in its own words",
			sqlErr:   &pgconn.PgError{Code: "TY029", Message: "this inspection names no inspection task"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY029", message: "this inspection names no inspection task"},
			isClient: true,
		},
		{
			name:   "a foreign key violation loses its constraint and table names",
			sqlErr: &pgconn.PgError{Code: "23503", Message: fkMessage},
			want: refusal{
				status:  http.StatusUnprocessableEntity,
				code:    codeInvalidSubmission,
				message: msgInvalidSubmission,
			},
			isClient: true,
		},
		{
			name:     "a check violation is canned identically",
			sqlErr:   &pgconn.PgError{Code: "23514", Message: `new row violates check constraint "reading_pressure_kpa_check"`},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "a not-null violation is canned identically",
			sqlErr:   &pgconn.PgError{Code: "23502", Message: `null value in column "tyre_id" violates not-null constraint`},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "an unparseable value is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22P02", Message: `invalid input syntax for type uuid: "nope"`},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "a value too large for its numeric column is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22003", Message: "numeric field overflow"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "a scalar where an array was promised is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22023", Message: "cannot extract elements from a scalar"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "an unreadable date is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22007", Message: `invalid input syntax for type date: "soon"`},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "an out-of-range date is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22008", Message: "date/time field value out of range: \"31/12/2026\""},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "a NUL in a jsonb payload is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22P05", Message: "unsupported Unicode escape sequence"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "a NUL in a text parameter is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22021", Message: "invalid byte sequence for encoding \"UTF8\": 0x00"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "a string too long for its column is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22001", Message: "value too long for type character varying(2)"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "a division by zero is canned identically",
			sqlErr:   &pgconn.PgError{Code: "22012", Message: "division by zero"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: codeInvalidSubmission, message: msgInvalidSubmission},
			isClient: true,
		},
		{
			name:     "a fault outside class 22 on stored data stays a 500",
			sqlErr:   &pgconn.PgError{Code: "0A000", Message: "cannot convert infinity to integer"},
			isClient: false,
		},
		{
			name:     "a fault in class 25 stays a 500",
			sqlErr:   &pgconn.PgError{Code: "25P02", Message: "current transaction is aborted"},
			isClient: false,
		},
		{
			name:     "a unique violation is a conflict the client can tell from TY003",
			sqlErr:   &pgconn.PgError{Code: "23505", Message: `duplicate key value violates unique constraint "reading_pkey"`},
			want:     refusal{status: http.StatusConflict, code: codeConflict, message: msgConflict},
			isClient: true,
		},
		{
			name:     "TY010 is an invariant breach, not a client mistake",
			sqlErr:   &pgconn.PgError{Code: "TY010", Message: "submit_inspection called with no tenant or actor bound"},
			isClient: false,
		},
		{
			name:     "TY020 marks a reading added to a sealed inspection, which no route should be able to do",
			sqlErr:   &pgconn.PgError{Code: "TY020", Message: "x"},
			isClient: false,
		},
		{
			name:     "a TY code the registry does not name is our fault",
			sqlErr:   &pgconn.PgError{Code: "TY999", Message: "x"},
			isClient: false,
		},
		{
			name:     "TY032 forwards as 404, a photograph with no reading to attach to",
			sqlErr:   &pgconn.PgError{Code: "TY032", Message: "x"},
			want:     refusal{status: http.StatusNotFound, code: "TY032", message: "x"},
			isClient: true,
		},
		{
			name:     "TY033 forwards as 409, a photograph's id already recorded",
			sqlErr:   &pgconn.PgError{Code: "TY033", Message: "x"},
			want:     refusal{status: http.StatusConflict, code: "TY033", message: "x"},
			isClient: true,
		},
		{
			name:     "TY009 forwards, now reachable through app.fit_tyre",
			sqlErr:   &pgconn.PgError{Code: "TY009", Message: "x"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY009", message: "x"},
			isClient: true,
		},
		{
			name:     "TY004 forwards, a payload naming a position not on the vehicle's configuration",
			sqlErr:   &pgconn.PgError{Code: "TY004", Message: "x"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY004", message: "x"},
			isClient: true,
		},
		{
			name:     "TY005 forwards, the busiest refusal: any of submit_inspection's many payload validations",
			sqlErr:   &pgconn.PgError{Code: "TY005", Message: "x"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY005", message: "x"},
			isClient: true,
		},
		{
			name:     "TY006 forwards, a payload asserting the derived governing_tread_mm field",
			sqlErr:   &pgconn.PgError{Code: "TY006", Message: "x"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY006", message: "x"},
			isClient: true,
		},
		{
			name:     "TY014 forwards, a fitment write refused",
			sqlErr:   &pgconn.PgError{Code: "TY014", Message: "x"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY014", message: "x"},
			isClient: true,
		},
		{
			name:     "TY015 forwards, the retread cap",
			sqlErr:   &pgconn.PgError{Code: "TY015", Message: "x"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY015", message: "x"},
			isClient: true,
		},
		{
			name:     "TY016 forwards, a unit status transition refused",
			sqlErr:   &pgconn.PgError{Code: "TY016", Message: "x"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY016", message: "x"},
			isClient: true,
		},
		{
			name:     "TY019 forwards: the void's refusals are written in SQL",
			sqlErr:   &pgconn.PgError{Code: "TY019", Message: "this inspection is already voided"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY019", message: "this inspection is already voided"},
			isClient: true,
		},
		{
			name:     "TY021 forwards its message, which tells the driver to check the clock",
			sqlErr:   &pgconn.PgError{Code: "TY021", Message: "submitted_at 2026-09-06T10:00:00Z is more than 5 minutes ahead of the server clock; check the device time and resubmit"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY021", message: "submitted_at 2026-09-06T10:00:00Z is more than 5 minutes ahead of the server clock; check the device time and resubmit"},
			isClient: true,
		},
		{
			name:     "TY022 forwards: the resolution's refusals name the report, not a table",
			sqlErr:   &pgconn.PgError{Code: "TY022", Message: "stale: the rig ended on 2026-09-07 06:00:00+02"},
			want:     refusal{status: http.StatusUnprocessableEntity, code: "TY022", message: "stale: the rig ended on 2026-09-07 06:00:00+02"},
			isClient: true,
		},
		{
			name:   "a deadlock is a concurrent change the same request lands on a retry",
			sqlErr: &pgconn.PgError{Code: "40P01", Message: "deadlock detected"},
			want: refusal{
				status:  http.StatusServiceUnavailable,
				code:    "concurrent_change",
				message: "another change to the same records landed at the same moment; try again",
			},
			isClient: true,
		},
		{
			name:     "an unmapped SQLSTATE is not a client mistake",
			sqlErr:   &pgconn.PgError{Code: "40001", Message: "could not serialize access"},
			isClient: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, isClient := refusalForPgError(fmt.Errorf("wrapped: %w", tt.sqlErr))
			require.Equal(t, tt.isClient, isClient)
			if !tt.isClient {
				return
			}
			require.Equal(t, tt.want, got)
			require.NotContains(t, got.message, "reading_tyre_id_fkey")
			require.NotContains(t, got.message, "constraint")
			if !strings.HasPrefix(tt.sqlErr.Code, "TY") {
				require.NotEqual(t, tt.sqlErr.Code, got.code)
			}
		})
	}
}

// A code stands alone or in quotes in an SQL literal. In a sentence it is a reference.
var idInASentence = regexp.MustCompile(`[^'"]\b(?:FR|NFR|BR|DR|CR|ADR|TYRE)-[A-Z0-9]|\bD[0-9]+\b|\bSRS\b|\bAppendix\b`)

func TestNoMessageNamesARequirement(t *testing.T) {
	require.Regexp(t, idInASentence, "remove it first (FR-FIT-004)")
	require.Regexp(t, idInASentence, "remove it first (D14)")
	require.NotRegexp(t, idInASentence, "w.warning_code = 'FR-INS-063'")

	entries, err := os.ReadDir(".")
	require.NoError(t, err)
	read := 0
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
			continue
		}
		file, err := parser.ParseFile(token.NewFileSet(), entry.Name(), nil, 0)
		require.NoError(t, err)
		ast.Inspect(file, func(n ast.Node) bool {
			if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING {
				text, err := strconv.Unquote(lit.Value)
				require.NoError(t, err)
				require.NotRegexp(t, idInASentence, text, entry.Name())
				read++
			}
			return true
		})
	}
	require.Greater(t, read, 100)
}

func TestRefusalForPgErrorIgnoresNonPgErrors(t *testing.T) {
	_, isClient := refusalForPgError(errors.New("a plain error"))
	require.False(t, isClient)

	_, isClient = refusalForPgError(nil)
	require.False(t, isClient)
}

func TestWriteActorTxErrorAnswersASetupFaultWith500(t *testing.T) {
	malformed := &pgconn.PgError{Code: "22P02", Message: `invalid input syntax for type inet: "not-an-ip"`}
	cases := []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"a 22P02 from the actor setup",
			&store.ActorSetupError{Err: fmt.Errorf("recording session start: %w", malformed)},
			http.StatusInternalServerError, codeInternal},
		{"a TY code from the actor setup",
			&store.ActorSetupError{Err: &pgconn.PgError{Code: "TY016", Message: "a refusal"}},
			http.StatusInternalServerError, codeInternal},
		{"the same 22P02 from the handler",
			fmt.Errorf("updating unit: %w", malformed),
			http.StatusUnprocessableEntity, codeInvalidSubmission},
		{"a unique violation at commit",
			fmt.Errorf("committing actor transaction: %w", &pgconn.PgError{Code: "23505"}),
			http.StatusConflict, codeConflict},
		{"a deadlock in the handler's work",
			fmt.Errorf("applying composition report: %w", &pgconn.PgError{Code: "40P01"}),
			http.StatusServiceUnavailable, "concurrent_change"},
		{"no such actor", store.ErrNoSuchActor, http.StatusForbidden, codeForbidden},
		{"a tenant that is not active", store.ErrTenantInactive, http.StatusForbidden, codeTenantInactive},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			writeActorTxError(context.Background(), rec, Identity{TenantID: uuid.New(), UserID: uuid.New()}, tc.err)
			require.Equal(t, tc.status, rec.Code, rec.Body.String())
			require.Contains(t, rec.Body.String(), `"code":"`+tc.code+`"`)
		})
	}
}

func TestWriteActorTxErrorNamesA500ByItsFailureNotItsText(t *testing.T) {
	rc := chi.NewRouteContext()
	rc.RoutePatterns = []string{"/api/vehicles/{vehicleID}"}
	ctx := context.WithValue(reqlog.WithID(context.Background(), "rid-507"), chi.RouteCtxKey, rc)

	cases := []struct {
		name   string
		err    error
		msg    string
		attr   string
		wantIn any
		also   map[string]any
	}{
		{
			name: "the setup arm",
			err: &store.ActorSetupError{Err: fmt.Errorf("recording session start for Mk507 Person: %w",
				&pgconn.PgError{Code: "22P02", Message: "bad inet Mk507"})},
			msg: "actor setup failed", attr: "sqlstate", wantIn: "22P02",
		},
		{
			name: "the default arm, Postgres",
			err: fmt.Errorf("listing units: %w",
				&pgconn.PgError{Code: "P0001", Message: "driver Mk507 is on a trip", ConstraintName: "some_check"}),
			msg: "actor transaction failed", attr: "sqlstate", wantIn: "P0001",
			also: map[string]any{"constraint": "some_check"},
		},
		{
			name: "the default arm, Go",
			err:  errors.New("Mk507's row"),
			msg:  "actor transaction failed", attr: "error_type", wantIn: "*errors.errorString",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			buf := captureLog(t)
			rec := httptest.NewRecorder()
			writeActorTxError(ctx, rec, Identity{TenantID: uuid.New(), UserID: uuid.New()}, tc.err)
			require.Equal(t, http.StatusInternalServerError, rec.Code, rec.Body.String())
			require.Contains(t, rec.Body.String(), `"code":"internal"`)

			var named []map[string]any
			for _, l := range decodeLines(t, buf.String()) {
				if l["msg"] == tc.msg {
					named = append(named, l)
				}
			}
			require.Len(t, named, 1, buf.String())
			line := named[0]
			require.Equal(t, "ERROR", line["level"])
			require.Equal(t, "rid-507", line["request_id"])
			require.Equal(t, "/api/vehicles/{vehicleID}", line["route"])
			require.Equal(t, tc.wantIn, line[tc.attr])
			for k, v := range tc.also {
				require.Equal(t, v, line[k])
			}
			require.NotContains(t, line, "err")
			require.NotContains(t, buf.String(), "Mk507")
		})
	}
}

func TestWriteActorTxErrorAnswersAClientThatLeftWithNoErrorLine(t *testing.T) {
	rc := chi.NewRouteContext()
	rc.RoutePatterns = []string{"/api/inspections"}
	base := context.WithValue(reqlog.WithID(context.Background(), "rid-left"), chi.RouteCtxKey, rc)
	gone, cancel := context.WithCancel(base)
	cancel()

	cases := []struct {
		name string
		err  error
		msg  string
	}{
		{"a bare cancel", fmt.Errorf("listing units: %w", context.Canceled), "actor transaction failed"},
		{"a cancel at BeginTx", &store.ActorSetupError{Err: fmt.Errorf("beginning actor transaction: %w", context.Canceled)}, "actor setup failed"},
		{"a query cancelled by the server", fmt.Errorf("submitting: %w", &pgconn.PgError{Code: "57014", Message: "canceling statement due to user request"}), "actor transaction failed"},
		{"a server cancel at setup", &store.ActorSetupError{Err: &pgconn.PgError{Code: "57014"}}, "actor setup failed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			buf := captureLog(t)
			rec := httptest.NewRecorder()
			writeActorTxError(gone, rec, Identity{TenantID: uuid.New(), UserID: uuid.New()}, tc.err)
			require.Equal(t, statusClientClosedRequest, rec.Code, rec.Body.String())
			require.Contains(t, rec.Body.String(), `"code":"client_closed_request"`)
			require.Equal(t, slog.LevelInfo, requestLevel(rec.Code))

			lines := decodeLines(t, buf.String())
			for _, l := range lines {
				require.NotEqual(t, "ERROR", l["level"], buf.String())
			}
			var named []map[string]any
			for _, l := range lines {
				if l["msg"] == tc.msg {
					named = append(named, l)
				}
			}
			require.Len(t, named, 1, buf.String())
			require.Equal(t, "WARN", named[0]["level"])
			require.Equal(t, true, named[0]["client_left"])
			require.Equal(t, "rid-left", named[0]["request_id"])
			require.Equal(t, "/api/inspections", named[0]["route"])
			require.NotContains(t, named[0], "err")
		})
	}

	t.Run("a server-side deadline still alerts", func(t *testing.T) {
		late, stop := context.WithDeadline(base, time.Now().Add(-time.Second))
		defer stop()
		buf := captureLog(t)
		rec := httptest.NewRecorder()
		writeActorTxError(late, rec, Identity{TenantID: uuid.New(), UserID: uuid.New()},
			fmt.Errorf("listing units: %w", context.DeadlineExceeded))
		require.Equal(t, http.StatusInternalServerError, rec.Code)
		require.Contains(t, buf.String(), `"level":"ERROR"`)
	})
	t.Run("a cancel on a live request still alerts", func(t *testing.T) {
		buf := captureLog(t)
		rec := httptest.NewRecorder()
		writeActorTxError(base, rec, Identity{TenantID: uuid.New(), UserID: uuid.New()},
			&store.ActorSetupError{Err: context.Canceled})
		require.Equal(t, http.StatusInternalServerError, rec.Code)
		require.Contains(t, buf.String(), `"level":"ERROR"`)
	})
	t.Run("a refusal keeps its status", func(t *testing.T) {
		captureLog(t)
		rec := httptest.NewRecorder()
		writeActorTxError(gone, rec, Identity{TenantID: uuid.New(), UserID: uuid.New()},
			&pgconn.PgError{Code: "23505", ConstraintName: "vehicle_tenant_id_fleet_number_key"})
		require.Equal(t, http.StatusConflict, rec.Code)
	})
}

func TestWriteActorTxErrorAlertsOnAFaultTheClientsLeavingDidNotCause(t *testing.T) {
	gone, cancel := context.WithCancel(reqlog.WithID(context.Background(), "rid-fault"))
	cancel()
	cases := []struct {
		name string
		err  error
		msg  string
	}{
		{"a missing relation", fmt.Errorf("listing units: %w", &pgconn.PgError{Code: "42P01"}), "actor transaction failed"},
		{"a plain error", errors.New("reading back unit"), "actor transaction failed"},
		{"a setup step's own fault", &store.ActorSetupError{Err: &pgconn.PgError{Code: "42883"}}, "actor setup failed"},
		{"no error at all", nil, "actor transaction failed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			buf := captureLog(t)
			rec := httptest.NewRecorder()
			writeActorTxError(gone, rec, Identity{TenantID: uuid.New(), UserID: uuid.New()}, tc.err)
			require.Equal(t, http.StatusInternalServerError, rec.Code, rec.Body.String())
			lines := decodeLines(t, buf.String())
			require.Len(t, lines, 1, buf.String())
			require.Equal(t, tc.msg, lines[0]["msg"])
			require.Equal(t, "ERROR", lines[0]["level"])
			require.NotContains(t, lines[0], "client_left")
		})
	}
}

func TestWriteActorTxErrorLogsADeadlock(t *testing.T) {
	buf := captureLog(t)
	cycle := "Process 11 waits for ShareLock on transaction 22; blocked by process 33."
	err := fmt.Errorf("applying composition report: %w",
		&pgconn.PgError{Code: "40P01", Message: "deadlock detected", Detail: cycle})
	writeActorTxError(context.Background(), httptest.NewRecorder(), Identity{TenantID: uuid.New(), UserID: uuid.New()}, err)
	require.Contains(t, buf.String(), `"level":"WARN"`)
	require.Contains(t, buf.String(), `"sqlstate":"40P01"`)
	require.Contains(t, buf.String(), cycle)
}

func TestConflictConstraintsTranslateToTheirOwnCode(t *testing.T) {
	tests := []struct {
		name       string
		sqlstate   string
		constraint string
		wantCode   string
		wantStatus int
	}{
		{"duplicate fleet number", "23505", "vehicle_tenant_id_fleet_number_key", "fleet_number_taken", http.StatusConflict},
		{"duplicate email", "23505", "app_user_tenant_email_key", "email_taken", http.StatusConflict},
		{"a second trip on a unit", "23P01", "trip_vehicle_no_overlap", "trip_overlaps", http.StatusConflict},
		{"a second trip for a driver", "23P01", "trip_driver_no_overlap", "trip_overlaps", http.StatusConflict},
		{"an unmapped unique constraint", "23505", "some_other_key", "conflict", http.StatusConflict},
		{"an unmapped exclusion constraint", "23P01", "some_other_excl", "conflict", http.StatusConflict},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ref, isClient := refusalForPgError(&pgconn.PgError{
				Code:           tt.sqlstate,
				ConstraintName: tt.constraint,
				Message:        "duplicate key value violates unique constraint \"" + tt.constraint + "\"",
			})
			require.True(t, isClient)
			require.Equal(t, tt.wantStatus, ref.status)
			require.Equal(t, tt.wantCode, ref.code)
			require.NotContains(t, ref.message, tt.constraint,
				"a constraint name reached the wire")
		})
	}
}

func TestConflictCodesNameLiveSchemaObjects(t *testing.T) {
	ctx := context.Background()
	adminURL := os.Getenv("TEST_ADMIN_DATABASE_URL")
	if adminURL == "" {
		t.Skip("TEST_ADMIN_DATABASE_URL not set; this check needs a migrated Postgres")
	}
	conn, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	for name := range conflictCodes {
		var exists bool
		require.NoError(t, conn.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = $1)
			     OR EXISTS (SELECT 1 FROM pg_class WHERE relname = $1 AND relkind = 'i')`,
			name).Scan(&exists))
		require.True(t, exists,
			"conflictCodes names %q, which no constraint or index in the schema carries; its refusal can never fire", name)
	}
}

type registryEntry struct {
	Source     string   `json:"source"`
	HTTPStatus *int     `json:"httpStatus"`
	RaisedBy   []string `json:"raisedBy"`
}

func loadRefusalRegistry(t *testing.T) map[string]registryEntry {
	t.Helper()
	var entries map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(refusalCodes, &entries))
	delete(entries, "_comment")
	registry := make(map[string]registryEntry, len(entries))
	for code, body := range entries {
		var e registryEntry
		require.NoError(t, json.Unmarshal(body, &e), "decoding registry entry %q", code)
		registry[code] = e
	}
	return registry
}

var tyCodeShape = regexp.MustCompile(`^TY[0-9]+$`)

func codeConstantValues(t *testing.T, f *ast.File) map[string]bool {
	t.Helper()
	values := map[string]bool{}
	ast.Inspect(f, func(n ast.Node) bool {
		decl, ok := n.(*ast.GenDecl)
		if !ok || (decl.Tok != token.CONST && decl.Tok != token.VAR) {
			return true
		}
		for _, spec := range decl.Specs {
			vs, ok := spec.(*ast.ValueSpec)
			if !ok {
				continue
			}
			for i, name := range vs.Names {
				if !strings.HasPrefix(name.Name, "code") || i >= len(vs.Values) {
					continue
				}
				lit, ok := vs.Values[i].(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					continue
				}
				v, err := strconv.Unquote(lit.Value)
				require.NoError(t, err, "unquoting %s", name.Name)
				values[v] = true
			}
		}
		return true
	})
	return values
}

func discoverGoCodeConstants(t *testing.T) map[string]bool {
	t.Helper()
	entries, err := os.ReadDir(".")
	require.NoError(t, err)
	fset := token.NewFileSet()
	values := map[string]bool{}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		require.NoError(t, err)
		maps.Copy(values, codeConstantValues(t, f))
	}
	return values
}

func TestCodeConstantDiscoveryReachesEveryDeclarationForm(t *testing.T) {
	src := `package p

const (
	codeBlock = "block"
)

const codeOneLine = "one_line"

type wireCode string

const codeTyped wireCode = "typed"

var codeVar = "var"

const codePairA, codePairB = "pair_a", "pair_b"

var codeRaw = ` + "`raw`" + `

func f() {
	const codeLocal = "local"
}

const msgProbe = "not_a_code"
`
	f, err := parser.ParseFile(token.NewFileSet(), "plants.go", src, 0)
	require.NoError(t, err)
	require.Equal(t, map[string]bool{
		"block": true, "one_line": true, "typed": true, "var": true,
		"pair_a": true, "pair_b": true, "raw": true, "local": true,
	}, codeConstantValues(t, f))
}

func TestRefusalCodesRegistryCoversGoWireVocabulary(t *testing.T) {
	registry := loadRefusalRegistry(t)
	goConstants := discoverGoCodeConstants(t)

	goNonTY := map[string]bool{}
	for v := range goConstants {
		if !tyCodeShape.MatchString(v) {
			goNonTY[v] = true
			continue
		}
		entry, named := registry[v]
		require.True(t, named, "Go declares code %q, which refusal_codes.json does not name", v)
		require.NotNil(t, entry.HTTPStatus,
			"Go declares code %q and writes it to the wire, but refusal_codes.json records it as unreachable (null httpStatus)", v)
	}
	registryNonTY := map[string]bool{}
	for code := range registry {
		if !tyCodeShape.MatchString(code) {
			registryNonTY[code] = true
		}
	}

	for code := range goNonTY {
		require.True(t, registryNonTY[code], "Go declares code %q, which refusal_codes.json does not name", code)
	}
	for code := range registryNonTY {
		require.True(t, goNonTY[code], "refusal_codes.json names %q, which no codeXxx constant in this package declares any more", code)
	}
}

var tyCodeRaise = regexp.MustCompile(`(?i)(?:ERRCODE\s*:?=\s*|RAISE\s+(?:[a-z]+\s+)?SQLSTATE\s+)'(TY[0-9]+)'`)

func TestTYCodeRaiseMatchesRaiseSitesOnly(t *testing.T) {
	tests := []struct {
		src  string
		want []string
	}{
		{`RAISE EXCEPTION USING ERRCODE = 'TY001', MESSAGE = 'x';`, []string{"TY001"}},
		{"RAISE EXCEPTION USING\n    ERRCODE  = 'TY002',", []string{"TY002"}},
		{`RAISE EXCEPTION USING ERRCODE := 'TY003';`, []string{"TY003"}},
		{`raise exception using errcode = 'TY004';`, []string{"TY004"}},
		{`RAISE SQLSTATE 'TY005';`, []string{"TY005"}},
		{`RAISE EXCEPTION SQLSTATE 'TY006';`, []string{"TY006"}},
		{`WHEN SQLSTATE 'TY007' OR SQLSTATE 'TY008' OR unique_violation THEN`, nil},
	}
	for _, tt := range tests {
		t.Run(tt.src, func(t *testing.T) {
			var got []string
			for _, m := range tyCodeRaise.FindAllStringSubmatch(tt.src, -1) {
				got = append(got, m[1])
			}
			require.Equal(t, tt.want, got)
		})
	}
}

func TestEveryTYCodeRaisedInSchemaIsRegistered(t *testing.T) {
	ctx := context.Background()
	adminURL := os.Getenv("TEST_ADMIN_DATABASE_URL")
	if adminURL == "" {
		t.Skip("TEST_ADMIN_DATABASE_URL not set; this check needs a migrated Postgres")
	}
	conn, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	rows, err := conn.Query(ctx,
		`SELECT pg_get_functiondef(p.oid)
		   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
		  WHERE n.nspname = 'app' AND p.prokind <> 'a'`)
	require.NoError(t, err)
	defer rows.Close()

	raised := map[string]bool{}
	for rows.Next() {
		var def string
		require.NoError(t, rows.Scan(&def))
		for _, m := range tyCodeRaise.FindAllStringSubmatch(def, -1) {
			raised[m[1]] = true
		}
	}
	require.NoError(t, rows.Err())
	require.NotEmpty(t, raised, "the sweep found no TY code at all; the query itself is probably broken")

	registry := loadRefusalRegistry(t)
	for code := range raised {
		require.Contains(t, registry, code, "the live schema raises %q, which refusal_codes.json does not name", code)
	}
	for code, entry := range registry {
		if tyCodeShape.MatchString(code) {
			require.NotNil(t, entry.RaisedBy, "refusal_codes.json does not say what raises %q", code)
			require.Equal(t, len(entry.RaisedBy) > 0, raised[code],
				"refusal_codes.json says %q is raised by %v, and the live app schema disagrees", code, entry.RaisedBy)
		}
	}
}
