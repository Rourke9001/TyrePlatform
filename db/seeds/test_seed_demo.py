import dataclasses
import re
import unittest
from unittest import mock

import gen_seed_configurations
from gen_seed_demo import demo_sql
from gen_seed_fixture import (
    FIXTURE,
    LATEST_SHEET_AT,
    T,
    fixture_body,
    other_tenants_body,
)

BAC = re.compile(r"BAC|Bac|\bbac\b")
DATE = re.compile(r"'(\d{4}-\d{2}-\d{2}[^']*)'")
SHIFTED = re.compile(r"::(date|timestamp|timestamptz) \+ :demo_shift_days\b")
UUID = re.compile(r"'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'")
EMAIL = re.compile(r"[\w.+-]+@[\w.-]+")
SIGN_IN_VARIABLES = [
    f"demo_{stem}_{field}"
    for stem in ("admin", "driver", "controller")
    for field in ("subject", "email")
]


class SeedText(unittest.TestCase):
    def test_an_apostrophe_in_a_setting_stays_inside_its_literal(self):
        labels = [("removal_reason_labels", {"damage": "Driver's damage"})]
        with mock.patch.object(gen_seed_configurations, "CONFIG_DEFAULTS", labels):
            sql = "\n".join(gen_seed_configurations.baseline_lines(T))
        self.assertIn(
            """'removal_reason_labels','{"damage": "Driver''s damage"}'::jsonb""", sql
        )

    def test_an_apostrophe_in_the_branding_stays_inside_its_literal(self):
        names = dataclasses.replace(FIXTURE, branding={"displayName": "Harbour's"})
        sql = "\n".join(fixture_body(names))
        self.assertIn("""'branding','{"displayName": "Harbour''s"}'::jsonb""", sql)

    def test_each_tolerance_goes_to_the_column_it_names(self):
        turned = {"critical_over_pct": 21.0, "warn_under_pct": 11.0}
        with mock.patch.object(
            gen_seed_configurations, "PRESSURE_TOLERANCE_PCT", turned
        ):
            sql = "\n".join(gen_seed_configurations.baseline_lines(T))
        self.assertIn("target_kpa,critical_over_pct,warn_under_pct,effective_from", sql)
        self.assertIn(",800,21.0,11.0,", sql)


class DemoTenant(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sql = demo_sql()
        cls.lines = cls.sql.split("\n")

    def test_names_no_bac(self):
        found = BAC.search(self.sql)
        self.assertIsNone(found, found and self.sql[found.start() - 80 : found.end()])

    def test_no_sign_in_subject(self):
        self.assertNotIn("subject-", self.sql)

    def test_no_branding_row(self):
        self.assertNotIn("'branding'", self.sql)

    def test_one_tenant(self):
        self.assertNotIn("22222222-", self.sql)
        self.assertNotIn("33333333-", self.sql)
        self.assertIn("'Demonstration Fleet','demo','ACTIVE'", self.sql)

    def test_binds_before_tenant_row(self):
        begin = self.sql.index("BEGIN;")
        bind = self.sql.index("set_config('app.tenant_id'")
        tenant = self.sql.index("INSERT INTO app.tenant ")
        self.assertLess(begin, bind)
        self.assertLess(bind, tenant)
        self.assertTrue(self.sql.endswith("COMMIT;\n"))
        self.assertEqual(self.sql.count("COMMIT;"), 1)

    def test_two_operating_groups(self):
        want = (
            "INSERT INTO app.operating_group (id,tenant_id,name) VALUES"
            f" (md5('demo-long-haul')::uuid,'{T}','Long haul'),"
            f"(md5('demo-regional')::uuid,'{T}','Regional');"
        )
        self.assertEqual(self.lines.count(want), 1)
        fixture = "\n".join(fixture_body(FIXTURE))
        self.assertNotIn("app.operating_group", fixture)

    def test_exceptions_raised_last(self):
        raised = [
            i
            for i, line in enumerate(self.lines)
            if "PERFORM app.evaluate_exceptions()" in line
        ]
        self.assertEqual(len(raised), 1)
        last_task = max(
            i
            for i, line in enumerate(self.lines)
            if line.startswith("INSERT INTO app.inspection_task ")
        )
        self.assertLess(last_task, raised[0])
        self.assertLess(raised[0], self.lines.index("COMMIT;"))

    def test_numbers_kept(self):
        fixture = "\n".join(fixture_body(FIXTURE)).split("\n")
        demo = self.sql.split("\n")
        for prefix in ("INSERT INTO app.reading_measurement", "INSERT INTO app.tyre "):
            want = sum(1 for line in fixture if line.startswith(prefix))
            self.assertGreater(want, 0, prefix)
            self.assertEqual(
                sum(1 for line in demo if line.startswith(prefix)), want, prefix
            )

    def test_every_fixture_date_moves(self):
        body = "\n".join(line for line in self.lines if not line.endswith("\\gset"))
        found = list(DATE.finditer(body))
        fixture = "\n".join(fixture_body(FIXTURE))
        self.assertEqual(len(found), len(DATE.findall(fixture)))
        for m in found:
            self.assertRegex(
                body[m.end() : m.end() + 40],
                "^" + SHIFTED.pattern,
                body[m.start() - 60 : m.end() + 40],
            )

    def test_shift_computed_once_after_the_tenant_row(self):
        gset = [
            i
            for i, line in enumerate(self.lines)
            if line.endswith("\\gset") and "demo_shift_days" in line
        ]
        self.assertEqual(len(gset), 1)
        self.assertIn(
            f"- 2 - app.tenant_today(timezone, '{LATEST_SHEET_AT}')",
            self.lines[gset[0]],
        )
        tenant = next(
            i
            for i, line in enumerate(self.lines)
            if line.startswith("INSERT INTO app.tenant ")
        )
        first_use = next(
            i
            for i, line in enumerate(self.lines)
            if ":demo_shift_days" in line and i != gset[0]
        )
        self.assertLess(tenant, gset[0])
        self.assertLess(gset[0], first_use)

    def test_fixture_writes_its_dates_as_written(self):
        fixture = "\n".join(fixture_body(FIXTURE) + other_tenants_body())
        self.assertNotIn("demo_shift_days", fixture)
        self.assertIn(f"'{LATEST_SHEET_AT}'", fixture)

    def test_sign_ins_come_from_variables(self):
        begin = self.sql.index("BEGIN;")
        for var in SIGN_IN_VARIABLES:
            self.assertEqual(self.sql[begin:].count(f":'{var}'"), 1, var)
        emails = EMAIL.findall(self.sql)
        self.assertGreater(len(emails), 0)
        for email in emails:
            self.assertTrue(email.endswith("@example.invalid"), email)

    def test_sign_in_guard_runs_before_begin(self):
        begin = self.lines.index("BEGIN;")
        guard = self.lines.index("\\if :demo_sign_ins_given")
        self.assertLess(guard, begin)
        self.assertLess(
            self.sql.index("needs the sign-in values"), self.sql.index("BEGIN;")
        )
        given = [
            line
            for line in self.lines
            if line.endswith("\\gset") and "demo_sign_ins_given" in line
        ]
        self.assertEqual(len(given), 1)
        for var in SIGN_IN_VARIABLES:
            self.assertIn(f"btrim(:'{var}') <> ''", given[0], var)

    def test_sign_in_guard_refuses_a_blank_value(self):
        begin = self.lines.index("BEGIN;")
        for var in SIGN_IN_VARIABLES:
            defined = self.lines.index(f"\\if :{{?{var}}}")
            self.assertEqual(self.lines[defined + 1], "\\else", var)
            self.assertEqual(self.lines[defined + 2], f"\\set {var} ''", var)
            self.assertEqual(self.lines[defined + 3], "\\endif", var)
            self.assertLess(defined, begin, var)

    def test_horse_handed_over_at_the_load(self):
        trip1 = [line for line in self.lines if "md5('trip1')::uuid" in line]
        self.assertEqual(len(trip1), 1)
        self.assertTrue(
            trip1[0].endswith(
                ",now(),md5('controller1')::uuid,md5('demo-controller')::uuid);"
            ),
            trip1[0],
        )
        handover = [
            i for i, line in enumerate(self.lines) if "md5('demo-trip')" in line
        ]
        self.assertEqual(len(handover), 1)
        line = self.lines[handover[0]]
        for want in (
            "md5('demo-driver')::uuid",
            "now()",
            "md5('demo-controller')::uuid",
            "md5('comb1')::uuid",
        ):
            self.assertIn(want, line)
        self.assertGreater(handover[0], self.lines.index(trip1[0]))
        users = next(
            i
            for i, line in enumerate(self.lines)
            if line.startswith("INSERT INTO app.app_user ") and ":'demo_" in line
        )
        first_trip = next(
            i
            for i, line in enumerate(self.lines)
            if line.startswith("INSERT INTO app.trip ")
        )
        self.assertLess(users, first_trip)

    def test_reset_reaches_only_the_demonstration_tenant(self):
        deletes = [i for i, line in enumerate(self.lines) if line.startswith("DELETE")]
        self.assertEqual(
            [self.lines[i] for i in deletes],
            [
                f"DELETE FROM app.tenant WHERE id = '{T}' AND name = 'Demonstration Fleet';",
            ],
        )
        self.assertNotIn("TRUNCATE", self.sql.upper())
        bind = next(
            i
            for i, line in enumerate(self.lines)
            if "set_config('app.tenant_id'" in line
        )
        tenant = next(
            i
            for i, line in enumerate(self.lines)
            if line.startswith("INSERT INTO app.tenant ")
        )
        for i in deletes:
            self.assertLess(bind, i)
            self.assertLess(i, tenant)
        self.assertEqual(set(UUID.findall(self.sql)), {f"'{T}'"})


if __name__ == "__main__":
    unittest.main()
