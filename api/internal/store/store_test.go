package store_test

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
	"tyreplatform/api/internal/testdb"
)

func testURLs(t *testing.T) (appURL, adminURL string) {
	t.Helper()
	return testdb.App(t), testdb.Admin(t)
}

func withParam(dsn, param string) string {
	if strings.Contains(dsn, "?") {
		return dsn + "&" + param
	}
	return dsn + "?" + param
}

type tenantFixture struct {
	id          uuid.UUID
	fleetNumber string
}

func plantTenantWithVehicle(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) tenantFixture {
	t.Helper()

	suffix := uuid.NewString()[:8]
	fleet := fmt.Sprintf("%s-%s", label, suffix)

	var tenantID uuid.UUID
	err := admin.QueryRow(ctx,
		`INSERT INTO app.tenant (name, subdomain, state) VALUES ($1, $2, 'ACTIVE') RETURNING id`,
		"store-test-"+label, "store-test-"+suffix,
	).Scan(&tenantID)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, err := admin.Exec(context.Background(), `DELETE FROM app.tenant WHERE id = $1`, tenantID)
		require.NoError(t, err)
	})

	var configID uuid.UUID
	err = admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, 'STORETEST', 'store test rig', 2) RETURNING id`,
		tenantID,
	).Scan(&configID)
	require.NoError(t, err)

	_, err = admin.Exec(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind) VALUES ($1, $2, $3, 'HORSE'::app.unit_kind)`,
		tenantID, fleet, configID,
	)
	require.NoError(t, err)

	return tenantFixture{id: tenantID, fleetNumber: fleet}
}

func openFixtures(t *testing.T, ctx context.Context) (*store.Store, *pgx.Conn, tenantFixture, tenantFixture) {
	t.Helper()
	appURL, adminURL := testURLs(t)

	admin, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = admin.Close(context.Background()) })

	a := plantTenantWithVehicle(t, ctx, admin, "a")
	b := plantTenantWithVehicle(t, ctx, admin, "b")

	s, err := store.New(ctx, appURL)
	require.NoError(t, err)
	t.Cleanup(s.Close)

	return s, admin, a, b
}

func listFleetNumbers(ctx context.Context, tx pgx.Tx) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT fleet_number FROM app.vehicle ORDER BY fleet_number`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var fleets []string
	for rows.Next() {
		var f string
		if err := rows.Scan(&f); err != nil {
			return nil, err
		}
		fleets = append(fleets, f)
	}
	return fleets, rows.Err()
}

func TestInTenantTxSeesOnlyOwnTenant(t *testing.T) {
	ctx := context.Background()
	s, _, a, b := openFixtures(t, ctx)

	var fleets []string
	err := s.InTenantTx(ctx, a.id, func(tx pgx.Tx) error {
		var err error
		fleets, err = listFleetNumbers(ctx, tx)
		return err
	})
	require.NoError(t, err)
	require.Equal(t, []string{a.fleetNumber}, fleets,
		"tenant A must see exactly its own vehicle and never tenant B's (%s)", b.fleetNumber)
}

func TestInTenantTxCannotWriteIntoOtherTenant(t *testing.T) {
	ctx := context.Background()
	s, admin, a, b := openFixtures(t, ctx)

	err := s.InTenantTx(ctx, a.id, func(tx pgx.Tx) error {
		var configID uuid.UUID
		if err := tx.QueryRow(ctx,
			`SELECT id FROM app.axle_configuration WHERE tenant_id = $1`, a.id,
		).Scan(&configID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind) VALUES ($1, 'smuggled', $2, 'HORSE'::app.unit_kind)`,
			b.id, configID,
		)
		return err
	})
	require.Error(t, err, "WITH CHECK must reject a row written into another tenant")

	var count int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = 'smuggled'`, b.id,
	).Scan(&count))
	require.Zero(t, count, "the rejected row must not exist")
}

func TestQueryWithoutTenantContextSeesNoRows(t *testing.T) {
	ctx := context.Background()
	s, _, a, _ := openFixtures(t, ctx)

	var count int
	err := s.Pool().QueryRow(ctx, `SELECT count(*) FROM app.vehicle`).Scan(&count)
	require.NoError(t, err)
	require.Zero(t, count, "no tenant context must mean no rows, not all rows (tenant %s planted one)", a.id)
}

func TestTenantContextDoesNotLeakAcrossTransactions(t *testing.T) {
	ctx := context.Background()
	_, adminURL := testURLs(t)

	admin, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = admin.Close(context.Background()) })
	a := plantTenantWithVehicle(t, ctx, admin, "leak")

	s := singleConnStore(t, ctx)

	require.NoError(t, s.InTenantTx(ctx, a.id, func(tx pgx.Tx) error { return nil }))

	var count int
	err = s.Pool().QueryRow(ctx, `SELECT count(*) FROM app.vehicle`).Scan(&count)
	require.NoError(t, err)
	require.Zero(t, count, "tenant context must not survive the transaction on a pooled connection")
}

func plantUser(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, role auth.Role, active bool) uuid.UUID {
	t.Helper()
	suffix := uuid.NewString()[:8]

	var userID uuid.UUID
	err := admin.QueryRow(ctx,
		`INSERT INTO app.app_user (tenant_id, email, display_name, role, active)
		 VALUES ($1, $2, $3, $4::app.user_role, $5) RETURNING id`,
		tenantID, "store-test-"+suffix+"@example.invalid", "Store Test "+suffix, string(role), active,
	).Scan(&userID)
	require.NoError(t, err)
	return userID
}

func plantDepotFor(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, userID uuid.UUID) uuid.UUID {
	t.Helper()

	var depotID uuid.UUID
	err := admin.QueryRow(ctx,
		`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, $2, 'DEPOT') RETURNING id`,
		tenantID, "store-test-depot-"+uuid.NewString()[:8],
	).Scan(&depotID)
	require.NoError(t, err)

	_, err = admin.Exec(ctx,
		`INSERT INTO app.user_depot (tenant_id, user_id, depot_id) VALUES ($1, $2, $3)`,
		tenantID, userID, depotID,
	)
	require.NoError(t, err)
	return depotID
}

func singleConnStore(t *testing.T, ctx context.Context) *store.Store {
	t.Helper()
	appURL, _ := testURLs(t)
	s, err := store.New(ctx, appURL, store.WithMaxConns(1))
	require.NoError(t, err)
	t.Cleanup(s.Close)
	return s
}

func linkSubject(t *testing.T, ctx context.Context, admin *pgx.Conn, userID uuid.UUID) uuid.UUID {
	t.Helper()
	subject := uuid.New()
	_, err := admin.Exec(ctx, `UPDATE app.app_user SET subject = $2 WHERE id = $1`, userID, subject)
	require.NoError(t, err)
	return subject
}

func TestInActorTxResolvesASubjectToItsUser(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	subject := linkSubject(t, ctx, admin, userID)

	var got auth.Actor
	var boundActor string
	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: a.id, EntraObjectID: subject},
		func(tx pgx.Tx, actor auth.Actor) error {
			got = actor
			return tx.QueryRow(ctx, `SELECT current_setting('app.actor_id', true)`).Scan(&boundActor)
		}))
	require.Equal(t, userID, got.UserID)
	require.Equal(t, userID.String(), boundActor, "app.actor_id is the id the lookup found, not key.UserID")
	require.Equal(t, a.id, got.TenantID)
	require.Equal(t, auth.RoleDriver, got.Role)
}

func TestInActorTxRefusesASubjectClaimedForAnotherTenant(t *testing.T) {
	ctx := context.Background()
	s, admin, a, b := openFixtures(t, ctx)
	userInB := plantUser(t, ctx, admin, b.id, auth.RoleDriver, true)
	subject := linkSubject(t, ctx, admin, userInB)

	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: b.id, EntraObjectID: subject},
		func(pgx.Tx, auth.Actor) error { return nil }))
	err := s.InActorTx(ctx, store.ActorKey{TenantID: a.id, EntraObjectID: subject},
		func(pgx.Tx, auth.Actor) error {
			t.Fatal("fn must not run for a subject claimed for another tenant")
			return nil
		})
	require.ErrorIs(t, err, store.ErrNoSuchActor)
}

func TestInActorTxRefusesAKeyWithBothOrNeitherIdentity(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)

	for name, key := range map[string]store.ActorKey{
		"both":    {TenantID: a.id, UserID: userID, EntraObjectID: uuid.New()},
		"neither": {TenantID: a.id},
	} {
		t.Run(name, func(t *testing.T) {
			err := s.InActorTx(ctx, key, func(pgx.Tx, auth.Actor) error {
				t.Fatal("fn must not run for a malformed key")
				return nil
			})
			require.Error(t, err)
			require.NotErrorIs(t, err, store.ErrNoSuchActor,
				"a malformed key is a programming mistake, not a refusal the client may read")
		})
	}
}

func TestInActorTxSessionIDDoesNotLeakIntoTheNextTransaction(t *testing.T) {
	ctx := context.Background()
	_, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	subject := linkSubject(t, ctx, admin, userID)

	s := singleConnStore(t, ctx)

	var bound *string
	readSession := func(tx pgx.Tx, _ auth.Actor) error {
		return tx.QueryRow(ctx, `SELECT nullif(current_setting('app.session_id', true), '')`).Scan(&bound)
	}
	session := "sid:" + uuid.NewString()
	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: a.id, EntraObjectID: subject, SessionID: session}, readSession))
	require.NotNil(t, bound)
	require.Equal(t, session, *bound)

	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: userID}, readSession))
	require.Nil(t, bound)
}

func boundSource(t *testing.T, ctx context.Context, s *store.Store, key store.ActorKey) *string {
	t.Helper()
	var bound *string
	require.NoError(t, s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
		return tx.QueryRow(ctx, `SELECT nullif(current_setting('app.source_ip', true), '')`).Scan(&bound)
	}))
	return bound
}

func TestInActorTxBindsTheSourceAddressOnlyWhenValid(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	ipv4, ipv6 := "203.0.113.9", "2001:db8::1"

	for _, tt := range []struct {
		name   string
		source netip.Addr
		want   *string
	}{
		{"an IPv4 address", netip.MustParseAddr(ipv4), &ipv4},
		{"an IPv6 address", netip.MustParseAddr(ipv6), &ipv6},
		{"no address", netip.Addr{}, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			require.Equal(t, tt.want, boundSource(t, ctx, s, store.ActorKey{TenantID: a.id, UserID: userID, Source: tt.source}))
		})
	}
}

func TestInActorTxSourceAddressDoesNotLeakIntoTheNextTransaction(t *testing.T) {
	ctx := context.Background()
	_, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	s := singleConnStore(t, ctx)

	key := store.ActorKey{TenantID: a.id, UserID: userID, Source: netip.MustParseAddr("203.0.113.9")}
	require.NotNil(t, boundSource(t, ctx, s, key))
	key.Source = netip.Addr{}
	require.Nil(t, boundSource(t, ctx, s, key), "the last request's address survived on the pooled connection")
}

func TestInActorTxResolvesRoleAndDepotsFromTheDatabase(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDepotManager, true)
	depotA := plantDepotFor(t, ctx, admin, a.id, userID)
	depotB := plantDepotFor(t, ctx, admin, a.id, userID)
	want := []uuid.UUID{depotA, depotB}
	sort.Slice(want, func(i, j int) bool { return want[i].String() < want[j].String() })

	var got auth.Actor
	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: userID}, func(_ pgx.Tx, actor auth.Actor) error {
		got = actor
		return nil
	}))

	require.Equal(t, userID, got.UserID)
	require.Equal(t, a.id, got.TenantID)
	require.Equal(t, auth.RoleDepotManager, got.Role)
	require.Equal(t, want, got.DepotIDs)
	require.True(t, got.Can(auth.ManageAssets))
}

func TestInActorTxRefusesDeactivatedUser(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleController, false)

	err := s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: userID}, func(_ pgx.Tx, _ auth.Actor) error {
		t.Fatal("fn must not run for a deactivated user")
		return nil
	})
	require.ErrorIs(t, err, store.ErrNoSuchActor)
}

func TestInActorTxRefusesUserFromAnotherTenant(t *testing.T) {
	ctx := context.Background()
	s, admin, a, b := openFixtures(t, ctx)
	userInB := plantUser(t, ctx, admin, b.id, auth.RoleOrgAdmin, true)

	err := s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: userInB}, func(_ pgx.Tx, _ auth.Actor) error {
		t.Fatal("fn must not run for a user outside the bound tenant")
		return nil
	})
	require.ErrorIs(t, err, store.ErrNoSuchActor)
}

func TestInActorTxRefusesUnknownUser(t *testing.T) {
	ctx := context.Background()
	s, _, a, _ := openFixtures(t, ctx)

	err := s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: uuid.New()}, func(_ pgx.Tx, _ auth.Actor) error {
		t.Fatal("fn must not run for a user that does not exist")
		return nil
	})
	require.ErrorIs(t, err, store.ErrNoSuchActor)
	require.True(t, errors.Is(err, store.ErrNoSuchActor))
}

func TestActorContextDoesNotLeakAcrossTransactions(t *testing.T) {
	ctx := context.Background()
	_, adminURL := testURLs(t)

	admin, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = admin.Close(context.Background()) })
	a := plantTenantWithVehicle(t, ctx, admin, "actor-leak")
	userID := plantUser(t, ctx, admin, a.id, auth.RoleTechnician, true)
	plantDepotFor(t, ctx, admin, a.id, userID)

	s := singleConnStore(t, ctx)

	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: userID}, func(_ pgx.Tx, actor auth.Actor) error {
		require.Len(t, actor.DepotIDs, 1, "the actor must see their own depot inside the transaction")
		return nil
	}))

	// Query the view, not app.user_depot: that table's row policy checks only
	// the tenant, so it could not show a leaked actor.
	var count int
	require.NoError(t, s.InTenantTx(ctx, a.id, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM app.v_actor_depot`).Scan(&count)
	}))
	require.Zero(t, count, "actor context must not survive the transaction on a pooled connection")
}

func TestPoolPinsUTCOverTheDSNsTimeZone(t *testing.T) {
	ctx := context.Background()
	s, err := store.New(ctx, withParam(testdb.App(t), "timezone=Africa/Johannesburg"))
	require.NoError(t, err)
	t.Cleanup(s.Close)

	var tz string
	require.NoError(t, s.Pool().QueryRow(ctx, `SHOW TimeZone`).Scan(&tz))
	require.Equal(t, "UTC", tz)
}

func TestThePoolSizeIsNeverTheDSNs(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		name string
		opts []store.Option
		want int32
	}{
		{"the default", nil, 7},
		{"an option", []store.Option{store.WithMaxConns(2)}, 2},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s, err := store.New(ctx, withParam(testdb.App(t), "pool_max_conns=3"), tt.opts...)
			require.NoError(t, err)
			t.Cleanup(s.Close)
			require.Equal(t, tt.want, s.MaxConns())
		})
	}
}

func TestTransactionsRunReadCommittedWhateverTheSessionDefault(t *testing.T) {
	ctx := context.Background()
	appURL, adminURL := testURLs(t)
	admin, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = admin.Close(context.Background()) })
	a := plantTenantWithVehicle(t, ctx, admin, "isolation")
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	s, err := store.New(ctx, withParam(appURL, "default_transaction_isolation=repeatable%20read"))
	require.NoError(t, err)
	t.Cleanup(s.Close)

	var def string
	require.NoError(t, s.Pool().QueryRow(ctx, `SHOW default_transaction_isolation`).Scan(&def))
	require.Equal(t, "repeatable read", def, "control: the DSN's default took effect")

	for name, run := range map[string]func(func(pgx.Tx) error) error{
		"InTenantTx": func(fn func(pgx.Tx) error) error { return s.InTenantTx(ctx, a.id, fn) },
		"InActorTx": func(fn func(pgx.Tx) error) error {
			return s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: userID},
				func(tx pgx.Tx, _ auth.Actor) error { return fn(tx) })
		},
	} {
		t.Run(name, func(t *testing.T) {
			var level string
			require.NoError(t, run(func(tx pgx.Tx) error {
				return tx.QueryRow(ctx, `SHOW transaction_isolation`).Scan(&level)
			}))
			require.Equal(t, "read committed", level)
		})
	}
}

func setTenantState(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, state string) {
	t.Helper()
	_, err := admin.Exec(ctx, `UPDATE app.tenant SET state = $2::app.tenant_state WHERE id = $1`, tenantID, state)
	require.NoError(t, err)
}

func TestInActorTxRefusesATenantThatIsNotActive(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	key := store.ActorKey{TenantID: a.id, UserID: userID}

	require.NoError(t, s.InActorTx(ctx, key, func(pgx.Tx, auth.Actor) error { return nil }),
		"control: an ACTIVE tenant resolves")
	for _, state := range []string{"SUSPENDED", "CLOSED", "PROVISIONING"} {
		t.Run(state, func(t *testing.T) {
			setTenantState(t, ctx, admin, a.id, state)
			err := s.InActorTx(ctx, key, func(pgx.Tx, auth.Actor) error {
				t.Fatal("fn must not run for a tenant that is not ACTIVE")
				return nil
			})
			require.ErrorIs(t, err, store.ErrTenantInactive)
		})
	}
}

func TestInActorTxHidesTheTenantStateFromAnUnknownUser(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	setTenantState(t, ctx, admin, a.id, "SUSPENDED")

	err := s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: uuid.New()},
		func(pgx.Tx, auth.Actor) error { return nil })
	require.ErrorIs(t, err, store.ErrNoSuchActor)
	require.NotErrorIs(t, err, store.ErrTenantInactive)
}

func countSessionStarts(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, session string) int {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.audit_log
		  WHERE tenant_id = $1 AND session_id = $2 AND action = 'SESSION_START'`,
		tenantID, session).Scan(&n))
	return n
}

func noop(pgx.Tx, auth.Actor) error { return nil }

func TestASessionStartIsWrittenOncePerSession(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	key := store.ActorKey{TenantID: a.id, EntraObjectID: linkSubject(t, ctx, admin, userID), SessionID: "sid:" + uuid.NewString()}

	require.NoError(t, s.InActorTx(ctx, key, noop))
	require.Equal(t, 1, countSessionStarts(t, ctx, admin, a.id, key.SessionID), "the first request records the start")

	_, err := admin.Exec(ctx, `DELETE FROM app.audit_log WHERE tenant_id = $1 AND session_id = $2`, a.id, key.SessionID)
	require.NoError(t, err)
	require.NoError(t, s.InActorTx(ctx, key, noop))
	require.Zero(t, countSessionStarts(t, ctx, admin, a.id, key.SessionID), "a session this process recorded is written again")
}

func TestASecondReplicaDoesNotDuplicateASessionStart(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	appURL, _ := testURLs(t)
	replica, err := store.New(ctx, appURL)
	require.NoError(t, err)
	t.Cleanup(replica.Close)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	key := store.ActorKey{TenantID: a.id, EntraObjectID: linkSubject(t, ctx, admin, userID), SessionID: "sid:" + uuid.NewString()}

	require.NoError(t, s.InActorTx(ctx, key, noop))
	require.NoError(t, replica.InActorTx(ctx, key, noop))
	require.Equal(t, 1, countSessionStarts(t, ctx, admin, a.id, key.SessionID), "the index absorbed the repeat")

	_, err = admin.Exec(ctx, `DELETE FROM app.audit_log WHERE tenant_id = $1 AND session_id = $2`, a.id, key.SessionID)
	require.NoError(t, err)
	third, err := store.New(ctx, appURL)
	require.NoError(t, err)
	t.Cleanup(third.Close)
	require.NoError(t, third.InActorTx(ctx, key, noop))
	require.Equal(t, 1, countSessionStarts(t, ctx, admin, a.id, key.SessionID), "a replica that has not seen the session records it")
}

func TestARolledBackRequestNeitherRecordsNorRemembersItsSession(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	key := store.ActorKey{TenantID: a.id, EntraObjectID: linkSubject(t, ctx, admin, userID), SessionID: "sid:" + uuid.NewString()}

	err := s.InActorTx(ctx, key, func(pgx.Tx, auth.Actor) error { return errors.New("handler refused") })
	require.Error(t, err)
	require.Zero(t, countSessionStarts(t, ctx, admin, a.id, key.SessionID), "a request that rolled back recorded a start")

	require.NoError(t, s.InActorTx(ctx, key, noop))
	require.Equal(t, 1, countSessionStarts(t, ctx, admin, a.id, key.SessionID), "the next request records it")
}

func TestInActorSnapshotReadsOneInstantAndCannotWrite(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleController, true)
	key := store.ActorKey{TenantID: a.id, UserID: userID}
	rename := `UPDATE app.vehicle SET fleet_number = $2 WHERE tenant_id = $1`

	err := s.InActorSnapshot(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
		before, err := listFleetNumbers(ctx, tx)
		require.NoError(t, err)
		require.Equal(t, []string{a.fleetNumber}, before)
		_, err = admin.Exec(ctx, rename, a.id, "renamed-"+a.fleetNumber)
		require.NoError(t, err)
		after, err := listFleetNumbers(ctx, tx)
		require.NoError(t, err)
		require.Equal(t, before, after, "a write committed during the snapshot showed in it")
		_, err = tx.Exec(ctx, rename, a.id, "written-in-the-snapshot")
		return err
	})
	var pgErr *pgconn.PgError
	require.ErrorAs(t, err, &pgErr)
	require.Equal(t, "25006", pgErr.Code)
}

func TestInActorSnapshotRecordsASessionStartOnce(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	key := store.ActorKey{TenantID: a.id, EntraObjectID: linkSubject(t, ctx, admin, userID), SessionID: "sid:" + uuid.NewString()}

	require.NoError(t, s.InActorSnapshot(ctx, key, noop))
	require.NoError(t, s.InActorSnapshot(ctx, key, noop))
	require.Equal(t, 1, countSessionStarts(t, ctx, admin, a.id, key.SessionID))
}

func TestInActorSnapshotSurvivesAnotherRequestRecordingTheSameSession(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	key := store.ActorKey{TenantID: a.id, EntraObjectID: linkSubject(t, ctx, admin, userID), SessionID: "sid:" + uuid.NewString()}

	snapshot := make(chan error, 1)
	require.NoError(t, s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
		var pid int
		require.NoError(t, tx.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&pid))
		go func() { snapshot <- s.InActorSnapshot(ctx, key, noop) }()
		require.Eventually(t, func() bool {
			var waiting bool
			err := admin.QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid)))`, pid).Scan(&waiting)
			return err == nil && waiting
		}, 10*time.Second, 20*time.Millisecond, "the snapshot never waited for the first request's session start")
		return nil
	}))
	require.NoError(t, <-snapshot)
	require.Equal(t, 1, countSessionStarts(t, ctx, admin, a.id, key.SessionID))
}

func TestADevKeyRecordsNoSessionStart(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)

	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: userID}, noop))
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.audit_log WHERE tenant_id = $1 AND action = 'SESSION_START'`, a.id).Scan(&n))
	require.Zero(t, n, "a key with no session id recorded a session start")
}

func TestInActorTxMarksAFaultInItsOwnSteps(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	userID := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	subject := linkSubject(t, ctx, admin, userID)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()

	cases := []struct {
		name string
		ctx  context.Context
		key  store.ActorKey
	}{
		{"beginning the transaction", cancelled, store.ActorKey{TenantID: a.id, UserID: userID}},
		{"binding the context", ctx, store.ActorKey{TenantID: a.id, EntraObjectID: subject, SessionID: "sid:nul\x00byte"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ran := false
			err := s.InActorTx(tc.ctx, tc.key, func(pgx.Tx, auth.Actor) error {
				ran = true
				return nil
			})
			require.False(t, ran, "fn ran after a setup fault")
			var setup *store.ActorSetupError
			require.ErrorAs(t, err, &setup)
		})
	}
}

func TestInActorTxLeavesRefusalsAndHandlerErrorsUnmarked(t *testing.T) {
	ctx := context.Background()
	s, admin, a, _ := openFixtures(t, ctx)
	active := plantUser(t, ctx, admin, a.id, auth.RoleDriver, true)
	inactive := plantUser(t, ctx, admin, a.id, auth.RoleDriver, false)
	var setup *store.ActorSetupError

	err := s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: inactive}, noop)
	require.ErrorIs(t, err, store.ErrNoSuchActor)
	require.False(t, errors.As(err, &setup), "ErrNoSuchActor came back marked")

	setTenantState(t, ctx, admin, a.id, "SUSPENDED")
	err = s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: active}, noop)
	require.ErrorIs(t, err, store.ErrTenantInactive)
	require.False(t, errors.As(err, &setup), "ErrTenantInactive came back marked")
	setTenantState(t, ctx, admin, a.id, "ACTIVE")

	handlerErr := errors.New("handler refused")
	err = s.InActorTx(ctx, store.ActorKey{TenantID: a.id, UserID: active}, func(pgx.Tx, auth.Actor) error {
		return handlerErr
	})
	require.ErrorIs(t, err, handlerErr)
	require.False(t, errors.As(err, &setup), "an error from fn came back marked")
}
