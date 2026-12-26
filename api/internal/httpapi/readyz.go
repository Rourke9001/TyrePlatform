package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"sync"
	"time"
)

const readyTimeout = 2 * time.Second

const readyFor = 5 * time.Second

type readinessSource interface {
	Ping(ctx context.Context) error
	SchemaVersion(ctx context.Context) (int64, bool, error)
}

type readiness struct {
	Status        string `json:"status"`
	SHA           string `json:"sha"`
	Revision      string `json:"revision"`
	SchemaVersion *int64 `json:"schemaVersion"`
	SchemaDirty   *bool  `json:"schemaDirty"`
	SchemaHead    *int64 `json:"schemaHead"`
}

type schemaReading struct {
	version int64
	dirty   bool
}

type readinessProbe struct {
	source readinessSource
	now    func() time.Time
	onJoin func()

	mu     sync.Mutex
	flight *pingFlight
}

type pingFlight struct {
	started time.Time
	done    chan struct{}
	err     error
	schema  *schemaReading
}

func newReadinessProbe(s readinessSource, now func() time.Time) *readinessProbe {
	return &readinessProbe{source: s, now: now}
}

func (p *readinessProbe) check(ctx context.Context) (*schemaReading, error) {
	p.mu.Lock()
	f := p.flight
	joined := false
	switch {
	case f == nil:
		f = p.start()
	case isClosed(f.done):
		if p.now().Sub(f.started) < readyFor {
			p.mu.Unlock()
			return f.schema, f.err
		}
		f = p.start()
	default:
		joined = true
	}
	p.mu.Unlock()
	if joined && p.onJoin != nil {
		p.onJoin()
	}
	select {
	case <-f.done:
		return f.schema, f.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (p *readinessProbe) start() *pingFlight {
	f := &pingFlight{started: p.now(), done: make(chan struct{})}
	p.flight = f
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), readyTimeout)
		defer cancel()
		f.err = p.source.Ping(ctx)
		if f.err != nil {
			slog.WarnContext(ctx, "readiness ping failed", "err", f.err)
		} else if v, dirty, err := p.source.SchemaVersion(ctx); err != nil {
			slog.WarnContext(ctx, "readiness schema read failed", "err", err)
		} else {
			f.schema = &schemaReading{version: v, dirty: dirty}
		}
		close(f.done)
	}()
	return f
}

func isClosed(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

func readyz(probe *readinessProbe, sha, revision string, head *int64) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		body, code := readiness{Status: "ready", SHA: sha, Revision: revision, SchemaHead: head}, http.StatusOK
		schema, err := probe.check(r.Context())
		if err != nil {
			body.Status, code = "unready", http.StatusServiceUnavailable
		}
		if schema != nil {
			v, d := schema.version, schema.dirty
			body.SchemaVersion, body.SchemaDirty = &v, &d
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(body)
	}
}
