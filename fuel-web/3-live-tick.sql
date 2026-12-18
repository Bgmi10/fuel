-- Run every ~5 seconds. The panel only shows sessions updated in the last 20 seconds.
WITH s AS (
  UPDATE "HeartRateSession"
  SET "lastActivityAt" = now() AT TIME ZONE 'UTC'
  WHERE id LIKE 'dummy-live-%' AND "endedAt" IS NULL
  RETURNING id
)
INSERT INTO "HeartRateSample" ("sessionId", ts, bpm)
SELECT id, date_trunc('second', now() AT TIME ZONE 'UTC'),
       100 + (abs(hashtext(id)) % 60) + (random() * 15)::int
FROM s
ON CONFLICT DO NOTHING; 