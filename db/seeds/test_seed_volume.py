import os
import re
import subprocess
import sys
import tempfile
import unittest
from collections import defaultdict

from tenant_library import UNITS, build

GENERATOR = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "gen_seed_volume.py"
)
MEASUREMENT = re.compile(
    r"md5\('(sbvol-rd\d+-\d+-sbvol-([ht])\w+-(\w+))'\)::uuid,(\d),'(\w+)',[\d.]+,(true|false),"
)
UNIT_CODES = {"h": "HORSE_6X4", "t": "TRAILER_2AXLE"}
OUTER_FIRST = ("OUTER", "CENTRE", "INNER")
INNER_FIRST = ("INNER", "CENTRE", "OUTER")


def side_of(letter, code):
    axles = next(u.axles for u in UNITS if u.code == UNIT_CODES[letter])
    return {str(p["own"]): p["side"] for p in build(axles)}.get(code)


class VolumeTenant(unittest.TestCase):
    def test_each_reading_is_one_the_app_or_an_old_load_writes(self):
        with tempfile.TemporaryDirectory() as folder:
            subprocess.run(
                [sys.executable, GENERATOR, "small"],
                cwd=folder,
                check=True,
                stdout=subprocess.DEVNULL,
            )
            with open(
                os.path.join(folder, "006_seed_volume.sql"), encoding="utf-8"
            ) as f:
                sql = f.read()
        readings = defaultdict(dict)
        for m in MEASUREMENT.finditer(sql):
            key, letter, code, ordinal, position, known = m.groups()
            readings[(key, side_of(letter, code), known)][ordinal] = position
        stored = {
            (side, known, tuple(position for _, position in sorted(places.items())))
            for (_, side, known), places in readings.items()
        }
        self.assertEqual(
            stored,
            {
                ("LEFT", "true", OUTER_FIRST),
                ("RIGHT", "true", INNER_FIRST),
                ("LEFT", "false", OUTER_FIRST),
                ("RIGHT", "false", OUTER_FIRST),
                (None, "false", OUTER_FIRST),
            },
        )


if __name__ == "__main__":
    unittest.main()
