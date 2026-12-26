CREATE OR REPLACE FUNCTION app.dispose_tyre(p_tyre uuid, p_disposal app.tyre_state, p_reason text, p_proceeds numeric, p_occurred timestamp with time zone DEFAULT now())
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  cur     app.tyre_state;
  last_at timestamptz;
  why     text := NULLIF(btrim(COALESCE(p_reason,'')), '');
  paid    numeric(12,2);
BEGIN
  IF p_disposal NOT IN ('SCRAPPED','SOLD','LOST') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a disposal is SCRAPPED, SOLD or LOST';
  END IF;
  SELECT state INTO cur FROM app.tyre WHERE id = p_tyre FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF p_disposal = 'SOLD' AND cur <> 'REMOVED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('a tyre is sold from REMOVED only; this one is %s', cur);
  END IF;
  IF p_disposal IN ('SCRAPPED','LOST') AND cur NOT IN ('IN_STOCK','REMOVED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; close its fitment or log its retread return first', cur);
  END IF;
  IF p_disposal = 'SCRAPPED' AND why IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'a scrap records its reason';
  END IF;
  IF p_disposal = 'SOLD' AND p_proceeds IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'a sale records its proceeds';
  END IF;
  IF p_disposal <> 'SOLD' AND p_proceeds IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'only a sale carries proceeds';
  END IF;
  IF p_proceeds < 0 OR p_proceeds > 9999999999.99 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'the proceeds of a sale are an amount from 0 to 9999999999.99';
  END IF;
  paid := p_proceeds;
  IF p_occurred > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a disposal is recorded as at now or earlier, never in the future';
  END IF;
  SELECT max(e.occurred_at) INTO last_at
    FROM app.tyre_event e WHERE e.tyre_id = p_tyre AND e.to_state IS NOT NULL;
  IF last_at IS NOT NULL AND p_occurred < last_at THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre''s last recorded movement is %s; a disposal cannot predate it', last_at);
  END IF;

  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, proceeds)
  VALUES (app.current_tenant_id(), p_tyre, p_disposal::text, p_occurred,
          cur, p_disposal, why, paid);
  UPDATE app.tyre SET state = p_disposal WHERE id = p_tyre;
END $function$;
