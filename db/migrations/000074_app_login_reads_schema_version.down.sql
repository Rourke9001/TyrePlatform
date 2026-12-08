-- 000074 down. Restores 73's state, in which app_login held nothing on
-- public.schema_migrations.

REVOKE SELECT ON public.schema_migrations FROM app_login;
