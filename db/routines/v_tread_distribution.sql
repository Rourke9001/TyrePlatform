CREATE OR REPLACE VIEW app.v_tread_distribution WITH (security_invoker = true) AS
WITH counted AS (
         SELECT f.tenant_id,
                CASE
                    WHEN GROUPING(f.fleet_number) = 0 THEN 'VEHICLE'::text
                    WHEN GROUPING(f.depot_name) = 0 THEN 'DEPOT'::text
                    ELSE 'TENANT'::text
                END AS level,
            COALESCE(f.fleet_number, f.depot_name) AS key_name,
                CASE
                    WHEN GROUPING(f.is_spare) = 1 THEN 'ALL'::text
                    WHEN f.is_spare THEN 'SPARE'::text
                    ELSE 'RUNNING'::text
                END AS position_class,
            bnd_1.ordinal AS band_ordinal,
            count(*)::integer AS tyre_count
           FROM app.v_fitted_tread f
             CROSS JOIN LATERAL app.tread_band_list(app.config_for(f.tenant_id, 'tread_bands'::text, (((now() AT TIME ZONE 'UTC'::text)::date + 1)::timestamp without time zone AT TIME ZONE 'UTC'::text))) bnd_1(ordinal, lower_mm, upper_exclusive_mm, label)
          WHERE f.current_tread_mm IS NOT NULL AND f.current_tread_mm >= bnd_1.lower_mm AND (bnd_1.upper_exclusive_mm IS NULL OR f.current_tread_mm < bnd_1.upper_exclusive_mm)
          GROUP BY f.tenant_id, GROUPING SETS ((f.fleet_number), (f.depot_id, f.depot_name), ()), ROLLUP(f.is_spare), bnd_1.ordinal
        )
 SELECT s.tenant_id,
    s.level,
    s.key_name,
    s.position_class,
    bnd.ordinal AS band_ordinal,
    bnd.label AS band_label,
    bnd.lower_mm,
    bnd.upper_exclusive_mm,
    COALESCE(c.tyre_count, 0) AS tyre_count,
    round(COALESCE(c.tyre_count, 0)::numeric * 100.0 / s.tyre_count::numeric, 2) AS pct_of_group,
    s.depot_id
   FROM app.v_tread_summary s
     CROSS JOIN LATERAL app.tread_band_list(app.config_for(s.tenant_id, 'tread_bands'::text, (((now() AT TIME ZONE 'UTC'::text)::date + 1)::timestamp without time zone AT TIME ZONE 'UTC'::text))) bnd(ordinal, lower_mm, upper_exclusive_mm, label)
     LEFT JOIN counted c ON c.tenant_id = s.tenant_id AND c.level = s.level AND NOT c.key_name IS DISTINCT FROM s.key_name AND c.position_class = s.position_class AND c.band_ordinal = bnd.ordinal;
