CREATE OR REPLACE FUNCTION app.provision_catalogue(p_payload jsonb)
 RETURNS TABLE(section text, inserted integer)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tid   uuid := app.current_tenant_id();
  today date := (now() AT TIME ZONE 'UTC')::date;
  r     record;
  lbl   text;
  nm    text;
  val   text;
  bname text;
  which text;
  prev  bigint;
  sz    uuid;
  br    uuid;
  amt   numeric;
  eff   date;
  extra text;
  n_sizes     int := 0;
  n_brands    int := 0;
  n_patterns  int := 0;
  n_estimates int := 0;
  n_prices    int := 0;
BEGIN
  IF tid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = 'a catalogue load needs app.tenant_id bound to the fleet it loads into';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.tenant t WHERE t.id = tid) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('app.tenant_id %s names no fleet', tid);
  END IF;
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = 'a catalogue file is one JSON object of sections: sizes, brands, patterns, casing_estimates and price_list';
  END IF;
  SELECT min(k.key) INTO extra FROM jsonb_object_keys(p_payload) AS k(key)
   WHERE k.key NOT IN ('sizes', 'brands', 'patterns', 'casing_estimates', 'price_list');
  IF extra IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%L is not a section; the sections are sizes, brands, patterns, casing_estimates and price_list', extra);
  END IF;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'sizes', ARRAY['name', 'construction']) f LOOP
    lbl := format('sizes row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'name', lbl, true);
    val := app.catalogue_file_text(r.rw, 'construction', lbl, false);
    IF val NOT IN ('RADIAL', 'CROSS_PLY') THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: construction is RADIAL or CROSS_PLY, not %L', lbl, val);
    END IF;
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'sizes') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'name' = nm;
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the name %L repeats sizes row %s; a file names each entry once', lbl, nm, prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.tyre_size s WHERE s.tenant_id = tid AND s.name = nm) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet already has the size %L; a load adds rows and never changes one', lbl, nm);
    END IF;
    INSERT INTO app.tyre_size (tenant_id, name, construction, created_by)
    VALUES (tid, nm, val, app.current_actor_id());
    n_sizes := n_sizes + 1;
  END LOOP;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'brands', ARRAY['name']) f LOOP
    lbl := format('brands row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'name', lbl, true);
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'brands') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'name' = nm;
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the name %L repeats brands row %s; a file names each entry once', lbl, nm, prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.tyre_brand b WHERE b.tenant_id = tid AND b.name = nm) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet already has the brand %L; a load adds rows and never changes one', lbl, nm);
    END IF;
    INSERT INTO app.tyre_brand (tenant_id, name, created_by) VALUES (tid, nm, app.current_actor_id());
    n_brands := n_brands + 1;
  END LOOP;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'patterns', ARRAY['name', 'brand', 'applies_to']) f LOOP
    lbl := format('patterns row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'name', lbl, true);
    val := app.catalogue_file_text(r.rw, 'applies_to', lbl, true);
    IF val NOT IN ('NEW', 'RETREAD', 'BOTH') THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: applies_to is NEW, RETREAD or BOTH, not %L', lbl, val);
    END IF;
    bname := app.catalogue_file_text(r.rw, 'brand', lbl, false);
    br := NULL;
    IF bname IS NOT NULL THEN
      SELECT b.id INTO br FROM app.tyre_brand b WHERE b.tenant_id = tid AND b.name = bname;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'TY024',
          MESSAGE = format('%s: this fleet has no brand named %L', lbl, bname);
      END IF;
    END IF;
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'patterns') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'name' = nm;
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the name %L repeats patterns row %s; a file names each entry once', lbl, nm, prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.tyre_pattern p WHERE p.tenant_id = tid AND p.name = nm) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet already has the pattern %L; a load adds rows and never changes one', lbl, nm);
    END IF;
    INSERT INTO app.tyre_pattern (tenant_id, name, brand_id, applies_to, created_by)
    VALUES (tid, nm, br, val, app.current_actor_id());
    n_patterns := n_patterns + 1;
  END LOOP;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'casing_estimates',
                                          ARRAY['size', 'estimated_value', 'effective_from']) f LOOP
    lbl := format('casing_estimates row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'size', lbl, true);
    SELECT s.id INTO sz FROM app.tyre_size s WHERE s.tenant_id = tid AND s.name = nm;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet has no size named %L', lbl, nm);
    END IF;
    amt := app.catalogue_file_money(r.rw, 'estimated_value', lbl);
    eff := app.catalogue_file_date(r.rw, 'effective_from', lbl);
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'casing_estimates') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'size' = nm
       AND e.value ->> 'effective_from' = r.rw ->> 'effective_from';
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L effective %s repeats casing_estimates row %s',
                         lbl, nm, to_char(eff, 'YYYY-MM-DD'), prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.casing_estimate_by_size e
                WHERE e.tenant_id = tid AND e.size_id = sz AND e.effective_from = eff) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L already has a casing estimate effective %s; a change is a new row with a later effective_from',
                         lbl, nm, to_char(eff, 'YYYY-MM-DD'));
    END IF;
    IF eff < today AND EXISTS (SELECT 1 FROM app.casing_estimate_by_size e
                                WHERE e.tenant_id = tid AND e.size_id = sz) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L already has a casing estimate, so a new one is dated today (UTC) or later; one effective %s would re-price valuations already computed',
                         lbl, nm, to_char(eff, 'YYYY-MM-DD'));
    END IF;
    IF eff < today AND EXISTS (SELECT 1 FROM app.tyre t WHERE t.tenant_id = tid AND t.size_id = sz) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet already holds tyres of the size %L, so its first casing estimate is dated today (UTC) or later; one effective %s would re-price valuations already computed',
                         lbl, nm, to_char(eff, 'YYYY-MM-DD'));
    END IF;
    INSERT INTO app.casing_estimate_by_size (tenant_id, size_id, estimated_value, effective_from, created_by)
    VALUES (tid, sz, amt, eff, app.current_actor_id());
    n_estimates := n_estimates + 1;
  END LOOP;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'price_list',
                                          ARRAY['size', 'brand', 'typical_price', 'effective_from']) f LOOP
    lbl := format('price_list row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'size', lbl, true);
    SELECT s.id INTO sz FROM app.tyre_size s WHERE s.tenant_id = tid AND s.name = nm;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet has no size named %L', lbl, nm);
    END IF;
    bname := app.catalogue_file_text(r.rw, 'brand', lbl, false);
    br := NULL;
    IF bname IS NOT NULL THEN
      SELECT b.id INTO br FROM app.tyre_brand b WHERE b.tenant_id = tid AND b.name = bname;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'TY024',
          MESSAGE = format('%s: this fleet has no brand named %L', lbl, bname);
      END IF;
    END IF;
    amt := app.catalogue_file_money(r.rw, 'typical_price', lbl);
    eff := app.catalogue_file_date(r.rw, 'effective_from', lbl);
    which := CASE WHEN bname IS NULL THEN 'with no brand' ELSE format('for the brand %L', bname) END;
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'price_list') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'size' = nm
       AND e.value ->> 'brand' IS NOT DISTINCT FROM bname
       AND e.value ->> 'effective_from' = r.rw ->> 'effective_from';
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L %s effective %s repeats price_list row %s',
                         lbl, nm, which, to_char(eff, 'YYYY-MM-DD'), prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.tyre_price_list p
                WHERE p.tenant_id = tid AND p.size_id = sz
                  AND p.brand_id IS NOT DISTINCT FROM br AND p.effective_from = eff) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L already has a price %s effective %s; a change is a new row with a later effective_from',
                         lbl, nm, which, to_char(eff, 'YYYY-MM-DD'));
    END IF;
    INSERT INTO app.tyre_price_list (tenant_id, size_id, brand_id, typical_price, effective_from, created_by)
    VALUES (tid, sz, br, amt, eff, app.current_actor_id());
    n_prices := n_prices + 1;
  END LOOP;

  RETURN QUERY VALUES ('sizes', n_sizes), ('brands', n_brands), ('patterns', n_patterns),
                      ('casing_estimates', n_estimates), ('price_list', n_prices);
END $function$;
