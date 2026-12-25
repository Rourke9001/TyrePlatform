BEGIN;
SELECT set_config('app.tenant_id', '11111111-1111-1111-1111-111111111111', true);
UPDATE app.tenant SET history_horizon = history_horizon - 1 WHERE id = app.current_tenant_id();
ROLLBACK;
