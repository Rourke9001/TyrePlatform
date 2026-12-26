package bearer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/time/rate"

	"tyreplatform/api/internal/httpapi"
)

const HeaderName = "Authorization"

const (
	clockSkew       = 2 * time.Minute
	fetchTimeout    = 5 * time.Second
	unknownKIDWait  = time.Second
	unknownKIDEvery = 5 * time.Minute
	refreshEvery    = time.Hour
	requiredScope   = "access_as_user"
	maxLoggedKID    = 64
)

type Config struct {
	DiscoveryURL string
	Issuer       string
	TenantID     string
	Audience     string
	ClientID     string
	TenantClaim  string
}

type Resolver struct {
	cfg     Config
	client  *http.Client
	refresh time.Duration
	parser  *jwt.Parser

	mu          sync.Mutex
	keys        keyfunc.Keyfunc
	stop        context.CancelFunc
	pendingLoad *keyLoad
	closed      bool
}

type keyLoad struct {
	done chan struct{}
	keys keyfunc.Keyfunc
	err  error
}

type Option func(*Resolver)

func WithRefreshInterval(d time.Duration) Option { return func(r *Resolver) { r.refresh = d } }

func New(cfg Config, opts ...Option) *Resolver {
	r := &Resolver{
		cfg:     cfg,
		client:  &http.Client{Timeout: fetchTimeout},
		refresh: refreshEvery,
	}
	for _, opt := range opts {
		opt(r)
	}
	r.parser = jwt.NewParser(
		jwt.WithValidMethods([]string{jwt.SigningMethodRS256.Alg()}),
		jwt.WithIssuer(cfg.Issuer),
		jwt.WithAudience(cfg.Audience),
		jwt.WithExpirationRequired(),
		jwt.WithLeeway(clockSkew),
	)
	return r
}

func (r *Resolver) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	if r.stop != nil {
		r.stop()
	}
}

func (r *Resolver) Identify(ctx context.Context, req *http.Request) (httpapi.Identity, error) {
	raw, ok := bearerToken(req)
	if !ok {
		return httpapi.Identity{}, &refusal{kind: httpapi.ErrUnauthenticated, reason: "no bearer token"}
	}
	head, _, err := jwt.NewParser().ParseUnverified(raw, jwt.MapClaims{})
	if err != nil {
		return httpapi.Identity{}, &refusal{kind: httpapi.ErrUnauthenticated, reason: "malformed token"}
	}
	if head.Method.Alg() != jwt.SigningMethodRS256.Alg() {
		return httpapi.Identity{}, &refusal{kind: httpapi.ErrUnauthenticated, reason: "algorithm is not RS256",
			attrs: []any{"kid", loggedKID(head)}}
	}
	if kid, _ := head.Header["kid"].(string); kid == "" {
		return httpapi.Identity{}, &refusal{kind: httpapi.ErrUnauthenticated, reason: "no kid"}
	}
	keys, err := r.keySet(ctx)
	if err != nil {
		return httpapi.Identity{}, err
	}
	claims := jwt.MapClaims{}
	_, err = r.parser.ParseWithClaims(raw, claims, keys.KeyfuncCtx(ctx))
	switch {
	case err == nil:
		return r.identityFromVerifiedClaims(claims)
	case errors.Is(err, jwt.ErrTokenInvalidClaims):
		return httpapi.Identity{}, &refusal{kind: httpapi.ErrUnauthenticated, reason: err.Error(),
			attrs: verifiedAttrs(claims, r.cfg.TenantClaim)}
	default:
		return httpapi.Identity{}, &refusal{kind: httpapi.ErrUnauthenticated, reason: unverifiedReason(err),
			attrs: []any{"kid", loggedKID(head)}}
	}
}

func unverifiedReason(err error) string {
	switch {
	case errors.Is(err, jwt.ErrTokenSignatureInvalid):
		return "bad signature"
	case errors.Is(err, jwt.ErrTokenUnverifiable):
		return "no key for this kid"
	default:
		return "token not verified"
	}
}

func (r *Resolver) identityFromVerifiedClaims(c jwt.MapClaims) (httpapi.Identity, error) {
	attrs := verifiedAttrs(c, r.cfg.TenantClaim)
	refuse := func(kind error, reason string) (httpapi.Identity, error) {
		return httpapi.Identity{}, &refusal{kind: kind, reason: reason, attrs: attrs}
	}
	if !soleAudience(c["aud"], r.cfg.Audience) {
		return refuse(httpapi.ErrUnauthenticated, "aud is not tyre-api alone")
	}
	if azp, _ := c["azp"].(string); azp != r.cfg.ClientID {
		return refuse(httpapi.ErrUnauthenticated, "azp is not tyre-pwa")
	}
	if ver, _ := c["ver"].(string); ver != "2.0" {
		return refuse(httpapi.ErrUnauthenticated, "ver is not 2.0")
	}
	if tid, _ := c["tid"].(string); tid != r.cfg.TenantID {
		return refuse(httpapi.ErrUnauthenticated, "tid is not the CIAM tenant")
	}
	if !hasScope(c["scp"], requiredScope) {
		return refuse(httpapi.ErrUnauthenticated, "scp lacks access_as_user")
	}
	oidText, _ := c["oid"].(string)
	oid, err := uuid.Parse(oidText)
	if err != nil || oid == uuid.Nil {
		return refuse(httpapi.ErrUnauthenticated, "oid is not a uuid")
	}
	session := sessionID(c)
	if session == "" {
		return refuse(httpapi.ErrUnauthenticated, "the token carries neither sid nor uti")
	}
	tenantText, _ := c[r.cfg.TenantClaim].(string)
	tenant, err := uuid.Parse(tenantText)
	if err != nil || tenant == uuid.Nil {
		return refuse(httpapi.ErrNotProvisioned, "no usable tenant claim")
	}
	return httpapi.Identity{TenantID: tenant, EntraObjectID: oid, SessionID: session}, nil
}

func (r *Resolver) keySet(ctx context.Context) (keyfunc.Keyfunc, error) {
	r.mu.Lock()
	if r.keys != nil {
		keys := r.keys
		r.mu.Unlock()
		return keys, nil
	}
	load := r.pendingLoad
	if load == nil {
		load = &keyLoad{done: make(chan struct{})}
		r.pendingLoad = load
		go r.load(load)
	}
	r.mu.Unlock()
	select {
	case <-load.done:
		return load.keys, load.err
	case <-ctx.Done():
		return nil, &refusal{kind: httpapi.ErrAuthUnavailable, reason: "the request ended while the key set loaded"}
	}
}

func (r *Resolver) load(l *keyLoad) {
	keys, stop, err := r.fetch()
	r.mu.Lock()
	if err == nil {
		if r.closed {
			stop()
		} else {
			r.keys, r.stop = keys, stop
		}
	}
	r.pendingLoad = nil
	r.mu.Unlock()
	l.keys, l.err = keys, err
	close(l.done)
}

func (r *Resolver) fetch() (keyfunc.Keyfunc, context.CancelFunc, error) {
	ctx, cancel := context.WithTimeout(context.Background(), fetchTimeout)
	defer cancel()
	doc, err := r.discover(ctx)
	if err != nil {
		return nil, nil, &refusal{kind: httpapi.ErrAuthUnavailable, reason: "discovery unreachable",
			attrs: []any{"err", err.Error()}}
	}
	if doc.Issuer != r.cfg.Issuer {
		return nil, nil, &refusal{kind: httpapi.ErrAuthUnavailable, reason: "discovery issuer does not match AUTH_ISSUER",
			attrs: []any{"discovery_issuer", doc.Issuer, "configured_issuer", r.cfg.Issuer}, misconfigured: true}
	}
	life, stop := context.WithCancel(context.Background())
	noErrorOnFirstFetch := false
	keys, err := keyfunc.NewDefaultOverrideCtx(life, []string{doc.JWKSURI}, keyfunc.Override{
		Client:                    r.client,
		HTTPTimeout:               fetchTimeout,
		NoErrorReturnFirstHTTPReq: &noErrorOnFirstFetch,
		RateLimitWaitMax:          unknownKIDWait,
		RefreshInterval:           r.refresh,
		RefreshUnknownKID:         rate.NewLimiter(rate.Every(unknownKIDEvery), 1),
	})
	if err != nil {
		stop()
		return nil, nil, &refusal{kind: httpapi.ErrAuthUnavailable, reason: "key set unreachable",
			attrs: []any{"err", err.Error()}}
	}
	return keys, stop, nil
}

type discovery struct {
	Issuer  string `json:"issuer"`
	JWKSURI string `json:"jwks_uri"`
}

func (r *Resolver) discover(ctx context.Context) (discovery, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.cfg.DiscoveryURL, nil)
	if err != nil {
		return discovery{}, fmt.Errorf("building the discovery request: %w", err)
	}
	resp, err := r.client.Do(req)
	if err != nil {
		return discovery{}, fmt.Errorf("fetching discovery: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return discovery{}, fmt.Errorf("fetching discovery: status %d", resp.StatusCode)
	}
	var doc discovery
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&doc); err != nil {
		return discovery{}, fmt.Errorf("decoding discovery: %w", err)
	}
	if doc.JWKSURI == "" {
		return discovery{}, errors.New("discovery names no jwks_uri")
	}
	return doc, nil
}

type refusal struct {
	kind          error
	reason        string
	attrs         []any
	misconfigured bool
}

func (e *refusal) Error() string { return e.reason }
func (e *refusal) Unwrap() error { return e.kind }

func (e *refusal) LogAttrs() []any { return append([]any{"reason", e.reason}, e.attrs...) }

func (e *refusal) LogLevel() slog.Level {
	if e.misconfigured {
		return slog.LevelError
	}
	return slog.LevelWarn
}

func bearerToken(r *http.Request) (string, bool) {
	scheme, token, ok := strings.Cut(r.Header.Get(HeaderName), " ")
	token = strings.TrimSpace(token)
	if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" {
		return "", false
	}
	return token, true
}

func soleAudience(v any, want string) bool {
	switch aud := v.(type) {
	case string:
		return aud == want
	case []any:
		return len(aud) == 1 && aud[0] == want
	default:
		return false
	}
}

func hasScope(v any, want string) bool {
	s, _ := v.(string)
	for _, f := range strings.Fields(s) {
		if f == want {
			return true
		}
	}
	return false
}

func sessionID(c jwt.MapClaims) string {
	if sid, _ := c["sid"].(string); sid != "" {
		return "sid:" + sid
	}
	if uti, _ := c["uti"].(string); uti != "" {
		return "uti:" + uti
	}
	return ""
}

func verifiedAttrs(c jwt.MapClaims, tenantClaim string) []any {
	tenant := c[tenantClaim]
	if text, _ := tenant.(string); text != "" {
		if id, err := uuid.Parse(text); err == nil {
			tenant = id.String()
		}
	}
	return []any{"subject", c["oid"], "tenant", tenant, "session", sessionID(c)}
}

func loggedKID(t *jwt.Token) string {
	if t == nil {
		return ""
	}
	kid, _ := t.Header["kid"].(string)
	if len(kid) > maxLoggedKID {
		kid = strings.ToValidUTF8(kid[:maxLoggedKID], "")
	}
	return kid
}
