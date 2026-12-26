CREATE OR REPLACE PROCEDURE app.enable_tenant_rls(IN tbl regclass)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $procedure$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format($f$
    CREATE POLICY tenant_isolation ON %s
      USING (tenant_id = app.current_tenant_id())
      WITH CHECK (tenant_id = app.current_tenant_id())
  $f$, tbl);
END $procedure$;
