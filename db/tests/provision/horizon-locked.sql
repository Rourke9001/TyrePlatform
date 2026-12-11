-- Moves the demonstration tenant's horizon once its odometer history is
-- imported, which 000079's trigger refuses (TYRE-322, step 15b). The binding
-- sits inside the transaction: made outside one it ends with its own
-- statement, and row security would then hide the row the update names.
BEGIN;
SELECT set_config('app.tenant_id', '11111111-1111-1111-1111-111111111111', true);
UPDATE app.tenant SET history_horizon = history_horizon - 1 WHERE id = app.current_tenant_id();
ROLLBACK;
