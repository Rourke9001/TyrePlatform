package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"
)

type testClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *testClock) Set(t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = t
}

type countingPinger struct {
	calls   atomic.Int32
	reads   atomic.Int32
	entered chan struct{}
	once    sync.Once
	release chan struct{}
	result  func(n int32) error
	schema  func() (int64, bool, error)

	mu      sync.Mutex
	lastCtx context.Context
	readCtx context.Context
}

func newCountingPinger(result func(n int32) error) *countingPinger {
	return &countingPinger{
		entered: make(chan struct{}), release: make(chan struct{}), result: result,
		schema: func() (int64, bool, error) { return 74, false, nil },
	}
}

func (p *countingPinger) Ping(ctx context.Context) error {
	n := p.calls.Add(1)
	p.mu.Lock()
	p.lastCtx = ctx
	p.mu.Unlock()
	p.once.Do(func() { close(p.entered) })
	<-p.release
	return p.result(n)
}

func (p *countingPinger) SchemaVersion(ctx context.Context) (int64, bool, error) {
	p.reads.Add(1)
	p.mu.Lock()
	p.readCtx = ctx
	p.mu.Unlock()
	return p.schema()
}

func (p *countingPinger) captured() context.Context {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.lastCtx
}

func (p *countingPinger) capturedRead() context.Context {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.readCtx
}

func alwaysReady(int32) error { return nil }

var errDatabaseGone = errors.New("database gone")

func serveReadyz(ctx context.Context, h http.Handler) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodGet, "/readyz", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec
}

func waitFor(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

func concurrentReadyz(t *testing.T, result func(int32) error, check func(p *countingPinger, recs []*httptest.ResponseRecorder)) {
	t.Helper()
	synctest.Test(t, func(t *testing.T) {
		p := newCountingPinger(result)
		h := readyz(newReadinessProbe(p, time.Now), "abc1234", "", nil)
		recs := make([]*httptest.ResponseRecorder, 20)
		var wg sync.WaitGroup
		for i := range recs {
			wg.Go(func() { recs[i] = serveReadyz(context.Background(), h) })
		}
		synctest.Wait()
		pingsInFlight, answeredEarly := p.calls.Load(), slices.Clone(recs)
		close(p.release)
		wg.Wait()
		require.EqualValues(t, 1, pingsInFlight, "requests that found a ping in flight must wait for it, not start their own")
		for _, rec := range answeredEarly {
			require.Nil(t, rec, "no request may answer before the ping does")
		}
		check(p, recs)
	})
}

func TestReadyzOnePingForConcurrentRequests(t *testing.T) {
	concurrentReadyz(t, alwaysReady, func(p *countingPinger, recs []*httptest.ResponseRecorder) {
		for _, rec := range recs {
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		}
		require.EqualValues(t, 1, p.calls.Load())
		require.EqualValues(t, 1, p.reads.Load(), "the schema read rides the one flight")
	})
}

func TestReadyzPingsAgainAfterTheBound(t *testing.T) {
	p := newCountingPinger(alwaysReady)
	close(p.release)
	t0 := time.Date(2026, 10, 16, 8, 0, 0, 0, time.UTC)
	clock := &testClock{t: t0}
	h := readyz(newReadinessProbe(p, clock.Now), "abc1234", "", nil)

	require.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code)
	require.EqualValues(t, 1, p.calls.Load())
	require.EqualValues(t, 1, p.reads.Load())

	clock.Set(t0.Add(readyCacheTTL - time.Millisecond))
	require.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code)
	require.EqualValues(t, 1, p.calls.Load(), "a result younger than readyCacheTTL stands")
	require.EqualValues(t, 1, p.reads.Load(), "a schema read younger than readyCacheTTL stands")

	clock.Set(t0.Add(readyCacheTTL))
	require.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code)
	require.EqualValues(t, 2, p.calls.Load(), "a result readyCacheTTL old is stale")
	require.EqualValues(t, 2, p.reads.Load(), "the schema is read again with the ping")
}

func TestReadyzFailureReachesEveryWaiter(t *testing.T) {
	concurrentReadyz(t, func(int32) error { return errDatabaseGone }, func(p *countingPinger, recs []*httptest.ResponseRecorder) {
		for _, rec := range recs {
			require.Equal(t, http.StatusServiceUnavailable, rec.Code)
			require.JSONEq(t, `{"status":"unready","sha":"abc1234","revision":"","schemaVersion":null,"schemaDirty":null,"schemaHead":null}`, rec.Body.String())
		}
		require.EqualValues(t, 1, p.calls.Load())
		require.EqualValues(t, 0, p.reads.Load(), "a failed ping reads no schema")
	})
}

func TestReadyzRecoveryShowsWithinTheBound(t *testing.T) {
	p := newCountingPinger(func(n int32) error {
		if n == 1 {
			return errDatabaseGone
		}
		return nil
	})
	close(p.release)
	t0 := time.Date(2026, 10, 16, 8, 0, 0, 0, time.UTC)
	clock := &testClock{t: t0}
	h := readyz(newReadinessProbe(p, clock.Now), "abc1234", "", nil)

	require.Equal(t, http.StatusServiceUnavailable, serveReadyz(context.Background(), h).Code)
	clock.Set(t0.Add(readyCacheTTL))
	require.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code, "a failure is cached for the same bound as a success, no longer")
}

func TestReadyzPingOutlivesTheFirstCaller(t *testing.T) {
	p := newCountingPinger(alwaysReady)
	clock := &testClock{t: time.Date(2026, 10, 16, 8, 0, 0, 0, time.UTC)}
	h := readyz(newReadinessProbe(p, clock.Now), "abc1234", "", nil)

	ctxA, cancelA := context.WithCancel(context.Background())
	answerA := make(chan int, 1)
	go func() { answerA <- serveReadyz(ctxA, h).Code }()
	waitFor(t, p.entered, "the first ping")
	cancelA()
	select {
	case code := <-answerA:
		require.Equal(t, http.StatusServiceUnavailable, code, "a caller whose context ends answers unready")
	case <-time.After(5 * time.Second):
		t.Fatal("a cancelled caller kept waiting on the ping")
	}

	pingCtx := p.captured()
	require.NoError(t, pingCtx.Err(), "the first caller's cancellation must not reach the shared ping")
	deadline, ok := pingCtx.Deadline()
	require.True(t, ok, "the shared ping keeps its own budget")
	require.LessOrEqual(t, time.Until(deadline), readyTimeout)

	close(p.release)
	require.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code)
	require.EqualValues(t, 1, p.calls.Load())
	require.Same(t, pingCtx, p.capturedRead(), "the schema read shares the ping's budget, not a caller's")
}

func TestReadyzAnswersByThePingAndReportsTheSchema(t *testing.T) {
	head := int64(74)
	cases := []struct {
		name     string
		ping     error
		schema   func() (int64, bool, error)
		head     *int64
		wantCode int
		wantBody string
		wantRead int32
	}{
		{"ready at the head and clean", nil, func() (int64, bool, error) { return 74, false, nil }, &head, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":74,"schemaDirty":false,"schemaHead":74}`, 1},
		{"ready though behind the head", nil, func() (int64, bool, error) { return 73, false, nil }, &head, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":73,"schemaDirty":false,"schemaHead":74}`, 1},
		{"ready though dirty", nil, func() (int64, bool, error) { return 74, true, nil }, &head, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":74,"schemaDirty":true,"schemaHead":74}`, 1},
		{"ready though the schema cannot be read", nil, func() (int64, bool, error) {
			return 0, false, errors.New("permission denied for table schema_migrations")
		}, &head, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":null,"schemaDirty":null,"schemaHead":74}`, 1},
		{"ready with no expected head", nil, func() (int64, bool, error) { return 74, false, nil }, nil, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":74,"schemaDirty":false,"schemaHead":null}`, 1},
		{"unready when the ping fails", errDatabaseGone, func() (int64, bool, error) { return 74, false, nil }, &head, http.StatusServiceUnavailable,
			`{"status":"unready","sha":"abc1234","revision":"","schemaVersion":null,"schemaDirty":null,"schemaHead":74}`, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := newCountingPinger(func(int32) error { return tc.ping })
			p.schema = tc.schema
			close(p.release)
			clock := &testClock{t: time.Date(2026, 12, 8, 8, 0, 0, 0, time.UTC)}
			rec := serveReadyz(context.Background(), readyz(newReadinessProbe(p, clock.Now), "abc1234", "", tc.head))
			require.Equal(t, tc.wantCode, rec.Code, rec.Body.String())
			require.JSONEq(t, tc.wantBody, rec.Body.String())
			require.NotContains(t, rec.Body.String(), "permission")
			require.EqualValues(t, tc.wantRead, p.reads.Load())
		})
	}
}
