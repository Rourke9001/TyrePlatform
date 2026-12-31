import datetime as dt
import random
import sys
from typing import NamedTuple

from seed_policy import RETREAD_THRESHOLD_MM, TARGET_KPA
from tenant_library import UNITS, UnitType, build

T3 = "33333333-3333-3333-3333-333333333333"
DRIVER = "md5('sbdriver1')::uuid"
DEPOT = "md5('sbdepot1')::uuid"
PEOPLE = [
    ("sbmanager1", "Sandbox Depot Manager", "DEPOT_MANAGER"),
    ("sbtechnician1", "Sandbox Technician", "TECHNICIAN"),
]
if sys.argv[1:] not in ([], ["small"]):
    sys.exit("usage: gen_seed_volume.py [small]")
SMALL = sys.argv[1:] == ["small"]
RIGS, FORTNIGHTS, LEAST_START_MM = (4, 6, 5) if SMALL else (20, 52, 12)
END = dt.date(2026, 9, 1)
NEW_TREAD_MM = 25.0
KM_PER_FORTNIGHT = 2500
OUTER_FIRST = ["OUTER", "CENTRE", "INNER"]
INNER_FIRST = OUTER_FIRST[::-1]
ORIENTATION_KNOWN_FROM = dt.date(2026, 8, 22)
UNIT_TYPES = {unit.code: unit for unit in UNITS}
WEAR_MM_PER_FORTNIGHT = {
    "STEER": (0.15, 0.30),
    "DRIVE": (0.25, 0.50),
    "TRAILER": (0.20, 0.40),
    "SPARE": (0.0, 0.02),
}
GROOVE_EXTRA_MM = [
    (0, 0, 0),
    (1, 0, 0),
    (0, 0, 1),
    (1, 1, 0),
    (2, 0, 0),
    (0, 0, 2),
    (4, 0, 0),
]
GROOVE_EXTRA_WEIGHTS = [40, 15, 15, 10, 8, 8, 4]
UNDER_INFLATED_SHARE = 0.04

CAPTURE_STARTED = dt.time(5, 38)
CAPTURE_SUBMITTED = dt.time(5, 45)
TYRES_CHANGED = dt.time(6)
REPLACEMENT_FITTED = dt.time(7)

rng = random.Random(247)


class VolumeUnit(NamedTuple):
    key: str
    rig: int
    sequence: int
    descriptor: str
    number: str
    unit_type: UnitType

    @property
    def is_horse(self):
        return self.unit_type.kind == "HORSE"

    @property
    def positions(self):
        running = [
            (str(p["own"]), p["cls"], p["side"]) for p in build(self.unit_type.axles)
        ]
        return [*running, ("S", "SPARE", None)]


def day(d):
    return f"(DATE '{d.isoformat()}' + :days)"


def ts(d, at):
    return (
        f"(TIMESTAMPTZ '{d.isoformat()}T{at:%H:%M}:00Z' + :days * interval '24 hours')"
    )


def n1(x):
    return f"{x:.1f}"


def sqlnull(x):
    return "NULL" if x is None else str(x)


units = []
for rig in range(1, RIGS + 1):
    horse, trailer = UNIT_TYPES["HORSE_6X4"], UNIT_TYPES["TRAILER_2AXLE"]
    units.append(VolumeUnit(f"sbvol-h{rig}", rig, 1, "Horse", f"H{rig:02}", horse))
    for seq, letter, number in ((2, "a", 2 * rig - 1), (3, "b", 2 * rig)):
        units.append(
            VolumeUnit(
                f"sbvol-t{rig}{letter}",
                rig,
                seq,
                f"Link {letter.upper()}",
                f"T{number:02}",
                trailer,
            )
        )

dates = [END - dt.timedelta(days=14 * (FORTNIGHTS - 1 - k)) for k in range(FORTNIGHTS)]
FIRST_FIT = dates[0] - dt.timedelta(days=1)

odo = {u.key: 100000 + u.rig * 1000 for u in units if u.is_horse}
tyres = []
fitments = []
inspections = []
state = {}
serial = 0


def new_tyre(unit, code, fitted_on, fitted_time, fitted_odo, fitted_mm):
    global serial
    serial += 1
    key = f"sbvol-ty{serial}"
    t = dict(
        key=key,
        removed=False,
        price=rng.choice(["4319.91", "3899.00", "4650.50"]),
        casing=rng.choice(["1500.00", "1837.50", "2100.00"]),
        purchased=day(fitted_on - dt.timedelta(days=15)),
    )
    tyres.append(t)
    f = dict(
        tyre=t,
        unit=unit,
        code=code,
        fitted=fitted_on,
        fitted_time=fitted_time,
        fitted_odo=fitted_odo,
        fitted_mm=fitted_mm,
        removed=None,
        removed_odo=None,
        removed_mm=None,
    )
    fitments.append(f)
    return key, f


for u in units:
    for code, cls, _side in u.positions:
        lo, hi = WEAR_MM_PER_FORTNIGHT[cls]
        start = float(rng.randint(LEAST_START_MM, 25))
        key, f = new_tyre(u.key, code, FIRST_FIT, TYRES_CHANGED, odo.get(u.key), start)
        state[(u.key, code)] = dict(
            cls=cls,
            mm=start,
            rate=rng.uniform(lo, hi),
            offs=rng.choices(GROOVE_EXTRA_MM, weights=GROOVE_EXTRA_WEIGHTS)[0],
            tyre=key,
            fit=f,
        )

for k, d in enumerate(dates):
    for r in range(1, RIGS + 1):
        horse = f"sbvol-h{r}"
        if k > 0:
            odo[horse] += KM_PER_FORTNIGHT
        rows = []
        for u in units:
            if u.rig != r:
                continue
            for code, cls, side in u.positions:
                s = state[(u.key, code)]
                if k > 0:
                    s["mm"] = max(0.0, s["mm"] - s["rate"])
                gov = round(s["mm"])
                mm = [min(gov + o, NEW_TREAD_MM) for o in s["offs"]]
                target = TARGET_KPA.get(cls, TARGET_KPA["TRAILER"])
                if rng.random() < UNDER_INFLATED_SHARE:
                    kpa = int(target * (1 - rng.uniform(0.12, 0.25)))
                else:
                    kpa = int(target + rng.gauss(0, 15))
                rows.append((u.key, code, side, s["tyre"], kpa, mm))
                worn = cls != "SPARE" and gov <= RETREAD_THRESHOLD_MM
                if worn and k < FORTNIGHTS - 1:
                    this_odo = odo[horse] if u.is_horse else None
                    s["fit"].update(
                        removed=d, removed_odo=this_odo, removed_mm=float(gov)
                    )
                    s["fit"]["tyre"]["removed"] = True
                    lo, hi = WEAR_MM_PER_FORTNIGHT[cls]
                    key, f = new_tyre(
                        u.key, code, d, REPLACEMENT_FITTED, this_odo, NEW_TREAD_MM
                    )
                    s.update(mm=NEW_TREAD_MM, rate=rng.uniform(lo, hi), tyre=key, fit=f)
        inspections.append((r, k, d, odo[horse], rows))

L = [
    "-- Generated by gen_seed_volume.py; do not hand-edit.",
    "SET search_path = app, public;",
    f"SET app.tenant_id = '{T3}';",
    "BEGIN;",
    f"SELECT app.tenant_today(timezone) - 1 - DATE '{END}' AS days FROM app.tenant WHERE id = '{T3}' \\gset",
    "",
]
L.append(
    f"INSERT INTO app.tyre_size (id,tenant_id,name,construction) VALUES (md5('sbvol-sz1')::uuid,'{T3}','315/80R22.5','RADIAL');"
)
L.append(
    f"INSERT INTO app.tyre_brand (id,tenant_id,name) VALUES (md5('sbvol-br1')::uuid,'{T3}','Sandbox Brand');"
)
L.append(
    f"INSERT INTO app.tyre_pattern (id,tenant_id,name,brand_id) VALUES (md5('sbvol-pt1')::uuid,'{T3}','SBX1',md5('sbvol-br1')::uuid);"
)
L.append("")
for n, (key, name, role) in enumerate(PEOPLE, start=4):
    L.append(
        "INSERT INTO app.app_user (id,tenant_id,email,display_name,staff_number,role)"
    )
    L.append(
        f"  VALUES (md5('{key}')::uuid,'{T3}','{key}@example.invalid','{name}','SBX-{n:04}','{role}');"
    )
    L.append(
        f"INSERT INTO app.user_depot (tenant_id,user_id,depot_id) VALUES ('{T3}',md5('{key}')::uuid,{DEPOT});"
    )
L.append("")
for u in units:
    cur = odo[u.key] if u.is_horse else None
    L.append(
        "INSERT INTO app.vehicle (id,tenant_id,fleet_number,registration,configuration_id,unit_kind,body_type,home_depot_id,current_odometer,status)"
    )
    L.append(
        f"  VALUES (md5('{u.key}')::uuid,'{T3}','SBX-{u.number}','SBX{u.number}GP',md5('{T3}{u.unit_type.code}')::uuid,'{u.unit_type.kind}','Flat deck',{DEPOT},{sqlnull(cur)},'ACTIVE');"
    )
L.append("")
for r in range(1, RIGS + 1):
    L.append(
        f"INSERT INTO app.combination (id,tenant_id,motive_vehicle_id,effective_from) VALUES (md5('sbvol-comb{r}')::uuid,'{T3}',md5('sbvol-h{r}')::uuid,{ts(FIRST_FIT, TYRES_CHANGED)});"
    )
    for u in units:
        if u.rig == r:
            L.append(
                f"INSERT INTO app.combination_member (tenant_id,combination_id,vehicle_id,sequence,descriptor) VALUES ('{T3}',md5('sbvol-comb{r}')::uuid,md5('{u.key}')::uuid,{u.sequence},'{u.descriptor}');"
            )
L.append("")
L.append("CREATE TEMP TABLE sbvol_pos ON COMMIT DROP AS")
L.append("  SELECT v.id AS vehicle_id, p.code, p.id AS position_id")
L.append(
    "    FROM app.vehicle v JOIN app.position p ON p.configuration_id = v.configuration_id"
)
L.append(f"   WHERE v.tenant_id = '{T3}' AND v.fleet_number LIKE 'SBX-%';")
L.append("")
for t in tyres:
    state_ = "REMOVED" if t["removed"] else "FITTED"
    L.append(
        "INSERT INTO app.tyre (id,tenant_id,display_code,size_id,brand_id,pattern_id,status,purchase_date,received_date,purchase_price,cost_source,new_tread_mm,rand_per_mm,casing_value,state)"
    )
    L.append(
        f"  VALUES (md5('{t['key']}')::uuid,'{T3}','{t['key'].upper()}',md5('sbvol-sz1')::uuid,md5('sbvol-br1')::uuid,md5('sbvol-pt1')::uuid,'NEW',{t['purchased']},{t['purchased']},{t['price']},'INVOICE',{n1(NEW_TREAD_MM)},app.rand_per_mm({t['price']},{n1(NEW_TREAD_MM)},{n1(RETREAD_THRESHOLD_MM)}),{t['casing']},'{state_}');"
    )
L.append("INSERT INTO app.tyre_event (tenant_id,tyre_id,type,occurred_at,payload)")
L.append(
    "  SELECT t.tenant_id,t.id,'BRANDED',t.purchase_date::timestamp AT TIME ZONE 'UTC',jsonb_build_object('display_code',t.display_code)"
)
L.append(
    f"    FROM app.tyre t WHERE t.tenant_id = '{T3}' AND t.display_code LIKE 'SBVOL-%';"
)
L.append("")
for f in fitments:
    tkey = f["tyre"]["key"]
    fitted_at = ts(f["fitted"], f["fitted_time"])
    if f["removed"] is None:
        L.append(
            "INSERT INTO app.fitment (tenant_id,tyre_id,vehicle_id,position_id,fitted_at,fitted_odometer,fitted_tread_mm)"
        )
        L.append(
            f"  SELECT '{T3}',md5('{tkey}')::uuid,md5('{f['unit']}')::uuid,p.position_id,{fitted_at},{sqlnull(f['fitted_odo'])},{n1(f['fitted_mm'])}"
        )
    else:
        removed_at = ts(f["removed"], TYRES_CHANGED)
        L.append(
            "INSERT INTO app.fitment (tenant_id,tyre_id,vehicle_id,position_id,fitted_at,fitted_odometer,fitted_tread_mm,removed_at,removed_odometer,removed_tread_mm,removal_reason)"
        )
        L.append(
            f"  SELECT '{T3}',md5('{tkey}')::uuid,md5('{f['unit']}')::uuid,p.position_id,{fitted_at},{sqlnull(f['fitted_odo'])},{n1(f['fitted_mm'])},{removed_at},{sqlnull(f['removed_odo'])},{n1(f['removed_mm'])},'worn_to_threshold'"
        )
    L.append(
        f"    FROM sbvol_pos p WHERE p.vehicle_id = md5('{f['unit']}')::uuid AND p.code = '{f['code']}';"
    )
L.append("")
for r, k, d, horse_odo, rows in inspections:
    ikey = f"sbvol-insp{r}-{k}"
    L.append(
        "INSERT INTO app.inspection (id,tenant_id,vehicle_id,combination_id,user_id,client_uuid,started_at,submitted_at,odometer,device_id,app_version,duration_seconds)"
    )
    L.append(
        f"  VALUES (md5('{ikey}')::uuid,'{T3}',md5('sbvol-h{r}')::uuid,md5('sbvol-comb{r}')::uuid,{DRIVER},md5('sbvol-cli{r}-{k}')::uuid,{ts(d, CAPTURE_STARTED)},{ts(d, CAPTURE_SUBMITTED)},{horse_odo},'seed-volume','0.0.0-volume',420);"
    )
    vals = []
    for ukey, code, _side, tyre, kpa, _mm in rows:
        vals.append(
            f"(md5('sbvol-rd{r}-{k}-{ukey}-{code}')::uuid,md5('{ukey}')::uuid,'{code}',md5('{tyre}')::uuid,{kpa})"
        )
    L.append(
        "INSERT INTO app.reading (id,tenant_id,inspection_id,vehicle_id,position_id,tyre_id,pressure_kpa)"
    )
    L.append(
        f"  SELECT x.id,'{T3}',md5('{ikey}')::uuid,x.vehicle_id,p.position_id,x.tyre_id,x.kpa"
    )
    L.append(
        "    FROM (VALUES " + ",".join(vals) + ") AS x(id,vehicle_id,code,tyre_id,kpa)"
    )
    L.append("    JOIN sbvol_pos p ON p.vehicle_id = x.vehicle_id AND p.code = x.code;")
    mvals = []
    for ukey, code, side, _tyre, _kpa, mm in rows:
        rd = f"md5('sbvol-rd{r}-{k}-{ukey}-{code}')::uuid"
        known = d >= ORIENTATION_KNOWN_FROM and side is not None
        places = INNER_FIRST if known and side == "RIGHT" else OUTER_FIRST
        # Every new lowest measurement makes the database reconcile the reading again,
        # so the lowest goes in first and it happens once.
        for i in sorted(range(3), key=lambda i: (mm[i], i)):
            mvals.append(
                f"('{T3}',{rd},{i + 1},'{places[i]}',{n1(mm[i])},{str(known).lower()},1.0)"
            )
    L.append(
        "INSERT INTO app.reading_measurement (tenant_id,reading_id,ordinal,position,tread_mm,orientation_known,granularity_mm) VALUES"
    )
    L.append("  " + ",\n  ".join(mvals) + ";")
L.append("")
if SMALL:
    L.append(
        "SELECT set_config('app.actor_id', md5('sbcontroller1')::uuid::text, true);"
    )
    L.append(
        f"SELECT app.create_inspection_task(md5('sbvol-h1')::uuid, p_nominee => {DRIVER});"
    )
    L.append(
        f"SELECT app.receive_tyres(jsonb_build_object('quantity',4,'size_id',md5('sbvol-sz1')::uuid,'pattern_id',md5('sbvol-pt1')::uuid,'depot_id',{DEPOT},'new_tread_mm',{n1(NEW_TREAD_MM)}));"
    )
    L.append(
        f"UPDATE app.app_user SET active = false WHERE tenant_id IS DISTINCT FROM '{T3}';"
    )
L.append("SELECT app.evaluate_exceptions();")
L.append("COMMIT;")
open("006_seed_volume.sql", "w", encoding="utf-8", newline="\n").write(
    "\n".join(L) + "\n"
)
print(
    f"volume written: {len(units)} units, {len(tyres)} tyres, {len(fitments)} fitments, {len(inspections)} inspections"
)
