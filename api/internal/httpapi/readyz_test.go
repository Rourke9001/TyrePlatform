package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/httpapi"
)

type readyzBody struct {
	Status        string `json:"status"`
	SHA           string `json:"sha"`
	Revision      string `json:"revision"`
	SchemaVersion *int64 `json:"schemaVersion"`
	SchemaDirty   *bool  `json:"schemaDirty"`
	SchemaHead    *int64 `json:"schemaHead"`
}

func TestReadyz(t *testing.T) {
	head := int64(74)
	cases := []struct {
		name         string
		opts         []httpapi.Option
		dbGone       bool
		wantCode     int
		wantStatus   string
		wantSHA      string
		wantRevision string
		wantHead     *int64
	}{
		// TYRE-79: the deploy gate tells this build from the one it replaces
		// by the sha /readyz names, so the field is pinned, not merely present.
		{
			name:         "names the build and the revision",
			opts:         []httpapi.Option{httpapi.WithBuildSHA("abc1234"), httpapi.WithRevision("ca-api-staging--c7-1-abc1234")},
			wantCode:     http.StatusOK,
			wantStatus:   "ready",
			wantSHA:      "abc1234",
			wantRevision: "ca-api-staging--c7-1-abc1234",
		},
		{
			name:       "defaults to dev",
			wantCode:   http.StatusOK,
			wantStatus: "ready",
			wantSHA:    "dev",
		},
		// TYRE-434: the image's head rides beside the database's version.
		{
			name:       "names the image's schema head",
			opts:       []httpapi.Option{httpapi.WithBuildSHA("abc1234"), httpapi.WithSchemaHead(74)},
			wantCode:   http.StatusOK,
			wantStatus: "ready",
			wantSHA:    "abc1234",
			wantHead:   &head,
		},
		// NFR-OBS-005: a replica whose database is gone reports unready, and
		// the body never carries the ping error.
		{
			name:       "unready when the database is gone",
			opts:       []httpapi.Option{httpapi.WithBuildSHA("abc1234"), httpapi.WithSchemaHead(74)},
			dbGone:     true,
			wantCode:   http.StatusServiceUnavailable,
			wantStatus: "unready",
			wantSHA:    "abc1234",
			wantHead:   &head,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			s, admin := testStore(t, ctx)
			var version int64
			require.NoError(t, admin.QueryRow(ctx, "SELECT version FROM public.schema_migrations").Scan(&version))
			h := httpapi.New(s, httpapi.HeaderActorResolver{}, tc.opts...)
			if tc.dbGone {
				s.Close()
			}

			rec := get(t, h, "/readyz", "", "")
			require.Equal(t, tc.wantCode, rec.Code, rec.Body.String())
			var got readyzBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got), rec.Body.String())
			require.Equal(t, tc.wantStatus, got.Status)
			require.Equal(t, tc.wantSHA, got.SHA)
			require.Equal(t, tc.wantRevision, got.Revision)
			require.Equal(t, tc.wantHead, got.SchemaHead)
			if tc.dbGone {
				require.Nil(t, got.SchemaVersion)
				require.Nil(t, got.SchemaDirty)
			} else {
				require.NotNil(t, got.SchemaVersion, rec.Body.String())
				require.Equal(t, version, *got.SchemaVersion)
				require.NotNil(t, got.SchemaDirty, rec.Body.String())
				require.False(t, *got.SchemaDirty)
			}
			require.Equal(t, "application/json", rec.Header().Get("Content-Type"))
			require.Equal(t, "no-store", rec.Header().Get("Cache-Control"))
		})
	}
}
