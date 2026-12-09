-- ============================================================================
--  A tyre in stock transferred between depots (TYRE-100)
--  Implements: FR-FIT-011, FR-FIT-014, FR-FIT-016, BR-FIT-006, FR-TYR-012,
--  FR-TYR-015. Design:
--  docs/superpowers/specs/2026-12-09-depot-transfer-and-depot-list-by-purpose-design.md
-- ============================================================================
-- One event type, one function and one column appended to the history
-- view; no table and no row. Suite section 91 pins them. The function is
-- written as db/CLAUDE.md, Adding a function, says.

-- A transfer carries to_state 'IN_STOCK', so state_change_carries_to_state
-- (000030) holds it unchanged and app.last_movement counts it as a movement
-- (spec, Lead's call 2; 000067:98-101).
ALTER TABLE app.tyre_event DROP CONSTRAINT tyre_event_type_in_vocabulary;
ALTER TABLE app.tyre_event ADD CONSTRAINT tyre_event_type_in_vocabulary CHECK (type IN
  ('RECEIVED','BRANDED','FITTED','ROTATED','REMOVED','SENT_FOR_RETREAD',
   'SENT_TO_BREAKDOWN_SUPPLIER','RETURNED','REFITTED','INSPECTED','SCRAPPED','SOLD','LOST',
   'TRANSFERRED'));

-- FR-FIT-011: a tyre in stock moves to another active depot or store, as one
-- append-only event, with its depot set in the same transaction (pilot
-- audit B12). Any ManageAssets holder moves any tyre in the fleet (U90, D8);
-- the API checks the capability.
CREATE FUNCTION app.transfer_tyre(p_tyre uuid, p_to_depot uuid,
                                  p_occurred_on date DEFAULT NULL,
                                  p_backdate_reason text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  stamp timestamptz;
  ty    app.tyre;
  dep   app.depot;
  held  uuid;
BEGIN
  -- The lock serialises two transfers of one tyre, so the second reads the
  -- depot the first set and is refused as already there.
  SELECT * INTO ty FROM app.tyre t WHERE t.id = p_tyre FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  -- A removed casing is returned to stock first (U286 answer 2).
  IF ty.state <> 'IN_STOCK' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; only a tyre in stock is transferred', ty.state);
  END IF;
  -- A missing, foreign or NULL depot shares one message, so the refusal
  -- tells no caller whether another fleet's id exists (rule 1, ADR-0011).
  -- The depot row is not locked: a depot retired in the same instant is a
  -- race Return to stock and dispatch accept too (spec, Lead's call 5).
  SELECT * INTO dep FROM app.depot d WHERE d.id = p_to_depot;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'no such depot in this fleet';
  END IF;
  IF dep.type NOT IN ('DEPOT', 'STORE') OR NOT dep.active THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('%s is not an active depot or store', dep.name);
  END IF;
  -- A casing taken back from the supplier keeps the supplier on record
  -- (000067:1157-1159), and a supplier is not where stock is held, so only a
  -- depot or store is an origin; anything else transfers as a placing
  -- (spec, Lead's call 13; U286 answer 6).
  SELECT d.id INTO held FROM app.depot d
   WHERE d.id = ty.current_depot_id AND d.type IN ('DEPOT', 'STORE');
  -- An event that moves nothing would be a false line in an append-only
  -- history (spec, Lead's call 6).
  IF dep.id = held THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('this tyre is already at %s', dep.name);
  END IF;
  -- The day rule is the shared helpers', not a copy (FR-FIT-016;
  -- docs/lessons.md, 2026-11-25).
  PERFORM app.backdate_reason_ok(p_occurred_on, p_backdate_reason);
  stamp := app.place_movement(p_occurred_on, ARRAY[p_tyre]);

  -- tyre_audited records the depot change (000056:89-91).
  UPDATE app.tyre t SET current_depot_id = p_to_depot WHERE t.id = p_tyre;
  -- created_by defaults to the bound actor (000017:265-271).
  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, payload)
  VALUES (app.current_tenant_id(), p_tyre, 'TRANSFERRED', stamp,
          -- A transfer has no reason of its own, so the back-date reason is
          -- the event's, as a return's is (FR-FIT-016).
          'IN_STOCK', 'IN_STOCK', NULLIF(btrim(COALESCE(p_backdate_reason, '')), ''),
          -- depot_id names the destination because the history view already
          -- resolves that key (000071:109-112).
          jsonb_build_object('from_depot_id', held, 'depot_id', p_to_depot));
END $$;

-- Run by app_rw alone, as every invoker function since 000067 is (000067:259-270;
-- spec, Lead's call 4).
REVOKE ALL ON FUNCTION app.transfer_tyre(uuid, uuid, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.transfer_tyre(uuid, uuid, date, text) TO app_rw;

-- CREATE OR REPLACE keeps the view's oid and grants; security_invoker is
-- restated because the command resets every option it does not carry (rule 1;
-- 000073:11-13). from_depot_name is appended last, since CREATE OR REPLACE
-- adds a column only at the end (spec, Lead's call 7). The comments inside
-- the view are 000071's and cite its design,
-- docs/superpowers/specs/2026-12-07-tyre-history-view-and-screen-design.md,
-- as the history spec.
CREATE OR REPLACE VIEW app.v_tyre_history WITH (security_invoker = true) AS
SELECT u.tenant_id, u.tyre_id, u.entry_id, u.kind, u.occurred_at, u.recorded_at,
       -- Orders entries that share both stamps: a receipt and its marking
       -- are one transaction, and a removal comes before what follows it at
       -- the same instant. entry_id settles the rest (history spec,
       -- Lead's call 8).
       CASE u.kind WHEN 'RECEIVED' THEN 1 WHEN 'BRANDED' THEN 2 WHEN 'REMOVED' THEN 3
                   WHEN 'SENT_FOR_RETREAD' THEN 4 WHEN 'SENT_TO_BREAKDOWN_SUPPLIER' THEN 4
                   WHEN 'RETREAD_RETURNED' THEN 5 WHEN 'RETURNED_TO_STOCK' THEN 5
                   WHEN 'TRANSFERRED' THEN 5
                   WHEN 'FITTED' THEN 6 WHEN 'ROTATED' THEN 7 WHEN 'READING' THEN 8
                   WHEN 'SCRAPPED' THEN 9 WHEN 'SOLD' THEN 9 WHEN 'LOST' THEN 9
                   ELSE 10 END AS kind_rank,
       ub.display_name AS recorded_by_name,
       u.depot_name, u.invoice_number, u.display_code, u.marked,
       u.fleet_number, u.position_code, u.from_fleet_number, u.from_position_code,
       u.tread_mm, u.odometer_km, u.distance_km, u.distance_source, u.mount_orientation,
       u.removal_reason, u.reason, u.backdate_reason,
       u.report_reference, u.retread_cost, u.casing_value, u.turnaround_days,
       u.previous_pattern_name, u.pattern_name, u.retread_count, u.casing_rejected, u.proceeds,
       u.inspection_id, u.inspection_state, u.measurements, u.anatomy, u.orientation_known,
       u.pressure_kpa, u.pressure_temperature, u.damage_flag, u.damage_type, u.wear_pattern, u.note,
       u.void_reason, u.voided_by_name, u.voided_at, u.fitment_differs, u.from_depot_name
  FROM (
  -- Events. The four movement types are left out: the fitment rows below
  -- tell every move, the fixture's raw fits no event records included, so
  -- reading both would tell a move twice (history spec, Lead's calls 1 and 3;
  -- 000067:80-82). Any other type is an entry under its own name, so a type
  -- added later is not silently missing.
  SELECT e.tenant_id, e.tyre_id, 'event:' || e.id AS entry_id, k.kind,
         e.occurred_at, e.recorded_at,
         -- created_by, not actor_id: the movement functions never set the
         -- latter, and the former defaults to the bound actor (history spec,
         -- Lead's call 9,
         -- 000017:266-271).
         e.created_by AS recorded_by,
         CASE WHEN e.type = 'RECEIVED' THEN rd.name
              WHEN e.type = 'RETURNED' AND j.id IS NOT NULL THEN jd.name
              WHEN e.type = 'SCRAPPED' AND j.casing_accepted IS FALSE THEN jd.name
              ELSE pd.name END AS depot_name,
         CASE WHEN e.type = 'RECEIVED' THEN rc.invoice_number END AS invoice_number,
         CASE WHEN e.type = 'BRANDED' THEN e.payload ->> 'display_code' END AS display_code,
         CASE WHEN e.type = 'BRANDED' THEN COALESCE(pl.marked, false) END AS marked,
         -- Each NULL in this arm is cast to fix its column's type, since UNION
         -- resolves untyped NULLs pairwise from the left.
         NULL::text AS fleet_number, NULL::text AS position_code,
         NULL::text AS from_fleet_number, NULL::text AS from_position_code,
         CASE WHEN k.kind = 'RETREAD_RETURNED' THEN j.post_tread_mm END AS tread_mm,
         NULL::bigint AS odometer_km, NULL::bigint AS distance_km,
         NULL::app.distance_provenance AS distance_source,
         NULL::app.mount_orientation AS mount_orientation, NULL::text AS removal_reason,
         -- A return to stock and a transfer have no reason of their own, so
         -- the event's reason is the back-date reason (000067:1160-1166).
         CASE WHEN k.kind NOT IN ('RETURNED_TO_STOCK', 'TRANSFERRED') THEN e.reason END AS reason,
         CASE WHEN k.kind IN ('RETURNED_TO_STOCK', 'TRANSFERRED') THEN e.reason END AS backdate_reason,
         CASE WHEN e.type = 'RETURNED' THEN j.report_reference
              WHEN e.type = 'SCRAPPED' AND j.casing_accepted IS FALSE THEN j.report_reference
              END AS report_reference,
         CASE WHEN k.kind = 'RETREAD_RETURNED' THEN j.retread_cost END AS retread_cost,
         -- A scrap carries a casing value only as a rejection, and the
         -- rejection is the job's own answer, not the event's naming of it
         -- (BR-VAL-004); its retreader and report above follow the same rule.
         CASE WHEN k.kind = 'RETREAD_RETURNED' THEN cv.value
              WHEN e.type = 'SCRAPPED' AND j.casing_accepted IS FALSE THEN cv.value END AS casing_value,
         CASE WHEN k.kind = 'RETREAD_RETURNED' THEN j.turnaround_days END AS turnaround_days,
         CASE WHEN k.kind = 'RETREAD_RETURNED' THEN pp.name END AS previous_pattern_name,
         CASE WHEN k.kind = 'RETREAD_RETURNED' THEN np.name END AS pattern_name,
         CASE WHEN k.kind = 'RETREAD_RETURNED' THEN pl.retread_count END AS retread_count,
         CASE WHEN e.type = 'SCRAPPED' THEN j.casing_accepted IS FALSE END AS casing_rejected,
         e.proceeds,
         NULL::uuid AS inspection_id, NULL::app.inspection_state AS inspection_state,
         NULL::numeric[] AS measurements, NULL::app.tread_position[] AS anatomy,
         NULL::boolean AS orientation_known, NULL::int AS pressure_kpa,
         NULL::app.temperature_state AS pressure_temperature, NULL::boolean AS damage_flag,
         NULL::text AS damage_type, NULL::text AS wear_pattern, NULL::text AS note,
         NULL::text AS void_reason, NULL::text AS voided_by_name, NULL::timestamptz AS voided_at,
         NULL::boolean AS fitment_differs,
         -- A transfer's origin; its destination is depot_name (FR-FIT-011).
         CASE WHEN e.type = 'TRANSFERRED' THEN fd.name END AS from_depot_name
    FROM app.tyre_event e
    -- RETURNED is two kinds, split on its job: a return from the retreader
    -- cites one and a return to stock does not (history spec, Lead's call 4,
    -- 000067:1162-1166, 1539-1547). ->> reads a JSON null as NULL, so a
    -- breakdown dispatch's "retread_job_id": null cites no job.
    CROSS JOIN LATERAL (SELECT CASE WHEN e.type <> 'RETURNED' THEN e.type
                                    WHEN e.payload ->> 'retread_job_id' IS NOT NULL THEN 'RETREAD_RETURNED'
                                    ELSE 'RETURNED_TO_STOCK' END AS kind) k
    -- A payload value that does not cast reads as absent rather than failing
    -- every read of the tyre: app_rw holds INSERT on tyre_event (red team M7).
    CROSS JOIN LATERAL (SELECT
         CASE WHEN pg_input_is_valid(e.payload ->> 'depot_id', 'uuid')
              THEN (e.payload ->> 'depot_id')::uuid END AS depot_id,
         CASE WHEN pg_input_is_valid(e.payload ->> 'from_depot_id', 'uuid')
              THEN (e.payload ->> 'from_depot_id')::uuid END AS from_depot_id,
         CASE WHEN pg_input_is_valid(e.payload ->> 'retread_job_id', 'uuid')
              THEN (e.payload ->> 'retread_job_id')::uuid END AS job_id,
         CASE WHEN pg_input_is_valid(e.payload ->> 'pattern_id', 'uuid')
              THEN (e.payload ->> 'pattern_id')::uuid END AS pattern_id,
         CASE WHEN pg_input_is_valid(e.payload ->> 'previous_pattern_id', 'uuid')
              THEN (e.payload ->> 'previous_pattern_id')::uuid END AS previous_pattern_id,
         CASE WHEN pg_input_is_valid(e.payload ->> 'marked', 'boolean')
              THEN (e.payload ->> 'marked')::boolean END AS marked,
         CASE WHEN pg_input_is_valid(e.payload ->> 'retread_count', 'integer')
              THEN (e.payload ->> 'retread_count')::int END AS retread_count) pl
    LEFT JOIN app.tyre t          ON t.id = e.tyre_id
    LEFT JOIN app.tyre_receipt rc ON rc.id = t.receipt_id
    LEFT JOIN app.depot rd        ON rd.id = rc.depot_id
    LEFT JOIN app.depot pd        ON pd.id = pl.depot_id
    LEFT JOIN app.depot fd        ON fd.id = pl.from_depot_id
    -- The job whose return the event records: the event's tyre's, returned
    -- with the answer the event's type gives, and stamped in the event's
    -- transaction, as the return writes both (retread_job_returns_once,
    -- 000071). A job planted already returned has no update stamp, so its
    -- insert's stands in.
    LEFT JOIN app.retread_job j   ON j.id = pl.job_id AND j.tyre_id = e.tyre_id
                                 AND j.returned_at IS NOT NULL
                                 AND e.type IN ('RETURNED', 'SCRAPPED')
                                 AND j.casing_accepted = (e.type = 'RETURNED')
                                 AND e.recorded_at = COALESCE(j.updated_at, j.created_at)
    LEFT JOIN app.depot jd        ON jd.id = j.retreader_depot_id
    -- The valuation citing the job, never tyre.casing_value, a current
    -- figure; a rejection's zero is such a row (FR-FIT-022, BR-VAL-004,
    -- history spec, Lead's call 5).
    LEFT JOIN LATERAL (SELECT cv0.value FROM app.casing_valuation cv0
                        WHERE cv0.tenant_id = e.tenant_id AND cv0.tyre_id = e.tyre_id
                          AND cv0.retread_job_id = j.id
                        ORDER BY cv0.recorded_at DESC, cv0.id LIMIT 1) cv ON true
    -- Both patterns from the payload (U227); an event older than 000062 has
    -- neither key, so its returning pattern is the job's and its outgoing one
    -- is absent, never guessed (history spec, Lead's call 6).
    LEFT JOIN app.tyre_pattern pp ON pp.id = pl.previous_pattern_id
    LEFT JOIN app.tyre_pattern np ON np.id = COALESCE(pl.pattern_id, j.new_pattern_id)
   WHERE e.type NOT IN ('FITTED', 'REFITTED', 'REMOVED', 'ROTATED')

  UNION ALL

  -- Openings. A rotation closes a fitment with 'rotation' and opens one for
  -- the same tyre at that instant (000067:1018-1067), so an opening with such
  -- a partner is the ROTATED entry and carries the closed stretch's
  -- odometer, distance and provenance (FR-FIT-009, history spec, Lead's
  -- calls 2 and 19).
  SELECT f.tenant_id, f.tyre_id, 'fit:' || f.id,
         CASE WHEN c.id IS NULL THEN 'FITTED' ELSE 'ROTATED' END,
         f.fitted_at, f.created_at, f.created_by,
         NULL, NULL, NULL, NULL,
         v.fleet_number, p.code, cv.fleet_number, cp.code,
         f.fitted_tread_mm,
         CASE WHEN c.id IS NULL THEN f.fitted_odometer ELSE c.removed_odometer END,
         c.distance_km, c.distance_source,
         CASE WHEN c.id IS NULL THEN f.mount_orientation END,
         NULL, NULL,
         -- A fit's back-date reason is its event's reason; a rotation's
         -- reason is 'rotation', so its back-date reason rides in the payload
         -- (FR-FIT-016, 000067:498-509, 1085-1099).
         CASE WHEN oe.type = 'ROTATED' THEN oe.payload ->> 'backdate_reason' ELSE oe.reason END,
         NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
         NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
         NULL
    FROM app.fitment f
    JOIN app.vehicle v  ON v.id = f.vehicle_id
    JOIN app.position p ON p.id = f.position_id
    LEFT JOIN LATERAL (SELECT c0.id, c0.vehicle_id, c0.position_id, c0.removed_odometer,
                              c0.distance_km, c0.distance_source
                         FROM app.fitment c0
                        WHERE c0.tenant_id = f.tenant_id AND c0.tyre_id = f.tyre_id AND c0.id <> f.id
                          AND c0.removal_reason = 'rotation' AND c0.removed_at = f.fitted_at
                        ORDER BY c0.fitted_at DESC, c0.id LIMIT 1) c ON true
    LEFT JOIN app.vehicle cv  ON cv.id = c.vehicle_id
    LEFT JOIN app.position cp ON cp.id = c.position_id
    LEFT JOIN LATERAL (SELECT e0.type, e0.reason, e0.payload FROM app.tyre_event e0
                        WHERE e0.tenant_id = f.tenant_id AND e0.tyre_id = f.tyre_id
                          AND e0.type IN ('FITTED', 'REFITTED', 'ROTATED')
                          AND e0.payload ->> 'fitment_id' = f.id::text
                        ORDER BY e0.recorded_at, e0.id LIMIT 1) oe ON true

  UNION ALL

  -- Closures. The rotation rule from its other end: a row closed with
  -- 'rotation' is left out exactly when the same tyre opened a fitment at
  -- that instant, so a removal a user labelled 'rotation' still shows and
  -- nothing is dropped (history spec, Lead's call 2).
  SELECT f.tenant_id, f.tyre_id, 'removal:' || f.id, 'REMOVED',
         -- The closure's recorder, none for a row planted already closed
         -- (history spec, section 1); its stamp falls back to the insert's.
         f.removed_at, COALESCE(f.updated_at, f.created_at), f.updated_by,
         NULL, NULL, NULL, NULL,
         v.fleet_number, p.code, NULL, NULL,
         f.removed_tread_mm, f.removed_odometer, f.distance_km, f.distance_source, NULL,
         f.removal_reason, NULL,
         -- The removal's reason is its own, so the back-date reason rides in
         -- the payload (000067:656-665).
         re.payload ->> 'backdate_reason',
         NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
         NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
         NULL
    FROM app.fitment f
    JOIN app.vehicle v  ON v.id = f.vehicle_id
    JOIN app.position p ON p.id = f.position_id
    LEFT JOIN LATERAL (SELECT e0.payload FROM app.tyre_event e0
                        WHERE e0.tenant_id = f.tenant_id AND e0.tyre_id = f.tyre_id
                          AND e0.type = 'REMOVED'
                          AND e0.payload ->> 'fitment_id' = f.id::text
                        ORDER BY e0.recorded_at, e0.id LIMIT 1) re ON true
   WHERE f.removed_at IS NOT NULL
     AND NOT (f.removal_reason = 'rotation'
              AND EXISTS (SELECT 1 FROM app.fitment o
                           WHERE o.tenant_id = f.tenant_id AND o.tyre_id = f.tyre_id
                             AND o.id <> f.id AND o.fitted_at = f.removed_at))

  UNION ALL

  -- Readings, filed under the tyre the row names, as valuation reads them
  -- (000050:126): the driver's eyes are the record, so a reading the fitment
  -- record does not explain is kept and flagged where capture raised
  -- FR-OFF-016 on it (history spec, Lead's call 18, 000060:1170-1185).
  SELECT r.tenant_id, r.tyre_id, 'reading:' || r.id, 'READING',
         -- Ordered by the inspection's submitted_at, then received_at (history
         -- spec, Lead's call 7).
         i.submitted_at, i.received_at, i.user_id,
         NULL, NULL, NULL, NULL,
         v.fleet_number, p.code, NULL, NULL,
         -- The stored governing value; nothing here computes a minimum
         -- (rule 4, CR-011).
         r.governing_tread_mm,
         NULL, NULL, NULL, NULL, NULL, NULL, NULL,
         NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
         i.id, i.state, m.measurements, m.anatomy, m.orientation_known,
         r.pressure_kpa, r.pressure_temperature, r.damage_flag, r.damage_type, r.wear_pattern, r.note,
         -- A voided inspection's readings stay, marked with the void's reason,
         -- who and when (FR-INS-012 as amended, U248).
         CASE WHEN i.state = 'VOIDED' THEN i.void_reason END,
         CASE WHEN i.state = 'VOIDED' THEN vb.display_name END,
         CASE WHEN i.state = 'VOIDED' THEN i.updated_at END,
         EXISTS (SELECT 1 FROM app.inspection_warning w
                  WHERE w.tenant_id = r.tenant_id AND w.inspection_id = r.inspection_id
                    AND w.reading_id = r.id AND w.warning_code = 'FR-OFF-016'),
         NULL
    FROM app.reading r
    JOIN app.inspection i ON i.id = r.inspection_id
    JOIN app.vehicle v    ON v.id = r.vehicle_id
    JOIN app.position p   ON p.id = r.position_id
    LEFT JOIN app.app_user vb ON vb.id = i.updated_by
    CROSS JOIN LATERAL (
         SELECT array_agg(rm.tread_mm ORDER BY rm.ordinal) AS measurements,
                array_agg(rm.position ORDER BY rm.ordinal) AS anatomy,
                bool_and(rm.orientation_known) AS orientation_known
           FROM app.reading_measurement rm
          WHERE rm.reading_id = r.id) m
   WHERE r.tyre_id IS NOT NULL
  ) u
  LEFT JOIN app.app_user ub ON ub.id = u.recorded_by;
