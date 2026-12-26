CREATE OR REPLACE VIEW app.v_tenant_consent_current WITH (security_invoker = true) AS
SELECT DISTINCT ON (tenant_id, purpose_code) tenant_id,
    purpose_code,
    granted,
    notice_version,
    actor_id,
    occurred_at,
    created_at
   FROM app.tenant_consent c
  ORDER BY tenant_id, purpose_code, occurred_at DESC, created_at DESC NULLS LAST, id;
