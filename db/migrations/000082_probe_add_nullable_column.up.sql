-- Probe for TYRE-508: an additive change the serving image must survive.
ALTER TABLE app.depot ADD COLUMN probe_note text;
