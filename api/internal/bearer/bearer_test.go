package bearer_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/bearer"
	"tyreplatform/api/internal/bearer/bearertest"
	"tyreplatform/api/internal/httpapi"
)

func newResolver(t *testing.T, idp *bearertest.IdP, opts ...bearer.Option) *bearer.Resolver {
	t.Helper()
	r := bearer.New(idp.Config(), opts...)
	t.Cleanup(r.Close)
	return r
}

func request(token string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	return r
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) Reset() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Reset()
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func logAttrs(t *testing.T, err error) string {
	t.Helper()
	var la interface{ LogAttrs() []any }
	require.True(t, errors.As(err, &la), "a refusal must say what may be logged")
	return fmt.Sprint(la.LogAttrs())
}

func TestIdentifyAcceptsAValidToken(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	subject, tenant := uuid.New(), uuid.New()
	claims := idp.Claims(subject, tenant)

	id, err := r.Identify(context.Background(), request(idp.Mint(t, claims)))
	require.NoError(t, err)
	require.Equal(t, httpapi.Identity{TenantID: tenant, EntraObjectID: subject, SessionID: "sid:" + claims["sid"].(string)}, id)
}

func TestIdentifyRefusesEachBadTokenWith401(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	ctx := context.Background()
	now := time.Now()
	valid := func() jwt.MapClaims { return idp.Claims(uuid.New(), uuid.New()) }
	with := func(k string, v any) jwt.MapClaims { c := valid(); c[k] = v; return c }
	without := func(keys ...string) jwt.MapClaims {
		c := valid()
		for _, k := range keys {
			delete(c, k)
		}
		return c
	}
	kid := map[string]any{"kid": bearertest.Kid}

	_, err := r.Identify(ctx, request(idp.Mint(t, valid())))
	require.NoError(t, err, "control: the unaltered claim set is accepted")

	cases := []struct{ name, token string }{
		{"no token", ""},
		{"not a JWT", "not.a.jwt"},
		{"alg none", idp.MintWith(t, jwt.SigningMethodNone, jwt.UnsafeAllowNoneSignatureType, kid, valid())},
		{"HS256 keyed with the public key", idp.MintWith(t, jwt.SigningMethodHS256, idp.PublicKeyPEM(t), kid, valid())},
		{"no kid", idp.MintWith(t, jwt.SigningMethodRS256, idp.Key(), nil, valid())},
		{"signed by another key under the set's kid", idp.MintWith(t, jwt.SigningMethodRS256, idp.OtherKey(), kid, valid())},
		{"wrong iss", idp.Mint(t, with("iss", "https://someone-else.example/v2.0"))},
		{"wrong aud", idp.Mint(t, with("aud", uuid.NewString()))},
		{"an aud array that also names another API", idp.Mint(t, with("aud", []string{bearertest.Audience, uuid.NewString()}))},
		{"wrong azp", idp.Mint(t, with("azp", uuid.NewString()))},
		{"v1 token", idp.Mint(t, with("ver", "1.0"))},
		{"wrong tid", idp.Mint(t, with("tid", uuid.NewString()))},
		{"a scope that only starts with access_as_user", idp.Mint(t, with("scp", "access_as_user_admin"))},
		{"no access_as_user scope", idp.Mint(t, with("scp", "openid profile"))},
		{"expired past the leeway", idp.Mint(t, with("exp", now.Add(-3*time.Minute).Unix()))},
		{"expired just past two minutes", idp.Mint(t, with("exp", now.Add(-2*time.Minute-10*time.Second).Unix()))},
		{"nbf just past two minutes ahead", idp.Mint(t, with("nbf", now.Add(2*time.Minute+10*time.Second).Unix()))},
		{"no exp", idp.Mint(t, without("exp"))},
		{"nbf beyond the leeway", idp.Mint(t, with("nbf", now.Add(3*time.Minute).Unix()))},
		{"malformed oid", idp.Mint(t, with("oid", "not-a-uuid"))},
		{"no sid and no uti", idp.Mint(t, without("sid", "uti"))},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := r.Identify(ctx, request(tc.token))
			require.ErrorIs(t, err, httpapi.ErrUnauthenticated)
		})
	}
}

func TestIdentifyAllowsTwoMinutesOfClockSkew(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	now := time.Now()
	for name, change := range map[string]func(jwt.MapClaims){
		"expired a minute ago":   func(c jwt.MapClaims) { c["exp"] = now.Add(-time.Minute).Unix() },
		"valid from a minute on": func(c jwt.MapClaims) { c["nbf"] = now.Add(time.Minute).Unix() },
	} {
		t.Run(name, func(t *testing.T) {
			c := idp.Claims(uuid.New(), uuid.New())
			change(c)
			_, err := r.Identify(context.Background(), request(idp.Mint(t, c)))
			require.NoError(t, err)
		})
	}
}

func TestIdentifyAcceptsAOneElementAudienceArray(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	c := idp.Claims(uuid.New(), uuid.New())
	c["aud"] = []string{bearertest.Audience}
	_, err := r.Identify(context.Background(), request(idp.Mint(t, c)))
	require.NoError(t, err)
}

func TestIdentifyAcceptsAccessAsUserAmongOtherScopes(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	c := idp.Claims(uuid.New(), uuid.New())
	c["scp"] = "openid access_as_user profile"
	_, err := r.Identify(context.Background(), request(idp.Mint(t, c)))
	require.NoError(t, err)
}

func TestTheSessionIDPrefersSidOverUti(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	ctx := context.Background()

	both := idp.Claims(uuid.New(), uuid.New())
	id, err := r.Identify(ctx, request(idp.Mint(t, both)))
	require.NoError(t, err)
	require.Equal(t, "sid:"+both["sid"].(string), id.SessionID, "sid wins when the token carries both")

	utiOnly := idp.Claims(uuid.New(), uuid.New())
	delete(utiOnly, "sid")
	id, err = r.Identify(ctx, request(idp.Mint(t, utiOnly)))
	require.NoError(t, err)
	require.Equal(t, "uti:"+utiOnly["uti"].(string), id.SessionID, "uti names the session when sid is absent")
}

func TestIdentifyRefusesAMissingOrMalformedTenantClaimWith403(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	missing := idp.Claims(uuid.New(), uuid.New())
	delete(missing, bearertest.TenantClaim)
	malformed := idp.Claims(uuid.New(), uuid.New())
	malformed[bearertest.TenantClaim] = "sandbox fleet"
	for name, c := range map[string]jwt.MapClaims{"missing": missing, "malformed": malformed} {
		t.Run(name, func(t *testing.T) {
			_, err := r.Identify(context.Background(), request(idp.Mint(t, c)))
			require.ErrorIs(t, err, httpapi.ErrNotProvisioned)
		})
	}
}

func TestIdentifyAcceptsALowerCaseScheme(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.Header.Set("Authorization", "bearer "+idp.Mint(t, idp.Claims(uuid.New(), uuid.New())))
	_, err := r.Identify(context.Background(), req)
	require.NoError(t, err)
}

func TestAnUpperCaseTenantClaimYieldsTheCanonicalUUID(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	tenant := uuid.New()
	c := idp.Claims(uuid.New(), tenant)
	c[bearertest.TenantClaim] = strings.ToUpper(tenant.String())
	id, err := r.Identify(context.Background(), request(idp.Mint(t, c)))
	require.NoError(t, err)
	require.Equal(t, tenant, id.TenantID)
}

func TestAnUnknownKidRefetchesOnceThenRefusesWithinASecond(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	ctx := context.Background()
	_, err := r.Identify(ctx, request(idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))))
	require.NoError(t, err, "control: the key set loads")
	loads := idp.JWKSHits.Load()

	rotated := func(kid string) string {
		return idp.MintWith(t, jwt.SigningMethodRS256, idp.OtherKey(), map[string]any{"kid": kid}, idp.Claims(uuid.New(), uuid.New()))
	}
	_, err = r.Identify(ctx, request(rotated("rotated-1")))
	require.ErrorIs(t, err, httpapi.ErrUnauthenticated)
	require.Equal(t, loads+1, idp.JWKSHits.Load(), "an unknown kid refetches the set once")

	start := time.Now()
	_, err = r.Identify(ctx, request(rotated("rotated-2")))
	require.ErrorIs(t, err, httpapi.ErrUnauthenticated)
	require.Less(t, time.Since(start), 1500*time.Millisecond)
	require.Equal(t, loads+1, idp.JWKSHits.Load(), "a spent limiter does not refetch")
}

func TestAStalledRefetchRefusesWithinASecond(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	ctx := context.Background()
	_, err := r.Identify(ctx, request(idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))))
	require.NoError(t, err, "control: the key set loads")
	idp.StallJWKS(5 * time.Second)

	start := time.Now()
	_, err = r.Identify(ctx, request(idp.MintWith(t, jwt.SigningMethodRS256, idp.OtherKey(),
		map[string]any{"kid": "rotated"}, idp.Claims(uuid.New(), uuid.New()))))
	require.ErrorIs(t, err, httpapi.ErrUnauthenticated)
	require.Less(t, time.Since(start), 1500*time.Millisecond)
}

func TestUnreachableDiscoveryAnswers503AndRecovers(t *testing.T) {
	idp := bearertest.New(t)
	idp.SetDiscoveryStatus(http.StatusServiceUnavailable)
	r := newResolver(t, idp)
	ctx := context.Background()
	token := idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))

	_, err := r.Identify(ctx, request(token))
	require.ErrorIs(t, err, httpapi.ErrAuthUnavailable)

	idp.SetDiscoveryStatus(http.StatusOK)
	_, err = r.Identify(ctx, request(token))
	require.NoError(t, err, "a failed load is not cached")
	require.EqualValues(t, 2, idp.DiscoveryHits.Load())
}

func TestAMalformedTokenIs401EvenWhileEntraIsDown(t *testing.T) {
	idp := bearertest.New(t)
	idp.SetDiscoveryStatus(http.StatusServiceUnavailable)
	r := newResolver(t, idp)
	noKID := idp.MintWith(t, jwt.SigningMethodRS256, idp.Key(), nil, idp.Claims(uuid.New(), uuid.New()))
	hs256 := idp.MintWith(t, jwt.SigningMethodHS256, idp.PublicKeyPEM(t), map[string]any{"kid": bearertest.Kid}, idp.Claims(uuid.New(), uuid.New()))
	for name, token := range map[string]string{"no kid": noKID, "HS256": hs256, "not a JWT": "not.a.jwt"} {
		t.Run(name, func(t *testing.T) {
			_, err := r.Identify(context.Background(), request(token))
			require.ErrorIs(t, err, httpapi.ErrUnauthenticated)
		})
	}
	require.Zero(t, idp.DiscoveryHits.Load(), "none of them needed the key set")
}

func TestAnIdentityProviderThatIsGoneAnswers503(t *testing.T) {
	idp := bearertest.New(t)
	token := idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))
	r := newResolver(t, idp)
	idp.Server.Close()
	_, err := r.Identify(context.Background(), request(token))
	require.ErrorIs(t, err, httpapi.ErrAuthUnavailable)
}

func TestADiscoveryIssuerMismatchAnswers503NamingBothValues(t *testing.T) {
	idp := bearertest.New(t)
	idp.SetDiscoveryIssuer("https://someone-else.example/v2.0")
	r := newResolver(t, idp)
	_, err := r.Identify(context.Background(), request(idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))))
	require.ErrorIs(t, err, httpapi.ErrAuthUnavailable)
	attrs := logAttrs(t, err)
	require.Contains(t, attrs, "https://someone-else.example/v2.0")
	require.Contains(t, attrs, idp.Issuer())
}

// Identify first asks for Done when it waits for a key load.
type signalsWhenWaiting struct {
	context.Context
	waiting chan<- struct{}
}

func (c signalsWhenWaiting) Done() <-chan struct{} {
	c.waiting <- struct{}{}
	return c.Context.Done()
}

func TestRequestsArrivingDuringALoadShareIt(t *testing.T) {
	idp := bearertest.New(t)
	idp.SetDiscoveryStatus(http.StatusServiceUnavailable)
	release := idp.HoldDiscovery()
	r := newResolver(t, idp)
	token := idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))

	const requests = 10
	waiting := make(chan struct{}, requests)
	errs := make(chan error, requests)
	for range requests {
		go func() {
			_, err := r.Identify(signalsWhenWaiting{context.Background(), waiting}, request(token))
			errs <- err
		}()
	}
	for range requests {
		select {
		case <-waiting:
		case <-time.After(10 * time.Second):
			t.Fatal("a request did not join the load")
		}
	}
	release()
	for range requests {
		require.ErrorIs(t, <-errs, httpapi.ErrAuthUnavailable)
	}
	require.EqualValues(t, 1, idp.DiscoveryHits.Load())
}

func TestARequestThatHangsUpDoesNotFailTheLoadForOthers(t *testing.T) {
	idp := bearertest.New(t)
	release := idp.HoldDiscovery()
	r := newResolver(t, idp)
	token := idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := r.Identify(ctx, request(token))
		done <- err
	}()
	require.Eventually(t, func() bool { return idp.DiscoveryHits.Load() == 1 }, time.Second, 5*time.Millisecond)
	cancel()
	select {
	case err := <-done:
		require.ErrorIs(t, err, httpapi.ErrAuthUnavailable)
	case <-time.After(time.Second):
		t.Fatal("a cancelled request waited for the load")
	}
	release()
	_, err := r.Identify(context.Background(), request(token))
	require.NoError(t, err)
	require.EqualValues(t, 1, idp.DiscoveryHits.Load(), "the detached load finished and was kept")
}

func TestAFailedKeyLoadStopsItsRefreshGoroutine(t *testing.T) {
	idp := bearertest.New(t)
	idp.SetJWKSStatus(http.StatusInternalServerError)
	r := newResolver(t, idp, bearer.WithRefreshInterval(20*time.Millisecond))
	_, err := r.Identify(context.Background(), request(idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))))
	require.ErrorIs(t, err, httpapi.ErrAuthUnavailable)
	hits := idp.JWKSHits.Load()
	time.Sleep(200 * time.Millisecond)
	require.LessOrEqual(t, idp.JWKSHits.Load(), hits+1, "at most the one refresh on the wire when the load failed")
}

func TestAFailedBackgroundRefreshKeepsTheCachedKeys(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp, bearer.WithRefreshInterval(20*time.Millisecond))
	ctx := context.Background()
	token := idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))
	_, err := r.Identify(ctx, request(token))
	require.NoError(t, err)

	idp.SetJWKSStatus(http.StatusInternalServerError)
	hits := idp.JWKSHits.Load()
	require.Eventually(t, func() bool { return idp.JWKSHits.Load() > hits+1 }, 2*time.Second, 10*time.Millisecond,
		"control: the background refresh runs and fails")
	_, err = r.Identify(ctx, request(token))
	require.NoError(t, err)
}

func TestARefusalExposesOnlyTheKidUntilTheSignatureVerifies(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	ctx := context.Background()
	subject := uuid.New()

	forgedTenant := uuid.New()
	forgedClaims := idp.Claims(subject, forgedTenant)
	forged := idp.MintWith(t, jwt.SigningMethodRS256, idp.OtherKey(), map[string]any{"kid": bearertest.Kid}, forgedClaims)
	_, err := r.Identify(ctx, request(forged))
	attrs := logAttrs(t, err)
	require.Contains(t, attrs, bearertest.Kid)
	require.NotContains(t, attrs, subject.String(), "a forged token's claims are the caller's choice")
	require.NotContains(t, attrs, forgedTenant.String(), "nor is its tenant claim")
	require.NotContains(t, attrs, forgedClaims["sid"], "nor its session id")
	require.NotContains(t, attrs, forged)
	require.NotContains(t, err.Error(), subject.String())
	require.NotContains(t, err.Error(), forged)

	c := idp.Claims(subject, uuid.New())
	c["azp"] = uuid.NewString()
	wrongClient := idp.Mint(t, c)
	_, err = r.Identify(ctx, request(wrongClient))
	attrs = logAttrs(t, err)
	require.Contains(t, attrs, subject.String(), "a verified token's oid names who was refused")
	require.NotContains(t, attrs, wrongClient)
}

func TestTheRefusalLogLineNamesOnlyVerifiedClaimsAndNeverTheToken(t *testing.T) {
	idp := bearertest.New(t)
	h := httpapi.New(nil, newResolver(t, idp))
	var buf syncBuffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	refuse := func(token string) string {
		t.Helper()
		buf.Reset()
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, request(token))
		require.Equal(t, http.StatusUnauthorized, rec.Code)
		line := buf.String()
		for _, part := range strings.Split(token, ".") {
			require.NotContains(t, line, part, "no part of the token is logged")
		}
		return line
	}
	subject := uuid.New()

	forgedTenant := uuid.New()
	forgedClaims := idp.Claims(subject, forgedTenant)
	line := refuse(idp.MintWith(t, jwt.SigningMethodRS256, idp.OtherKey(), map[string]any{"kid": bearertest.Kid}, forgedClaims))
	require.Contains(t, line, bearertest.Kid)
	require.NotContains(t, line, subject.String(), "a forged token's oid is the caller's choice")
	require.NotContains(t, line, forgedTenant.String(), "nor is its tenant claim")
	require.NotContains(t, line, forgedClaims["sid"], "nor its session id")

	tenant := uuid.New()
	c := idp.Claims(subject, tenant)
	c[bearertest.TenantClaim] = strings.ToUpper(tenant.String())
	c["azp"] = uuid.NewString()
	line = refuse(idp.Mint(t, c))
	require.Contains(t, line, subject.String(), "a token refused at step 5 has verified, so its oid is logged")
	require.Contains(t, line, `"subject":"`+subject.String()+`"`, "one name for the person across both log lines")
	require.Contains(t, line, `"tenant":"`+tenant.String()+`"`)
	require.NotContains(t, line, `"oid"`)
}

func TestAConfigurationFailureLogsAtErrorAndAnOutageAtWarn(t *testing.T) {
	idp := bearertest.New(t)
	h := httpapi.New(nil, newResolver(t, idp))
	var buf syncBuffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	token := idp.Mint(t, idp.Claims(uuid.New(), uuid.New()))

	idp.SetDiscoveryStatus(http.StatusServiceUnavailable)
	buf.Reset()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, request(token))
	require.Equal(t, http.StatusServiceUnavailable, rec.Code)
	require.Contains(t, buf.String(), `"level":"WARN"`, "an unreachable identity provider is an outage")

	idp.SetDiscoveryStatus(http.StatusOK)
	idp.SetDiscoveryIssuer("https://someone-else.example/v2.0")
	r2 := httpapi.New(nil, newResolver(t, idp))
	buf.Reset()
	rec = httptest.NewRecorder()
	r2.ServeHTTP(rec, request(token))
	require.Equal(t, http.StatusServiceUnavailable, rec.Code)
	line := buf.String()
	require.Contains(t, line, `"level":"ERROR"`)
	require.Contains(t, line, "https://someone-else.example/v2.0")
	require.Contains(t, line, idp.Issuer())
}

func TestAnOversizedKidIsCappedInTheLog(t *testing.T) {
	idp := bearertest.New(t)
	r := newResolver(t, idp)
	long := strings.Repeat("k", 10_000)
	token := idp.MintWith(t, jwt.SigningMethodRS256, idp.OtherKey(), map[string]any{"kid": long}, idp.Claims(uuid.New(), uuid.New()))
	_, err := r.Identify(context.Background(), request(token))
	require.ErrorIs(t, err, httpapi.ErrUnauthenticated)
	require.NotContains(t, logAttrs(t, err), strings.Repeat("k", 65))
	require.NotContains(t, err.Error(), strings.Repeat("k", 65), "jwkset quotes an unknown kid in full")
}
