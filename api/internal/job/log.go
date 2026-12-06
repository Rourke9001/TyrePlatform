// Package job runs the platform's scheduled work. `api job daily` connects
// as app_job, lists the ACTIVE tenants and runs each daily step inside one
// transaction bound to each tenant (ADR-0025, TYRE-371).
package job

// Name and EventSucceeded are a contract with infra/platform.bicep's alert,
// which scripts/check-job-log-contract.mjs holds (ADR-0025).
const (
	Name               = "daily" // the `job` field of every line
	EventStarted       = "daily_job_started"
	EventTenantDone    = "daily_job_tenant_done"
	EventTenantFailed  = "daily_job_tenant_failed"
	EventTenantSkipped = "daily_job_tenant_skipped"
	EventSucceeded     = "daily_job_succeeded"
	EventFailed        = "daily_job_failed"
)
