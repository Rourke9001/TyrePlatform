package store

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tyreplatform/api/internal/auth"
)

// Every replica shares the server's connections, including the extra ones during
// a rolling deploy.
const defaultMaxConns = 7

type Store struct {
	pool     *pgxpool.Pool
	sessions *recordedSessionCache
}

type Option func(*pgxpool.Config)

func WithMaxConns(n int32) Option {
	return func(cfg *pgxpool.Config) { cfg.MaxConns = n }
}

func New(ctx context.Context, dsn string, opts ...Option) (*Store, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parsing database url: %w", err)
	}
	if cfg.ConnConfig.RuntimeParams == nil {
		cfg.ConnConfig.RuntimeParams = map[string]string{}
	}
	cfg.ConnConfig.RuntimeParams["timezone"] = "UTC"
	cfg.MaxConns = defaultMaxConns
	for _, opt := range opts {
		opt(cfg)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("creating connection pool: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("pinging database: %w", err)
	}
	return &Store{pool: pool, sessions: newRecordedSessionCache(maxRememberedSessions)}, nil
}

func (s *Store) Close() {
	s.pool.Close()
}

func (s *Store) Ping(ctx context.Context) error {
	if err := s.pool.Ping(ctx); err != nil {
		return fmt.Errorf("pinging database: %w", err)
	}
	return nil
}

func (s *Store) SchemaVersion(ctx context.Context) (int64, bool, error) {
	var version int64
	var dirty bool
	if err := s.pool.QueryRow(ctx, "SELECT version, dirty FROM public.schema_migrations").Scan(&version, &dirty); err != nil {
		return 0, false, fmt.Errorf("reading the schema version: %w", err)
	}
	return version, dirty, nil
}

func (s *Store) MaxConns() int32 {
	return s.pool.Config().MaxConns
}

func (s *Store) ActiveTenantIDs(ctx context.Context) ([]uuid.UUID, error) {
	rows, err := s.pool.Query(ctx, `SELECT id FROM app.active_tenant_ids() AS id`)
	if err != nil {
		return nil, fmt.Errorf("listing active tenants: %w", err)
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return nil, fmt.Errorf("listing active tenants: %w", err)
	}
	return ids, nil
}

// Binds a tenant but no actor, so nothing checks what a person may do. Requests
// use InActorTx.
func (s *Store) InTenantTx(ctx context.Context, tenantID uuid.UUID, fn func(pgx.Tx) error) error {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return fmt.Errorf("beginning tenant transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantID.String()); err != nil {
		return fmt.Errorf("binding tenant context: %w", err)
	}
	if err := fn(tx); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("committing tenant transaction: %w", err)
	}
	return nil
}

var ErrNoSuchActor = errors.New("actor not found or inactive")

var ErrTenantInactive = errors.New("tenant is not active")

type ActorSetupError struct{ Err error }

func (e *ActorSetupError) Error() string { return e.Err.Error() }
func (e *ActorSetupError) Unwrap() error { return e.Err }

type ActorKey struct {
	TenantID      uuid.UUID
	UserID        uuid.UUID
	EntraObjectID uuid.UUID
	SessionID     string
	Source        netip.Addr
}

var errActorKeyShape = errors.New("actor key must set exactly one of UserID and EntraObjectID")

// A COMMIT that this cancels may still have landed, although the caller is told
// it failed.
const commitBound = 2 * time.Second

func (s *Store) InActorTx(ctx context.Context, key ActorKey, fn func(pgx.Tx, auth.Actor) error) error {
	// At a stricter level a concurrent update raises 40001, which no refusal
	// maps, so the losing request would answer 500.
	return s.inActorTx(ctx, key, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, fn)
}

// Every query in fn reads the database as it stood at one instant, and fn
// cannot write.
func (s *Store) InActorSnapshot(ctx context.Context, key ActorKey, fn func(pgx.Tx, auth.Actor) error) error {
	if s.startsSession(key) {
		// The start is a write, and two requests that record it at once would
		// fail with 40001 in a snapshot.
		if err := s.InActorTx(ctx, key, func(pgx.Tx, auth.Actor) error { return nil }); err != nil {
			return err
		}
	}
	return s.inActorTx(ctx, key, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, fn)
}

func (s *Store) startsSession(key ActorKey) bool {
	return key.SessionID != "" && !s.sessions.has(sessionKey(key))
}

func (s *Store) inActorTx(ctx context.Context, key ActorKey, opts pgx.TxOptions, fn func(pgx.Tx, auth.Actor) error) error {
	if (key.UserID == uuid.Nil) == (key.EntraObjectID == uuid.Nil) {
		return errActorKeyShape
	}
	tx, err := s.pool.BeginTx(ctx, opts)
	if err != nil {
		return &ActorSetupError{Err: fmt.Errorf("beginning actor transaction: %w", err)}
	}
	defer tx.Rollback(ctx)

	actor, err := bindActor(ctx, tx, key)
	switch {
	case errors.Is(err, ErrNoSuchActor), errors.Is(err, ErrTenantInactive):
		return err
	case err != nil:
		return &ActorSetupError{Err: err}
	}
	recordSession := opts.AccessMode != pgx.ReadOnly && s.startsSession(key)
	if recordSession {
		if _, err := tx.Exec(ctx, `SELECT app.record_session_start()`); err != nil {
			return &ActorSetupError{Err: fmt.Errorf("recording session start: %w", err)}
		}
	}

	if err := fn(tx, actor); err != nil {
		return err
	}
	commitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitBound)
	defer cancel()
	if err := tx.Commit(commitCtx); err != nil {
		return fmt.Errorf("committing actor transaction: %w", err)
	}
	if recordSession {
		s.sessions.add(sessionKey(key))
	}
	return nil
}

func sessionKey(key ActorKey) string {
	return key.TenantID.String() + "/" + key.SessionID
}

func bindActor(ctx context.Context, tx pgx.Tx, key ActorKey) (auth.Actor, error) {
	source := ""
	if key.Source.IsValid() {
		source = key.Source.String()
	}
	if _, err := tx.Exec(ctx,
		`SELECT set_config('app.tenant_id', $1::text, true),
		        CASE WHEN $2::text <> '' THEN set_config('app.session_id', $2::text, true) END,
		        CASE WHEN $3::text <> '' THEN set_config('app.source_ip', $3::text, true) END`,
		key.TenantID.String(), key.SessionID, source); err != nil {
		return auth.Actor{}, fmt.Errorf("binding tenant context: %w", err)
	}

	lookup, arg := `SELECT id, display_name, role::text, active FROM app.app_user WHERE id = $1`, key.UserID
	if key.EntraObjectID != uuid.Nil {
		lookup, arg = `SELECT id, display_name, role::text, active FROM app.app_user WHERE subject = $1`, key.EntraObjectID
	}
	actor := auth.Actor{TenantID: key.TenantID}
	var roleName string
	var active bool
	err := tx.QueryRow(ctx, lookup, arg).Scan(&actor.UserID, &actor.DisplayName, &roleName, &active)
	if errors.Is(err, pgx.ErrNoRows) {
		return auth.Actor{}, ErrNoSuchActor
	}
	if err != nil {
		return auth.Actor{}, fmt.Errorf("resolving actor: %w", err)
	}
	if !active {
		return auth.Actor{}, ErrNoSuchActor
	}
	actor.Role = auth.Role(roleName)

	if _, err := tx.Exec(ctx, `SELECT set_config('app.actor_id', $1, true)`, actor.UserID.String()); err != nil {
		return auth.Actor{}, fmt.Errorf("binding actor context: %w", err)
	}

	var state string
	if err := tx.QueryRow(ctx,
		`SELECT state::text FROM app.tenant WHERE id = app.current_tenant_id()`).Scan(&state); err != nil {
		return auth.Actor{}, fmt.Errorf("reading tenant state: %w", err)
	}
	if state != "ACTIVE" {
		return auth.Actor{}, ErrTenantInactive
	}

	depots, err := actorDepots(ctx, tx)
	if err != nil {
		return auth.Actor{}, err
	}
	actor.DepotIDs = depots

	return actor, nil
}

func actorDepots(ctx context.Context, tx pgx.Tx) ([]uuid.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT depot_id FROM app.v_actor_depot ORDER BY depot_id`)
	if err != nil {
		return nil, fmt.Errorf("reading actor depots: %w", err)
	}
	defer rows.Close()

	var ids []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("reading actor depots: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading actor depots: %w", err)
	}
	return ids, nil
}
