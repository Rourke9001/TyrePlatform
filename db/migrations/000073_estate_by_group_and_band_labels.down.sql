-- 000073 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-09-15): app.tread_band_list as 000007 defined it, which no later
-- migration altered.

CREATE OR REPLACE FUNCTION app.tread_band_list(p_bands jsonb)
RETURNS TABLE (ordinal int, lower_mm numeric, upper_exclusive_mm numeric, label text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT row_number() OVER (ORDER BY x.lo)::int,
         x.lo,
         lead(x.lo) OVER (ORDER BY x.lo),
         CASE WHEN x.hi IS NULL THEN x.lo::text || 'mm+'
              ELSE x.lo::text || '-' || x.hi::text || 'mm' END
    FROM (SELECT (e->>0)::numeric AS lo, (e->>1)::numeric AS hi
            FROM jsonb_array_elements(p_bands) e) x
$$;
