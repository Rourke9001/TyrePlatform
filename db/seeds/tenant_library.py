from typing import NamedTuple


class Axle(NamedTuple):
    axle_class: str
    dual: bool


class UnitType(NamedTuple):
    code: str
    name: str
    kind: str
    evidential_status: str
    axles: list[Axle]


class ExceptionRule(NamedTuple):
    code: str
    name: str
    severity: str
    cleared_by: str


UNITS = [
    UnitType(
        "HORSE_4X2",
        "Truck tractor 4x2",
        "HORSE",
        "CONFIRMED",
        [Axle("STEER", dual=False), Axle("DRIVE", dual=True)],
    ),
    UnitType(
        "HORSE_6X4",
        "Truck tractor 6x4",
        "HORSE",
        "CONFIRMED",
        [Axle("STEER", dual=False), Axle("DRIVE", dual=True), Axle("DRIVE", dual=True)],
    ),
    UnitType(
        "TRAILER_2AXLE",
        "2-axle trailer",
        "TRAILER",
        "CONFIRMED",
        [Axle("TRAILER", dual=True), Axle("TRAILER", dual=True)],
    ),
    UnitType(
        "TRAILER_3AXLE",
        "3-axle trailer",
        "TRAILER",
        "UNVERIFIED",
        [
            Axle("TRAILER", dual=True),
            Axle("TRAILER", dual=True),
            Axle("TRAILER", dual=True),
        ],
    ),
    UnitType(
        "RIGID_4X2",
        "Rigid truck 4x2",
        "RIGID",
        "UNVERIFIED",
        [Axle("STEER", dual=False), Axle("DRIVE", dual=True)],
    ),
    UnitType(
        "LIGHT_4X2",
        "Light vehicle 4x2",
        "LIGHT",
        "UNVERIFIED",
        [Axle("STEER", dual=False), Axle("DRIVE", dual=False)],
    ),
]


def build(axles):
    rows = []
    own = 0
    for number, axle in enumerate(axles, start=1):
        slots = (
            [
                ("LEFT", "OUTER"),
                ("LEFT", "INNER"),
                ("RIGHT", "INNER"),
                ("RIGHT", "OUTER"),
            ]
            if axle.dual
            else [("LEFT", "SINGLE"), ("RIGHT", "SINGLE")]
        )
        for side, slot in slots:
            own += 1
            rows.append(
                dict(own=own, axle=number, cls=axle.axle_class, side=side, slot=slot)
            )
    return rows


EXCEPTION_RULES = [
    ExceptionRule(
        "FR-EXC-020", "Tread below removal threshold", "CRITICAL", "TREAD_READING"
    ),
    ExceptionRule(
        "FR-EXC-021", "Tread approaching threshold", "WARNING", "TREAD_READING"
    ),
    ExceptionRule(
        "FR-EXC-022", "Pressure dangerously under", "CRITICAL", "PRESSURE_READING"
    ),
    ExceptionRule("FR-EXC-023", "Pressure under", "WARNING", "PRESSURE_READING"),
    ExceptionRule("FR-EXC-028", "Damage reported", "WARNING", "NEVER"),
    ExceptionRule(
        "FR-EXC-035", "Irregular wear across the tread", "WARNING", "TREAD_READING"
    ),
    ExceptionRule("FR-EXC-036", "Dual-mate mismatch", "WARNING", "TREAD_READING"),
    ExceptionRule(
        "FR-EXC-038", "Spare below removal threshold", "CRITICAL", "TREAD_READING"
    ),
    ExceptionRule(
        "FR-EXC-039", "Suspected pressure transcription", "INFO", "ANY_INSPECTION"
    ),
]


def library_lines(tid):
    L = []
    for rule in EXCEPTION_RULES:
        L.append(
            f"INSERT INTO app.exception_rule (id,tenant_id,code,name,enabled,severity,cleared_by) VALUES (md5('{tid}excr-{rule.code}')::uuid,'{tid}','{rule.code}',$${rule.name}$$,true,'{rule.severity}','{rule.cleared_by}');"
        )
    L.append("")
    for code, name, kind, status, axles in UNITS:
        rows = build(axles)
        L.append(
            "INSERT INTO app.axle_configuration (id,tenant_id,code,name,axle_count,evidential_status,default_spare_count)"
        )
        L.append(
            f"  VALUES (md5('{tid}{code}')::uuid,'{tid}','{code}',$${name}$$,{len(axles)},'{status}',1);"
        )
        vals = []
        for r in rows:
            vals.append(
                f"('{tid}',md5('{tid}{code}')::uuid,'{r['own']}',{r['own']},{r['axle']},'{r['cls']}','{r['side']}','{r['slot']}',false,'FIXED',NULL,$${name}$$)"
            )
        vals.append(
            f"('{tid}',md5('{tid}{code}')::uuid,'S',{len(rows) + 1},NULL,'SPARE',NULL,NULL,true,'FIXED',1,$${name}$$)"
        )
        L.append(
            "INSERT INTO app.position (tenant_id,configuration_id,code,sequence,axle_number,axle_class,side,slot,is_spare,axle_type,spare_ordinal,unit_label) VALUES"
        )
        L.append(",\n".join("  " + v for v in vals) + ";")
        L.append("")
    return L
