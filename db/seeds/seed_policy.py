RETREAD_THRESHOLD_MM = 4.0
WARNING_THRESHOLD_MM = 6.0

MAX_RETREADS = 2

CLASS_THRESHOLDS = {"STEER": {"retreads_permitted": False}}

TARGET_KPA = {"STEER": 800, "DRIVE": 750, "TRAILER": 750, "TAG": 750}

PRESSURE_TOLERANCE_PCT = {
    "warn_under_pct": 10.0,
    "critical_under_pct": 20.0,
    "warn_over_pct": 10.0,
    "critical_over_pct": 20.0,
}

INSPECTION_INTERVAL_DAYS = 7

CONFIG_DEFAULTS = [
    ("tread_reading_count", 3),
    ("capture_spares", True),
    ("width_spread_warn_mm", 4),
    ("dual_mate_warn_mm", 3),
    ("axle_divergence_warn_mm", 3),
    ("tread_bands", [[0, 4], [5, 7], [8, 10], [11, 13], [14, None]]),
    (
        "removal_reasons",
        [
            "worn_to_threshold",
            "damage",
            "irregular_wear",
            "casing_failure",
            "vehicle_disposal",
            "rotation",
            "correction",
            "puncture",
        ],
    ),
    (
        "removal_reason_labels",
        {
            "worn_to_threshold": "Worn to threshold",
            "damage": "Damage",
            "irregular_wear": "Irregular wear",
            "casing_failure": "Casing failure",
            "vehicle_disposal": "Vehicle disposal",
            "rotation": "Rotation",
            "correction": "Correction",
            "puncture": "Puncture",
        },
    ),
    ("damage_types", ["Cut", "Bulge", "Puncture", "Uneven wear", "Other"]),
    ("reading_staleness_days", 4 * INSPECTION_INTERVAL_DAYS),
    ("wear_rate_min_distance_km", 1000),
    ("odometer_max_daily_km", 1600),
    ("odometer_rate_window_days", 90),
    (
        "duplicate_inspection_min_hours",
        4,
    ),
    (
        "submitted_at_future_skew_minutes",
        5,
    ),
    # Only this much of a capture's end is judged for who held the unit. A
    # longer capture is still accepted.
    ("inspection_max_duration_hours", 12),
    ("due_inspection_blocks_trip", True),
    (
        "wear_rate_alert_multiple",
        3,
    ),
    ("forecast_horizon_days", 30),
    (
        "forecast_band_slack",
        [
            {"min_readings": 6, "slack_pct": 15},
            {"min_readings": 4, "slack_pct": 30},
            {"min_readings": 2, "slack_pct": 50},
        ],
    ),
    ("inflation_compliance_window_days", 30),
    ("tread_capture_granularity_mm", 1.0),
    ("photo_requirement", "optional"),
    ("photo_max_per_position", 2),
    ("photo_max_dimension_px", 1600),
    ("photo_jpeg_quality_pct", 70),
]
