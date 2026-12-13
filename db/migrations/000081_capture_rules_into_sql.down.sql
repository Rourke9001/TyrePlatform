-- 000081 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-10-01).

DROP FUNCTION app.capture_odometer(uuid, date, boolean);
DROP FUNCTION app.odometer_bounds(uuid, uuid, date, jsonb);
DROP FUNCTION app.config_whole_number(jsonb);

-- Only a -infinity row that still holds the default, with no later row of
-- the key over it, goes: the backfill wrote only the default, and a baseline
-- under a tenant's later row could never return, since the up skips a tenant
-- that holds the key and a -infinity row is admitted only as a key's first.
DELETE FROM app.configuration c
 WHERE c.key = 'odometer_rate_window_days'
   AND c.effective_from = '-infinity'
   AND c.value = '90'::jsonb
   AND NOT EXISTS (SELECT 1 FROM app.configuration o
                    WHERE o.tenant_id = c.tenant_id AND o.key = c.key
                      AND o.effective_from > c.effective_from);
