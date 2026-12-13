ALTER TABLE app.app_user ADD COLUMN staff_number text;
CREATE UNIQUE INDEX one_active_staff_number_per_tenant
  ON app.app_user (tenant_id, staff_number) WHERE staff_number IS NOT NULL AND active;
GRANT INSERT (staff_number) ON app.app_user TO app_rw;
GRANT UPDATE (staff_number) ON app.app_user TO app_rw;
