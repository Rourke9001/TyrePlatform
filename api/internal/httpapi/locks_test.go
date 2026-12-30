package httpapi_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
	"tyreplatform/api/internal/testdb"
)

const exceptionPassLockClass = 243

func holdExceptionPass(t *testing.T, ctx context.Context, tx pgx.Tx, tenant uuid.UUID) {
	t.Helper()
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1, hashtext($2::text))`, exceptionPassLockClass, tenant.String())
	require.NoError(t, err)
}

type connOrTx interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func blocksAnother(ctx context.Context, watcher connOrTx, holder pgx.Tx) (bool, error) {
	var blocks bool
	err := watcher.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM pg_locks l WHERE NOT l.granted AND $1::int = ANY (pg_blocking_pids(l.pid)))`,
		holder.Conn().PgConn().PID()).Scan(&blocks)
	return blocks, err
}

func awaitWaiterOn(t *testing.T, ctx context.Context, watcher connOrTx, holder pgx.Tx) {
	t.Helper()
	require.Eventually(t, func() bool {
		blocks, err := blocksAnother(ctx, watcher, holder)
		return err == nil && blocks
	}, 10*time.Second, 20*time.Millisecond, "nothing waited for the held lock")
}

func awaitQueueBehind(t *testing.T, ctx context.Context, watcher connOrTx, holder pgx.Tx, length int) {
	t.Helper()
	require.Eventually(t, func() bool {
		var waiting int
		err := watcher.QueryRow(ctx,
			`WITH RECURSIVE queue (pid) AS (
			   SELECT $1::int
			    UNION
			   SELECT l.pid FROM queue q JOIN pg_locks l ON NOT l.granted AND q.pid = ANY (pg_blocking_pids(l.pid)))
			 SELECT count(*) - 1 FROM queue`,
			holder.Conn().PgConn().PID()).Scan(&waiting)
		return err == nil && waiting == length
	}, 10*time.Second, 20*time.Millisecond, "%d did not wait in line for the held lock", length)
}

type writerRace struct {
	first           func(tx pgx.Tx) error
	firstOnceQueued func(tx pgx.Tx) error
	second          func() error
}

func runWhileWriterHolds(t *testing.T, ctx context.Context, s *store.Store, admin *pgx.Conn, key store.ActorKey, race writerRace) error {
	t.Helper()
	holding, release := make(chan pgx.Tx, 1), make(chan struct{})
	firstDone, secondDone := make(chan error, 1), make(chan error, 1)
	released := false
	free := func() {
		if !released {
			released = true
			close(release)
		}
	}
	t.Cleanup(free)

	go func() {
		firstDone <- s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
			if err := race.first(tx); err != nil {
				return err
			}
			holding <- tx
			<-release
			if race.firstOnceQueued != nil {
				return race.firstOnceQueued(tx)
			}
			return nil
		})
	}()
	var holder pgx.Tx
	select {
	case holder = <-holding:
	case err := <-firstDone:
		t.Fatalf("the first writer did not write: %v", err)
	}

	go func() { secondDone <- race.second() }()
	timeout := time.After(10 * time.Second)
	for queued := false; !queued; {
		select {
		case err := <-secondDone:
			t.Fatalf("the second writer finished while the first was uncommitted: %v", err)
		case <-timeout:
			t.Fatal("the second writer neither finished nor waited for the held lock")
		case <-time.After(20 * time.Millisecond):
			var err error
			queued, err = blocksAnother(ctx, admin, holder)
			require.NoError(t, err)
		}
	}
	free()
	require.NoError(t, <-firstDone)
	return <-secondDone
}

type afterLocking func()

type isLocking struct{}

func (afterLocking) TraceQueryStart(ctx context.Context, _ *pgx.Conn, query pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, isLocking{}, strings.Contains(query.SQL, "FOR UPDATE"))
}

func (then afterLocking) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
	if ctx.Value(isLocking{}) == true {
		then()
	}
}

func storeThatStopsAfterLocking(t *testing.T, ctx context.Context, then func()) *store.Store {
	t.Helper()
	s, err := store.New(ctx, testdb.App(t), func(cfg *pgxpool.Config) { cfg.ConnConfig.Tracer = afterLocking(then) })
	require.NoError(t, err)
	t.Cleanup(s.Close)
	return s
}
