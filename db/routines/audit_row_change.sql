CREATE OR REPLACE FUNCTION app.audit_row_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  old_row jsonb := to_jsonb(OLD);
  new_row jsonb := to_jsonb(NEW);
  audited jsonb := COALESCE(new_row, old_row);
  entity_column text := COALESCE(TG_ARGV[0], 'id');
  row_tenant uuid;
  entity uuid;
  actor uuid;
  addr inet;
  sess text;
  failed_key text;
BEGIN
  IF NOT (audited ? 'tenant_id') THEN
    RAISE EXCEPTION 'app.audit_row_change: %.% has no tenant_id column',
      TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;
  IF audited ->> entity_column IS NULL THEN
    RAISE EXCEPTION 'app.audit_row_change: %.% row has no value in %, the column its entries are filed under',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, entity_column;
  END IF;
  IF TG_OP = 'UPDATE'
     AND (old_row - 'updated_at' - 'updated_by')
         IS NOT DISTINCT FROM (new_row - 'updated_at' - 'updated_by') THEN
    RETURN NULL;
  END IF;
  row_tenant := (audited ->> 'tenant_id')::uuid;
  entity := (audited ->> entity_column)::uuid;
  actor := app.current_actor_id();
  addr := app.current_source_ip();
  sess := nullif(current_setting('app.session_id', true), '');
  IF TG_OP = 'DELETE' THEN
    -- Deleting a tenant deletes its audit rows too, so an entry filed during that
    -- delete fails this foreign key.
    BEGIN
      INSERT INTO app.audit_log (tenant_id, actor_id, action, entity_type, entity_id,
                                 before, after, source_ip, session_id)
      VALUES (row_tenant, actor, TG_OP, TG_TABLE_NAME, entity, old_row, new_row, addr, sess);
    EXCEPTION WHEN foreign_key_violation THEN
      GET STACKED DIAGNOSTICS failed_key = CONSTRAINT_NAME;
      IF failed_key IS DISTINCT FROM 'audit_log_tenant_id_fkey' THEN
        RAISE;
      END IF;
    END;
  ELSE
    -- An EXCEPTION block costs a subtransaction for each row, so an INSERT or UPDATE
    -- files outside it.
    INSERT INTO app.audit_log (tenant_id, actor_id, action, entity_type, entity_id,
                               before, after, source_ip, session_id)
    VALUES (row_tenant, actor, TG_OP, TG_TABLE_NAME, entity, old_row, new_row, addr, sess);
  END IF;
  RETURN NULL;
END $function$;
