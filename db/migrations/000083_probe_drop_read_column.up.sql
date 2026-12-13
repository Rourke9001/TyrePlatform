-- Probe for TYRE-508: drops a column the serving image reads (api/internal/httpapi/admin.go, trips.go).
ALTER TABLE app.app_user DROP COLUMN staff_number;
