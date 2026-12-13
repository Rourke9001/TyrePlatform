import re
import unittest

from gen_seed_demo import demo_sql
from gen_seed_fixture import FIXTURE, LATEST_SHEET_AT, T, fixture_body

# Case-sensitive on purpose, because ids are lowercase hex and the fixture's
# strings name BAC in capitals. The readings must never read as findings about
# BAC's vehicles (U92).
BAC = re.compile(r"BAC|Bac|\bbac\b")
DATE = re.compile(r"'(\d{4}-\d{2}-\d{2}[^']*)'")
SHIFTED = re.compile(r"::(date|timestamp|timestamptz) \+ :demo_shift_days\b")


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
            "INSERT INTO app.operating_group (tenant_id,name) VALUES"
            f" ('{T}','Long haul'),('{T}','Regional');"
        )
        self.assertEqual(self.sql.split("\n").count(want), 1)
        fixture = "\n".join(fixture_body(FIXTURE, others=False))
        self.assertNotIn("app.operating_group", fixture)

    def test_numbers_kept(self):
        fixture = "\n".join(fixture_body(FIXTURE, others=False)).split("\n")
        demo = self.sql.split("\n")
        for prefix in ("INSERT INTO app.reading_measurement", "INSERT INTO app.tyre "):
            want = sum(1 for line in fixture if line.startswith(prefix))
            self.assertGreater(want, 0, prefix)
            self.assertEqual(
                sum(1 for line in demo if line.startswith(prefix)), want, prefix
            )

    def test_every_fixture_date_moves(self):
        # The \gset line names the latest sheet to compute the shift.
        body = "\n".join(line for line in self.lines if not line.endswith("\\gset"))
        found = list(DATE.finditer(body))
        fixture = "\n".join(fixture_body(FIXTURE, others=False))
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
        fixture = "\n".join(fixture_body(FIXTURE, others=True))
        self.assertNotIn("demo_shift_days", fixture)
        self.assertIn(f"'{LATEST_SHEET_AT}'", fixture)


if __name__ == "__main__":
    unittest.main()
