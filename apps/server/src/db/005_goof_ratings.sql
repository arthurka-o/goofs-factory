-- A rollback to server v4 leaves ratings in place for the next attempt.
ALTER TABLE beta_reports ADD COLUMN IF NOT EXISTS rating JSONB;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_attribute WHERE attrelid = 'beta_reports'::regclass
      AND attname = 'rating' AND atttypid = 'jsonb'::regtype
      AND NOT attnotnull AND NOT atthasdef AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Expected a nullable beta_reports.rating JSONB column without a default';
  END IF;
END $$;
