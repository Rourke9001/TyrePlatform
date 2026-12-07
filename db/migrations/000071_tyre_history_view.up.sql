-- ============================================================================
--  One tyre's history, every entry recorded about it (TYRE-287)
--  Implements: FR-TYR-015, FR-RPT-030 (the record; the report face is
--  TYRE-320's). Design: docs/superpowers/specs/2026-12-07-tyre-history-view-and-screen-design.md
-- ============================================================================
-- A read view, and the two guards that keep a return's figures fixed (rule
-- 3, U275, U276); no table, grant or write. Suite section 87 pins them. It is an
-- invoker view carrying tenant_id (db/CLAUDE.md, Adding a view), so the
-- record is assembled once, here, and the API and TYRE-320's report both
-- read it.

-- A returned job is final. The return's entry reads its tread and cost live
-- from the job, which is their only store and the store its turnaround is
-- computed from; app_rw keeps UPDATE for the return itself (suite check 4).
-- Any change to a returned row is refused, from any role.
CREATE FUNCTION app.retread_job_returns_once() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  IF OLD.returned_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'a returned retread job cannot be changed',
      HINT    = 'a retread job is final once its return is logged (rule 3, U275)';
  END IF;
  -- The dispatch is on record in its event, so an open job moves only by the
  -- return's columns (U276). The whole row is compared, so a column added
  -- later is frozen by default; the stamps are excluded, as 000040 does.
  IF (to_jsonb(NEW) - 'returned_at' - 'casing_accepted' - 'report_reference' - 'retread_cost'
                    - 'post_tread_mm' - 'casing_value' - 'new_pattern_id' - 'turnaround_days'
                    - 'updated_at' - 'updated_by')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'returned_at' - 'casing_accepted' - 'report_reference' - 'retread_cost'
                    - 'post_tread_mm' - 'casing_value' - 'new_pattern_id' - 'turnaround_days'
                    - 'updated_at' - 'updated_by') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'an open retread job''s dispatch cannot be changed',
      HINT    = 'an open job changes only in its return''s columns (rule 3, U276)';
  END IF;
  -- A return is final, so it lands only after the writes
  -- app.log_retread_return makes before it (000067:1520-1568): an event of
  -- its answer citing the job, recorded in this transaction, the tyre gone
  -- from the retreader, and a valuation citing the job. Their content is
  -- not compared, so a raw session that writes all three lands its return.
  IF NEW.returned_at IS NOT NULL AND (
       NOT EXISTS (
         SELECT 1 FROM app.tyre_event e
          WHERE e.tenant_id = OLD.tenant_id AND e.tyre_id = OLD.tyre_id
            AND e.type::text = CASE WHEN NEW.casing_accepted THEN 'RETURNED' ELSE 'SCRAPPED' END
            AND e.payload ->> 'retread_job_id' = OLD.id::text
            AND e.recorded_at = transaction_timestamp())
       OR EXISTS (
         SELECT 1 FROM app.tyre t
          WHERE t.tenant_id = OLD.tenant_id AND t.id = OLD.tyre_id AND t.state = 'AT_RETREADER')
       OR NOT EXISTS (
         SELECT 1 FROM app.casing_valuation cv
          WHERE cv.tenant_id = OLD.tenant_id AND cv.tyre_id = OLD.tyre_id
            AND cv.retread_job_id = OLD.id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'a retread job is returned only with its return''s event, tyre move and casing valuation',
      HINT    = 'log the return through app.log_retread_return (FR-FIT-021)';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION app.retread_job_returns_once() FROM PUBLIC, app_rw;

CREATE TRIGGER retread_job_returns_once
BEFORE UPDATE ON app.retread_job
FOR EACH ROW EXECUTE FUNCTION app.retread_job_returns_once();

-- One valuation cites a job: the one its return wrote, which the return's
-- entry reads (FR-FIT-022, BR-VAL-004). app_rw keeps INSERT, recorded_at
-- included, so without this a later row would stand in for it.
CREATE UNIQUE INDEX casing_valuation_one_per_job
  ON app.casing_valuation (tenant_id, retread_job_id) WHERE retread_job_id IS NOT NULL;

CREATE VIEW app.v_tyre_history WITH (security_invoker = true) AS
SELECT u.tenant_id, u.tyre_id, u.entry_id, u.kind, u.occurred_at, u.recorded_at,
       -- Orders entries that share both stamps: a receipt and its marking
       -- are one transaction, and a removal comes before what follows it at
       -- the same instant. entry_id settles the rest (spec, Lead's call 8).
       CASE u.kind WHEN 'RECEIVED' THEN 1 WHEN 'BRANDED' THEN 2 WHEN 'REMOVED' THEN 3
                   WHEN 'SENT_FOR_RETREAD' THEN 4 WHEN 'SENT_TO_BREAKDOWN_SUPPLIER' THEN 4
                   WHEN 'RETREAD_RETURNED' THEN 5 WHEN 'RETURNED_TO_STOCK' THEN 5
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
       u.void_reason, u.voided_by_name, u.voided_at, u.fitment_differs
  FROM (
  -- Events. The four movement types are left out: the fitment rows below
  -- tell every move, the fixture's raw fits no event records included, so
  -- reading both would tell a move twice (spec, Lead's calls 1 and 3;
  -- 000067:80-82). Any other type is an entry under its own name, so a type
  -- added later is not silently missing.
  SELECT e.tenant_id, e.tyre_id, 'event:' || e.id AS entry_id, k.kind,
         e.occurred_at, e.recorded_at,
         -- created_by, not actor_id: the movement functions never set the
         -- latter, and the former defaults to the bound actor (Lead's call 9,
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
         -- A return to stock has no reason of its own, so its event's reason
         -- is the back-date reason (000067:1160-1166).
         CASE WHEN k.kind <> 'RETURNED_TO_STOCK' THEN e.reason END AS reason,
         CASE WHEN k.kind = 'RETURNED_TO_STOCK' THEN e.reason END AS backdate_reason,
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
         NULL::boolean AS fitment_differs
    FROM app.tyre_event e
    -- RETURNED is two kinds, split on its job: a return from the retreader
    -- cites one and a return to stock does not (Lead's call 4,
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
    -- The job whose return the event records: the event's tyre's, returned
    -- with the answer the event's type gives, and stamped in the event's
    -- transaction, as the return writes both (the guard above). A job planted
    -- already returned has no update stamp, so its insert's stands in.
    LEFT JOIN app.retread_job j   ON j.id = pl.job_id AND j.tyre_id = e.tyre_id
                                 AND j.returned_at IS NOT NULL
                                 AND e.type IN ('RETURNED', 'SCRAPPED')
                                 AND j.casing_accepted = (e.type = 'RETURNED')
                                 AND e.recorded_at = COALESCE(j.updated_at, j.created_at)
    LEFT JOIN app.depot jd        ON jd.id = j.retreader_depot_id
    -- The valuation citing the job, never tyre.casing_value, a current
    -- figure; a rejection's zero is such a row (FR-FIT-022, BR-VAL-004,
    -- Lead's call 5).
    LEFT JOIN LATERAL (SELECT cv0.value FROM app.casing_valuation cv0
                        WHERE cv0.tenant_id = e.tenant_id AND cv0.tyre_id = e.tyre_id
                          AND cv0.retread_job_id = j.id
                        ORDER BY cv0.recorded_at DESC, cv0.id LIMIT 1) cv ON true
    -- Both patterns from the payload (U227); an event older than 000062 has
    -- neither key, so its returning pattern is the job's and its outgoing one
    -- is absent, never guessed (Lead's call 6).
    LEFT JOIN app.tyre_pattern pp ON pp.id = pl.previous_pattern_id
    LEFT JOIN app.tyre_pattern np ON np.id = COALESCE(pl.pattern_id, j.new_pattern_id)
   WHERE e.type NOT IN ('FITTED', 'REFITTED', 'REMOVED', 'ROTATED')

  UNION ALL

  -- Openings. A rotation closes a fitment with 'rotation' and opens one for
  -- the same tyre at that instant (000067:1018-1067), so an opening with such
  -- a partner is the ROTATED entry and carries the closed stretch's
  -- odometer, distance and provenance (FR-FIT-009, Lead's calls 2 and 19).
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
         NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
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
  -- nothing is dropped (Lead's call 2).
  SELECT f.tenant_id, f.tyre_id, 'removal:' || f.id, 'REMOVED',
         -- The closure's recorder, none for a row planted already closed
         -- (spec section 1); its stamp falls back to the insert's.
         f.removed_at, COALESCE(f.updated_at, f.created_at), f.updated_by,
         NULL, NULL, NULL, NULL,
         v.fleet_number, p.code, NULL, NULL,
         f.removed_tread_mm, f.removed_odometer, f.distance_km, f.distance_source, NULL,
         f.removal_reason, NULL,
         -- The removal's reason is its own, so the back-date reason rides in
         -- the payload (000067:656-665).
         re.payload ->> 'backdate_reason',
         NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
         NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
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
  -- FR-OFF-016 on it (Lead's call 18, 000060:1170-1185).
  SELECT r.tenant_id, r.tyre_id, 'reading:' || r.id, 'READING',
         -- Ordered by the inspection's submitted_at, then received_at (Lead's
         -- call 7).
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
                    AND w.reading_id = r.id AND w.warning_code = 'FR-OFF-016')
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
