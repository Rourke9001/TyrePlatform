// Package httpapi assembles the HTTP surface: routing, tenant resolution and
// the handlers. Handlers stay dumb. A business decision about tyres belongs
// in SQL, not here (api/CLAUDE.md).
package httpapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/go-chi/chi/v5"

	"tyreplatform/api/internal/store"
)

// Option configures New. Variadic rather than a positional parameter: New
// has dozens of call sites, nearly all of them tests asserting behaviour
// that has nothing to do with proxy topology, and a rate-limiting knob
// should not force every one of them to state an opinion about it.
type Option func(*options)

type options struct {
	trustedProxyHops int
	buildSHA         string
	revision         string
	schemaHead       *int64
	allowedOrigins   []string
	photoStore       PhotoStore
}

// WithTrustedProxyHops sets how many trusted L7 hops sit between the caller
// and this process, for NFR-SEC-007's per-source-address rate limit
// (ratelimit.go's clientAddress) to read the address the outermost trusted
// hop actually observed rather than one a caller can forge. Every call site
// that does not name one defaults to 1: today's single Azure Container Apps
// ingress hop, infra/app.bicep's TRUSTED_PROXY_HOPS.
func WithTrustedProxyHops(n int) Option {
	return func(o *options) { o.trustedProxyHops = n }
}

// WithBuildSHA names the commit this binary was built from, for /readyz
// (TYRE-79). Unset, the route reports "dev".
func WithBuildSHA(sha string) Option {
	return func(o *options) { o.buildSHA = sha }
}

// WithRevision names the Container Apps revision this process runs in, for
// /readyz (TYRE-79). Unset, locally, the route reports "".
func WithRevision(name string) Option {
	return func(o *options) { o.revision = name }
}

// WithSchemaHead names the highest migration in the commit this binary was
// built from, for /readyz and the deploy's gate (TYRE-434). Unset, the route
// reports null.
func WithSchemaHead(n int64) Option {
	return func(o *options) { o.schemaHead = &n }
}

// WithAllowedOrigins names the web origins allowed over CORS, each exact
// (ADR-0019). Unset, the API sends no CORS headers.
func WithAllowedOrigins(origins []string) Option {
	return func(o *options) { o.allowedOrigins = slices.Clone(origins) }
}

// WithPhotoStore names where photographs' bytes are kept (ADR-0026). Unset,
// both photograph routes answer 503 photo_store_unavailable.
func WithPhotoStore(ps PhotoStore) Option {
	return func(o *options) { o.photoStore = ps }
}

func New(s *store.Store, resolver ActorResolver, opts ...Option) http.Handler {
	o := options{trustedProxyHops: 1, buildSHA: "dev"}
	for _, opt := range opts {
		opt(&o)
	}
	// Built once, as the limiters are: the replica's upload slots (D4's
	// rider, photos.go).
	uploadSlots := make(chan struct{}, photoUploadSlots)

	r := chi.NewRouter()
	// First, so every response carries X-Request-Id and the one request line
	// sees the final status (requestlog.go).
	r.Use(logRequests)
	// Directly after, so the request line sees the 500 a panic answers.
	r.Use(recoverPanics)
	// NFR-SEC-010, ahead of every route so a 404/405 carries the same
	// headers as a matched one (security.go).
	r.Use(securityHeaders)
	// Ahead of requireActor and the rate limiters, which the /api mount
	// adds below (cors.go).
	r.Use(allowOrigins(o.allowedOrigins))
	// chi answers both of these itself, in text/plain, unless they are
	// registered. They are the envelope's only escapees (ADR-0012).
	r.NotFound(func(w http.ResponseWriter, r *http.Request) {
		// chi has recorded the /api mount's pattern by now, so say that no
		// route matched (NFR-OBS-001).
		noteUnmatched(r.Context())
		writeError(r.Context(), w, http.StatusNotFound, codeNotFound, "no such endpoint")
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		noteUnmatched(r.Context())
		writeError(r.Context(), w, http.StatusMethodNotAllowed, codeMethodNotAllowed, "that method is not allowed on this endpoint")
	})
	r.Get("/healthz", healthz)
	r.Get("/readyz", readyz(newReadinessProbe(s, time.Now), o.buildSHA, o.revision, o.schemaHead))
	r.Route("/api", func(r chi.Router) {
		r.Use(requireActor(resolver, o.trustedProxyHops))
		// A photograph apart from its inspection, under its own pair of
		// limiters so a draining phone never spends the submit's (spec D4).
		// Outside the group below: its body may take a minute, so it bounds
		// its own transaction (photoTxBound).
		r.With(submitRateLimit(
			newRateLimiter(accountPhotosPerMinute),
			newRateLimiter(addressPhotosPerMinute),
		)).Put("/inspections/{clientUUID}/photos/{photoUUID}", uploadPhoto(s, o.photoStore, uploadSlots))
		// Outside the group too: its bytes reach the office at the client's
		// pace, so it bounds its transaction alone (readPhoto).
		r.Get("/photos/{photoID}", readPhoto(s, o.photoStore))
		// NFR-SEC-007: rate-limited, unlike the reference reads. A driver
		// fetches capture context once per vehicle, but a bad outbox retry
		// loop or a hostile client can hammer a write. Built once here, not
		// per request (ratelimit.go's const comment). Outside the group: its
		// body is read under its own cap, and only once the limiter has let
		// it through.
		r.With(
			submitRateLimit(
				newRateLimiter(accountSubmitsPerMinute),
				newRateLimiter(addressSubmitsPerMinute),
			),
			boundRequests(maxSubmitBytes),
		).Post("/inspections", submitInspection(s))
		r.Group(func(r chi.Router) {
			r.Use(boundRequests(maxWriteBytes))
			r.Get("/me", me(s))
			r.Get("/vehicles", listVehicles(s))
			r.Post("/vehicles", createVehicle(s))
			r.Get("/vehicles/{vehicleID}", getUnit(s))
			r.Patch("/vehicles/{vehicleID}", patchUnit(s))
			r.Post("/vehicles/{vehicleID}/status", setUnitStatus(s))
			r.Get("/vehicles/{vehicleID}/fitments", listUnitFitments(s))
			r.Get("/vehicles/{vehicleID}/inspection-tasks", listUnitTasks(s))
			r.Get("/vehicles/{vehicleID}/inspections", listUnitInspections(s))
			r.Get("/vehicles/{vehicleID}/inspections/{inspectionID}", getUnitInspection(s))
			r.Get("/vehicles/{vehicleID}/trip", getUnitTrip(s))
			r.Get("/vehicles/{vehicleID}/trip-blockers", listTripBlockers(s))
			r.Get("/drivers", listDrivers(s))
			r.Get("/fitments", listOpenFitments(s))
			r.Get("/combinations", listCombinations(s))
			r.Get("/depots", listDepots(s))
			r.Get("/operating-groups", listOperatingGroups(s))
			r.Get("/retread-jobs", listRetreadJobs(s))
			r.Get("/my/vehicles", listMyVehicles(s))
			r.Get("/my/tasks", listMyTasks(s))
			r.Get("/my/trip", getMyTrip(s))
			r.Get("/capture/vehicles/{vehicleID}", captureContext(s))
			// Unlike the submit, no rate limiter: FR-INS-012 gates this on
			// VoidInspection, a human role, not on an unattended outbox retrying
			// a capture (ADR-0013).
			r.Post("/inspections/{inspectionID}/void", voidInspection(s))
			r.Get("/org/branding", orgBranding(s))
			r.Get("/axle-configurations", listAxleConfigurations(s))
			r.Get("/tyre-catalogue", listTyreCatalogue(s))
			r.Get("/tyres", listTyres(s))
			r.Get("/tyres/{tyreID}/history", tyreHistory(s))
			r.Get("/tyre-price-estimate", priceEstimate(s))
			r.Get("/tyre-receipts/open", listOpenReceipts(s))
			r.Get("/fleet-settings", fleetSettings(s))
			r.Get("/onboarding-progress", onboardingProgress(s))

			// B7.2, the analytics read API (TYRE-36): read-only relays of the
			// B7.1 views. Nothing here computes a figure.
			r.Get("/exceptions", listExceptions(s))
			r.Get("/exceptions/{exceptionID}", getException(s))
			r.Get("/valuation/at-risk", valueAtRisk(s))
			r.Get("/valuation/estate", estateValuation(s))
			r.Get("/analytics/tread-distribution", treadDistribution(s))
			r.Get("/analytics/irregular-wear", irregularWear(s))
			r.Get("/analytics/inflation-compliance", inflationCompliance(s))
			r.Get("/analytics/wear-rate", wearRate(s))
			r.Get("/analytics/removal-forecast", removalForecast(s))
			r.Get("/spares", listSpares(s))
			r.Get("/dashboard", dashboard(s))

			r.Post("/tyres", receiveTyres(s))
			r.Post("/tyres/{tyreID}/cost", setTyreCost(s))
			r.Post("/tyres/{tyreID}/dispose", disposeTyre(s))
			r.Post("/tyres/{tyreID}/dispatch", dispatchTyre(s))
			r.Post("/tyres/{tyreID}/return", returnTyreToStock(s))
			r.Post("/tyres/{tyreID}/transfer", transferTyre(s))
			r.Post("/tyres/{tyreID}/code-marked", markTyreCode(s))
			r.Post("/tyre-receipts/{receiptID}/invoice", recordReceiptInvoice(s))
			r.Post("/tyre-receipts/{receiptID}/list-price", applyReceiptListPrice(s))
			r.Post("/tyre-receipts/{receiptID}/keep-estimate", keepReceiptEstimate(s))
			r.Post("/tyre-receipts/{receiptID}/codes-marked", markReceiptCodes(s))
			r.Post("/retread-jobs/{jobID}/return", logRetreadReturn(s))
			r.Post("/vehicles/{vehicleID}/fitments", fitTyre(s))
			r.Post("/vehicles/{vehicleID}/odometer-readings/check", checkOdometerReading(s))
			r.Post("/vehicles/{vehicleID}/odometer-readings", recordOdometerReading(s))
			r.Post("/fitments/{fitmentID}/remove", removeFitment(s))
			r.Post("/vehicles/{vehicleID}/rotations", rotateTyres(s))
			r.Post("/exceptions/{exceptionID}/acknowledge", acknowledgeException(s))
			r.Post("/exceptions/{exceptionID}/action", markExceptionActioned(s))
			r.Post("/exceptions/{exceptionID}/close", closeException(s))
			r.Post("/exceptions/{exceptionID}/assignee", assignException(s))
			r.Post("/users", createUser(s))
			r.Post("/vehicles/{vehicleID}/inspection-tasks", scheduleInspectionTask(s))
			r.Post("/inspection-tasks/{taskID}/nominations", nominateForTask(s))
			r.Post("/trips", startTrip(s))
			r.Post("/trips/{tripID}/end", endTrip(s))
			r.Post("/combinations", createCombination(s))
			r.Post("/combinations/{combinationID}/end", endCombination(s))
			r.Get("/combinations/observations", listObservations(s))
			r.Post("/combinations/observations/{observationID}/apply", applyObservation(s))
			r.Post("/combinations/observations/{observationID}/dismiss", dismissObservation(s))
			r.Get("/tyre-differences", listTyreDifferences(s))
			r.Post("/tyre-differences/{reportID}/dismiss", dismissTyreDifference(s))
		})
	})
	return r
}

// requestBound bounds the server's own work on a request, counted from the
// body's arrival, since a slow uplink is the client's time and not a fault
// of ours. It sits below the phone's 10-second deadline
// (web/src/api/deadline.ts), so a database that stalls is a 500 the alert
// counts, not a client that left (NFR-OBS-003). It does not promise an
// answer before the phone gives up: a slow body, the COMMIT's own bound
// (store's commitBound) and the after-event pass (evaluateDeadline) all
// fall outside it, and the outbox's replay of a submit creates nothing
// twice. Transport timing, not tenant policy (rule 5); a variable only so a
// test can shorten it.
var requestBound = 8 * time.Second

// requestBodyDeadline bounds the body's arrival. The phone gives up at 10
// seconds, so the server waits longer than it does, as photoReadDeadline
// does for the upload.
const requestBodyDeadline = 15 * time.Second

// boundRequests reads the body under limit, the route's own cap, then puts
// requestBound on the context every query of the request is run under,
// which no deadline in withActor could reach: a handler's queries use the
// context it read before calling withActor.
func boundRequests(limit int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil && r.Body != http.NoBody {
				// The server sets only ReadHeaderTimeout; a recorder in tests
				// does not support a deadline.
				if err := http.NewResponseController(w).SetReadDeadline(time.Now().Add(requestBodyDeadline)); err != nil &&
					!errors.Is(err, http.ErrNotSupported) {
					slog.WarnContext(r.Context(), "setting the body's read deadline", "err", err)
				}
				raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
				if err != nil {
					writeError(r.Context(), w, http.StatusBadRequest, codeBadRequest, "body too large or unreadable")
					return
				}
				r.Body = io.NopCloser(bytes.NewReader(raw))
			}
			ctx, cancel := context.WithTimeout(r.Context(), requestBound)
			defer cancel()
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func healthz(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte("{\"status\":\"ok\"}\n"))
}
