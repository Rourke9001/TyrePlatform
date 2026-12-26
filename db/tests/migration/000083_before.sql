INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m83')::uuid, 'Settings Kept', 'settings-kept', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m83-none')::uuid, 'Settings Missing', 'settings-missing', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
VALUES (md5('m83')::uuid, 'duplicate_inspection_min_hours', '9'::jsonb, '-infinity');

INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m83-broken')::uuid, 'Broken Rows', 'broken-rows', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.tyre_size (id, tenant_id, name) VALUES (md5('m83-size')::uuid, md5('m83-broken')::uuid, '315/80R22.5');
INSERT INTO app.tyre_price_list (tenant_id, size_id, typical_price)
VALUES (md5('m83-broken')::uuid, md5('m83-size')::uuid, 'NaN');
INSERT INTO app.depot (id, tenant_id, name) VALUES (md5('m83-depot')::uuid, md5('m83-broken')::uuid, 'Main');
INSERT INTO app.tyre (id, tenant_id, display_code, state, current_depot_id, purchase_price, cost_source) VALUES
  (md5('m83-fitted')::uuid, md5('m83-broken')::uuid, 'M83-FITTED', 'FITTED', md5('m83-depot')::uuid, NULL, 'UNKNOWN'),
  (md5('m83-priced')::uuid, md5('m83-broken')::uuid, 'M83-PRICED', 'IN_STOCK', NULL, 1000.00, 'UNKNOWN'),
  (md5('m83-sourced')::uuid, md5('m83-broken')::uuid, 'M83-SOURCED', 'IN_STOCK', NULL, NULL, 'INVOICE');
INSERT INTO app.retread_job (tenant_id, tyre_id, sent_at, returned_at, casing_accepted)
VALUES (md5('m83-broken')::uuid, md5('m83-priced')::uuid, '2026-01-01', '2026-01-20', true);
INSERT INTO app.exception_rule (tenant_id, code, name, severity, cleared_by, threshold)
SELECT md5('m83-broken')::uuid, 'M83', 'A rule with a threshold', enum_first(NULL::app.severity), enum_first(NULL::app.exception_clearance), '1';
INSERT INTO app.app_user (id, tenant_id, email, display_name, role)
VALUES (md5('m83-actor')::uuid, md5('m83-broken')::uuid, 'm83-actor@example.invalid', 'M83 Actor', 'CONTROLLER');
INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, actor_id)
VALUES (md5('m83-broken')::uuid, md5('m83-priced')::uuid, 'INSPECTED', now(), md5('m83-actor')::uuid);
INSERT INTO app.axle_configuration (id, tenant_id, code, name, axle_count)
VALUES (md5('m83-config')::uuid, md5('m83-broken')::uuid, 'M83', 'Two axles', 2);
INSERT INTO app.vehicle (id, tenant_id, fleet_number, configuration_id, unit_kind)
VALUES (md5('m83-horse')::uuid, md5('m83-broken')::uuid, 'M83-HORSE', md5('m83-config')::uuid, 'HORSE');
INSERT INTO app.position (id, tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
VALUES (md5('m83-position')::uuid, md5('m83-broken')::uuid, md5('m83-config')::uuid, '1', 1, 1, 'STEER', 'LEFT', 'SINGLE', false);
INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer, fitted_tread_mm, distance_km)
VALUES (md5('m83-broken')::uuid, md5('m83-fitted')::uuid, md5('m83-horse')::uuid, md5('m83-position')::uuid, '2026-01-01', 1000, 'NaN', 10);
INSERT INTO app.inspection (id, tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at)
VALUES (md5('m83-inspection')::uuid, md5('m83-broken')::uuid, md5('m83-horse')::uuid, md5('m83-actor')::uuid,
        md5('m83-client')::uuid, '2026-01-02T06:00Z', '2026-01-02T06:05Z');
INSERT INTO app.exception (tenant_id, rule_id, subject_type, subject_id, severity, vehicle_id, is_spare,
                           raised_inspection_id, inspection_id, observed_at)
SELECT r.tenant_id, r.id, 'READING', md5('m83-inspection')::uuid, r.severity, md5('m83-horse')::uuid, false,
       md5('m83-inspection')::uuid, md5('m83-inspection')::uuid, '2026-01-02T06:05Z'
  FROM app.exception_rule r WHERE r.tenant_id = md5('m83-broken')::uuid;
INSERT INTO app.combination (id, tenant_id, motive_vehicle_id)
VALUES (md5('m83-rig')::uuid, md5('m83-broken')::uuid, md5('m83-horse')::uuid);
INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence, descriptor)
VALUES (md5('m83-broken')::uuid, md5('m83-rig')::uuid, md5('m83-horse')::uuid, 1, repeat('x', 201));
INSERT INTO app.tenant_consent (tenant_id, purpose_code, granted, notice_version, occurred_at) VALUES
  (md5('m83-broken')::uuid, 'SERVICE_DELIVERY', true, 'v1', '2026-01-01Z'),
  (md5('m83-broken')::uuid, 'SERVICE_DELIVERY', false, 'v1', '2026-01-01Z');
INSERT INTO app.app_user (email, display_name, role, subject)
VALUES ('m83-platform@example.invalid', 'M83 Platform', 'PLATFORM_ADMIN', md5('m83-subject')::uuid);

INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m83-unset')::uuid, 'Settings Taken Back', 'settings-taken-back', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES
  (md5('m83-unset')::uuid, 'inspection_max_duration_hours', '12', '-infinity'),
  (md5('m83-unset')::uuid, 'inspection_max_duration_hours', 'null', now()),
  (md5('m83-unset')::uuid, 'capture_spares', 'true', now() + interval '1 day');
