CREATE OR REPLACE FUNCTION app.inspection_is_written_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF OLD.state = 'VOIDED' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY019',
      MESSAGE = 'a voided inspection cannot be changed',
      HINT    = 'capture the unit again; a void is never reversed (FR-INS-012)';
  END IF;
  IF (to_jsonb(NEW) - 'state' - 'void_reason' - 'updated_at' - 'updated_by')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'state' - 'void_reason' - 'updated_at' - 'updated_by') THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY019',
      MESSAGE = 'an inspection is written once; only a void may follow it',
      HINT    = 'void it with a reason and capture the unit again (FR-INS-011)';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND NEW.state <> 'VOIDED' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY019',
      MESSAGE = 'an inspection can only be voided',
      HINT    = 'SYNCED is the submitted state; there is no way back to it (Appendix C.2)';
  END IF;
  IF NEW.state = 'VOIDED' AND (NEW.void_reason IS NULL OR btrim(NEW.void_reason) = '') THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY019',
      MESSAGE = 'a void carries a reason',
      HINT    = 'say why the capture is wrong (FR-INS-012)';
  END IF;
  IF NEW.state = OLD.state AND NEW.void_reason IS DISTINCT FROM OLD.void_reason THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY019',
      MESSAGE = 'void_reason is written by the void itself',
      HINT    = 'set state and void_reason in one statement (app.void_inspection)';
  END IF;
  RETURN NEW;
END $function$;
