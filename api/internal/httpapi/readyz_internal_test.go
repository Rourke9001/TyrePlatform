package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	// Aliased: this file shares package httpapi with httpapi.go's own
	// capability-check function named require (ratelimit_test.go).
	req "github.com/stretchr/testify/require"
)

// testClock is the probe's clock, moved only by the test, so nothing here
// sleeps to cross readyFor.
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

// countingPinger blocks every ping until release closes, so a test can hold
// one flight open while others join it. result says what call n returns,
// and schema what every schema read answers.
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

// waitFor fails the test rather than hanging it when a signal never comes.
func waitFor(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

// concurrentReadyz starts n requests against one probe, holds its ping open
// until n-1 of them have provably joined the flight, and returns every
// response once release closes. Without the join count a plain cache, with
// no single flight, would pass: each request could ping in turn.
func concurrentReadyz(t *testing.T, p *countingPinger, n int) []*httptest.ResponseRecorder {
	t.Helper()
	clock := &testClock{t: time.Date(2026, 10, 16, 8, 0, 0, 0, time.UTC)}
	probe := newReadinessProbe(p, clock.Now)
	joined := make(chan struct{}, n)
	probe.onJoin = func() { joined <- struct{}{} }
	h := readyz(probe, "abc1234", "", nil)

	recs := make([]*httptest.ResponseRecorder, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			recs[i] = serveReadyz(context.Background(), h)
		}()
	}
	waitFor(t, p.entered, "the first ping")
	for range n - 1 {
		waitFor(t, joined, "a request to join the flight")
	}
	req.EqualValues(t, 1, p.calls.Load(), "requests that found a ping in flight must wait for it, not start their own")
	close(p.release)
	wg.Wait()
	return recs
}

func TestReadyzOnePingForConcurrentRequests(t *testing.T) {
	p := newCountingPinger(alwaysReady)
	for _, rec := range concurrentReadyz(t, p, 20) {
		req.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	}
	req.EqualValues(t, 1, p.calls.Load())
	req.EqualValues(t, 1, p.reads.Load(), "the schema read rides the one flight")
}

func TestReadyzPingsAgainAfterTheBound(t *testing.T) {
	p := newCountingPinger(alwaysReady)
	close(p.release)
	t0 := time.Date(2026, 10, 16, 8, 0, 0, 0, time.UTC)
	clock := &testClock{t: t0}
	h := readyz(newReadinessProbe(p, clock.Now), "abc1234", "", nil)

	req.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code)
	req.EqualValues(t, 1, p.calls.Load())
	req.EqualValues(t, 1, p.reads.Load())

	clock.Set(t0.Add(readyFor - time.Millisecond))
	req.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code)
	req.EqualValues(t, 1, p.calls.Load(), "a result younger than readyFor stands")
	req.EqualValues(t, 1, p.reads.Load(), "a schema read younger than readyFor stands")

	clock.Set(t0.Add(readyFor))
	req.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code)
	req.EqualValues(t, 2, p.calls.Load(), "a result readyFor old is stale")
	req.EqualValues(t, 2, p.reads.Load(), "the schema is read again with the ping")
}

func TestReadyzFailureReachesEveryWaiter(t *testing.T) {
	p := newCountingPinger(func(int32) error { return errDatabaseGone })
	for _, rec := range concurrentReadyz(t, p, 20) {
		req.Equal(t, http.StatusServiceUnavailable, rec.Code)
		req.JSONEq(t, `{"status":"unready","sha":"abc1234","revision":"","schemaVersion":null,"schemaDirty":null,"schemaHead":null}`, rec.Body.String())
	}
	req.EqualValues(t, 1, p.calls.Load())
	req.EqualValues(t, 0, p.reads.Load(), "a failed ping reads no schema")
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

	req.Equal(t, http.StatusServiceUnavailable, serveReadyz(context.Background(), h).Code)
	clock.Set(t0.Add(readyFor))
	req.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code, "a failure is cached for the same bound as a success, no longer")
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
		req.Equal(t, http.StatusServiceUnavailable, code, "a caller whose context ends answers unready")
	case <-time.After(5 * time.Second):
		t.Fatal("a cancelled caller kept waiting on the ping")
	}

	pingCtx := p.captured()
	req.NoError(t, pingCtx.Err(), "the first caller's cancellation must not reach the shared ping")
	deadline, ok := pingCtx.Deadline()
	req.True(t, ok, "the shared ping keeps its own budget")
	req.LessOrEqual(t, time.Until(deadline), readyTimeout)

	close(p.release)
	req.Equal(t, http.StatusOK, serveReadyz(context.Background(), h).Code)
	req.EqualValues(t, 1, p.calls.Load())
	req.Same(t, pingCtx, p.capturedRead(), "the schema read shares the ping's budget, not a caller's")
}

// TYRE-434, spec 5.6: the deploy's gate holds schemaVersion to schemaHead.
// status follows the ping alone, so an old revision on a newer schema stays
// ready, and a failed read is a null, never error text.
func TestReadyzReportsTheSchema(t *testing.T) {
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
		{"at head and clean", nil, func() (int64, bool, error) { return 74, false, nil }, &head, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":74,"schemaDirty":false,"schemaHead":74}`, 1},
		{"behind", nil, func() (int64, bool, error) { return 73, false, nil }, &head, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":73,"schemaDirty":false,"schemaHead":74}`, 1},
		{"dirty", nil, func() (int64, bool, error) { return 74, true, nil }, &head, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":74,"schemaDirty":true,"schemaHead":74}`, 1},
		{"the read fails", nil, func() (int64, bool, error) {
			return 0, false, errors.New("permission denied for table schema_migrations")
		}, &head, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":null,"schemaDirty":null,"schemaHead":74}`, 1},
		{"no head", nil, func() (int64, bool, error) { return 74, false, nil }, nil, http.StatusOK,
			`{"status":"ready","sha":"abc1234","revision":"","schemaVersion":74,"schemaDirty":false,"schemaHead":null}`, 1},
		{"the ping fails", errDatabaseGone, func() (int64, bool, error) { return 74, false, nil }, &head, http.StatusServiceUnavailable,
			`{"status":"unready","sha":"abc1234","revision":"","schemaVersion":null,"schemaDirty":null,"schemaHead":74}`, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := newCountingPinger(func(int32) error { return tc.ping })
			p.schema = tc.schema
			close(p.release)
			clock := &testClock{t: time.Date(2026, 12, 8, 8, 0, 0, 0, time.UTC)}
			rec := serveReadyz(context.Background(), readyz(newReadinessProbe(p, clock.Now), "abc1234", "", tc.head))
			req.Equal(t, tc.wantCode, rec.Code, rec.Body.String())
			req.JSONEq(t, tc.wantBody, rec.Body.String())
			req.NotContains(t, rec.Body.String(), "permission")
			req.EqualValues(t, tc.wantRead, p.reads.Load())
		})
	}
}
