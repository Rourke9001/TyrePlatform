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

type Option func(*options)

type options struct {
	trustedProxyHops int
	buildSHA         string
	revision         string
	schemaHead       *int64
	allowedOrigins   []string
	photoStore       PhotoStore
	requestBound     time.Duration
	photoTxBound     time.Duration
	evaluateSQL      string
}

func WithTrustedProxyHops(n int) Option {
	return func(o *options) { o.trustedProxyHops = n }
}

func WithBuildSHA(sha string) Option {
	return func(o *options) { o.buildSHA = sha }
}

func WithRevision(name string) Option {
	return func(o *options) { o.revision = name }
}

func WithSchemaHead(n int64) Option {
	return func(o *options) { o.schemaHead = &n }
}

func WithAllowedOrigins(origins []string) Option {
	return func(o *options) { o.allowedOrigins = slices.Clone(origins) }
}

func WithPhotoStore(ps PhotoStore) Option {
	return func(o *options) { o.photoStore = ps }
}

func New(s *store.Store, resolver ActorResolver, opts ...Option) http.Handler {
	o := options{
		trustedProxyHops: 1,
		buildSHA:         "dev",
		requestBound:     requestBound,
		photoTxBound:     photoTxBound,
		evaluateSQL:      evaluateSQL,
	}
	for _, opt := range opts {
		opt(&o)
	}
	uploadSlots := make(chan struct{}, photoUploadSlots)
	pass := exceptionPass{store: s, sql: o.evaluateSQL}

	r := chi.NewRouter()
	r.Use(logRequests)
	r.Use(recoverPanics)
	r.Use(securityHeaders)
	r.Use(allowOrigins(o.allowedOrigins))
	r.NotFound(func(w http.ResponseWriter, r *http.Request) {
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
		r.With(submitRateLimit(
			newRateLimiter(accountPhotosPerMinute),
			newRateLimiter(addressPhotosPerMinute),
		)).Put("/inspections/{clientUUID}/photos/{photoUUID}", uploadPhoto(s, o.photoStore, uploadSlots, o.photoTxBound))
		r.Get("/photos/{photoID}", readPhoto(s, o.photoStore, o.requestBound))
		r.With(
			submitRateLimit(
				newRateLimiter(accountSubmitsPerMinute),
				newRateLimiter(addressSubmitsPerMinute),
			),
			boundRequests(maxSubmitBytes, o.requestBound),
		).Post("/inspections", submitInspection(s, pass))
		r.Group(func(r chi.Router) {
			r.Use(boundRequests(maxWriteBytes, o.requestBound))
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
			r.Post("/inspections/{inspectionID}/void", voidInspection(s, pass))
			r.Get("/org/branding", orgBranding(s))
			r.Get("/axle-configurations", listAxleConfigurations(s))
			r.Get("/tyre-catalogue", listTyreCatalogue(s))
			r.Get("/tyres", listTyres(s))
			r.Get("/tyres/{tyreID}/history", tyreHistory(s))
			r.Get("/tyre-price-estimate", priceEstimate(s))
			r.Get("/tyre-receipts/open", listOpenReceipts(s))
			r.Get("/fleet-settings", fleetSettings(s))
			r.Get("/onboarding-progress", onboardingProgress(s))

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
			r.Post("/fitments/{fitmentID}/remove", removeFitment(s, pass))
			r.Post("/vehicles/{vehicleID}/rotations", rotateTyres(s, pass))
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

const requestBound = 8 * time.Second

const requestBodyDeadline = 15 * time.Second

func boundRequests(limit int64, bound time.Duration) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil && r.Body != http.NoBody {
				setBodyDeadline(w, r, requestBodyDeadline)
				raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
				if err != nil {
					writeError(r.Context(), w, http.StatusBadRequest, codeBadRequest, "body too large or unreadable")
					return
				}
				r.Body = io.NopCloser(bytes.NewReader(raw))
			}
			ctx, cancel := context.WithTimeout(r.Context(), bound)
			defer cancel()
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func setBodyDeadline(w http.ResponseWriter, r *http.Request, d time.Duration) {
	err := http.NewResponseController(w).SetReadDeadline(time.Now().Add(d))
	if err != nil && !errors.Is(err, http.ErrNotSupported) {
		slog.WarnContext(r.Context(), "setting the body's read deadline", "err", err)
	}
}

func healthz(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte("{\"status\":\"ok\"}\n"))
}
